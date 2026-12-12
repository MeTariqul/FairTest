#!/usr/bin/env python3
"""Lightweight Python + SQLite REST API for the Virtual Exam & Anti-Cheat System."""

from __future__ import annotations

import base64
import csv
import hashlib
import hmac
import io
import json
import math
import os
import re
import secrets
import shutil
import sqlite3
import struct
import tempfile
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timedelta, timezone
from email.parser import BytesParser
from email.policy import default as email_default_policy
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlparse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
_DATA_DIR = BASE_DIR
if not os.access(BASE_DIR, os.W_OK):
    _DATA_DIR = os.path.join(tempfile.gettempdir(), "fairtest_data")
    os.makedirs(_DATA_DIR, exist_ok=True)
    _src_db = os.path.join(BASE_DIR, "exam_system.db")
    _dst_db = os.path.join(_DATA_DIR, "exam_system.db")
    if os.path.exists(_src_db) and not os.path.exists(_dst_db):
        shutil.copy2(_src_db, _dst_db)

DB_PATH = os.environ.get("EXAM_DB_PATH", os.path.join(_DATA_DIR, "exam_system.db"))
RATE_LIMIT_DB_PATH = f"{DB_PATH}.ratelimits.sqlite"
SNAPSHOT_DIR = os.path.realpath(
    os.environ.get("EXAM_SNAPSHOT_DIR", os.path.join(_DATA_DIR, "snapshots"))
)
FACES_DIR = os.path.realpath(os.path.join(SNAPSHOT_DIR, "faces"))
PORT = int(os.environ.get("PYTHON_API_PORT", "5051"))
HOST = os.environ.get("PYTHON_API_HOST", "127.0.0.1")

APP_SIGNING_SECRET = (
    os.environ.get("APP_SIGNING_SECRET", "").strip()
    or os.environ.get("FLASK_SECRET_KEY", "").strip()
    or secrets.token_hex(32)
)

SESSION_TTL_HOURS = 12
SESSION_IDLE_MINUTES = int(os.environ.get("SESSION_IDLE_MINUTES", "30"))
LOGIN_LOCKOUT_THRESHOLD = 5
LOGIN_LOCKOUT_MINUTES = 15
FLAGGED_RETENTION_DAYS = int(
    os.environ.get("FLAGGED_RETENTION_DAYS", os.environ.get("SNAPSHOT_RETENTION_DAYS", "30"))
)
SNAPSHOT_RETENTION_DAYS = FLAGGED_RETENTION_DAYS
MAX_VIOLATION_FRAME_BYTES = 500 * 1024
TELEMETRY_CLOCK_SKEW_SECONDS = 60

SESSION_COOKIE_NAME = "fairtest_session"
DB_LOCK = threading.Lock()
RATE_LIMIT_LOCK = threading.Lock()
AUDIT_LOG_LOCK = threading.Lock()
RATE_LIMIT_BUCKETS: dict[str, deque[float]] = {}
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def iso_now() -> str:
    return utc_now().isoformat()


def parse_iso(value: str) -> datetime:
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1)
    return f"scrypt${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, salt_hex, hash_hex = stored_hash.split("$", 2)
        if scheme != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        candidate = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1)
        return hmac.compare_digest(candidate, expected)
    except Exception:
        return False


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def init_db() -> None:
    os.makedirs(SNAPSHOT_DIR, exist_ok=True)
    os.makedirs(FACES_DIR, exist_ok=True)
    with DB_LOCK:
        conn = get_conn()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    email TEXT NOT NULL UNIQUE,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL CHECK (role IN ('admin', 'teacher', 'student')),
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS exams (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    subject TEXT NOT NULL DEFAULT 'General',
                    description TEXT NOT NULL DEFAULT '',
                    duration_minutes INTEGER NOT NULL CHECK (duration_minutes >= 1 AND duration_minutes <= 360),
                    start_time TEXT NOT NULL,
                    end_time TEXT NOT NULL,
                    max_violations INTEGER NOT NULL DEFAULT 3 CHECK (max_violations >= 1 AND max_violations <= 20),
                    require_webcam INTEGER NOT NULL DEFAULT 1,
                    weight_tab_switch INTEGER NOT NULL DEFAULT 3,
                    weight_exit_fullscreen INTEGER NOT NULL DEFAULT 3,
                    weight_no_face INTEGER NOT NULL DEFAULT 2,
                    weight_multiple_faces INTEGER NOT NULL DEFAULT 4,
                    weight_copy_paste INTEGER NOT NULL DEFAULT 1,
                    weight_face_mismatch INTEGER NOT NULL DEFAULT 4,
                    proctoring_config_json TEXT NOT NULL DEFAULT '{}',
                    risk_low_max INTEGER NOT NULL DEFAULT 5,
                    risk_medium_max INTEGER NOT NULL DEFAULT 12,
                    results_published INTEGER NOT NULL DEFAULT 1,
                    passing_percentage INTEGER NOT NULL DEFAULT 50,
                    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS questions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
                    question_type TEXT NOT NULL DEFAULT 'mcq',
                    text TEXT NOT NULL,
                    options_json TEXT NOT NULL,
                    correct_option INTEGER NOT NULL CHECK (correct_option >= 0 AND correct_option <= 3),
                    accepted_answers_json TEXT NOT NULL DEFAULT '[]',
                    marks INTEGER NOT NULL DEFAULT 1,
                    subject TEXT NOT NULL DEFAULT 'General',
                    topic TEXT NOT NULL DEFAULT '',
                    difficulty TEXT NOT NULL DEFAULT 'medium'
                );

                CREATE TABLE IF NOT EXISTS question_bank (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    question_type TEXT NOT NULL DEFAULT 'mcq',
                    text TEXT NOT NULL,
                    options_json TEXT NOT NULL,
                    correct_option INTEGER NOT NULL DEFAULT 0,
                    accepted_answers_json TEXT NOT NULL DEFAULT '[]',
                    marks INTEGER NOT NULL DEFAULT 1,
                    subject TEXT NOT NULL DEFAULT 'General',
                    topic TEXT NOT NULL DEFAULT '',
                    difficulty TEXT NOT NULL DEFAULT 'medium',
                    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS attempts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
                    question_order_json TEXT NOT NULL,
                    start_time TEXT NOT NULL,
                    submit_time TEXT,
                    status TEXT NOT NULL CHECK (status IN ('in_progress', 'submitted', 'auto_submitted', 'time_expired')),
                    score INTEGER NOT NULL DEFAULT 0,
                    total_marks INTEGER NOT NULL DEFAULT 0,
                    violation_count INTEGER NOT NULL DEFAULT 0,
                    risk_score INTEGER NOT NULL DEFAULT 0,
                    risk_level TEXT NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low', 'medium', 'high')),
                    flagged_suspicious INTEGER NOT NULL DEFAULT 0,
                    review_decision TEXT NOT NULL DEFAULT 'pending',
                    reviewer_note TEXT NOT NULL DEFAULT '',
                    reviewed_at TEXT,
                    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    UNIQUE(user_id, exam_id)
                );

                CREATE TABLE IF NOT EXISTS answers (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
                    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
                    chosen_option INTEGER NOT NULL CHECK (chosen_option >= 0 AND chosen_option <= 3),
                    chosen_text TEXT NOT NULL DEFAULT '',
                    awarded_marks INTEGER,
                    UNIQUE(attempt_id, question_id)
                );

                CREATE TABLE IF NOT EXISTS violations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
                    type TEXT NOT NULL CHECK (type IN ('tab_switch', 'window_blur', 'exit_fullscreen', 'copy_paste', 'no_face', 'multiple_faces', 'face_mismatch')),
                    detail TEXT NOT NULL DEFAULT '',
                    weight INTEGER NOT NULL DEFAULT 1,
                    retention_expires_at TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS snapshots (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
                    image_path TEXT NOT NULL,
                    face_count INTEGER NOT NULL DEFAULT 1,
                    status TEXT NOT NULL DEFAULT 'ok',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS notifications (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    message TEXT NOT NULL,
                    exam_id INTEGER REFERENCES exams(id) ON DELETE CASCADE,
                    is_read INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS audit_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    actor_name TEXT NOT NULL DEFAULT 'System',
                    actor_role TEXT NOT NULL DEFAULT 'system',
                    action TEXT NOT NULL,
                    target_type TEXT NOT NULL DEFAULT '',
                    target_id INTEGER,
                    detail TEXT NOT NULL DEFAULT '',
                    prev_hash TEXT NOT NULL DEFAULT '',
                    entry_hash TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS event_nonces (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
                    nonce TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    UNIQUE(attempt_id, nonce)
                );

                CREATE TABLE IF NOT EXISTS exam_consents (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
                    consented_camera INTEGER NOT NULL DEFAULT 0,
                    consented_at TEXT NOT NULL,
                    UNIQUE(user_id, exam_id)
                );

                CREATE TABLE IF NOT EXISTS classes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    subject TEXT NOT NULL DEFAULT 'General',
                    section TEXT NOT NULL DEFAULT '',
                    description TEXT NOT NULL DEFAULT '',
                    join_code TEXT NOT NULL UNIQUE,
                    teacher_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS class_enrollments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
                    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    enrolled_at TEXT NOT NULL,
                    UNIQUE(class_id, student_id)
                );

                CREATE TABLE IF NOT EXISTS exam_classes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
                    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
                    UNIQUE(exam_id, class_id)
                );
                """
            )
            init_rate_limit_db()
            ensure_column(conn, "users", "failed_login_count", "INTEGER NOT NULL DEFAULT 0")
            ensure_column(conn, "users", "locked_until", "TEXT")
            ensure_column(conn, "users", "department", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "users", "student_id", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "users", "bio", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "users", "preferences_json", "TEXT NOT NULL DEFAULT '{}'")
            ensure_column(conn, "users", "face_image_path", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "users", "face_registered_at", "TEXT")
            ensure_column(conn, "users", "face_descriptor_json", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "sessions", "last_seen_at", "TEXT")
            ensure_column(conn, "exams", "subject", "TEXT NOT NULL DEFAULT 'General'")
            ensure_column(conn, "exams", "results_published", "INTEGER NOT NULL DEFAULT 1")
            ensure_column(conn, "exams", "passing_percentage", "INTEGER NOT NULL DEFAULT 50")
            ensure_column(conn, "exams", "access_code", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "exams", "pool_count", "INTEGER NOT NULL DEFAULT 0")
            ensure_column(conn, "exams", "weight_face_mismatch", "INTEGER NOT NULL DEFAULT 4")
            ensure_column(conn, "exams", "proctoring_config_json", "TEXT NOT NULL DEFAULT '{}'")
            ensure_column(conn, "exams", "visibility_mode", "TEXT NOT NULL DEFAULT 'all'")
            ensure_column(conn, "questions", "question_type", "TEXT NOT NULL DEFAULT 'mcq'")
            ensure_column(conn, "questions", "accepted_answers_json", "TEXT NOT NULL DEFAULT '[]'")
            ensure_column(conn, "questions", "marks", "INTEGER NOT NULL DEFAULT 1")
            ensure_column(conn, "questions", "subject", "TEXT NOT NULL DEFAULT 'General'")
            ensure_column(conn, "questions", "topic", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "questions", "difficulty", "TEXT NOT NULL DEFAULT 'medium'")
            ensure_column(conn, "question_bank", "subject", "TEXT NOT NULL DEFAULT 'General'")
            ensure_column(conn, "attempts", "review_decision", "TEXT NOT NULL DEFAULT 'pending'")
            ensure_column(conn, "attempts", "reviewer_note", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "attempts", "reviewed_at", "TEXT")
            ensure_column(conn, "attempts", "reviewed_by", "INTEGER")
            ensure_column(conn, "attempts", "telemetry_key", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "attempts", "last_event_seq", "INTEGER NOT NULL DEFAULT 0")
            ensure_column(conn, "answers", "chosen_text", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "answers", "awarded_marks", "INTEGER")
            ensure_column(conn, "violations", "retention_expires_at", "TEXT")
            ensure_column(conn, "snapshots", "violation_type", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "snapshots", "retention_expires_at", "TEXT")
            ensure_column(conn, "audit_logs", "prev_hash", "TEXT NOT NULL DEFAULT ''")
            ensure_column(conn, "audit_logs", "entry_hash", "TEXT NOT NULL DEFAULT ''")

            viol_schema = conn.execute(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'violations'"
            ).fetchone()
            if viol_schema and "'face_mismatch'" not in (viol_schema["sql"] or ""):
                conn.execute("PRAGMA foreign_keys = OFF")
                conn.executescript(
                    """
                    CREATE TABLE violations_new (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
                        type TEXT NOT NULL CHECK (type IN ('tab_switch', 'window_blur', 'exit_fullscreen', 'copy_paste', 'no_face', 'multiple_faces', 'face_mismatch')),
                        detail TEXT NOT NULL DEFAULT '',
                        weight INTEGER NOT NULL DEFAULT 1,
                        retention_expires_at TEXT,
                        created_at TEXT NOT NULL
                    );
                    INSERT INTO violations_new (id, attempt_id, type, detail, weight, retention_expires_at, created_at)
                    SELECT id, attempt_id, type, detail, weight, retention_expires_at, created_at FROM violations;
                    DROP TABLE violations;
                    ALTER TABLE violations_new RENAME TO violations;
                    """
                )
                conn.execute("PRAGMA foreign_keys = ON")

            conn.execute("CREATE INDEX IF NOT EXISTS idx_question_bank_subject ON question_bank(subject)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_questions_subject ON questions(subject)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_exams_subject ON exams(subject)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_classes_teacher ON classes(teacher_id)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_class_enrollments_student ON class_enrollments(student_id)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_exam_classes_exam ON exam_classes(exam_id)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_exam_classes_class ON exam_classes(class_id)")

            for table_name in ("violations", "snapshots"):
                missing_rows = conn.execute(
                    f"SELECT id, created_at FROM {table_name} WHERE retention_expires_at IS NULL"
                ).fetchall()
                for missing_row in missing_rows:
                    try:
                        base_dt = parse_iso(missing_row["created_at"])
                    except Exception:
                        base_dt = utc_now()
                    exp_iso = (base_dt + timedelta(days=FLAGGED_RETENTION_DAYS)).isoformat()
                    conn.execute(
                        f"UPDATE {table_name} SET retention_expires_at = ? WHERE id = ?",
                        (exp_iso, missing_row["id"]),
                    )

            conn.commit()
            purge_expired_snapshots(conn)
            seed_default_exams(conn)
            seed_default_question_bank(conn)
            seed_demo_data(conn)
            backfill_subjects(conn)
        finally:
            conn.close()


def backfill_subjects(conn: sqlite3.Connection) -> None:
    exam_subject_hints = [
        ("CS-301%", "Operating Systems"),
        ("SE-204%", "Database Systems"),
        ("CS-350%", "Web Security"),
        ("CS-201%", "Data Structures & Algorithms"),
        ("AI-402%", "AI & Ethics"),
    ]
    for pattern, subj in exam_subject_hints:
        conn.execute(
            "UPDATE exams SET subject = ? WHERE title LIKE ? AND TRIM(COALESCE(subject, '')) IN ('', 'General')",
            (subj, pattern),
        )

    conn.execute(
        """
        UPDATE questions
        SET subject = (
            SELECT e.subject FROM exams e WHERE e.id = questions.exam_id
        )
        WHERE TRIM(COALESCE(subject, '')) IN ('', 'General')
          AND EXISTS (
            SELECT 1 FROM exams e
            WHERE e.id = questions.exam_id AND TRIM(COALESCE(e.subject, '')) NOT IN ('', 'General')
          )
        """
    )
    conn.execute(
        """
        UPDATE questions
        SET subject = TRIM(topic)
        WHERE TRIM(COALESCE(subject, '')) IN ('', 'General')
          AND TRIM(COALESCE(topic, '')) != ''
        """
    )
    conn.execute(
        """
        UPDATE question_bank
        SET subject = TRIM(topic)
        WHERE TRIM(COALESCE(subject, '')) IN ('', 'General')
          AND TRIM(COALESCE(topic, '')) != ''
        """
    )
    conn.commit()


def seed_default_exams(conn: sqlite3.Connection) -> None:
    count = conn.execute("SELECT COUNT(*) FROM exams").fetchone()[0]
    if count > 0:
        return

    now = utc_now()
    start = (now - timedelta(hours=1)).isoformat()
    end = (now + timedelta(days=30)).isoformat()

    cur = conn.execute(
        """
        INSERT INTO exams (
            title, subject, description, duration_minutes, start_time, end_time,
            max_violations, require_webcam, weight_tab_switch, weight_exit_fullscreen,
            weight_no_face, weight_multiple_faces, weight_copy_paste, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
        """,
        (
            "CS-301: Operating Systems & Concurrency",
            "Operating Systems",
            "Covers process scheduling, virtual memory paging, deadlocks, and synchronization primitives.",
            20,
            start,
            end,
            3,
            1,
            3,
            3,
            2,
            4,
            1,
            now.isoformat(),
        ),
    )
    exam1_id = cur.lastrowid

    exam1_questions = [
        (
            "Which condition is NOT one of Coffman's four necessary conditions for deadlock?",
            ["Mutual exclusion", "Hold and wait", "Preemptive scheduling", "Circular wait"],
            2,
            "Deadlocks",
        ),
        (
            "In virtual memory systems, what hardware component translates virtual addresses to physical addresses on each lookup?",
            ["Interrupt Vector Table", "Translation Lookaside Buffer (TLB)", "Direct Memory Access Controller", "System Call Dispatcher"],
            1,
            "Virtual Memory",
        ),
        (
            "Which CPU scheduling algorithm minimizes average waiting time for a known batch of job burst durations?",
            ["Round Robin", "First-Come, First-Served", "Shortest Job First", "Priority Aging"],
            2,
            "CPU Scheduling",
        ),
        (
            "What problem occurs when a high-priority thread waits on a lock held by a low-priority thread that cannot run?",
            ["Thrashing", "Priority inversion", "Belady's anomaly", "False sharing"],
            1,
            "Synchronization",
        ),
        (
            "Which page replacement policy can exhibit Belady's anomaly when allocating additional frames?",
            ["Least Recently Used (LRU)", "Optimal (MIN)", "First-In, First-Out (FIFO)", "Clock / Second-Chance"],
            2,
            "Virtual Memory",
        ),
    ]
    for q_text, opts, correct_idx, topic in exam1_questions:
        conn.execute(
            "INSERT INTO questions (exam_id, text, options_json, correct_option, subject, topic) VALUES (?, ?, ?, ?, ?, ?)",
            (exam1_id, q_text, json.dumps(opts), correct_idx, "Operating Systems", topic),
        )

    cur2 = conn.execute(
        """
        INSERT INTO exams (
            title, subject, description, duration_minutes, start_time, end_time,
            max_violations, require_webcam, weight_tab_switch, weight_exit_fullscreen,
            weight_no_face, weight_multiple_faces, weight_copy_paste, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
        """,
        (
            "SE-204: Database Systems & Transactions",
            "Database Systems",
            "Assesses relational normalization, indexing B+ trees, ACID isolation levels, and SQL query semantics.",
            15,
            start,
            end,
            3,
            0,
            3,
            3,
            2,
            4,
            1,
            now.isoformat(),
        ),
    )
    exam2_id = cur2.lastrowid

    exam2_questions = [
        (
            "Which ACID property guarantees that committed transaction effects survive a power failure or crash?",
            ["Atomicity", "Consistency", "Isolation", "Durability"],
            3,
            "Transactions",
        ),
        (
            "In relational design, eliminating transitive dependencies of non-key attributes on candidate keys achieves which normal form?",
            ["First Normal Form (1NF)", "Second Normal Form (2NF)", "Third Normal Form (3NF)", "Fourth Normal Form (4NF)"],
            2,
            "Normalization",
        ),
        (
            "Which SQL clause filters groups after aggregation rather than filtering individual rows before grouping?",
            ["WHERE", "HAVING", "ORDER BY", "DISTINCT"],
            1,
            "SQL Queries",
        ),
        (
            "Why are B+ trees preferred over standard binary search trees for disk-backed database indexes?",
            [
                "High fan-out reduces tree height and disk page reads",
                "They require zero locking during concurrent reads",
                "They store full table rows inside every internal node",
                "They eliminate the need for a query planner",
            ],
            0,
            "Indexing",
        ),
    ]
    for q_text, opts, correct_idx, topic in exam2_questions:
        conn.execute(
            "INSERT INTO questions (exam_id, text, options_json, correct_option, subject, topic) VALUES (?, ?, ?, ?, ?, ?)",
            (exam2_id, q_text, json.dumps(opts), correct_idx, "Database Systems", topic),
        )

    conn.commit()


def seed_default_question_bank(conn: sqlite3.Connection) -> None:
    count = conn.execute("SELECT COUNT(*) FROM question_bank").fetchone()[0]
    if count > 0:
        return
    now_iso = iso_now()
    starter_bank = [
        (
            "mcq",
            "Which semaphore operation atomically decrements the counter and blocks if the value drops below zero?",
            ["signal() / V()", "wait() / P()", "fork()", "yield()"],
            1,
            [],
            1,
            "Operating Systems",
            "easy",
        ),
        (
            "true_false",
            "True or False: Increasing the number of page frames can never increase page faults under Least Recently Used (LRU) replacement.",
            ["True", "False"],
            0,
            [],
            1,
            "Operating Systems",
            "medium",
        ),
        (
            "short_answer",
            "What hardware cache stores recent virtual-to-physical page translations to speed up address lookup?",
            [],
            0,
            ["TLB", "Translation Lookaside Buffer"],
            2,
            "Operating Systems",
            "medium",
        ),
        (
            "true_false",
            "True or False: In SQL, the WHERE clause can directly filter results using aggregate functions such as COUNT(*).",
            ["True", "False"],
            1,
            [],
            1,
            "Database Systems",
            "easy",
        ),
        (
            "short_answer",
            "Name the database concurrency anomaly where a transaction reads uncommitted changes made by another active transaction.",
            [],
            0,
            ["Dirty read", "Dirty reads"],
            2,
            "Database Systems",
            "hard",
        ),
    ]
    for q_type, q_text, opts, correct_idx, accepted, marks, topic, diff in starter_bank:
        conn.execute(
            """
            INSERT INTO question_bank (
                question_type, text, options_json, correct_option, accepted_answers_json,
                marks, subject, topic, difficulty, created_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
            """,
            (q_type, q_text, json.dumps(opts), correct_idx, json.dumps(accepted), marks, topic, topic, diff, now_iso),
        )
    conn.commit()


DEFAULT_PROCTORING_CONFIG: dict[str, bool] = {
    "detect_tab_switch": True,
    "detect_fullscreen_exit": True,
    "detect_copy_paste": True,
    "detect_no_face": True,
    "detect_multiple_faces": True,
    "detect_face_match": True,
}


def parse_proctoring_config(raw: Any, base: dict[str, bool] | None = None) -> dict[str, bool]:
    defaults = dict(base) if base else dict(DEFAULT_PROCTORING_CONFIG)
    parsed: dict[str, Any] = {}
    if isinstance(raw, str) and raw.strip():
        try:
            loaded = json.loads(raw)
            if isinstance(loaded, dict):
                parsed = loaded
        except Exception:
            parsed = {}
    elif isinstance(raw, dict):
        parsed = raw

    return {
        key: bool(parsed.get(key, defaults[key]))
        for key in DEFAULT_PROCTORING_CONFIG
    }


def is_violation_feature_enabled(
    v_type: str,
    proctoring_config: dict[str, bool],
    require_webcam: bool,
) -> bool:
    if v_type in ("tab_switch", "window_blur"):
        return bool(proctoring_config.get("detect_tab_switch", True))
    if v_type == "exit_fullscreen":
        return bool(proctoring_config.get("detect_fullscreen_exit", True))
    if v_type == "copy_paste":
        return bool(proctoring_config.get("detect_copy_paste", True))
    if v_type == "no_face":
        return bool(require_webcam) and bool(proctoring_config.get("detect_no_face", True))
    if v_type == "multiple_faces":
        return bool(require_webcam) and bool(proctoring_config.get("detect_multiple_faces", True))
    if v_type == "face_mismatch":
        return bool(require_webcam) and bool(proctoring_config.get("detect_face_match", True))
    return False


def parse_face_descriptor(raw: Any) -> tuple[list[float] | None, str | None]:
    if raw is None:
        return None, None
    data: Any = raw
    if isinstance(raw, str):
        trimmed = raw.strip()
        if not trimmed:
            return None, None
        try:
            data = json.loads(trimmed)
        except Exception:
            return None, "Invalid face descriptor JSON"
    if not isinstance(data, list) or len(data) != 128:
        return None, "Face descriptor must contain exactly 128 numeric values"
    cleaned: list[float] = []
    for val in data:
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            return None, "Face descriptor entries must be finite numbers"
        fval = float(val)
        if not math.isfinite(fval) or fval < -10.0 or fval > 10.0:
            return None, "Face descriptor values out of valid range"
        cleaned.append(round(fval, 6))
    return cleaned, None


def load_stored_face_descriptor(raw_json: Any) -> list[float] | None:
    if not isinstance(raw_json, str) or not raw_json.strip():
        return None
    vec, err = parse_face_descriptor(raw_json)
    return vec if err is None else None


DEFAULT_USER_PREFERENCES: dict[str, Any] = {
    "email_notifications": True,
    "compact_tables": False,
    "high_contrast_timer": False,
    "timezone": "UTC",
    "default_exam_duration": 30,
    "default_max_violations": 3,
}


def parse_user_preferences(raw: Any) -> dict[str, Any]:
    parsed: dict[str, Any] = {}
    if isinstance(raw, str) and raw.strip():
        try:
            loaded = json.loads(raw)
            if isinstance(loaded, dict):
                parsed = loaded
        except Exception:
            parsed = {}
    elif isinstance(raw, dict):
        parsed = raw

    tz = str(parsed.get("timezone", DEFAULT_USER_PREFERENCES["timezone"])).strip()[:50] or "UTC"
    try:
        dur = max(5, min(360, int(parsed.get("default_exam_duration", DEFAULT_USER_PREFERENCES["default_exam_duration"]))))
    except (TypeError, ValueError):
        dur = 30
    try:
        max_v = max(1, min(20, int(parsed.get("default_max_violations", DEFAULT_USER_PREFERENCES["default_max_violations"]))))
    except (TypeError, ValueError):
        max_v = 3

    return {
        "email_notifications": bool(parsed.get("email_notifications", True)),
        "compact_tables": bool(parsed.get("compact_tables", False)),
        "high_contrast_timer": bool(parsed.get("high_contrast_timer", False)),
        "timezone": tz,
        "default_exam_duration": dur,
        "default_max_violations": max_v,
    }


def seed_demo_data(conn: sqlite3.Connection) -> None:
    if os.environ.get("SKIP_DEMO_SEED") == "1":
        return

    # Idempotently transition seeded demo emails & question text from ProctorDesk -> FairTest without wiping DB data
    for old_email, new_email in [
        ("admin@proctordesk.edu", "admin@fairtest.edu"),
        ("teacher@proctordesk.edu", "teacher@fairtest.edu"),
        ("lecturer@proctordesk.edu", "lecturer@fairtest.edu"),
        ("student@proctordesk.edu", "student@fairtest.edu"),
        ("student2@proctordesk.edu", "student2@fairtest.edu"),
        ("student3@proctordesk.edu", "student3@fairtest.edu"),
    ]:
        if (
            conn.execute("SELECT id FROM users WHERE email = ?", (old_email,)).fetchone()
            and not conn.execute("SELECT id FROM users WHERE email = ?", (new_email,)).fetchone()
        ):
            conn.execute("UPDATE users SET email = ? WHERE email = ?", (new_email, old_email))

    conn.execute(
        "UPDATE questions SET text = REPLACE(text, 'ProctorDesk', 'FairTest') WHERE text LIKE '%ProctorDesk%'"
    )

    now = utc_now()
    now_iso = now.isoformat()

    demo_users = [
        (
            "Dr. Nadia Rahman",
            "admin@fairtest.edu",
            "AdminPass123!",
            "admin",
            "Academic Integrity Office",
            "",
            "Director of Digital Assessment Governance and Proctoring Compliance.",
            {"email_notifications": True, "compact_tables": False, "high_contrast_timer": False, "timezone": "UTC", "default_exam_duration": 30, "default_max_violations": 3},
        ),
        (
            "Prof. Tariq Mahmud",
            "teacher@fairtest.edu",
            "TeacherPass123!",
            "teacher",
            "Computer Science & Engineering",
            "",
            "Associate Professor teaching Operating Systems, Concurrency, and Database Internals.",
            {"email_notifications": True, "compact_tables": False, "high_contrast_timer": False, "timezone": "UTC", "default_exam_duration": 25, "default_max_violations": 3},
        ),
        (
            "Dr. Elena Vance",
            "lecturer@fairtest.edu",
            "TeacherPass123!",
            "teacher",
            "Software Engineering",
            "",
            "Senior Lecturer in Web Security, Distributed Architecture, and Software Verification.",
            {"email_notifications": True, "compact_tables": True, "high_contrast_timer": False, "timezone": "UTC", "default_exam_duration": 20, "default_max_violations": 3},
        ),
        (
            "Amina Chowdhury",
            "student@fairtest.edu",
            "StudentPass123!",
            "student",
            "Computer Science & Engineering",
            "CSE-2024-014",
            "Junior undergraduate focusing on operating systems and relational databases.",
            {"email_notifications": True, "compact_tables": False, "high_contrast_timer": True, "timezone": "UTC", "default_exam_duration": 30, "default_max_violations": 3},
        ),
        (
            "Rohan Verma",
            "student2@fairtest.edu",
            "StudentPass123!",
            "student",
            "Computer Science & Engineering",
            "CSE-2024-029",
            "Undergraduate student enrolled in Systems and Transaction Processing.",
            {"email_notifications": True, "compact_tables": False, "high_contrast_timer": False, "timezone": "UTC", "default_exam_duration": 30, "default_max_violations": 3},
        ),
        (
            "Maya Lin",
            "student3@fairtest.edu",
            "StudentPass123!",
            "student",
            "Software Engineering",
            "SE-2024-041",
            "Final-year student researching reliable web architectures and API security.",
            {"email_notifications": True, "compact_tables": True, "high_contrast_timer": False, "timezone": "UTC", "default_exam_duration": 30, "default_max_violations": 3},
        ),
    ]

    user_ids: dict[str, int] = {}
    created_users = 0
    for full_name, email, raw_pw, role, dept, stu_id, bio, prefs in demo_users:
        existing = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
        if existing:
            user_ids[email] = int(existing["id"])
        else:
            cur = conn.execute(
                """
                INSERT INTO users (
                    name, email, password_hash, role, department, student_id, bio, preferences_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (full_name, email, hash_password(raw_pw), role, dept, stu_id, bio, json.dumps(prefs), now_iso),
            )
            user_ids[email] = int(cur.lastrowid)
            created_users += 1

    teacher1_id = user_ids.get("teacher@fairtest.edu")
    teacher2_id = user_ids.get("lecturer@fairtest.edu")
    admin_id = user_ids.get("admin@fairtest.edu")

    if teacher1_id:
        conn.execute("UPDATE exams SET created_by = ? WHERE created_by IS NULL", (teacher1_id,))
        conn.execute("UPDATE question_bank SET created_by = ? WHERE created_by IS NULL", (teacher1_id,))

    # Extra reusable Question Bank items (additive, checked by exact prompt text)
    extra_bank = [
        (
            "mcq",
            "Which HTTP cookie attribute prevents client-side JavaScript from reading session tokens via document.cookie?",
            ["SameSite=Lax", "HttpOnly", "Max-Age", "Path=/"],
            1,
            [],
            1,
            "Web Security",
            "easy",
            teacher2_id,
        ),
        (
            "true_false",
            "True or False: Parameterized SQL queries separate query structure from user input to prevent SQL injection.",
            ["True", "False"],
            0,
            [],
            1,
            "Web Security",
            "easy",
            teacher2_id,
        ),
        (
            "short_answer",
            "Which cryptographic primitive authenticates telemetry payloads using a shared secret key and SHA-256?",
            [],
            0,
            ["HMAC", "HMAC-SHA256"],
            2,
            "Web Security",
            "medium",
            teacher2_id,
        ),
    ]
    for q_type, q_text, opts, correct_idx, accepted, marks, topic, diff, creator in extra_bank:
        if not conn.execute("SELECT id FROM question_bank WHERE text = ?", (q_text,)).fetchone():
            conn.execute(
                """
                INSERT INTO question_bank (
                    question_type, text, options_json, correct_option, accepted_answers_json,
                    marks, subject, topic, difficulty, created_by, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (q_type, q_text, json.dumps(opts), correct_idx, json.dumps(accepted), marks, topic, topic, diff, creator, now_iso),
            )

    # Extra demo exams (additive, checked by exact title)
    extra_exams = [
        {
            "title": "CS-350: Web Application Security & Privacy",
            "subject": "Web Security",
            "description": "Mixed-format assessment covering session cookies, CSRF defenses, HMAC telemetry signing, and input validation.",
            "duration_minutes": 25,
            "start_time": (now - timedelta(hours=2)).isoformat(),
            "end_time": (now + timedelta(days=21)).isoformat(),
            "max_violations": 3,
            "require_webcam": 1,
            "results_published": 1,
            "passing_percentage": 60,
            "created_by": teacher2_id,
            "questions": [
                (
                    "mcq",
                    "Which HTTP response header instructs browsers not to MIME-sniff content types away from the declared Content-Type?",
                    ["X-Frame-Options", "X-Content-Type-Options: nosniff", "Cache-Control: no-store", "Referrer-Policy"],
                    1,
                    [],
                    1,
                    "HTTP Security Headers",
                    "easy",
                ),
                (
                    "mcq",
                    "What mechanism stops an attacker from replaying a valid previously signed anti-cheat telemetry payload?",
                    ["Base64 encoding", "Monotonic sequence numbers and single-use nonces", "CSS user-select: none", "Client-side localStorage"],
                    1,
                    [],
                    2,
                    "Telemetry Integrity",
                    "medium",
                ),
                (
                    "true_false",
                    "True or False: In FairTest's webcam module, normal video frames are discarded locally in the browser and never uploaded.",
                    ["True", "False"],
                    0,
                    [],
                    1,
                    "Privacy Design",
                    "easy",
                ),
                (
                    "short_answer",
                    "Name the password hashing key derivation function used by FairTest to protect stored user credentials.",
                    [],
                    0,
                    ["scrypt"],
                    2,
                    "Authentication",
                    "medium",
                ),
            ],
        },
        {
            "title": "CS-201: Data Structures & Algorithms Midterm",
            "subject": "Data Structures & Algorithms",
            "description": "Completed departmental midterm used for transcript history, CSV export, and analytics benchmarking.",
            "duration_minutes": 30,
            "start_time": (now - timedelta(days=5)).isoformat(),
            "end_time": (now - timedelta(days=1)).isoformat(),
            "max_violations": 3,
            "require_webcam": 0,
            "results_published": 1,
            "passing_percentage": 50,
            "created_by": teacher1_id,
            "questions": [
                (
                    "mcq",
                    "What is the worst-case time complexity of searching a balanced binary search tree (AVL or Red-Black)?",
                    ["O(1)", "O(log n)", "O(n)", "O(n log n)"],
                    1,
                    [],
                    1,
                    "Trees",
                    "easy",
                ),
                (
                    "mcq",
                    "Which data structure yields nodes in breadth-first traversal order?",
                    ["Stack", "Queue", "Min-Heap", "Disjoint Set"],
                    1,
                    [],
                    1,
                    "Graphs",
                    "easy",
                ),
                (
                    "true_false",
                    "True or False: Quicksort always runs in O(n log n) worst-case time regardless of pivot selection.",
                    ["True", "False"],
                    1,
                    [],
                    1,
                    "Sorting",
                    "medium",
                ),
                (
                    "short_answer",
                    "What graph algorithm finds shortest paths from a single source in graphs with non-negative edge weights?",
                    [],
                    0,
                    ["Dijkstra", "Dijkstra's algorithm"],
                    2,
                    "Graphs",
                    "medium",
                ),
            ],
        },
        {
            "title": "AI-402: Machine Learning Ethics & Governance",
            "subject": "AI & Ethics",
            "description": "Upcoming scheduled seminar evaluation covering algorithmic fairness, privacy preservation, and human-in-the-loop review.",
            "duration_minutes": 30,
            "start_time": (now + timedelta(days=2)).isoformat(),
            "end_time": (now + timedelta(days=10)).isoformat(),
            "max_violations": 3,
            "require_webcam": 1,
            "results_published": 0,
            "passing_percentage": 60,
            "created_by": teacher2_id,
            "questions": [
                (
                    "mcq",
                    "Why should automated proctoring risk scores serve as advisory signals for human instructors rather than final verdicts?",
                    [
                        "Environmental lighting or OS alerts can trigger false alarms",
                        "Risk scores are always zero",
                        "Databases cannot store numeric weights",
                        "Students cannot view timers",
                    ],
                    0,
                    [],
                    2,
                    "AI Ethics",
                    "easy",
                ),
                (
                    "true_false",
                    "True or False: Performing face detection locally on the student's device reduces unnecessary biometric data retention.",
                    ["True", "False"],
                    0,
                    [],
                    1,
                    "Privacy Engineering",
                    "easy",
                ),
            ],
        },
    ]

    for spec in extra_exams:
        existing_exam = conn.execute("SELECT id FROM exams WHERE title = ?", (spec["title"],)).fetchone()
        if not existing_exam:
            cur_ex = conn.execute(
                """
                INSERT INTO exams (
                    title, subject, description, duration_minutes, start_time, end_time,
                    max_violations, require_webcam, weight_tab_switch, weight_exit_fullscreen,
                    weight_no_face, weight_multiple_faces, weight_copy_paste,
                    risk_low_max, risk_medium_max, results_published, passing_percentage,
                    created_by, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 3, 3, 2, 4, 1, 5, 12, ?, ?, ?, ?)
                """,
                (
                    spec["title"],
                    spec["subject"],
                    spec["description"],
                    spec["duration_minutes"],
                    spec["start_time"],
                    spec["end_time"],
                    spec["max_violations"],
                    spec["require_webcam"],
                    spec["results_published"],
                    spec["passing_percentage"],
                    spec["created_by"],
                    now_iso,
                ),
            )
            ex_id = int(cur_ex.lastrowid)
            for q_type, q_text, opts, correct_idx, accepted, marks, topic, diff in spec["questions"]:
                conn.execute(
                    """
                    INSERT INTO questions (
                        exam_id, question_type, text, options_json, correct_option,
                        accepted_answers_json, marks, subject, topic, difficulty
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (ex_id, q_type, q_text, json.dumps(opts), correct_idx, json.dumps(accepted), marks, spec["subject"], topic, diff),
                )

    def seed_attempt(
        student_email: str,
        exam_title: str,
        correct_fraction: float,
        status: str,
        violations: list[tuple[str, str, int]],
        review_decision: str,
        reviewer_note: str,
        minutes_ago: int,
    ) -> None:
        s_id = user_ids.get(student_email)
        ex_row = conn.execute("SELECT * FROM exams WHERE title = ?", (exam_title,)).fetchone()
        if not s_id or not ex_row:
            return
        if conn.execute("SELECT id FROM attempts WHERE user_id = ? AND exam_id = ?", (s_id, ex_row["id"])).fetchone():
            return
        q_rows = conn.execute("SELECT * FROM questions WHERE exam_id = ? ORDER BY id ASC", (ex_row["id"],)).fetchall()
        if not q_rows:
            return

        order_data = []
        total_marks = 0
        for q in q_rows:
            q_type = q["question_type"] or "mcq"
            opts = json.loads(q["options_json"])
            opt_order = list(range(len(opts))) if q_type in ("mcq", "true_false") else []
            order_data.append({"question_id": q["id"], "option_order": opt_order})
            total_marks += int(q["marks"] or 1)

        start_dt = now - timedelta(minutes=minutes_ago + 14)
        submit_dt = now - timedelta(minutes=minutes_ago)
        num_correct_target = max(0, min(len(q_rows), round(len(q_rows) * correct_fraction)))

        risk_score = sum(w for _, _, w in violations)
        v_count = len(violations)
        risk_level = classify_risk_level(risk_score, int(ex_row["risk_low_max"]), int(ex_row["risk_medium_max"]))
        flagged = 1 if (status == "auto_submitted" or risk_level == "high" or review_decision == "confirmed_violation" or (risk_level == "medium" and review_decision == "pending")) else 0

        cur_att = conn.execute(
            """
            INSERT INTO attempts (
                user_id, exam_id, question_order_json, start_time, submit_time,
                status, score, total_marks, violation_count, risk_score, risk_level,
                flagged_suspicious, review_decision, reviewer_note, reviewed_at, reviewed_by,
                telemetry_key, last_event_seq
            ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                s_id,
                ex_row["id"],
                json.dumps(order_data),
                start_dt.isoformat(),
                submit_dt.isoformat(),
                status,
                total_marks,
                v_count,
                risk_score,
                risk_level,
                flagged,
                review_decision,
                reviewer_note,
                submit_dt.isoformat() if review_decision != "pending" else None,
                teacher1_id if review_decision != "pending" else None,
                secrets.token_hex(32),
                v_count,
            ),
        )
        att_id = int(cur_att.lastrowid)

        for idx, q in enumerate(q_rows):
            q_type = q["question_type"] or "mcq"
            make_correct = idx < num_correct_target
            if q_type == "short_answer":
                accepted = json.loads(q["accepted_answers_json"] or "[]")
                ans_text = str(accepted[0]) if (make_correct and accepted) else "Review response"
                conn.execute(
                    "INSERT INTO answers (attempt_id, question_id, chosen_option, chosen_text) VALUES (?, ?, 0, ?)",
                    (att_id, q["id"], ans_text),
                )
            else:
                opts = json.loads(q["options_json"])
                correct_opt = int(q["correct_option"])
                chosen_opt = correct_opt if make_correct else ((correct_opt + 1) % max(2, len(opts)))
                conn.execute(
                    "INSERT INTO answers (attempt_id, question_id, chosen_option, chosen_text) VALUES (?, ?, ?, '')",
                    (att_id, q["id"], chosen_opt),
                )

        score, recalculated_total = recalculate_attempt_score(conn, att_id)
        conn.execute(
            "UPDATE attempts SET score = ?, total_marks = ? WHERE id = ?",
            (score, recalculated_total, att_id),
        )

        for v_idx, (v_type, v_detail, v_weight) in enumerate(violations):
            v_time = (start_dt + timedelta(minutes=2 + v_idx * 3)).isoformat()
            conn.execute(
                "INSERT INTO violations (attempt_id, type, detail, weight, created_at) VALUES (?, ?, ?, ?, ?)",
                (att_id, v_type, v_detail, v_weight, v_time),
            )

    # Keep CS-301, SE-204, CS-350 unattempted for primary demo student (student@fairtest.edu)
    # Seed completed midterm history for student@fairtest.edu + rich review cases for student2 & student3
    seed_attempt(
        "student@fairtest.edu",
        "CS-201: Data Structures & Algorithms Midterm",
        0.75,
        "submitted",
        [],
        "cleared",
        "Clean midterm attempt with zero integrity alerts.",
        1800,
    )
    seed_attempt(
        "student2@fairtest.edu",
        "CS-201: Data Structures & Algorithms Midterm",
        1.0,
        "submitted",
        [],
        "cleared",
        "Full score verified with no focus interruptions.",
        1750,
    )
    seed_attempt(
        "student3@fairtest.edu",
        "CS-201: Data Structures & Algorithms Midterm",
        0.5,
        "submitted",
        [("tab_switch", "Switched browser tab for 6 seconds", 3)],
        "cleared",
        "Brief OS notification focus loss acknowledged.",
        1720,
    )
    seed_attempt(
        "student2@fairtest.edu",
        "CS-301: Operating Systems & Concurrency",
        0.8,
        "submitted",
        [],
        "cleared",
        "Steady completion with active camera verified locally.",
        240,
    )
    seed_attempt(
        "student3@fairtest.edu",
        "CS-301: Operating Systems & Concurrency",
        0.4,
        "auto_submitted",
        [
            ("tab_switch", "Window focus lost during question 2", 3),
            ("exit_fullscreen", "Exited forced fullscreen mode", 3),
            ("no_face", "Local face check detected 0 faces beyond grace period", 2),
        ],
        "pending",
        "",
        95,
    )
    seed_attempt(
        "student2@fairtest.edu",
        "SE-204: Database Systems & Transactions",
        1.0,
        "submitted",
        [],
        "cleared",
        "Verified clean attempt.",
        160,
    )
    seed_attempt(
        "student3@fairtest.edu",
        "SE-204: Database Systems & Transactions",
        0.75,
        "submitted",
        [("copy_paste", "Blocked clipboard copy shortcut (Ctrl+C)", 1)],
        "cleared",
        "Accidental keyboard shortcut; cleared after review.",
        140,
    )
    seed_attempt(
        "student2@fairtest.edu",
        "CS-350: Web Application Security & Privacy",
        0.75,
        "submitted",
        [],
        "cleared",
        "Clean submission with local privacy check intact.",
        60,
    )
    seed_attempt(
        "student3@fairtest.edu",
        "CS-350: Web Application Security & Privacy",
        0.5,
        "submitted",
        [
            ("tab_switch", "Visibility changed away from exam tab", 3),
            ("multiple_faces", "Local face check detected 2 faces in frame", 4),
        ],
        "pending",
        "",
        40,
    )

    # Seed unread welcome notification for student@fairtest.edu if none exist
    stu1_id = user_ids.get("student@fairtest.edu")
    if stu1_id and conn.execute("SELECT COUNT(*) FROM notifications WHERE user_id = ?", (stu1_id,)).fetchone()[0] == 0:
        create_notification(
            conn,
            stu1_id,
            "Midterm Results Published",
            "Your graded result for 'CS-201: Data Structures & Algorithms Midterm' is ready to review.",
            None,
        )

    # Seed initial demo classes when none exist yet so selective exam visibility works out of the box
    if conn.execute("SELECT COUNT(*) FROM classes").fetchone()[0] == 0:
        stu1_id = user_ids.get("student@fairtest.edu")
        stu2_id = user_ids.get("student2@fairtest.edu")
        stu3_id = user_ids.get("student3@fairtest.edu")

        if teacher1_id:
            cur_c1 = conn.execute(
                """
                INSERT INTO classes (name, subject, section, description, join_code, teacher_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "CS-301 · Operating Systems",
                    "Operating Systems",
                    "Section A · Fall 2026",
                    "Core systems cohort covering scheduling, synchronization, and virtual memory.",
                    "CS301A",
                    teacher1_id,
                    now_iso,
                ),
            )
            c1_id = int(cur_c1.lastrowid)
            for sid in (stu1_id, stu2_id):
                if sid:
                    conn.execute(
                        "INSERT OR IGNORE INTO class_enrollments (class_id, student_id, enrolled_at) VALUES (?, ?, ?)",
                        (c1_id, sid, now_iso),
                    )
            os_exam = conn.execute(
                "SELECT id FROM exams WHERE title = ?",
                ("CS-301: Operating Systems & Concurrency",),
            ).fetchone()
            if os_exam:
                conn.execute("UPDATE exams SET visibility_mode = 'classes' WHERE id = ?", (os_exam["id"],))
                conn.execute(
                    "INSERT OR IGNORE INTO exam_classes (exam_id, class_id) VALUES (?, ?)",
                    (os_exam["id"], c1_id),
                )

        if teacher2_id:
            cur_c2 = conn.execute(
                """
                INSERT INTO classes (name, subject, section, description, join_code, teacher_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "CS-350 · Web Security & Ethics",
                    "Web Security",
                    "Section B · Fall 2026",
                    "Security engineering and AI governance seminar cohort.",
                    "CS350B",
                    teacher2_id,
                    now_iso,
                ),
            )
            c2_id = int(cur_c2.lastrowid)
            for sid in (stu1_id, stu3_id):
                if sid:
                    conn.execute(
                        "INSERT OR IGNORE INTO class_enrollments (class_id, student_id, enrolled_at) VALUES (?, ?, ?)",
                        (c2_id, sid, now_iso),
                    )
            for restricted_title in (
                "CS-350: Web Application Security & Privacy",
                "AI-402: Machine Learning Ethics & Governance",
            ):
                ex_row = conn.execute("SELECT id FROM exams WHERE title = ?", (restricted_title,)).fetchone()
                if ex_row:
                    conn.execute("UPDATE exams SET visibility_mode = 'classes' WHERE id = ?", (ex_row["id"],))
                    conn.execute(
                        "INSERT OR IGNORE INTO exam_classes (exam_id, class_id) VALUES (?, ?)",
                        (ex_row["id"], c2_id),
                    )

    # Seed an initial audit log entry if the audit table is empty so hash-chain verification starts active
    if conn.execute("SELECT COUNT(*) FROM audit_logs").fetchone()[0] == 0 and admin_id:
        admin_row = conn.execute("SELECT * FROM users WHERE id = ?", (admin_id,)).fetchone()
        record_audit_log(
            conn,
            admin_row,
            "demo_environment_initialized",
            "system",
            None,
            f"Seeded {created_users} demo account(s) and sample departmental assessments",
        )

    conn.commit()


def normalize_text(value: str) -> str:
    return re.sub(r"\s+", " ", value.strip().lower())


def normalize_subject(raw: Any, fallback: str = "General") -> str:
    cleaned = re.sub(r"\s+", " ", str(raw or "").strip())[:80]
    if cleaned:
        return cleaned
    fb = re.sub(r"\s+", " ", str(fallback or "").strip())[:80]
    return fb or "General"


def parse_question_payload(
    body: dict[str, Any], default_subject: str = "General"
) -> tuple[dict[str, Any] | None, str | None]:
    q_type = str(body.get("question_type", "mcq")).strip().lower()
    if q_type not in ("mcq", "true_false", "short_answer"):
        return None, "Question type must be mcq, true_false, or short_answer"
    text = str(body.get("text", "")).strip()
    if len(text) < 3:
        return None, "Question text must be at least 3 characters"
    marks = max(1, min(20, int(body.get("marks", 1))))
    topic = str(body.get("topic", "")).strip()[:80]
    raw_subject = body.get("subject", "")
    subject = normalize_subject(raw_subject, fallback=default_subject)
    difficulty = str(body.get("difficulty", "medium")).strip().lower()
    if difficulty not in ("easy", "medium", "hard"):
        difficulty = "medium"

    if q_type == "mcq":
        options = body.get("options")
        correct_option = int(body.get("correct_option", 0))
        if (
            not isinstance(options, list)
            or len(options) != 4
            or any(not str(o).strip() for o in options)
            or correct_option not in (0, 1, 2, 3)
        ):
            return None, "Multiple-choice questions require 4 non-empty options and correct_option (0-3)"
        cleaned_opts = [str(o).strip() for o in options]
        accepted = []
    elif q_type == "true_false":
        correct_option = int(body.get("correct_option", 0))
        if correct_option not in (0, 1):
            return None, "True/False questions require correct_option 0 (True) or 1 (False)"
        cleaned_opts = ["True", "False"]
        accepted = []
    else:
        raw_acc = body.get("accepted_answers", [])
        if isinstance(raw_acc, str):
            accepted = [s.strip() for s in re.split(r"[\n,;]+", raw_acc) if s.strip()]
        elif isinstance(raw_acc, list):
            accepted = [str(s).strip() for s in raw_acc if str(s).strip()]
        else:
            accepted = []
        cleaned_opts = []
        correct_option = 0

    return {
        "question_type": q_type,
        "text": text,
        "options": cleaned_opts,
        "correct_option": correct_option,
        "accepted_answers": accepted,
        "marks": marks,
        "subject": subject,
        "topic": topic,
        "difficulty": difficulty,
    }, None


def serialize_question(q: sqlite3.Row) -> dict[str, Any]:
    keys = q.keys()
    return {
        "id": q["id"],
        "exam_id": q["exam_id"],
        "question_type": q["question_type"] or "mcq",
        "text": q["text"],
        "options": json.loads(q["options_json"]),
        "correct_option": q["correct_option"],
        "accepted_answers": json.loads(q["accepted_answers_json"] or "[]"),
        "marks": int(q["marks"] or 1),
        "subject": normalize_subject(q["subject"] if "subject" in keys else ""),
        "topic": q["topic"] or "",
        "difficulty": q["difficulty"] or "medium",
    }


def serialize_bank_item(row: sqlite3.Row) -> dict[str, Any]:
    keys = row.keys()
    return {
        "id": row["id"],
        "question_type": row["question_type"] or "mcq",
        "text": row["text"],
        "options": json.loads(row["options_json"]),
        "correct_option": row["correct_option"],
        "accepted_answers": json.loads(row["accepted_answers_json"] or "[]"),
        "marks": int(row["marks"] or 1),
        "subject": normalize_subject(row["subject"] if "subject" in keys else ""),
        "topic": row["topic"] or "",
        "difficulty": row["difficulty"] or "medium",
        "created_by": row["created_by"],
        "creator_name": row["creator_name"] if "creator_name" in keys and row["creator_name"] else "Department Library",
        "created_at": row["created_at"],
    }


def evaluate_question_answer(q: sqlite3.Row, ans_row: sqlite3.Row | None) -> tuple[int, bool, bool]:
    q_marks = int(q["marks"] or 1)
    q_type = q["question_type"] or "mcq"
    if ans_row is not None and ans_row["awarded_marks"] is not None:
        awarded = max(0, min(q_marks, int(ans_row["awarded_marks"])))
        return awarded, awarded > 0, True

    if ans_row is None:
        return 0, False, False

    if q_type in ("mcq", "true_false"):
        is_right = int(ans_row["chosen_option"]) == int(q["correct_option"])
        return (q_marks if is_right else 0), is_right, False

    # short_answer
    accepted = json.loads(q["accepted_answers_json"] or "[]")
    resp = normalize_text(ans_row["chosen_text"] or "")
    if not resp or not accepted:
        return 0, False, False
    is_right = any(normalize_text(str(a)) == resp for a in accepted)
    return (q_marks if is_right else 0), is_right, False


def recalculate_attempt_score(conn: sqlite3.Connection, attempt_id: int) -> tuple[int, int]:
    attempt = conn.execute("SELECT exam_id FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
    if not attempt:
        return 0, 0
    questions = conn.execute("SELECT * FROM questions WHERE exam_id = ?", (attempt["exam_id"],)).fetchall()
    answers = conn.execute("SELECT * FROM answers WHERE attempt_id = ?", (attempt_id,)).fetchall()
    ans_map = {a["question_id"]: a for a in answers}

    score = 0
    total_marks = 0
    for q in questions:
        q_marks = int(q["marks"] or 1)
        total_marks += q_marks
        awarded, _, _ = evaluate_question_answer(q, ans_map.get(q["id"]))
        score += awarded
    return score, total_marks


def compute_audit_hash(
    prev_hash: str,
    actor_id: int | None,
    actor_name: str,
    actor_role: str,
    action: str,
    target_type: str,
    target_id: int | None,
    detail: str,
    created_at: str,
) -> str:
    canonical = (
        f"{prev_hash}|{actor_id if actor_id is not None else ''}|"
        f"{actor_name}|{actor_role}|{action}|{target_type}|"
        f"{target_id if target_id is not None else ''}|{detail}|{created_at}"
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def record_audit_log(
    conn: sqlite3.Connection,
    actor: sqlite3.Row | None,
    action: str,
    target_type: str = "",
    target_id: int | None = None,
    detail: str = "",
) -> None:
    actor_id = actor["id"] if actor else None
    actor_name = actor["name"] if actor else "System"
    actor_role = actor["role"] if actor else "system"
    detail_clean = detail[:300]
    created_at = iso_now()

    with AUDIT_LOG_LOCK:
        last_row = conn.execute(
            "SELECT entry_hash FROM audit_logs ORDER BY id DESC LIMIT 1"
        ).fetchone()
        prev_hash = last_row["entry_hash"] if (last_row and last_row["entry_hash"]) else ("0" * 64)
        entry_hash = compute_audit_hash(
            prev_hash,
            actor_id,
            actor_name,
            actor_role,
            action,
            target_type,
            target_id,
            detail_clean,
            created_at,
        )
        conn.execute(
        """
        INSERT INTO audit_logs (
            actor_id, actor_name, actor_role, action, target_type, target_id,
            detail, prev_hash, entry_hash, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            actor_id,
            actor_name,
            actor_role,
            action,
            target_type,
            target_id,
            detail_clean,
            prev_hash,
            entry_hash,
            created_at,
        ),
    )


def verify_audit_log_chain(conn: sqlite3.Connection) -> tuple[bool, int]:
    rows = conn.execute("SELECT * FROM audit_logs ORDER BY id ASC").fetchall()
    expected_prev = "0" * 64
    verified = 0
    started_chain = False
    for r in rows:
        entry_hash = r["entry_hash"] or ""
        prev_hash = r["prev_hash"] or ""
        if not started_chain and not entry_hash:
            continue
        started_chain = True
        if not entry_hash or prev_hash != expected_prev:
            return False, verified
        recomputed = compute_audit_hash(
            prev_hash,
            r["actor_id"],
            r["actor_name"],
            r["actor_role"],
            r["action"],
            r["target_type"],
            r["target_id"],
            r["detail"],
            r["created_at"],
        )
        if not hmac.compare_digest(recomputed, entry_hash):
            return False, verified
        expected_prev = entry_hash
        verified += 1
    return True, verified


def init_rate_limit_db() -> None:
    with RATE_LIMIT_LOCK:
        rl_conn = sqlite3.connect(RATE_LIMIT_DB_PATH, timeout=5.0, check_same_thread=False)
        try:
            rl_conn.execute("PRAGMA journal_mode = WAL")
            rl_conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS rate_limits (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    bucket_key TEXT NOT NULL,
                    hit_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_rate_limits_bucket ON rate_limits(bucket_key, hit_at);
                """
            )
            rl_conn.commit()
        finally:
            rl_conn.close()


def check_rate_limit(key: str, max_requests: int, window_seconds: int) -> tuple[bool, int]:
    now_ts = time.time()
    cutoff = now_ts - window_seconds
    with RATE_LIMIT_LOCK:
        rl_conn = sqlite3.connect(RATE_LIMIT_DB_PATH, timeout=5.0, check_same_thread=False)
        try:
            rl_conn.execute("PRAGMA journal_mode = WAL")
            rl_conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS rate_limits (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    bucket_key TEXT NOT NULL,
                    hit_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_rate_limits_bucket ON rate_limits(bucket_key, hit_at);
                """
            )
            rl_conn.execute(
                "DELETE FROM rate_limits WHERE bucket_key = ? AND hit_at < ?",
                (key, cutoff),
            )
            rows = rl_conn.execute(
                "SELECT hit_at FROM rate_limits WHERE bucket_key = ? ORDER BY hit_at ASC",
                (key,),
            ).fetchall()
            if len(rows) >= max_requests:
                oldest = float(rows[0][0])
                retry_after = max(1, int(window_seconds - (now_ts - oldest)))
                rl_conn.commit()
                return False, retry_after
            rl_conn.execute(
                "INSERT INTO rate_limits (bucket_key, hit_at) VALUES (?, ?)",
                (key, now_ts),
            )
            rl_conn.commit()
            return True, 0
        except sqlite3.Error:
            # Fallback to in-memory bucket if DB table not yet initialized
            bucket = RATE_LIMIT_BUCKETS.setdefault(key, deque())
            while bucket and bucket[0] < cutoff:
                bucket.popleft()
            if len(bucket) >= max_requests:
                retry_after = max(1, int(window_seconds - (now_ts - bucket[0])))
                return False, retry_after
            bucket.append(now_ts)
            return True, 0
        finally:
            rl_conn.close()


def validate_image_bytes(data: bytes) -> str | None:
    if not data or len(data) > MAX_VIOLATION_FRAME_BYTES:
        return None
    if data.startswith(b"\xff\xd8\xff"):
        trimmed = data.rstrip(b"\x00 \r\n\t")
        if trimmed.endswith(b"\xff\xd9") or b"\xff\xd9" in data[-64:]:
            return "image/jpeg"
        return None
    if data.startswith(b"\x89PNG\r\n\x1a\n") and len(data) >= 33:
        if data[12:16] != b"IHDR":
            return None
        width, height = struct.unpack(">II", data[16:24])
        if 1 <= width <= 4096 and 1 <= height <= 4096 and b"IEND" in data[-32:]:
            return "image/png"
    return None


def sign_snapshot_url(snapshot_id: int, ttl_seconds: int = 300) -> str:
    exp = int(time.time()) + ttl_seconds
    msg = f"snap:{snapshot_id}:{exp}".encode("utf-8")
    sig = hmac.new(APP_SIGNING_SECRET.encode("utf-8"), msg, hashlib.sha256).hexdigest()
    return f"/api/snapshots/{snapshot_id}?exp={exp}&sig={sig}"


def verify_snapshot_signature(snapshot_id: int, exp_str: str | None, sig: str | None) -> bool:
    if not exp_str or not sig:
        return False
    try:
        exp = int(exp_str)
    except ValueError:
        return False
    if exp < int(time.time()):
        return False
    msg = f"snap:{snapshot_id}:{exp}".encode("utf-8")
    expected = hmac.new(APP_SIGNING_SECRET.encode("utf-8"), msg, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sig.strip().lower())


def sign_user_face_url(user_id: int, ttl_seconds: int = 300) -> str:
    exp = int(time.time()) + ttl_seconds
    msg = f"face:{user_id}:{exp}".encode("utf-8")
    sig = hmac.new(APP_SIGNING_SECRET.encode("utf-8"), msg, hashlib.sha256).hexdigest()
    return f"/api/users/{user_id}/face?exp={exp}&sig={sig}"


def verify_user_face_signature(user_id: int, exp_str: str | None, sig: str | None) -> bool:
    if not exp_str or not sig:
        return False
    try:
        exp = int(exp_str)
    except ValueError:
        return False
    if exp < int(time.time()):
        return False
    msg = f"face:{user_id}:{exp}".encode("utf-8")
    expected = hmac.new(APP_SIGNING_SECRET.encode("utf-8"), msg, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sig.strip().lower())


def parse_multipart_form(
    content_type: str, raw_body: bytes
) -> tuple[dict[str, str], dict[str, tuple[str, bytes]]]:
    header_bytes = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8")
    msg = BytesParser(policy=email_default_policy).parsebytes(header_bytes + raw_body)
    if not msg.is_multipart():
        raise ValueError("Multipart form-data required")
    fields: dict[str, str] = {}
    files: dict[str, tuple[str, bytes]] = {}
    for part in msg.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not name:
            continue
        filename = part.get_filename()
        payload = part.get_payload(decode=True) or b""
        if filename is not None:
            files[name] = (filename, payload)
        else:
            charset = part.get_content_charset() or "utf-8"
            fields[name] = payload.decode(charset, errors="replace")
    return fields, files


def verify_signed_telemetry(
    conn: sqlite3.Connection,
    attempt: sqlite3.Row,
    v_type: str,
    seq_raw: Any,
    client_ts_raw: Any,
    nonce_raw: Any,
    sig_header: str | None,
) -> tuple[bool, str | None]:
    telemetry_key = (attempt["telemetry_key"] or "").strip()
    if not telemetry_key:
        return False, "Telemetry key missing for attempt"
    if not sig_header:
        return False, "Missing event signature"
    try:
        seq = int(seq_raw)
        client_ts = int(client_ts_raw)
    except (TypeError, ValueError):
        return False, "Invalid sequence or timestamp"

    last_seq = int(attempt["last_event_seq"] or 0)
    if seq <= last_seq:
        return False, "Out-of-order or duplicate telemetry sequence"

    now_epoch = int(time.time())
    if abs(now_epoch - client_ts) > TELEMETRY_CLOCK_SKEW_SECONDS:
        return False, "Telemetry timestamp outside allowed clock-skew window"

    nonce = str(nonce_raw or "").strip()
    if len(nonce) < 8 or len(nonce) > 128:
        return False, "Invalid telemetry nonce"

    canonical = f"{attempt['id']}|{v_type}|{seq}|{client_ts}|{nonce}"
    expected_sig = hmac.new(
        telemetry_key.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(expected_sig, sig_header.strip().lower()):
        return False, "Invalid telemetry signature"

    existing_nonce = conn.execute(
        "SELECT 1 FROM event_nonces WHERE attempt_id = ? AND nonce = ?",
        (attempt["id"], nonce),
    ).fetchone()
    if existing_nonce:
        return False, "Replayed telemetry nonce detected"

    conn.execute(
        "INSERT INTO event_nonces (attempt_id, nonce, created_at) VALUES (?, ?, ?)",
        (attempt["id"], nonce, iso_now()),
    )
    conn.execute(
        "UPDATE attempts SET last_event_seq = ? WHERE id = ?",
        (seq, attempt["id"]),
    )
    return True, None


def purge_expired_flagged_moments(conn: sqlite3.Connection) -> tuple[int, int]:
    now_iso = iso_now()
    expired_snapshots = conn.execute(
        "SELECT id, image_path FROM snapshots WHERE retention_expires_at IS NOT NULL AND retention_expires_at <= ?",
        (now_iso,),
    ).fetchall()
    purged_snapshots = 0
    for row in expired_snapshots:
        rel_path = (row["image_path"] or "").lstrip("/")
        if rel_path:
            resolved = os.path.realpath(os.path.join(SNAPSHOT_DIR, rel_path))
            if resolved.startswith(SNAPSHOT_DIR + os.sep) and os.path.isfile(resolved):
                try:
                    os.remove(resolved)
                except OSError:
                    pass
        conn.execute("DELETE FROM snapshots WHERE id = ?", (row["id"],))
        purged_snapshots += 1

    cur_v = conn.execute(
        "DELETE FROM violations WHERE retention_expires_at IS NOT NULL AND retention_expires_at <= ?",
        (now_iso,),
    )
    purged_violations = int(cur_v.rowcount or 0)
    if purged_snapshots > 0 or purged_violations > 0:
        conn.commit()
    return purged_snapshots, purged_violations


def purge_expired_snapshots(conn: sqlite3.Connection) -> int:
    purged_snapshots, purged_violations = purge_expired_flagged_moments(conn)
    return purged_snapshots + purged_violations


def create_notification(
    conn: sqlite3.Connection,
    user_id: int,
    title: str,
    message: str,
    exam_id: int | None = None,
) -> None:
    conn.execute(
        """
        INSERT INTO notifications (user_id, title, message, exam_id, is_read, created_at)
        VALUES (?, ?, ?, ?, 0, ?)
        """,
        (user_id, title, message, exam_id, iso_now()),
    )


def classify_risk_level(risk_score: int, low_max: int = 5, medium_max: int = 12) -> str:
    if risk_score <= low_max:
        return "low"
    if risk_score <= medium_max:
        return "medium"
    return "high"


def csv_safe(val: Any) -> str:
    s = "" if val is None else str(val)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


def build_csv_bytes(headers: list[str], rows: list[list[Any]]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([csv_safe(h) for h in headers])
    for row in rows:
        writer.writerow([csv_safe(c) for c in row])
    return buf.getvalue().encode("utf-8")


def purge_expired_sessions(conn: sqlite3.Connection) -> None:
    now = utc_now()
    idle_cutoff = (now - timedelta(minutes=SESSION_IDLE_MINUTES)).isoformat()
    conn.execute(
        "DELETE FROM sessions WHERE expires_at <= ? OR (last_seen_at IS NOT NULL AND last_seen_at < ?)",
        (now.isoformat(), idle_cutoff),
    )


def finalize_attempt(
    conn: sqlite3.Connection,
    attempt_id: int,
    status: str,
    flagged_suspicious: bool = False,
) -> sqlite3.Row:
    attempt = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
    if not attempt:
        raise ValueError("Attempt not found")
    if attempt["status"] != "in_progress":
        return attempt

    score, total_marks = recalculate_attempt_score(conn, attempt_id)

    exam_row = conn.execute(
        "SELECT risk_low_max, risk_medium_max FROM exams WHERE id = ?",
        (attempt["exam_id"],),
    ).fetchone()
    low_max = int(exam_row["risk_low_max"]) if exam_row else 5
    med_max = int(exam_row["risk_medium_max"]) if exam_row else 12

    viol_row = conn.execute(
        "SELECT COUNT(*) AS cnt, COALESCE(SUM(weight), 0) AS risk FROM violations WHERE attempt_id = ?",
        (attempt_id,),
    ).fetchone()
    v_count = int(viol_row["cnt"])
    risk_score = int(viol_row["risk"])
    risk_level = classify_risk_level(risk_score, low_max, med_max)
    flagged = 1 if (flagged_suspicious or status == "auto_submitted" or risk_level == "high") else 0

    now_iso = iso_now()
    conn.execute(
        """
        UPDATE attempts
        SET status = ?, submit_time = ?, score = ?, total_marks = ?,
            violation_count = ?, risk_score = ?, risk_level = ?, flagged_suspicious = ?
        WHERE id = ?
        """,
        (
            status,
            now_iso,
            score,
            total_marks,
            v_count,
            risk_score,
            risk_level,
            flagged,
            attempt_id,
        ),
    )
    conn.commit()
    return conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()


def compute_remaining_seconds(attempt: sqlite3.Row, duration_minutes: int) -> int:
    start_dt = parse_iso(attempt["start_time"])
    elapsed = (utc_now() - start_dt).total_seconds()
    remaining = int(duration_minutes * 60 - elapsed)
    return max(0, remaining)


def serialize_user(row: sqlite3.Row, include_face_descriptor: bool = True) -> dict[str, Any]:
    keys = row.keys()
    face_rel = (row["face_image_path"] or "").strip() if "face_image_path" in keys else ""
    face_registered = bool(face_rel)
    stored_descriptor = (
        load_stored_face_descriptor(row["face_descriptor_json"])
        if "face_descriptor_json" in keys
        else None
    )
    payload: dict[str, Any] = {
        "id": row["id"],
        "name": row["name"],
        "email": row["email"],
        "role": row["role"],
        "department": row["department"] if "department" in keys else "",
        "student_id": row["student_id"] if "student_id" in keys else "",
        "bio": row["bio"] if "bio" in keys else "",
        "preferences": parse_user_preferences(row["preferences_json"] if "preferences_json" in keys else "{}"),
        "face_registered": face_registered,
        "face_descriptor_ready": bool(stored_descriptor),
        "face_registered_at": row["face_registered_at"] if "face_registered_at" in keys else None,
        "face_image_url": sign_user_face_url(int(row["id"])) if face_registered else None,
        "created_at": row["created_at"],
    }
    if include_face_descriptor:
        payload["face_descriptor"] = stored_descriptor
    return payload


def normalize_join_code(raw: Any) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(raw or "").strip().upper())[:12]


def generate_class_join_code(conn: sqlite3.Connection) -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    for _ in range(25):
        code = "".join(secrets.choice(alphabet) for _ in range(6))
        if not conn.execute("SELECT 1 FROM classes WHERE join_code = ?", (code,)).fetchone():
            return code
    return secrets.token_hex(3).upper()


def get_exams_assigned_classes_map(
    conn: sqlite3.Connection, exam_ids: list[int], include_join_codes: bool = False
) -> dict[int, list[dict[str, Any]]]:
    result: dict[int, list[dict[str, Any]]] = {eid: [] for eid in exam_ids}
    if not exam_ids:
        return result
    placeholders = ",".join("?" for _ in exam_ids)
    rows = conn.execute(
        f"""
        SELECT ec.exam_id, c.id, c.name, c.subject, c.section, c.join_code, c.teacher_id
        FROM exam_classes ec
        JOIN classes c ON c.id = ec.class_id
        WHERE ec.exam_id IN ({placeholders})
        ORDER BY c.name COLLATE NOCASE ASC
        """,
        tuple(exam_ids),
    ).fetchall()
    for r in rows:
        item: dict[str, Any] = {
            "id": int(r["id"]),
            "name": r["name"],
            "subject": normalize_subject(r["subject"]),
            "section": r["section"] or "",
            "teacher_id": r["teacher_id"],
        }
        if include_join_codes:
            item["join_code"] = r["join_code"]
        result[int(r["exam_id"])].append(item)
    return result


def student_can_access_exam(conn: sqlite3.Connection, student_id: int, exam_row: sqlite3.Row) -> bool:
    keys = exam_row.keys()
    mode = (exam_row["visibility_mode"] if "visibility_mode" in keys else "all") or "all"
    if mode != "classes":
        return True
    has_attempt = conn.execute(
        "SELECT 1 FROM attempts WHERE user_id = ? AND exam_id = ? LIMIT 1",
        (student_id, exam_row["id"]),
    ).fetchone()
    if has_attempt:
        return True
    enrolled = conn.execute(
        """
        SELECT 1
        FROM exam_classes ec
        JOIN class_enrollments ce ON ce.class_id = ec.class_id
        WHERE ec.exam_id = ? AND ce.student_id = ?
        LIMIT 1
        """,
        (exam_row["id"], student_id),
    ).fetchone()
    return bool(enrolled)


def validate_exam_class_assignment(
    conn: sqlite3.Connection,
    user: sqlite3.Row,
    visibility_mode_raw: Any,
    class_ids_raw: Any,
) -> tuple[str, list[int], str | None]:
    mode = str(visibility_mode_raw or "all").strip().lower()
    if mode not in ("all", "classes"):
        return "all", [], "Invalid visibility_mode; expected 'all' or 'classes'"
    clean_ids: list[int] = []
    if isinstance(class_ids_raw, list):
        seen: set[int] = set()
        for raw_cid in class_ids_raw:
            try:
                cid = int(raw_cid)
            except (TypeError, ValueError):
                return mode, [], "Invalid class ID in class_ids"
            if cid <= 0:
                return mode, [], "Invalid class ID in class_ids"
            if cid not in seen:
                seen.add(cid)
                clean_ids.append(cid)
    if mode == "classes" and not clean_ids:
        return mode, [], "Select at least one class when restricting exam visibility to specific classes"
    if mode == "all":
        return "all", [], None
    placeholders = ",".join("?" for _ in clean_ids)
    rows = conn.execute(
        f"SELECT id, teacher_id FROM classes WHERE id IN ({placeholders})",
        tuple(clean_ids),
    ).fetchall()
    row_map = {int(r["id"]): r for r in rows}
    if len(row_map) != len(clean_ids):
        return mode, [], "One or more selected classes could not be found"
    if user["role"] == "teacher":
        for cid in clean_ids:
            if row_map[cid]["teacher_id"] != user["id"]:
                return mode, [], "You can only assign exams to classes you own"
    return "classes", clean_ids, None


def serialize_class(
    conn: sqlite3.Connection,
    row: sqlite3.Row,
    include_roster: bool = False,
    enrolled_at: str | None = None,
) -> dict[str, Any]:
    cid = int(row["id"])
    stu_count_row = conn.execute(
        "SELECT COUNT(*) AS cnt FROM class_enrollments WHERE class_id = ?", (cid,)
    ).fetchone()
    ex_count_row = conn.execute(
        """
        SELECT COUNT(*) AS cnt
        FROM exam_classes ec
        JOIN exams e ON e.id = ec.exam_id
        WHERE ec.class_id = ? AND COALESCE(e.visibility_mode, 'all') = 'classes'
        """,
        (cid,),
    ).fetchone()
    teacher_row = (
        conn.execute("SELECT name, email FROM users WHERE id = ?", (row["teacher_id"],)).fetchone()
        if row["teacher_id"]
        else None
    )
    payload: dict[str, Any] = {
        "id": cid,
        "name": row["name"],
        "subject": normalize_subject(row["subject"]),
        "section": row["section"] or "",
        "description": row["description"] or "",
        "join_code": row["join_code"],
        "teacher_id": row["teacher_id"],
        "teacher_name": teacher_row["name"] if teacher_row else "Instructor",
        "student_count": int(stu_count_row["cnt"] if stu_count_row else 0),
        "exam_count": int(ex_count_row["cnt"] if ex_count_row else 0),
        "created_at": row["created_at"],
    }
    if enrolled_at is not None:
        payload["enrolled_at"] = enrolled_at
    if include_roster:
        roster_rows = conn.execute(
            """
            SELECT u.id, u.name, u.email, u.student_id, u.department, ce.enrolled_at
            FROM class_enrollments ce
            JOIN users u ON u.id = ce.student_id
            WHERE ce.class_id = ?
            ORDER BY u.name COLLATE NOCASE ASC
            """,
            (cid,),
        ).fetchall()
        payload["students"] = [
            {
                "id": int(sr["id"]),
                "name": sr["name"],
                "email": sr["email"],
                "student_id": sr["student_id"] or "",
                "department": sr["department"] or "",
                "enrolled_at": sr["enrolled_at"],
            }
            for sr in roster_rows
        ]
    return payload


def serialize_exam(
    row: sqlite3.Row,
    question_count: int = 0,
    creator_name: str | None = None,
    total_marks: int | None = None,
    include_secret: bool = False,
    assigned_classes: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    now = utc_now()
    start_dt = parse_iso(row["start_time"])
    end_dt = parse_iso(row["end_time"])
    if now < start_dt:
        schedule_state = "upcoming"
    elif now > end_dt:
        schedule_state = "closed"
    else:
        schedule_state = "open"

    keys = row.keys()
    access_code = (row["access_code"] or "").strip() if "access_code" in keys else ""
    pool_count = int(row["pool_count"] or 0) if "pool_count" in keys else 0
    effective_count = pool_count if (0 < pool_count < question_count) else question_count
    proctoring_config = parse_proctoring_config(
        row["proctoring_config_json"] if "proctoring_config_json" in keys else "{}"
    )
    weight_face_mismatch = (
        int(row["weight_face_mismatch"])
        if "weight_face_mismatch" in keys and row["weight_face_mismatch"] is not None
        else 4
    )
    visibility_mode = (
        row["visibility_mode"]
        if "visibility_mode" in keys and row["visibility_mode"] in ("all", "classes")
        else "all"
    )

    payload: dict[str, Any] = {
        "id": row["id"],
        "title": row["title"],
        "subject": normalize_subject(row["subject"] if "subject" in keys else ""),
        "description": row["description"],
        "duration_minutes": row["duration_minutes"],
        "start_time": row["start_time"],
        "end_time": row["end_time"],
        "schedule_state": schedule_state,
        "max_violations": row["max_violations"],
        "require_webcam": bool(row["require_webcam"]),
        "proctoring_config": proctoring_config,
        "visibility_mode": visibility_mode,
        "assigned_classes": assigned_classes if assigned_classes is not None else [],
        "results_published": bool(row["results_published"]) if "results_published" in keys else True,
        "passing_percentage": int(row["passing_percentage"]) if "passing_percentage" in keys else 50,
        "has_access_code": bool(access_code),
        "pool_count": pool_count,
        "effective_question_count": effective_count,
        "weights": {
            "tab_switch": row["weight_tab_switch"],
            "exit_fullscreen": row["weight_exit_fullscreen"],
            "no_face": row["weight_no_face"],
            "multiple_faces": row["weight_multiple_faces"],
            "copy_paste": row["weight_copy_paste"],
            "face_mismatch": weight_face_mismatch,
        },
        "risk_thresholds": {
            "low_max": int(row["risk_low_max"]),
            "medium_max": int(row["risk_medium_max"]),
        },
        "question_count": question_count,
        "total_marks": total_marks if total_marks is not None else question_count,
        "created_by": row["created_by"],
        "creator_name": creator_name or "Department Template",
        "created_at": row["created_at"],
    }
    if include_secret:
        payload["access_code"] = access_code
    return payload


class ExamAPIHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        # Suppress noisy default HTTP logs except errors
        pass

    def apply_security_headers(self, csp: str | None = None) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("Permissions-Policy", "camera=(self), microphone=()")
        self.send_header("Content-Security-Policy", csp or "default-src 'none'; base-uri 'none'")
        proto = (self.headers.get("X-Forwarded-Proto") or "").lower()
        if proto == "https":
            self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")

    def client_ip(self) -> str:
        forwarded = (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
        if forwarded:
            return forwarded
        return self.client_address[0] if self.client_address else "unknown"

    def send_json(self, status: int, payload: Any, set_cookie: str | None = None) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.apply_security_headers()
        if set_cookie:
            self.send_header("Set-Cookie", set_cookie)
        self.end_headers()
        self.wfile.write(body)

    def send_csv(self, filename: str, data: bytes) -> None:
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/csv; charset=utf-8")
        self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.apply_security_headers()
        self.end_headers()
        self.wfile.write(data)

    def make_session_cookie(self, token: str, clear: bool = False) -> str:
        proto = (self.headers.get("X-Forwarded-Proto") or "").lower()
        origin = (self.headers.get("Origin") or "").lower()
        is_https = proto == "https" or origin.startswith("https://")
        max_age = "0" if clear else str(SESSION_TTL_HOURS * 3600)
        val = "" if clear else token
        attrs = [
            f"{SESSION_COOKIE_NAME}={val}",
            "Path=/",
            f"Max-Age={max_age}",
            "HttpOnly",
        ]
        if is_https:
            attrs.extend(["SameSite=None", "Secure", "Partitioned"])
        else:
            attrs.append("SameSite=Lax")
        return "; ".join(attrs)

    def check_mutation_csrf(self) -> bool:
        if self.headers.get("X-Requested-With") == "XMLHttpRequest":
            return True
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer "):
            return True
        origin = self.headers.get("Origin")
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host")
        if origin and host:
            parsed_origin = urlparse(origin)
            return parsed_origin.netloc == host
        return False

    def read_json_body(self) -> dict[str, Any] | None:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        if length > 4 * 1024 * 1024:
            self.send_json(413, {"error": "Request body too large"})
            return None
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
            if not isinstance(parsed, dict):
                self.send_json(400, {"error": "JSON object expected"})
                return None
            return parsed
        except Exception:
            self.send_json(400, {"error": "Invalid JSON body"})
            return None

    def get_cookie_token(self) -> str | None:
        raw_cookie = self.headers.get("Cookie", "")
        if not raw_cookie:
            return None
        cookie: SimpleCookie = SimpleCookie()
        try:
            cookie.load(raw_cookie)
        except Exception:
            return None
        morsel = cookie.get(SESSION_COOKIE_NAME)
        if morsel and morsel.value:
            return morsel.value.strip()
        return None

    def get_bearer_token(self) -> str | None:
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer "):
            tok = auth[7:].strip()
            if tok:
                return tok
        return self.get_cookie_token()

    def authenticate(self, conn: sqlite3.Connection, token_override: str | None = None) -> sqlite3.Row | None:
        token = token_override or self.get_bearer_token()
        if not token:
            return None
        purge_expired_sessions(conn)
        now_iso = iso_now()
        row = conn.execute(
            """
            SELECT u.*, s.last_seen_at AS session_last_seen FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token = ? AND s.expires_at > ?
            """,
            (token, now_iso),
        ).fetchone()
        if row:
            last_seen = row["session_last_seen"]
            if not last_seen or (utc_now() - parse_iso(last_seen)).total_seconds() >= 10:
                conn.execute(
                    "UPDATE sessions SET last_seen_at = ? WHERE token = ?",
                    (now_iso, token),
                )
                conn.commit()
        return row

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)

        if path == "/api/health":
            self.send_json(200, {"status": "ok", "engine": "python-sqlite"})
            return

        if path.startswith("/snapshots/"):
            self.handle_serve_snapshot(path, query)
            return

        m_snap = re.fullmatch(r"/api/snapshots/(\d+)", path)
        if m_snap:
            self.handle_serve_signed_snapshot(int(m_snap.group(1)), query)
            return

        m_face = re.fullmatch(r"/api/users/(\d+)/face", path)
        if m_face:
            self.handle_serve_user_face(int(m_face.group(1)), query)
            return

        with DB_LOCK:
            conn = get_conn()
            try:
                if path == "/api/auth/bootstrap-status":
                    admin_cnt = conn.execute("SELECT COUNT(*) FROM users WHERE role = 'admin'").fetchone()[0]
                    env_passcode = bool(os.environ.get("ADMIN_BOOTSTRAP_PASSCODE", "").strip())
                    self.send_json(
                        200,
                        {
                            "has_admin": admin_cnt > 0,
                            "env_passcode_configured": env_passcode,
                        },
                    )
                    return

                if path == "/api/auth/session":
                    user = self.authenticate(conn)
                    self.send_json(200, {"user": serialize_user(user) if user else None})
                    return

                if path == "/api/auth/me":
                    user = self.authenticate(conn)
                    if not user:
                        self.send_json(401, {"error": "Unauthorized"})
                        return
                    self.send_json(200, {"user": serialize_user(user)})
                    return

                if path == "/api/admin/users":
                    user = self.authenticate(conn)
                    if not user or user["role"] != "admin":
                        self.send_json(403, {"error": "Admin access required"})
                        return
                    purge_expired_sessions(conn)
                    conn.commit()
                    users = conn.execute(
                        """
                        SELECT u.*, (
                            SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?
                        ) AS active_sessions
                        FROM users u
                        ORDER BY u.id DESC
                        """,
                        (iso_now(),),
                    ).fetchall()
                    self.send_json(
                        200,
                        {
                            "users": [
                                {
                                    **serialize_user(u, include_face_descriptor=False),
                                    "active_sessions": int(u["active_sessions"]),
                                }
                                for u in users
                            ]
                        },
                    )
                    return

                if path == "/api/admin/audit-logs":
                    user = self.authenticate(conn)
                    if not user or user["role"] != "admin":
                        self.send_json(403, {"error": "Admin access required"})
                        return
                    chain_valid, verified_count = verify_audit_log_chain(conn)
                    rows = conn.execute(
                        "SELECT * FROM audit_logs ORDER BY id DESC LIMIT 120"
                    ).fetchall()
                    self.send_json(
                        200,
                        {
                            "logs": [dict(r) for r in rows],
                            "chain_valid": chain_valid,
                            "verified_count": verified_count,
                        },
                    )
                    return

                if path == "/api/notifications":
                    user = self.authenticate(conn)
                    if not user:
                        self.send_json(401, {"error": "Unauthorized"})
                        return
                    rows = conn.execute(
                        "SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 30",
                        (user["id"],),
                    ).fetchall()
                    self.send_json(
                        200,
                        {
                            "notifications": [
                                {
                                    "id": r["id"],
                                    "title": r["title"],
                                    "message": r["message"],
                                    "exam_id": r["exam_id"],
                                    "is_read": bool(r["is_read"]),
                                    "created_at": r["created_at"],
                                }
                                for r in rows
                            ]
                        },
                    )
                    return

                if path == "/api/question-bank":
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    subject_filter = (query.get("subject") or [""])[0].strip()
                    subj_rows = conn.execute(
                        """
                        SELECT TRIM(COALESCE(NULLIF(subject, ''), 'General')) AS subj, COUNT(*) AS cnt
                        FROM question_bank
                        GROUP BY LOWER(TRIM(COALESCE(NULLIF(subject, ''), 'General')))
                        ORDER BY subj COLLATE NOCASE ASC
                        """
                    ).fetchall()
                    if subject_filter and subject_filter.lower() != "all":
                        rows = conn.execute(
                            """
                            SELECT qb.*, u.name AS creator_name
                            FROM question_bank qb
                            LEFT JOIN users u ON u.id = qb.created_by
                            WHERE LOWER(TRIM(COALESCE(NULLIF(qb.subject, ''), 'General'))) = LOWER(?)
                            ORDER BY qb.id DESC
                            """,
                            (subject_filter,),
                        ).fetchall()
                    else:
                        rows = conn.execute(
                            """
                            SELECT qb.*, u.name AS creator_name
                            FROM question_bank qb
                            LEFT JOIN users u ON u.id = qb.created_by
                            ORDER BY qb.subject COLLATE NOCASE ASC, qb.id DESC
                            """
                        ).fetchall()
                    self.send_json(
                        200,
                        {
                            "items": [serialize_bank_item(r) for r in rows],
                            "subjects": [
                                {"subject": r["subj"], "count": int(r["cnt"])} for r in subj_rows
                            ],
                        },
                    )
                    return

                if path == "/api/classes":
                    user = self.authenticate(conn)
                    if not user:
                        self.send_json(401, {"error": "Unauthorized"})
                        return
                    if user["role"] == "student":
                        rows = conn.execute(
                            """
                            SELECT c.*, ce.enrolled_at
                            FROM class_enrollments ce
                            JOIN classes c ON c.id = ce.class_id
                            WHERE ce.student_id = ?
                            ORDER BY c.name COLLATE NOCASE ASC
                            """,
                            (user["id"],),
                        ).fetchall()
                        self.send_json(
                            200,
                            {
                                "classes": [
                                    serialize_class(
                                        conn,
                                        r,
                                        include_roster=False,
                                        enrolled_at=r["enrolled_at"],
                                    )
                                    for r in rows
                                ]
                            },
                        )
                        return
                    if user["role"] == "admin":
                        rows = conn.execute(
                            "SELECT * FROM classes ORDER BY id DESC"
                        ).fetchall()
                    else:
                        rows = conn.execute(
                            "SELECT * FROM classes WHERE teacher_id = ? ORDER BY id DESC",
                            (user["id"],),
                        ).fetchall()
                    self.send_json(
                        200,
                        {"classes": [serialize_class(conn, r, include_roster=True) for r in rows]},
                    )
                    return

                if path == "/api/classes/students":
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    stu_rows = conn.execute(
                        """
                        SELECT id, name, email, student_id, department
                        FROM users
                        WHERE role = 'student'
                        ORDER BY name COLLATE NOCASE ASC
                        """
                    ).fetchall()
                    self.send_json(
                        200,
                        {
                            "students": [
                                {
                                    "id": int(s["id"]),
                                    "name": s["name"],
                                    "email": s["email"],
                                    "student_id": s["student_id"] or "",
                                    "department": s["department"] or "",
                                }
                                for s in stu_rows
                            ]
                        },
                    )
                    return

                if path == "/api/exams":
                    user = self.authenticate(conn)
                    if not user:
                        self.send_json(401, {"error": "Unauthorized"})
                        return
                    rows = conn.execute(
                        """
                        SELECT e.*, u.name AS creator_name,
                            (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) AS q_count,
                            (SELECT COALESCE(SUM(q.marks), 0) FROM questions q WHERE q.exam_id = e.id) AS total_marks
                        FROM exams e
                        LEFT JOIN users u ON u.id = e.created_by
                        ORDER BY e.id DESC
                        """
                    ).fetchall()
                    is_staff = user["role"] in ("teacher", "admin")
                    if user["role"] == "student":
                        visible_rows = [r for r in rows if student_can_access_exam(conn, user["id"], r)]
                    else:
                        visible_rows = list(rows)
                    assigned_map = get_exams_assigned_classes_map(
                        conn,
                        [int(r["id"]) for r in visible_rows],
                        include_join_codes=is_staff,
                    )
                    exams = []
                    for r in visible_rows:
                        item = serialize_exam(
                            r,
                            int(r["q_count"]),
                            r["creator_name"],
                            int(r["total_marks"] or 0),
                            include_secret=is_staff,
                            assigned_classes=assigned_map.get(int(r["id"]), []),
                        )
                        if user["role"] == "student":
                            att = conn.execute(
                                "SELECT id, status, score, total_marks, violation_count, risk_score, risk_level, review_decision FROM attempts WHERE user_id = ? AND exam_id = ?",
                                (user["id"], r["id"]),
                            ).fetchone()
                            if att:
                                att_dict = dict(att)
                                published = bool(r["results_published"])
                                att_dict["results_published"] = published
                                if not published and att_dict["status"] != "in_progress":
                                    att_dict["score"] = None
                                item["my_attempt"] = att_dict
                            else:
                                item["my_attempt"] = None
                        else:
                            att_stats = conn.execute(
                                "SELECT COUNT(*) AS cnt, SUM(CASE WHEN flagged_suspicious = 1 THEN 1 ELSE 0 END) AS flagged FROM attempts WHERE exam_id = ?",
                                (r["id"],),
                            ).fetchone()
                            item["attempt_count"] = int(att_stats["cnt"] or 0)
                            item["flagged_count"] = int(att_stats["flagged"] or 0)
                        exams.append(item)
                    self.send_json(200, {"exams": exams})
                    return

                m = re.fullmatch(r"/api/exams/(\d+)", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    exam_id = int(m.group(1))
                    row = conn.execute(
                        "SELECT e.*, u.name AS creator_name FROM exams e LEFT JOIN users u ON u.id = e.created_by WHERE e.id = ?",
                        (exam_id,),
                    ).fetchone()
                    if not row:
                        self.send_json(404, {"error": "Exam not found"})
                        return
                    q_rows = conn.execute(
                        "SELECT * FROM questions WHERE exam_id = ? ORDER BY id ASC",
                        (exam_id,),
                    ).fetchall()
                    questions = [serialize_question(q) for q in q_rows]
                    total_marks = sum(q["marks"] for q in questions)
                    assigned_map = get_exams_assigned_classes_map(conn, [exam_id], include_join_codes=True)
                    self.send_json(
                        200,
                        {
                            "exam": serialize_exam(
                                row,
                                len(questions),
                                row["creator_name"],
                                total_marks,
                                include_secret=True,
                                assigned_classes=assigned_map.get(exam_id, []),
                            ),
                            "questions": questions,
                        },
                    )
                    return

                m = re.fullmatch(r"/api/exams/(\d+)/analytics", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    exam_id = int(m.group(1))
                    exam = conn.execute("SELECT * FROM exams WHERE id = ?", (exam_id,)).fetchone()
                    if not exam:
                        self.send_json(404, {"error": "Exam not found"})
                        return
                    q_rows = conn.execute(
                        "SELECT * FROM questions WHERE exam_id = ? ORDER BY id ASC",
                        (exam_id,),
                    ).fetchall()
                    att_rows = conn.execute(
                        "SELECT * FROM attempts WHERE exam_id = ?",
                        (exam_id,),
                    ).fetchall()
                    completed = []
                    durations_min = []
                    flagged_cnt = 0
                    for a in att_rows:
                        if a["status"] == "in_progress" and compute_remaining_seconds(a, exam["duration_minutes"]) == 0:
                            a = finalize_attempt(conn, a["id"], "time_expired")
                        if a["flagged_suspicious"]:
                            flagged_cnt += 1
                        if a["status"] != "in_progress":
                            completed.append(a)
                            if a["submit_time"]:
                                dur = max(0.0, (parse_iso(a["submit_time"]) - parse_iso(a["start_time"])).total_seconds() / 60.0)
                                durations_min.append(dur)

                    pcts = [
                        round((a["score"] / a["total_marks"]) * 100, 1) if a["total_marks"] else 0.0
                        for a in completed
                    ]
                    pass_mark = int(exam["passing_percentage"] or 50)
                    passed = sum(1 for p in pcts if p >= pass_mark)
                    buckets = [
                        {"label": "0–39%", "count": sum(1 for p in pcts if p < 40)},
                        {"label": "40–59%", "count": sum(1 for p in pcts if 40 <= p < 60)},
                        {"label": "60–79%", "count": sum(1 for p in pcts if 60 <= p < 80)},
                        {"label": "80–100%", "count": sum(1 for p in pcts if p >= 80)},
                    ]

                    completed_ids = [a["id"] for a in completed]
                    q_analytics = []
                    for q in q_rows:
                        responses = 0
                        correct_cnt = 0
                        unanswered_cnt = 0
                        for aid in completed_ids:
                            ans = conn.execute(
                                "SELECT * FROM answers WHERE attempt_id = ? AND question_id = ?",
                                (aid, q["id"]),
                            ).fetchone()
                            if ans is None or ((q["question_type"] == "short_answer") and not (ans["chosen_text"] or "").strip()):
                                unanswered_cnt += 1
                            else:
                                responses += 1
                            _, is_right, _ = evaluate_question_answer(q, ans)
                            if is_right:
                                correct_cnt += 1
                        denom = len(completed_ids)
                        acc = round((correct_cnt / denom) * 100, 1) if denom else 0.0
                        q_analytics.append(
                            {
                                "question_id": q["id"],
                                "question_type": q["question_type"] or "mcq",
                                "subject": normalize_subject(q["subject"] if "subject" in q.keys() else ""),
                                "topic": q["topic"] or "",
                                "difficulty": q["difficulty"] or "medium",
                                "marks": int(q["marks"] or 1),
                                "text": q["text"],
                                "responses": responses,
                                "correct_count": correct_cnt,
                                "unanswered_count": unanswered_cnt,
                                "accuracy_pct": acc,
                            }
                        )
                    q_analytics.sort(key=lambda item: (item["accuracy_pct"], -item["unanswered_count"]))

                    self.send_json(
                        200,
                        {
                            "exam": serialize_exam(
                                exam,
                                len(q_rows),
                                None,
                                sum(int(q["marks"] or 1) for q in q_rows),
                            ),
                            "summary": {
                                "total_attempts": len(att_rows),
                                "completed_attempts": len(completed),
                                "average_pct": round(sum(pcts) / len(pcts), 1) if pcts else 0.0,
                                "highest_pct": max(pcts) if pcts else 0.0,
                                "lowest_pct": min(pcts) if pcts else 0.0,
                                "pass_rate_pct": round((passed / len(pcts)) * 100, 1) if pcts else 0.0,
                                "flagged_count": flagged_cnt,
                                "avg_duration_minutes": round(sum(durations_min) / len(durations_min), 1) if durations_min else 0.0,
                            },
                            "score_buckets": buckets,
                            "questions": q_analytics,
                        },
                    )
                    return

                m = re.fullmatch(r"/api/exams/(\d+)/attempts", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    exam_id = int(m.group(1))
                    exam = conn.execute("SELECT * FROM exams WHERE id = ?", (exam_id,)).fetchone()
                    if not exam:
                        self.send_json(404, {"error": "Exam not found"})
                        return
                    att_rows = conn.execute(
                        """
                        SELECT a.*, u.name AS student_name, u.email AS student_email
                        FROM attempts a
                        JOIN users u ON u.id = a.user_id
                        WHERE a.exam_id = ?
                        ORDER BY a.start_time DESC
                        """,
                        (exam_id,),
                    ).fetchall()
                    results = []
                    for a in att_rows:
                        if a["status"] == "in_progress" and compute_remaining_seconds(a, exam["duration_minutes"]) == 0:
                            a = finalize_attempt(conn, a["id"], "time_expired")
                            a = conn.execute(
                                "SELECT a.*, u.name AS student_name, u.email AS student_email FROM attempts a JOIN users u ON u.id = a.user_id WHERE a.id = ?",
                                (a["id"],),
                            ).fetchone()
                        results.append(
                            {
                                "id": a["id"],
                                "user_id": a["user_id"],
                                "student_name": a["student_name"],
                                "student_email": a["student_email"],
                                "exam_id": a["exam_id"],
                                "start_time": a["start_time"],
                                "submit_time": a["submit_time"],
                                "status": a["status"],
                                "score": a["score"],
                                "total_marks": a["total_marks"],
                                "violation_count": a["violation_count"],
                                "risk_score": a["risk_score"],
                                "risk_level": a["risk_level"],
                                "flagged_suspicious": bool(a["flagged_suspicious"]),
                                "review_decision": a["review_decision"] or "pending",
                                "reviewer_note": a["reviewer_note"] or "",
                            }
                        )
                    self.send_json(200, {"exam": serialize_exam(exam), "attempts": results})
                    return

                m = re.fullmatch(r"/api/exams/(\d+)/export-csv", path)
                if m:
                    token_param = query.get("token", [None])[0]
                    user = self.authenticate(conn, token_override=token_param)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    exam_id = int(m.group(1))
                    exam = conn.execute("SELECT * FROM exams WHERE id = ?", (exam_id,)).fetchone()
                    if not exam:
                        self.send_json(404, {"error": "Exam not found"})
                        return
                    rows = conn.execute(
                        """
                        SELECT u.name, u.email, a.score, a.total_marks, a.status,
                               a.violation_count, a.risk_score, a.risk_level,
                               a.start_time, a.submit_time
                        FROM attempts a
                        JOIN users u ON u.id = a.user_id
                        WHERE a.exam_id = ?
                        ORDER BY a.start_time DESC
                        """,
                        (exam_id,),
                    ).fetchall()
                    headers = [
                        "Student Name",
                        "Email",
                        "Score",
                        "Total Marks",
                        "Percentage",
                        "Status",
                        "Violations",
                        "Risk Score",
                        "Risk Level",
                        "Started At",
                        "Submitted At",
                    ]
                    csv_rows = []
                    for r in rows:
                        pct = round((r["score"] / r["total_marks"]) * 100, 1) if r["total_marks"] else 0.0
                        csv_rows.append(
                            [
                                r["name"],
                                r["email"],
                                r["score"],
                                r["total_marks"],
                                f"{pct}%",
                                r["status"],
                                r["violation_count"],
                                r["risk_score"],
                                r["risk_level"],
                                r["start_time"],
                                r["submit_time"] or "",
                            ]
                        )
                    csv_bytes = build_csv_bytes(headers, csv_rows)
                    self.send_csv(f"exam_{exam_id}_results.csv", csv_bytes)
                    return

                if path == "/api/student/history":
                    user = self.authenticate(conn)
                    if not user:
                        self.send_json(401, {"error": "Unauthorized"})
                        return
                    rows = conn.execute(
                        """
                        SELECT a.*, e.title AS exam_title, e.duration_minutes, e.results_published, e.passing_percentage
                        FROM attempts a
                        JOIN exams e ON e.id = a.exam_id
                        WHERE a.user_id = ?
                        ORDER BY a.start_time DESC
                        """,
                        (user["id"],),
                    ).fetchall()
                    history = []
                    for r in rows:
                        if r["status"] == "in_progress" and compute_remaining_seconds(r, r["duration_minutes"]) == 0:
                            finalize_attempt(conn, r["id"], "time_expired")
                            r = conn.execute(
                                "SELECT a.*, e.title AS exam_title, e.duration_minutes, e.results_published, e.passing_percentage FROM attempts a JOIN exams e ON e.id = a.exam_id WHERE a.id = ?",
                                (r["id"],),
                            ).fetchone()
                        published = bool(r["results_published"])
                        history.append(
                            {
                                "id": r["id"],
                                "exam_id": r["exam_id"],
                                "exam_title": r["exam_title"],
                                "start_time": r["start_time"],
                                "submit_time": r["submit_time"],
                                "status": r["status"],
                                "results_published": published,
                                "passing_percentage": int(r["passing_percentage"] or 50),
                                "score": r["score"] if (published or r["status"] == "in_progress") else None,
                                "total_marks": r["total_marks"],
                                "violation_count": r["violation_count"],
                                "risk_score": r["risk_score"],
                                "risk_level": r["risk_level"],
                                "review_decision": r["review_decision"] or "pending",
                            }
                        )
                    self.send_json(200, {"history": history})
                    return

                if path == "/api/student/history/export-csv":
                    token_param = query.get("token", [None])[0]
                    user = self.authenticate(conn, token_override=token_param)
                    if not user:
                        self.send_json(401, {"error": "Unauthorized"})
                        return
                    rows = conn.execute(
                        """
                        SELECT e.title, e.results_published, a.score, a.total_marks, a.status,
                               a.violation_count, a.start_time, a.submit_time
                        FROM attempts a
                        JOIN exams e ON e.id = a.exam_id
                        WHERE a.user_id = ?
                        ORDER BY a.start_time DESC
                        """,
                        (user["id"],),
                    ).fetchall()
                    headers = [
                        "Exam Title",
                        "Score",
                        "Total Marks",
                        "Percentage",
                        "Status",
                        "Warnings",
                        "Started At",
                        "Submitted At",
                    ]
                    csv_rows = []
                    for r in rows:
                        if r["results_published"]:
                            pct = round((r["score"] / r["total_marks"]) * 100, 1) if r["total_marks"] else 0.0
                            sc = r["score"]
                            pct_str = f"{pct}%"
                        else:
                            sc = "Pending"
                            pct_str = "Pending"
                        csv_rows.append(
                            [
                                r["title"],
                                sc,
                                r["total_marks"],
                                pct_str,
                                r["status"],
                                r["violation_count"],
                                r["start_time"],
                                r["submit_time"] or "",
                            ]
                        )
                    self.send_csv("my_exam_history.csv", build_csv_bytes(headers, csv_rows))
                    return

                m = re.fullmatch(r"/api/attempts/(\d+)/report", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    attempt_id = int(m.group(1))
                    attempt = conn.execute(
                        """
                        SELECT a.*, u.name AS student_name, u.email AS student_email,
                               u.face_image_path AS student_face_path,
                               e.title AS exam_title, e.duration_minutes, e.max_violations,
                               e.risk_low_max, e.risk_medium_max
                        FROM attempts a
                        JOIN users u ON u.id = a.user_id
                        JOIN exams e ON e.id = a.exam_id
                        WHERE a.id = ?
                        """,
                        (attempt_id,),
                    ).fetchone()
                    if not attempt:
                        self.send_json(404, {"error": "Attempt not found"})
                        return
                    violations = conn.execute(
                        "SELECT * FROM violations WHERE attempt_id = ? ORDER BY created_at ASC, id ASC",
                        (attempt_id,),
                    ).fetchall()
                    purge_expired_snapshots(conn)
                    snapshots = conn.execute(
                        "SELECT * FROM snapshots WHERE attempt_id = ? ORDER BY created_at ASC, id ASC",
                        (attempt_id,),
                    ).fetchall()
                    ans_rows = conn.execute(
                        "SELECT * FROM answers WHERE attempt_id = ?",
                        (attempt_id,),
                    ).fetchall()
                    ans_map = {a["question_id"]: a for a in ans_rows}
                    order_data = json.loads(attempt["question_order_json"])
                    answer_items = []
                    for entry in order_data:
                        qid = entry["question_id"]
                        q = conn.execute("SELECT * FROM questions WHERE id = ?", (qid,)).fetchone()
                        if not q:
                            continue
                        ans = ans_map.get(qid)
                        awarded, is_right, manually_graded = evaluate_question_answer(q, ans)
                        answer_items.append(
                            {
                                "question_id": qid,
                                "question_type": q["question_type"] or "mcq",
                                "text": q["text"],
                                "options": json.loads(q["options_json"]),
                                "chosen_option": ans["chosen_option"] if (ans is not None and q["question_type"] != "short_answer") else None,
                                "chosen_text": ans["chosen_text"] if ans is not None else "",
                                "correct_option": q["correct_option"],
                                "accepted_answers": json.loads(q["accepted_answers_json"] or "[]"),
                                "marks": int(q["marks"] or 1),
                                "awarded_marks": awarded,
                                "is_correct": is_right,
                                "manually_graded": manually_graded,
                            }
                        )

                    self.send_json(
                        200,
                        {
                            "attempt": {
                                "id": attempt["id"],
                                "student_name": attempt["student_name"],
                                "student_email": attempt["student_email"],
                                "exam_id": attempt["exam_id"],
                                "exam_title": attempt["exam_title"],
                                "duration_minutes": attempt["duration_minutes"],
                                "max_violations": attempt["max_violations"],
                                "start_time": attempt["start_time"],
                                "submit_time": attempt["submit_time"],
                                "status": attempt["status"],
                                "score": attempt["score"],
                                "total_marks": attempt["total_marks"],
                                "violation_count": attempt["violation_count"],
                                "risk_score": attempt["risk_score"],
                                "risk_level": attempt["risk_level"],
                                "risk_thresholds": {
                                    "low_max": attempt["risk_low_max"],
                                    "medium_max": attempt["risk_medium_max"],
                                },
                                "flagged_suspicious": bool(attempt["flagged_suspicious"]),
                                "review_decision": attempt["review_decision"] or "pending",
                                "reviewer_note": attempt["reviewer_note"] or "",
                                "reviewed_at": attempt["reviewed_at"],
                                "student_face_registered": bool((attempt["student_face_path"] or "").strip()),
                                "student_face_url": (
                                    sign_user_face_url(int(attempt["user_id"]))
                                    if (attempt["student_face_path"] or "").strip()
                                    else None
                                ),
                            },
                            "violations": [dict(v) for v in violations],
                            "snapshots": [
                                {
                                    "id": s["id"],
                                    "image_url": sign_snapshot_url(s["id"]),
                                    "face_count": s["face_count"],
                                    "status": s["status"],
                                    "violation_type": s["violation_type"] or s["status"],
                                    "retention_expires_at": s["retention_expires_at"],
                                    "created_at": s["created_at"],
                                }
                                for s in snapshots
                            ],
                            "answers": answer_items,
                            "evidence_retention_days": FLAGGED_RETENTION_DAYS,
                        },
                    )
                    return

                m = re.fullmatch(r"/api/attempts/(\d+)/result", path)
                if m:
                    user = self.authenticate(conn)
                    if not user:
                        self.send_json(401, {"error": "Unauthorized"})
                        return
                    attempt_id = int(m.group(1))
                    attempt = conn.execute(
                        """
                        SELECT a.*, u.name AS student_name, u.email AS student_email,
                               e.title AS exam_title, e.duration_minutes, e.max_violations,
                               e.results_published, e.passing_percentage
                        FROM attempts a
                        JOIN users u ON u.id = a.user_id
                        JOIN exams e ON e.id = a.exam_id
                        WHERE a.id = ?
                        """,
                        (attempt_id,),
                    ).fetchone()
                    if not attempt:
                        self.send_json(404, {"error": "Attempt not found"})
                        return
                    if attempt["user_id"] != user["id"] and user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Access denied"})
                        return
                    if attempt["status"] == "in_progress":
                        self.send_json(400, {"error": "Attempt is still in progress"})
                        return

                    published = bool(attempt["results_published"])
                    can_view_details = published or user["role"] in ("teacher", "admin")
                    review = []
                    if can_view_details:
                        order_data = json.loads(attempt["question_order_json"])
                        ans_rows = conn.execute(
                            "SELECT * FROM answers WHERE attempt_id = ?",
                            (attempt_id,),
                        ).fetchall()
                        ans_map = {a["question_id"]: a for a in ans_rows}
                        for entry in order_data:
                            qid = entry["question_id"]
                            q = conn.execute("SELECT * FROM questions WHERE id = ?", (qid,)).fetchone()
                            if not q:
                                continue
                            opts = json.loads(q["options_json"])
                            ans = ans_map.get(qid)
                            awarded, is_right, manually_graded = evaluate_question_answer(q, ans)
                            review.append(
                                {
                                    "question_id": qid,
                                    "question_type": q["question_type"] or "mcq",
                                    "text": q["text"],
                                    "options": opts,
                                    "chosen_option": ans["chosen_option"] if (ans is not None and q["question_type"] != "short_answer") else None,
                                    "chosen_text": ans["chosen_text"] if ans is not None else "",
                                    "correct_option": q["correct_option"],
                                    "accepted_answers": json.loads(q["accepted_answers_json"] or "[]"),
                                    "marks": int(q["marks"] or 1),
                                    "awarded_marks": awarded,
                                    "is_correct": is_right,
                                    "manually_graded": manually_graded,
                                }
                            )
                    self.send_json(
                        200,
                        {
                            "result": {
                                "id": attempt["id"],
                                "exam_id": attempt["exam_id"],
                                "exam_title": attempt["exam_title"],
                                "student_name": attempt["student_name"],
                                "student_email": attempt["student_email"],
                                "status": attempt["status"],
                                "results_published": published,
                                "passing_percentage": int(attempt["passing_percentage"] or 50),
                                "score": attempt["score"] if can_view_details else None,
                                "total_marks": attempt["total_marks"],
                                "violation_count": attempt["violation_count"],
                                "max_violations": attempt["max_violations"],
                                "review_decision": attempt["review_decision"] or "pending",
                                "reviewer_note": attempt["reviewer_note"] or "" if can_view_details else "",
                                "start_time": attempt["start_time"],
                                "submit_time": attempt["submit_time"],
                            },
                            "review": review,
                        },
                    )
                    return

                self.send_json(404, {"error": "Not found"})
            finally:
                conn.close()

    def handle_serve_snapshot(self, path: str, query: dict[str, list[str]]) -> None:
        self.send_json(
            410,
            {"error": "Direct snapshot paths are retired. Use signed /api/snapshots/:id URLs."},
        )

    def handle_serve_signed_snapshot(self, snapshot_id: int, query: dict[str, list[str]]) -> None:
        exp_param = query.get("exp", [None])[0]
        sig_param = query.get("sig", [None])[0]
        token_param = query.get("token", [None])[0]

        with DB_LOCK:
            conn = get_conn()
            try:
                user = self.authenticate(conn, token_override=token_param)
                if not user or user["role"] not in ("teacher", "admin"):
                    self.send_json(403, {"error": "Teacher or Admin authorization required"})
                    return
                if not verify_snapshot_signature(snapshot_id, exp_param, sig_param):
                    self.send_json(403, {"error": "Invalid or expired snapshot signature"})
                    return
                purge_expired_snapshots(conn)
                row = conn.execute(
                    "SELECT * FROM snapshots WHERE id = ?",
                    (snapshot_id,),
                ).fetchone()
                if not row:
                    self.send_json(404, {"error": "Snapshot not found or retention expired"})
                    return
                rel_path = (row["image_path"] or "").lstrip("/")
                resolved = os.path.realpath(os.path.join(SNAPSHOT_DIR, rel_path))
                if not resolved.startswith(SNAPSHOT_DIR + os.sep) or not os.path.isfile(resolved):
                    self.send_json(404, {"error": "Snapshot file missing"})
                    return
                record_audit_log(
                    conn,
                    user,
                    "snapshot_viewed",
                    "snapshot",
                    snapshot_id,
                    f"Viewed violation frame for attempt #{row['attempt_id']}",
                )
                conn.commit()
            finally:
                conn.close()

        with open(resolved, "rb") as f:
            data = f.read()
        content_type = "image/png" if resolved.lower().endswith(".png") else "image/jpeg"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "private, no-store")
        self.apply_security_headers()
        self.end_headers()
        self.wfile.write(data)

    def handle_serve_user_face(self, target_user_id: int, query: dict[str, list[str]]) -> None:
        exp_param = query.get("exp", [None])[0]
        sig_param = query.get("sig", [None])[0]
        token_param = query.get("token", [None])[0]

        with DB_LOCK:
            conn = get_conn()
            try:
                user = self.authenticate(conn, token_override=token_param)
                if not user:
                    self.send_json(401, {"error": "Unauthorized"})
                    return
                if int(user["id"]) != target_user_id and user["role"] not in ("teacher", "admin"):
                    self.send_json(403, {"error": "Authorization required to view this registered face"})
                    return
                if not verify_user_face_signature(target_user_id, exp_param, sig_param):
                    self.send_json(403, {"error": "Invalid or expired face image signature"})
                    return
                target = conn.execute(
                    "SELECT id, face_image_path FROM users WHERE id = ?",
                    (target_user_id,),
                ).fetchone()
                if not target or not (target["face_image_path"] or "").strip():
                    self.send_json(404, {"error": "Registered face photo not found"})
                    return
                rel_path = (target["face_image_path"] or "").lstrip("/")
                resolved = os.path.realpath(os.path.join(FACES_DIR, rel_path))
                if not resolved.startswith(FACES_DIR + os.sep) or not os.path.isfile(resolved):
                    self.send_json(404, {"error": "Face image file missing"})
                    return
            finally:
                conn.close()

        with open(resolved, "rb") as f:
            data = f.read()
        content_type = "image/png" if resolved.lower().endswith(".png") else "image/jpeg"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "private, no-store")
        self.apply_security_headers()
        self.end_headers()
        self.wfile.write(data)

    def save_confined_user_face(self, user_id: int, img_bytes: bytes, mime_type: str) -> str:
        os.makedirs(FACES_DIR, exist_ok=True)
        ext = "png" if mime_type == "image/png" else "jpg"
        filename = f"user_{user_id}_{uuid.uuid4().hex}.{ext}"
        full_path = os.path.realpath(os.path.join(FACES_DIR, filename))
        if not full_path.startswith(FACES_DIR + os.sep):
            raise ValueError("Invalid face photo storage path")
        with open(full_path, "wb") as f:
            f.write(img_bytes)
        return filename

    def handle_register_user_with_face(self) -> None:
        allowed, retry_after = check_rate_limit(f"register:{self.client_ip()}", 15, 60)
        if not allowed:
            self.send_json(429, {"error": f"Too many registration requests. Try again in {retry_after}s."})
            return

        content_type = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in content_type.lower():
            self.send_json(
                400,
                {"error": "A captured face photo (JPEG or PNG) is required to register an account."},
            )
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Invalid Content-Length"})
            return
        if length <= 0:
            self.send_json(400, {"error": "Empty registration body"})
            return
        if length > MAX_VIOLATION_FRAME_BYTES + 65536:
            self.send_json(413, {"error": "Face photo exceeds 500 KB limit"})
            return

        raw_body = self.rfile.read(length)
        try:
            fields, files = parse_multipart_form(content_type, raw_body)
        except Exception:
            self.send_json(400, {"error": "Malformed multipart registration payload"})
            return

        face_tuple = files.get("face")
        if not face_tuple:
            self.send_json(400, {"error": "Face photo registration is required to create an account"})
            return
        _, img_bytes = face_tuple
        if len(img_bytes) > MAX_VIOLATION_FRAME_BYTES:
            self.send_json(413, {"error": "Face photo exceeds 500 KB limit"})
            return
        mime_type = validate_image_bytes(img_bytes)
        if not mime_type:
            self.send_json(400, {"error": "Face photo must be a valid JPEG or PNG image"})
            return

        name = str(fields.get("name", "")).strip()
        email = str(fields.get("email", "")).strip().lower()
        password = str(fields.get("password", ""))
        role = str(fields.get("role", "student")).strip().lower()
        face_descriptor, desc_err = parse_face_descriptor(fields.get("face_descriptor"))
        if desc_err:
            self.send_json(400, {"error": desc_err})
            return
        if role not in ("student", "teacher"):
            self.send_json(400, {"error": "Role must be student or teacher"})
            return
        if len(name) < 2 or not EMAIL_RE.match(email) or len(password) < 6:
            self.send_json(400, {"error": "Valid name, email, and password (6+ chars) required"})
            return

        with DB_LOCK:
            conn = get_conn()
            saved_filename: str | None = None
            try:
                if conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone():
                    self.send_json(409, {"error": "An account with this email already exists"})
                    return
                now_str = iso_now()
                cur = conn.execute(
                    "INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
                    (name, email, hash_password(password), role, now_str),
                )
                user_id = int(cur.lastrowid)
                saved_filename = self.save_confined_user_face(user_id, img_bytes, mime_type)
                descriptor_json = json.dumps(face_descriptor) if face_descriptor is not None else ""
                conn.execute(
                    "UPDATE users SET face_image_path = ?, face_registered_at = ?, face_descriptor_json = ? WHERE id = ?",
                    (saved_filename, now_str, descriptor_json, user_id),
                )
                token = secrets.token_urlsafe(32)
                expires = (utc_now() + timedelta(hours=SESSION_TTL_HOURS)).isoformat()
                conn.execute(
                    "INSERT INTO sessions (token, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
                    (token, user_id, now_str, expires, now_str),
                )
                user_row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
                record_audit_log(
                    conn,
                    user_row,
                    "user_registered",
                    "user",
                    user_id,
                    f"Registered {role} ({email}) with verified face photo"
                    + (" and facial descriptor" if face_descriptor else ""),
                )
                conn.commit()
                self.send_json(
                    201,
                    {"token": token, "user": serialize_user(user_row)},
                    set_cookie=self.make_session_cookie(token),
                )
                return
            except Exception:
                conn.rollback()
                if saved_filename:
                    cleanup_path = os.path.realpath(os.path.join(FACES_DIR, saved_filename))
                    if cleanup_path.startswith(FACES_DIR + os.sep) and os.path.isfile(cleanup_path):
                        try:
                            os.remove(cleanup_path)
                        except OSError:
                            pass
                raise
            finally:
                conn.close()

    def handle_register_face_update(self) -> None:
        allowed, retry_after = check_rate_limit(f"face_update:{self.client_ip()}", 15, 60)
        if not allowed:
            self.send_json(429, {"error": f"Too many uploads. Retry in {retry_after}s."})
            return

        content_type = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in content_type.lower():
            self.send_json(400, {"error": "multipart/form-data required"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Invalid Content-Length"})
            return
        if length <= 0:
            self.send_json(400, {"error": "Empty upload body"})
            return
        if length > MAX_VIOLATION_FRAME_BYTES + 65536:
            self.send_json(413, {"error": "Face photo exceeds 500 KB limit"})
            return

        raw_body = self.rfile.read(length)
        try:
            fields, files = parse_multipart_form(content_type, raw_body)
        except Exception:
            self.send_json(400, {"error": "Malformed multipart payload"})
            return

        face_tuple = files.get("face")
        if not face_tuple:
            self.send_json(400, {"error": "Missing face photo field"})
            return
        _, img_bytes = face_tuple
        if len(img_bytes) > MAX_VIOLATION_FRAME_BYTES:
            self.send_json(413, {"error": "Face photo exceeds 500 KB limit"})
            return
        mime_type = validate_image_bytes(img_bytes)
        if not mime_type:
            self.send_json(400, {"error": "Face photo must be a valid JPEG or PNG image"})
            return

        face_descriptor, desc_err = parse_face_descriptor(fields.get("face_descriptor"))
        if desc_err:
            self.send_json(400, {"error": desc_err})
            return

        with DB_LOCK:
            conn = get_conn()
            try:
                user = self.authenticate(conn)
                if not user:
                    self.send_json(401, {"error": "Unauthorized"})
                    return
                old_rel = (user["face_image_path"] or "").lstrip("/")
                new_filename = self.save_confined_user_face(int(user["id"]), img_bytes, mime_type)
                now_str = iso_now()
                descriptor_json = json.dumps(face_descriptor) if face_descriptor is not None else ""
                conn.execute(
                    "UPDATE users SET face_image_path = ?, face_registered_at = ?, face_descriptor_json = ? WHERE id = ?",
                    (new_filename, now_str, descriptor_json, user["id"]),
                )
                updated_row = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
                record_audit_log(
                    conn,
                    updated_row,
                    "user_face_updated",
                    "user",
                    int(user["id"]),
                    f"Updated registered face photo for {user['email']}"
                    + (" with facial descriptor" if face_descriptor else ""),
                )
                conn.commit()
                if old_rel:
                    old_resolved = os.path.realpath(os.path.join(FACES_DIR, old_rel))
                    if old_resolved.startswith(FACES_DIR + os.sep) and os.path.isfile(old_resolved):
                        try:
                            os.remove(old_resolved)
                        except OSError:
                            pass
                self.send_json(200, {"user": serialize_user(updated_row)})
                return
            finally:
                conn.close()

    def handle_violation_frame_upload(self, attempt_id: int) -> None:
        allowed, retry_after = check_rate_limit(f"frame:{self.client_ip()}:{attempt_id}", 30, 60)
        if not allowed:
            self.send_json(429, {"error": f"Too many uploads. Retry in {retry_after}s."})
            return

        content_type = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in content_type.lower():
            self.send_json(400, {"error": "multipart/form-data required"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Invalid Content-Length"})
            return
        if length <= 0:
            self.send_json(400, {"error": "Empty upload body"})
            return
        if length > MAX_VIOLATION_FRAME_BYTES + 65536:
            self.send_json(413, {"error": "Violation frame exceeds 500 KB limit"})
            return

        raw_body = self.rfile.read(length)
        try:
            fields, files = parse_multipart_form(content_type, raw_body)
        except Exception:
            self.send_json(400, {"error": "Malformed multipart payload"})
            return

        frame_tuple = files.get("frame")
        if not frame_tuple:
            self.send_json(400, {"error": "Missing frame file field"})
            return
        _, img_bytes = frame_tuple
        if len(img_bytes) > MAX_VIOLATION_FRAME_BYTES:
            self.send_json(413, {"error": "Violation frame exceeds 500 KB limit"})
            return
        mime_type = validate_image_bytes(img_bytes)
        if not mime_type:
            self.send_json(400, {"error": "Frame must be a valid JPEG or PNG image"})
            return

        v_type = str(fields.get("violation_type", "")).strip()
        allowed_violation_types = (
            "tab_switch",
            "window_blur",
            "exit_fullscreen",
            "copy_paste",
            "no_face",
            "multiple_faces",
            "face_mismatch",
        )
        if v_type not in allowed_violation_types:
            self.send_json(400, {"error": "Invalid violation type for flagged frame"})
            return

        with DB_LOCK:
            conn = get_conn()
            try:
                user = self.authenticate(conn)
                if not user:
                    self.send_json(401, {"error": "Unauthorized"})
                    return
                if user["role"] != "student":
                    self.send_json(403, {"error": "Student login required"})
                    return
                attempt = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
                if not attempt:
                    self.send_json(404, {"error": "Attempt not found"})
                    return
                if attempt["user_id"] != user["id"]:
                    self.send_json(403, {"error": "Attempt belongs to another student"})
                    return
                if attempt["status"] != "in_progress":
                    self.send_json(409, {"error": "Attempt is already closed"})
                    return

                exam = conn.execute("SELECT * FROM exams WHERE id = ?", (attempt["exam_id"],)).fetchone()
                proctoring_cfg = parse_proctoring_config(
                    exam["proctoring_config_json"] if "proctoring_config_json" in exam.keys() else "{}"
                )
                if not is_violation_feature_enabled(v_type, proctoring_cfg, bool(exam["require_webcam"])):
                    self.send_json(
                        400,
                        {"error": f"Cheat detection feature '{v_type}' is disabled for this exam"},
                    )
                    return

                ok_sig, sig_err = verify_signed_telemetry(
                    conn,
                    attempt,
                    v_type,
                    fields.get("seq"),
                    fields.get("client_ts"),
                    fields.get("nonce"),
                    self.headers.get("X-Event-Signature"),
                )
                if not ok_sig:
                    conn.rollback()
                    self.send_json(400, {"error": sig_err or "Invalid telemetry signature"})
                    return

                attempt_folder = os.path.realpath(os.path.join(SNAPSHOT_DIR, f"attempt_{attempt_id}"))
                if not attempt_folder.startswith(SNAPSHOT_DIR + os.sep):
                    conn.rollback()
                    self.send_json(400, {"error": "Invalid snapshot path"})
                    return
                os.makedirs(attempt_folder, exist_ok=True)
                ext = "png" if mime_type == "image/png" else "jpg"
                filename = f"{uuid.uuid4().hex}.{ext}"
                full_path = os.path.realpath(os.path.join(attempt_folder, filename))
                if not full_path.startswith(attempt_folder + os.sep):
                    conn.rollback()
                    self.send_json(400, {"error": "Invalid snapshot file path"})
                    return
                with open(full_path, "wb") as f:
                    f.write(img_bytes)

                rel_storage = f"attempt_{attempt_id}/{filename}"
                face_count = 0 if v_type == "no_face" else (2 if v_type == "multiple_faces" else 1)
                retention_until = (utc_now() + timedelta(days=FLAGGED_RETENTION_DAYS)).isoformat()
                cur = conn.execute(
                    """
                    INSERT INTO snapshots (
                        attempt_id, image_path, face_count, status, violation_type, retention_expires_at, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (attempt_id, rel_storage, face_count, v_type, v_type, retention_until, iso_now()),
                )
                snapshot_id = int(cur.lastrowid)

                default_details = {
                    "no_face": "Local face check detected 0 faces beyond grace period",
                    "multiple_faces": "Local face check detected multiple faces beyond grace period",
                    "face_mismatch": "Live camera face did not match registered reference face",
                    "tab_switch": "Browser tab hidden or switched away",
                    "window_blur": "Exam window lost focus",
                    "exit_fullscreen": "Exited mandatory fullscreen mode",
                    "copy_paste": "Blocked clipboard or keyboard shortcut attempt",
                }
                supplied_detail = str(fields.get("detail", "")).strip()[:200]
                detail = supplied_detail or default_details.get(v_type, "Flagged proctoring event")
                weight = record_violation_and_check(
                    conn,
                    attempt_id,
                    exam,
                    v_type,
                    detail,
                    retention_until=retention_until,
                )
                record_audit_log(
                    conn,
                    user,
                    "violation_frame_uploaded",
                    "snapshot",
                    snapshot_id,
                    f"Saved {v_type} flagged moment frame for attempt #{attempt_id} ({FLAGGED_RETENTION_DAYS}d retention)",
                )
                conn.commit()
                updated = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
                chances_left = max(0, int(exam["max_violations"]) - int(updated["violation_count"]))
                self.send_json(
                    201,
                    {
                        "ok": True,
                        "snapshot_id": snapshot_id,
                        "signed_url": sign_snapshot_url(snapshot_id),
                        "violation_type": v_type,
                        "deduplicated": weight == 0,
                        "violation_count": updated["violation_count"],
                        "max_violations": exam["max_violations"],
                        "chances_left": chances_left,
                        "auto_submitted": updated["status"] != "in_progress",
                        "retention_expires_at": retention_until,
                        "retention_days": FLAGGED_RETENTION_DAYS,
                    },
                )
                return
            finally:
                conn.close()

    def do_POST(self) -> None:
        if not self.check_mutation_csrf():
            self.send_json(403, {"error": "CSRF check failed"})
            return
        path = urlparse(self.path).path

        m_frame = re.fullmatch(r"/api/attempts/(\d+)/violation_frame", path)
        if m_frame:
            self.handle_violation_frame_upload(int(m_frame.group(1)))
            return

        if path == "/api/auth/register":
            self.handle_register_user_with_face()
            return

        if path == "/api/auth/register-face":
            self.handle_register_face_update()
            return

        body = self.read_json_body()
        if body is None:
            return

        with DB_LOCK:
            conn = get_conn()
            try:
                if path == "/api/auth/claim-admin":
                    admin_cnt = conn.execute("SELECT COUNT(*) FROM users WHERE role = 'admin'").fetchone()[0]
                    if admin_cnt > 0:
                        self.send_json(409, {"error": "Admin account has already been claimed"})
                        return
                    expected_passcode = os.environ.get("ADMIN_BOOTSTRAP_PASSCODE", "").strip()
                    if expected_passcode:
                        supplied = str(body.get("passcode", ""))
                        if not hmac.compare_digest(supplied, expected_passcode):
                            self.send_json(403, {"error": "Invalid admin bootstrap passcode"})
                            return
                    name = str(body.get("name", "")).strip()
                    email = str(body.get("email", "")).strip().lower()
                    password = str(body.get("password", ""))
                    if len(name) < 2 or not EMAIL_RE.match(email) or len(password) < 6:
                        self.send_json(400, {"error": "Valid name, email, and password (6+ chars) required"})
                        return
                    existing = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
                    if existing:
                        self.send_json(409, {"error": "Email already registered"})
                        return
                    now_str = iso_now()
                    cur = conn.execute(
                        "INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?)",
                        (name, email, hash_password(password), now_str),
                    )
                    user_id = cur.lastrowid
                    token = secrets.token_urlsafe(32)
                    expires = (utc_now() + timedelta(hours=SESSION_TTL_HOURS)).isoformat()
                    conn.execute(
                        "INSERT INTO sessions (token, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
                        (token, user_id, now_str, expires, now_str),
                    )
                    user_row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
                    record_audit_log(conn, user_row, "admin_claimed", "user", user_id, f"Claimed initial admin ({email})")
                    conn.commit()
                    self.send_json(
                        201,
                        {"token": token, "user": serialize_user(user_row)},
                        set_cookie=self.make_session_cookie(token),
                    )
                    return

                if path == "/api/auth/login":
                    allowed, retry_after = check_rate_limit(f"login:{self.client_ip()}", 20, 60)
                    if not allowed:
                        self.send_json(429, {"error": f"Too many sign-in attempts. Retry in {retry_after}s."})
                        return
                    email = str(body.get("email", "")).strip().lower()
                    password = str(body.get("password", ""))
                    user_row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()

                    if user_row and user_row["locked_until"]:
                        if parse_iso(user_row["locked_until"]) > utc_now():
                            record_audit_log(
                                conn,
                                user_row,
                                "login_blocked_locked",
                                "user",
                                user_row["id"],
                                f"Blocked sign-in attempt on locked account {email}",
                            )
                            conn.commit()
                            self.send_json(
                                429,
                                {
                                    "error": "Account temporarily locked after repeated failed sign-in attempts. Try again later."
                                },
                            )
                            return
                        conn.execute(
                            "UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = ?",
                            (user_row["id"],),
                        )
                        conn.commit()

                    if not user_row or not verify_password(password, user_row["password_hash"]):
                        if user_row:
                            fails = int(user_row["failed_login_count"] or 0) + 1
                            if fails >= LOGIN_LOCKOUT_THRESHOLD:
                                lock_until = (utc_now() + timedelta(minutes=LOGIN_LOCKOUT_MINUTES)).isoformat()
                                conn.execute(
                                    "UPDATE users SET failed_login_count = ?, locked_until = ? WHERE id = ?",
                                    (fails, lock_until, user_row["id"]),
                                )
                                record_audit_log(
                                    conn,
                                    user_row,
                                    "account_locked",
                                    "user",
                                    user_row["id"],
                                    f"Locked {email} for {LOGIN_LOCKOUT_MINUTES}m after {fails} failed logins",
                                )
                                conn.commit()
                                self.send_json(
                                    429,
                                    {
                                        "error": "Account temporarily locked after repeated failed sign-in attempts. Try again later."
                                    },
                                )
                                return
                            conn.execute(
                                "UPDATE users SET failed_login_count = ? WHERE id = ?",
                                (fails, user_row["id"]),
                            )
                            conn.commit()
                        self.send_json(401, {"error": "Invalid email or password"})
                        return

                    if int(user_row["failed_login_count"] or 0) > 0 or user_row["locked_until"]:
                        conn.execute(
                            "UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = ?",
                            (user_row["id"],),
                        )

                    purge_expired_sessions(conn)
                    if user_row["role"] == "student":
                        active_cnt = conn.execute(
                            "SELECT COUNT(*) FROM sessions WHERE user_id = ? AND expires_at > ?",
                            (user_row["id"], iso_now()),
                        ).fetchone()[0]
                        if active_cnt > 0:
                            force_takeover = bool(body.get("force_takeover", False))
                            if not force_takeover:
                                conn.commit()
                                self.send_json(
                                    409,
                                    {
                                        "error": "Active session already exists for this student account. Second login is blocked while another session is open.",
                                        "can_takeover": True,
                                    },
                                )
                                return
                            conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_row["id"],))
                            active_attempt = conn.execute(
                                "SELECT id FROM attempts WHERE user_id = ? AND status = 'in_progress' LIMIT 1",
                                (user_row["id"],),
                            ).fetchone()
                            attempt_note = (
                                f" during active attempt #{active_attempt['id']}"
                                if active_attempt
                                else ""
                            )
                            record_audit_log(
                                conn,
                                user_row,
                                "student_session_takeover",
                                "user",
                                user_row["id"],
                                f"Ended {active_cnt} prior session(s) on new login for {user_row['email']}{attempt_note}",
                            )
                    now_str = iso_now()
                    token = secrets.token_urlsafe(32)
                    expires = (utc_now() + timedelta(hours=SESSION_TTL_HOURS)).isoformat()
                    conn.execute(
                        "INSERT INTO sessions (token, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
                        (token, user_row["id"], now_str, expires, now_str),
                    )
                    conn.commit()
                    self.send_json(
                        200,
                        {"token": token, "user": serialize_user(user_row)},
                        set_cookie=self.make_session_cookie(token),
                    )
                    return

                if path == "/api/auth/logout":
                    token = self.get_bearer_token()
                    if token:
                        conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
                        conn.commit()
                    self.send_json(200, {"ok": True}, set_cookie=self.make_session_cookie("", clear=True))
                    return

                if path == "/api/auth/change-password":
                    user = self.authenticate(conn)
                    if not user:
                        self.send_json(401, {"error": "Unauthorized"})
                        return
                    current_pw = str(body.get("current_password", ""))
                    new_pw = str(body.get("new_password", ""))
                    if not verify_password(current_pw, user["password_hash"]):
                        self.send_json(403, {"error": "Current password is incorrect"})
                        return
                    if len(new_pw) < 6 or len(new_pw) > 128:
                        self.send_json(400, {"error": "New password must be between 6 and 128 characters"})
                        return
                    conn.execute(
                        "UPDATE users SET password_hash = ?, failed_login_count = 0, locked_until = NULL WHERE id = ?",
                        (hash_password(new_pw), user["id"]),
                    )
                    record_audit_log(
                        conn,
                        user,
                        "password_changed",
                        "user",
                        user["id"],
                        f"Updated account password for {user['email']}",
                    )
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

                if path == "/api/auth/logout-other-sessions":
                    user = self.authenticate(conn)
                    if not user:
                        self.send_json(401, {"error": "Unauthorized"})
                        return
                    current_token = self.get_bearer_token() or ""
                    cur_del = conn.execute(
                        "DELETE FROM sessions WHERE user_id = ? AND token != ?",
                        (user["id"], current_token),
                    )
                    revoked_count = int(cur_del.rowcount or 0)
                    record_audit_log(
                        conn,
                        user,
                        "other_sessions_revoked",
                        "user",
                        user["id"],
                        f"Signed out {revoked_count} other session(s) for {user['email']}",
                    )
                    conn.commit()
                    self.send_json(200, {"ok": True, "revoked_count": revoked_count})
                    return

                if path == "/api/admin/purge-expired-snapshots":
                    user = self.authenticate(conn)
                    if not user or user["role"] != "admin":
                        self.send_json(403, {"error": "Admin access required"})
                        return
                    purged_snapshots, purged_violations = purge_expired_flagged_moments(conn)
                    purged = purged_snapshots + purged_violations
                    record_audit_log(
                        conn,
                        user,
                        "flagged_moments_purged",
                        "retention",
                        None,
                        f"Manually purged {purged} expired flagged moment record(s) ({purged_snapshots} frames, {purged_violations} violation events)",
                    )
                    conn.commit()
                    self.send_json(
                        200,
                        {
                            "ok": True,
                            "purged_count": purged,
                            "purged_snapshots": purged_snapshots,
                            "purged_violations": purged_violations,
                            "retention_days": FLAGGED_RETENTION_DAYS,
                        },
                    )
                    return

                if path == "/api/notifications/read":
                    user = self.authenticate(conn)
                    if not user:
                        self.send_json(401, {"error": "Unauthorized"})
                        return
                    notif_id = body.get("id")
                    if notif_id is not None:
                        conn.execute(
                            "UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?",
                            (int(notif_id), user["id"]),
                        )
                    else:
                        conn.execute(
                            "UPDATE notifications SET is_read = 1 WHERE user_id = ?",
                            (user["id"],),
                        )
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

                if path == "/api/admin/users":
                    user = self.authenticate(conn)
                    if not user or user["role"] != "admin":
                        self.send_json(403, {"error": "Admin access required"})
                        return
                    name = str(body.get("name", "")).strip()
                    email = str(body.get("email", "")).strip().lower()
                    password = str(body.get("password", ""))
                    role = str(body.get("role", "student")).strip().lower()
                    if role not in ("admin", "teacher", "student"):
                        self.send_json(400, {"error": "Invalid role"})
                        return
                    if len(name) < 2 or not EMAIL_RE.match(email) or len(password) < 6:
                        self.send_json(400, {"error": "Valid name, email, and password (6+ chars) required"})
                        return
                    if conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone():
                        self.send_json(409, {"error": "Email already registered"})
                        return
                    cur = conn.execute(
                        "INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
                        (name, email, hash_password(password), role, iso_now()),
                    )
                    record_audit_log(
                        conn,
                        user,
                        "user_created",
                        "user",
                        cur.lastrowid,
                        f"Created {role} account for {email}",
                    )
                    conn.commit()
                    created = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
                    self.send_json(201, {"user": {**serialize_user(created), "active_sessions": 0}})
                    return

                if path == "/api/admin/users/import-csv":
                    user = self.authenticate(conn)
                    if not user or user["role"] != "admin":
                        self.send_json(403, {"error": "Admin access required"})
                        return
                    csv_text = str(body.get("csv_text", ""))
                    if not csv_text.strip():
                        self.send_json(400, {"error": "CSV content is required"})
                        return
                    reader = csv.reader(io.StringIO(csv_text.strip()))
                    rows_parsed = list(reader)
                    if len(rows_parsed) > 205:
                        self.send_json(400, {"error": "CSV import limited to 200 accounts per batch"})
                        return
                    created_count = 0
                    skipped_count = 0
                    row_errors: list[str] = []
                    now_str = iso_now()
                    for idx, cols in enumerate(rows_parsed, start=1):
                        if not cols or all(not c.strip() for c in cols):
                            continue
                        if idx == 1 and len(cols) >= 2 and cols[0].strip().lower() == "name" and cols[1].strip().lower() == "email":
                            continue
                        if len(cols) < 3:
                            row_errors.append(f"Row {idx}: expected name,email,password[,role]")
                            skipped_count += 1
                            continue
                        r_name = cols[0].strip()
                        r_email = cols[1].strip().lower()
                        r_pw = cols[2]
                        r_role = (cols[3].strip().lower() if len(cols) > 3 and cols[3].strip() else "student")
                        if r_role not in ("student", "teacher"):
                            row_errors.append(f"Row {idx} ({r_email}): role must be student or teacher")
                            skipped_count += 1
                            continue
                        if len(r_name) < 2 or not EMAIL_RE.match(r_email) or len(r_pw) < 6:
                            row_errors.append(f"Row {idx} ({r_email}): invalid name, email, or password (<6 chars)")
                            skipped_count += 1
                            continue
                        if conn.execute("SELECT id FROM users WHERE email = ?", (r_email,)).fetchone():
                            row_errors.append(f"Row {idx} ({r_email}): already exists")
                            skipped_count += 1
                            continue
                        conn.execute(
                            "INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
                            (r_name, r_email, hash_password(r_pw), r_role, now_str),
                        )
                        created_count += 1
                    record_audit_log(
                        conn,
                        user,
                        "users_bulk_imported",
                        "user",
                        None,
                        f"Bulk CSV import: {created_count} created, {skipped_count} skipped",
                    )
                    conn.commit()
                    self.send_json(
                        200,
                        {
                            "ok": True,
                            "created_count": created_count,
                            "skipped_count": skipped_count,
                            "errors": row_errors[:15],
                        },
                    )
                    return

                m = re.fullmatch(r"/api/admin/users/(\d+)/revoke-session", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] != "admin":
                        self.send_json(403, {"error": "Admin access required"})
                        return
                    target_id = int(m.group(1))
                    target_user = conn.execute("SELECT email FROM users WHERE id = ?", (target_id,)).fetchone()
                    conn.execute("DELETE FROM sessions WHERE user_id = ?", (target_id,))
                    record_audit_log(
                        conn,
                        user,
                        "session_revoked",
                        "user",
                        target_id,
                        f"Revoked active session for {target_user['email'] if target_user else target_id}",
                    )
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

                if path == "/api/question-bank":
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    parsed_q, err_msg = parse_question_payload(body)
                    if err_msg or not parsed_q:
                        self.send_json(400, {"error": err_msg or "Invalid question payload"})
                        return
                    cur = conn.execute(
                        """
                        INSERT INTO question_bank (
                            question_type, text, options_json, correct_option, accepted_answers_json,
                            marks, subject, topic, difficulty, created_by, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            parsed_q["question_type"],
                            parsed_q["text"],
                            json.dumps(parsed_q["options"]),
                            parsed_q["correct_option"],
                            json.dumps(parsed_q["accepted_answers"]),
                            parsed_q["marks"],
                            parsed_q["subject"],
                            parsed_q["topic"],
                            parsed_q["difficulty"],
                            user["id"],
                            iso_now(),
                        ),
                    )
                    conn.commit()
                    created = conn.execute(
                        "SELECT qb.*, u.name AS creator_name FROM question_bank qb LEFT JOIN users u ON u.id = qb.created_by WHERE qb.id = ?",
                        (cur.lastrowid,),
                    ).fetchone()
                    self.send_json(201, {"item": serialize_bank_item(created)})
                    return

                if path == "/api/classes":
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    cls_name = str(body.get("name", "")).strip()[:100]
                    cls_subject = normalize_subject(body.get("subject", ""))
                    cls_section = str(body.get("section", "")).strip()[:60]
                    cls_desc = str(body.get("description", "")).strip()[:300]
                    raw_code = normalize_join_code(body.get("join_code", ""))
                    if len(cls_name) < 2:
                        self.send_json(400, {"error": "Class name must be at least 2 characters"})
                        return
                    if raw_code:
                        if len(raw_code) < 4 or len(raw_code) > 12:
                            self.send_json(400, {"error": "Class join code must be 4–12 letters/numbers"})
                            return
                        if conn.execute("SELECT 1 FROM classes WHERE join_code = ?", (raw_code,)).fetchone():
                            self.send_json(409, {"error": "That join code is already used by another class"})
                            return
                        join_code = raw_code
                    else:
                        join_code = generate_class_join_code(conn)
                    cur_cls = conn.execute(
                        """
                        INSERT INTO classes (name, subject, section, description, join_code, teacher_id, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (cls_name, cls_subject, cls_section, cls_desc, join_code, user["id"], iso_now()),
                    )
                    cls_id = int(cur_cls.lastrowid)
                    record_audit_log(
                        conn,
                        user,
                        "class_created",
                        "class",
                        cls_id,
                        f"Created class '{cls_name}' (code {join_code})",
                    )
                    conn.commit()
                    created_cls = conn.execute("SELECT * FROM classes WHERE id = ?", (cls_id,)).fetchone()
                    self.send_json(201, {"class": serialize_class(conn, created_cls, include_roster=True)})
                    return

                if path == "/api/classes/join":
                    user = self.authenticate(conn)
                    if not user or user["role"] != "student":
                        self.send_json(403, {"error": "Student login required to join a class"})
                        return
                    allowed_join, retry_after = check_rate_limit(f"class_join:{user['id']}", 15, 300)
                    if not allowed_join:
                        self.send_json(429, {"error": f"Too many class code attempts. Try again in {retry_after}s."})
                        return
                    code = normalize_join_code(body.get("join_code", ""))
                    if len(code) < 4:
                        self.send_json(400, {"error": "Enter a valid class join code"})
                        return
                    cls_row = conn.execute("SELECT * FROM classes WHERE join_code = ?", (code,)).fetchone()
                    if not cls_row:
                        self.send_json(404, {"error": "Class code not found. Verify the code with your teacher."})
                        return
                    already = bool(
                        conn.execute(
                            "SELECT 1 FROM class_enrollments WHERE class_id = ? AND student_id = ?",
                            (cls_row["id"], user["id"]),
                        ).fetchone()
                    )
                    now_ts_iso = iso_now()
                    if not already:
                        conn.execute(
                            "INSERT INTO class_enrollments (class_id, student_id, enrolled_at) VALUES (?, ?, ?)",
                            (cls_row["id"], user["id"], now_ts_iso),
                        )
                        record_audit_log(
                            conn,
                            user,
                            "class_joined",
                            "class",
                            int(cls_row["id"]),
                            f"{user['email']} joined class '{cls_row['name']}'",
                        )
                        conn.commit()
                    enr_row = conn.execute(
                        "SELECT enrolled_at FROM class_enrollments WHERE class_id = ? AND student_id = ?",
                        (cls_row["id"], user["id"]),
                    ).fetchone()
                    self.send_json(
                        200,
                        {
                            "ok": True,
                            "already_enrolled": already,
                            "class": serialize_class(
                                conn,
                                cls_row,
                                include_roster=False,
                                enrolled_at=enr_row["enrolled_at"] if enr_row else now_ts_iso,
                            ),
                        },
                    )
                    return

                m = re.fullmatch(r"/api/classes/(\d+)/leave", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] != "student":
                        self.send_json(403, {"error": "Student login required"})
                        return
                    cls_id = int(m.group(1))
                    cls_row = conn.execute("SELECT * FROM classes WHERE id = ?", (cls_id,)).fetchone()
                    if not cls_row:
                        self.send_json(404, {"error": "Class not found"})
                        return
                    conn.execute(
                        "DELETE FROM class_enrollments WHERE class_id = ? AND student_id = ?",
                        (cls_id, user["id"]),
                    )
                    record_audit_log(
                        conn,
                        user,
                        "class_left",
                        "class",
                        cls_id,
                        f"{user['email']} left class '{cls_row['name']}'",
                    )
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

                m = re.fullmatch(r"/api/classes/(\d+)/enroll", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    cls_id = int(m.group(1))
                    cls_row = conn.execute("SELECT * FROM classes WHERE id = ?", (cls_id,)).fetchone()
                    if not cls_row:
                        self.send_json(404, {"error": "Class not found"})
                        return
                    if user["role"] == "teacher" and cls_row["teacher_id"] != user["id"]:
                        self.send_json(403, {"error": "You can only manage students in your own classes"})
                        return
                    student_ids_raw = body.get("student_ids")
                    emails_raw = body.get("emails")
                    target_ids: set[int] = set()
                    if isinstance(student_ids_raw, list):
                        for raw_sid in student_ids_raw:
                            try:
                                sid = int(raw_sid)
                            except (TypeError, ValueError):
                                continue
                            stu = conn.execute(
                                "SELECT id FROM users WHERE id = ? AND role = 'student'", (sid,)
                            ).fetchone()
                            if stu:
                                target_ids.add(int(stu["id"]))
                    if isinstance(emails_raw, list):
                        for raw_em in emails_raw:
                            em = str(raw_em or "").strip().lower()
                            if not em:
                                continue
                            stu = conn.execute(
                                "SELECT id FROM users WHERE LOWER(email) = ? AND role = 'student'",
                                (em,),
                            ).fetchone()
                            if stu:
                                target_ids.add(int(stu["id"]))
                    if not target_ids:
                        self.send_json(400, {"error": "Provide at least one valid student to enroll"})
                        return
                    now_ts_iso = iso_now()
                    added_count = 0
                    for sid in sorted(target_ids):
                        cur_ins = conn.execute(
                            "INSERT OR IGNORE INTO class_enrollments (class_id, student_id, enrolled_at) VALUES (?, ?, ?)",
                            (cls_id, sid, now_ts_iso),
                        )
                        added_count += int(cur_ins.rowcount or 0)
                    record_audit_log(
                        conn,
                        user,
                        "class_students_enrolled",
                        "class",
                        cls_id,
                        f"Enrolled {added_count} student(s) into '{cls_row['name']}'",
                    )
                    conn.commit()
                    updated_cls = conn.execute("SELECT * FROM classes WHERE id = ?", (cls_id,)).fetchone()
                    self.send_json(
                        200,
                        {
                            "added_count": added_count,
                            "class": serialize_class(conn, updated_cls, include_roster=True),
                        },
                    )
                    return

                if path == "/api/exams":
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    title = str(body.get("title", "")).strip()
                    exam_subject = normalize_subject(body.get("subject", ""))
                    description = str(body.get("description", "")).strip()
                    duration = int(body.get("duration_minutes", 30))
                    start_time = str(body.get("start_time", "")).strip() or (utc_now() - timedelta(minutes=5)).isoformat()
                    end_time = str(body.get("end_time", "")).strip() or (utc_now() + timedelta(days=7)).isoformat()
                    max_violations = int(body.get("max_violations", 3))
                    require_webcam = 1 if body.get("require_webcam", True) else 0
                    proctoring_config = parse_proctoring_config(body.get("proctoring_config"))
                    visibility_mode, class_ids, vis_err = validate_exam_class_assignment(
                        conn,
                        user,
                        body.get("visibility_mode", "all"),
                        body.get("class_ids", []),
                    )
                    if vis_err:
                        status_code = 403 if "own" in vis_err.lower() else 400
                        self.send_json(status_code, {"error": vis_err})
                        return
                    results_published = 1 if body.get("results_published", True) else 0
                    passing_pct = max(0, min(100, int(body.get("passing_percentage", 50))))
                    access_code = str(body.get("access_code", "")).strip()[:32]
                    pool_count = max(0, min(200, int(body.get("pool_count", 0) or 0)))
                    weights = body.get("weights") or {}
                    thresholds = body.get("risk_thresholds") or {}
                    low_max = max(0, int(thresholds.get("low_max", 5)))
                    med_max = max(low_max + 1, int(thresholds.get("medium_max", 12)))
                    if len(title) < 3 or duration < 1 or duration > 360 or max_violations < 1 or max_violations > 20:
                        self.send_json(400, {"error": "Invalid exam title, duration, or violation limit"})
                        return
                    cur = conn.execute(
                        """
                        INSERT INTO exams (
                            title, subject, description, duration_minutes, start_time, end_time,
                            max_violations, require_webcam, weight_tab_switch, weight_exit_fullscreen,
                            weight_no_face, weight_multiple_faces, weight_copy_paste, weight_face_mismatch,
                            proctoring_config_json, visibility_mode, risk_low_max, risk_medium_max,
                            results_published, passing_percentage, access_code, pool_count, created_by, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            title,
                            exam_subject,
                            description,
                            duration,
                            parse_iso(start_time).isoformat(),
                            parse_iso(end_time).isoformat(),
                            max_violations,
                            require_webcam,
                            max(0, int(weights.get("tab_switch", 3))),
                            max(0, int(weights.get("exit_fullscreen", 3))),
                            max(0, int(weights.get("no_face", 2))),
                            max(0, int(weights.get("multiple_faces", 4))),
                            max(0, int(weights.get("copy_paste", 1))),
                            max(0, int(weights.get("face_mismatch", 4))),
                            json.dumps(proctoring_config),
                            visibility_mode,
                            low_max,
                            med_max,
                            results_published,
                            passing_pct,
                            access_code,
                            pool_count,
                            user["id"],
                            iso_now(),
                        ),
                    )
                    new_exam_id = int(cur.lastrowid)
                    for cid in class_ids:
                        conn.execute(
                            "INSERT OR IGNORE INTO exam_classes (exam_id, class_id) VALUES (?, ?)",
                            (new_exam_id, cid),
                        )
                    record_audit_log(conn, user, "exam_created", "exam", new_exam_id, f"Created exam '{title}'")
                    conn.commit()
                    created = conn.execute("SELECT * FROM exams WHERE id = ?", (new_exam_id,)).fetchone()
                    assigned_map = get_exams_assigned_classes_map(conn, [new_exam_id], include_join_codes=True)
                    self.send_json(
                        201,
                        {
                            "exam": serialize_exam(
                                created,
                                0,
                                user["name"],
                                0,
                                include_secret=True,
                                assigned_classes=assigned_map.get(new_exam_id, []),
                            )
                        },
                    )
                    return

                m = re.fullmatch(r"/api/exams/(\d+)/clone", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    exam_id = int(m.group(1))
                    src = conn.execute("SELECT * FROM exams WHERE id = ?", (exam_id,)).fetchone()
                    if not src:
                        self.send_json(404, {"error": "Exam not found"})
                        return
                    new_title = f"{src['title']} (Copy)"
                    src_keys = src.keys()
                    src_cfg = parse_proctoring_config(
                        src["proctoring_config_json"] if "proctoring_config_json" in src_keys else "{}"
                    )
                    src_w_mismatch = (
                        int(src["weight_face_mismatch"])
                        if "weight_face_mismatch" in src_keys and src["weight_face_mismatch"] is not None
                        else 4
                    )
                    src_vis_mode = (
                        src["visibility_mode"]
                        if "visibility_mode" in src_keys and src["visibility_mode"] in ("all", "classes")
                        else "all"
                    )
                    cur = conn.execute(
                        """
                        INSERT INTO exams (
                            title, subject, description, duration_minutes, start_time, end_time,
                            max_violations, require_webcam, weight_tab_switch, weight_exit_fullscreen,
                            weight_no_face, weight_multiple_faces, weight_copy_paste, weight_face_mismatch,
                            proctoring_config_json, visibility_mode, risk_low_max, risk_medium_max, results_published,
                            passing_percentage, access_code, pool_count, created_by, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            new_title,
                            normalize_subject(src["subject"] if "subject" in src_keys else ""),
                            src["description"],
                            src["duration_minutes"],
                            src["start_time"],
                            src["end_time"],
                            src["max_violations"],
                            src["require_webcam"],
                            src["weight_tab_switch"],
                            src["weight_exit_fullscreen"],
                            src["weight_no_face"],
                            src["weight_multiple_faces"],
                            src["weight_copy_paste"],
                            src_w_mismatch,
                            json.dumps(src_cfg),
                            src_vis_mode,
                            src["risk_low_max"],
                            src["risk_medium_max"],
                            src["results_published"],
                            src["passing_percentage"],
                            src["access_code"] or "",
                            int(src["pool_count"] or 0),
                            user["id"],
                            iso_now(),
                        ),
                    )
                    new_exam_id = int(cur.lastrowid)
                    if src_vis_mode == "classes":
                        src_class_rows = conn.execute(
                            "SELECT class_id FROM exam_classes WHERE exam_id = ?", (exam_id,)
                        ).fetchall()
                        for sc in src_class_rows:
                            conn.execute(
                                "INSERT OR IGNORE INTO exam_classes (exam_id, class_id) VALUES (?, ?)",
                                (new_exam_id, sc["class_id"]),
                            )
                    q_rows = conn.execute("SELECT * FROM questions WHERE exam_id = ? ORDER BY id ASC", (exam_id,)).fetchall()
                    total_marks = 0
                    for q in q_rows:
                        total_marks += int(q["marks"] or 1)
                        conn.execute(
                            """
                            INSERT INTO questions (
                                exam_id, question_type, text, options_json, correct_option,
                                accepted_answers_json, marks, subject, topic, difficulty
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                new_exam_id,
                                q["question_type"],
                                q["text"],
                                q["options_json"],
                                q["correct_option"],
                                q["accepted_answers_json"],
                                q["marks"],
                                normalize_subject(q["subject"] if "subject" in q.keys() else ""),
                                q["topic"],
                                q["difficulty"],
                            ),
                        )
                    record_audit_log(conn, user, "exam_cloned", "exam", new_exam_id, f"Cloned exam #{exam_id} into '{new_title}'")
                    conn.commit()
                    created = conn.execute("SELECT * FROM exams WHERE id = ?", (new_exam_id,)).fetchone()
                    assigned_map = get_exams_assigned_classes_map(conn, [new_exam_id], include_join_codes=True)
                    self.send_json(
                        201,
                        {
                            "exam": serialize_exam(
                                created,
                                len(q_rows),
                                user["name"],
                                total_marks,
                                include_secret=True,
                                assigned_classes=assigned_map.get(new_exam_id, []),
                            )
                        },
                    )
                    return

                m = re.fullmatch(r"/api/exams/(\d+)/publish-results", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    exam_id = int(m.group(1))
                    exam = conn.execute("SELECT * FROM exams WHERE id = ?", (exam_id,)).fetchone()
                    if not exam:
                        self.send_json(404, {"error": "Exam not found"})
                        return
                    conn.execute("UPDATE exams SET results_published = 1 WHERE id = ?", (exam_id,))
                    att_rows = conn.execute(
                        "SELECT DISTINCT user_id FROM attempts WHERE exam_id = ? AND status != 'in_progress'",
                        (exam_id,),
                    ).fetchall()
                    for ar in att_rows:
                        create_notification(
                            conn,
                            ar["user_id"],
                            "Exam Results Published",
                            f"Your graded result and review for '{exam['title']}' are now available.",
                            exam_id,
                        )
                    record_audit_log(
                        conn,
                        user,
                        "results_published",
                        "exam",
                        exam_id,
                        f"Published results for '{exam['title']}' ({len(att_rows)} students notified)",
                    )
                    conn.commit()
                    self.send_json(200, {"ok": True, "notified_count": len(att_rows)})
                    return

                m = re.fullmatch(r"/api/exams/(\d+)/import-bank", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    exam_id = int(m.group(1))
                    if not conn.execute("SELECT id FROM exams WHERE id = ?", (exam_id,)).fetchone():
                        self.send_json(404, {"error": "Exam not found"})
                        return
                    raw_ids = body.get("bank_ids")
                    if not isinstance(raw_ids, list) or not raw_ids:
                        self.send_json(400, {"error": "Select at least one Question Bank item"})
                        return
                    imported = []
                    for bid in raw_ids:
                        row = conn.execute("SELECT * FROM question_bank WHERE id = ?", (int(bid),)).fetchone()
                        if not row:
                            continue
                        cur = conn.execute(
                            """
                            INSERT INTO questions (
                                exam_id, question_type, text, options_json, correct_option,
                                accepted_answers_json, marks, subject, topic, difficulty
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                exam_id,
                                row["question_type"],
                                row["text"],
                                row["options_json"],
                                row["correct_option"],
                                row["accepted_answers_json"],
                                row["marks"],
                                normalize_subject(row["subject"] if "subject" in row.keys() else ""),
                                row["topic"],
                                row["difficulty"],
                            ),
                        )
                        q_row = conn.execute("SELECT * FROM questions WHERE id = ?", (cur.lastrowid,)).fetchone()
                        imported.append(serialize_question(q_row))
                    conn.commit()
                    self.send_json(201, {"imported": imported})
                    return

                m = re.fullmatch(r"/api/exams/(\d+)/questions", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    exam_id = int(m.group(1))
                    exam_row = conn.execute("SELECT * FROM exams WHERE id = ?", (exam_id,)).fetchone()
                    if not exam_row:
                        self.send_json(404, {"error": "Exam not found"})
                        return
                    default_subj = normalize_subject(exam_row["subject"] if "subject" in exam_row.keys() else "")
                    parsed_q, err_msg = parse_question_payload(body, default_subject=default_subj)
                    if err_msg or not parsed_q:
                        self.send_json(400, {"error": err_msg or "Invalid question payload"})
                        return
                    cur = conn.execute(
                        """
                        INSERT INTO questions (
                            exam_id, question_type, text, options_json, correct_option,
                            accepted_answers_json, marks, subject, topic, difficulty
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            exam_id,
                            parsed_q["question_type"],
                            parsed_q["text"],
                            json.dumps(parsed_q["options"]),
                            parsed_q["correct_option"],
                            json.dumps(parsed_q["accepted_answers"]),
                            parsed_q["marks"],
                            parsed_q["subject"],
                            parsed_q["topic"],
                            parsed_q["difficulty"],
                        ),
                    )
                    if body.get("save_to_bank"):
                        conn.execute(
                            """
                            INSERT INTO question_bank (
                                question_type, text, options_json, correct_option, accepted_answers_json,
                                marks, subject, topic, difficulty, created_by, created_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                parsed_q["question_type"],
                                parsed_q["text"],
                                json.dumps(parsed_q["options"]),
                                parsed_q["correct_option"],
                                json.dumps(parsed_q["accepted_answers"]),
                                parsed_q["marks"],
                                parsed_q["subject"],
                                parsed_q["topic"],
                                parsed_q["difficulty"],
                                user["id"],
                                iso_now(),
                            ),
                        )
                    conn.commit()
                    q_row = conn.execute("SELECT * FROM questions WHERE id = ?", (cur.lastrowid,)).fetchone()
                    self.send_json(201, {"question": serialize_question(q_row)})
                    return

                m = re.fullmatch(r"/api/exams/(\d+)/start", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] != "student":
                        self.send_json(403, {"error": "Student login required to take exams"})
                        return
                    exam_id = int(m.group(1))
                    exam = conn.execute("SELECT * FROM exams WHERE id = ?", (exam_id,)).fetchone()
                    if not exam:
                        self.send_json(404, {"error": "Exam not found"})
                        return
                    if not student_can_access_exam(conn, user["id"], exam):
                        self.send_json(403, {"error": "This exam is restricted to enrolled class members. Join an assigned class first."})
                        return
                    now = utc_now()
                    if now < parse_iso(exam["start_time"]) or now > parse_iso(exam["end_time"]):
                        self.send_json(403, {"error": "This exam is outside its scheduled availability window"})
                        return

                    consented_camera = bool(body.get("consented_camera", False))
                    if bool(exam["require_webcam"]) and not consented_camera:
                        self.send_json(400, {"error": "Privacy consent is required before starting this webcam-proctored exam"})
                        return

                    existing = conn.execute(
                        "SELECT * FROM attempts WHERE user_id = ? AND exam_id = ?",
                        (user["id"], exam_id),
                    ).fetchone()
                    if existing:
                        conn.execute(
                            """
                            INSERT INTO exam_consents (user_id, exam_id, consented_camera, consented_at)
                            VALUES (?, ?, ?, ?)
                            ON CONFLICT(user_id, exam_id) DO UPDATE SET
                                consented_camera = excluded.consented_camera,
                                consented_at = excluded.consented_at
                            """,
                            (user["id"], exam_id, 1 if consented_camera else 0, iso_now()),
                        )
                        if existing["status"] != "in_progress":
                            conn.commit()
                            self.send_json(409, {"error": "You have already submitted this exam"})
                            return
                        remaining = compute_remaining_seconds(existing, exam["duration_minutes"])
                        if remaining <= 0:
                            finalize_attempt(conn, existing["id"], "time_expired")
                            self.send_json(409, {"error": "Your exam time has expired and your attempt was submitted"})
                            return
                        if not (existing["telemetry_key"] or "").strip():
                            conn.execute(
                                "UPDATE attempts SET telemetry_key = ? WHERE id = ?",
                                (secrets.token_hex(32), existing["id"]),
                            )
                            conn.commit()
                            attempt = conn.execute("SELECT * FROM attempts WHERE id = ?", (existing["id"],)).fetchone()
                        else:
                            conn.commit()
                            attempt = existing
                    else:
                        required_code = (exam["access_code"] or "").strip() if "access_code" in exam.keys() else ""
                        if required_code:
                            allowed_code, retry_after = check_rate_limit(
                                f"exam_code:{user['id']}:{exam_id}", 10, 300
                            )
                            if not allowed_code:
                                conn.rollback()
                                self.send_json(429, {"error": f"Too many invalid access codes. Try again in {retry_after}s."})
                                return
                            supplied_code = str(body.get("access_code", "")).strip()
                            if not hmac.compare_digest(supplied_code, required_code):
                                conn.rollback()
                                self.send_json(403, {"error": "Valid exam access code is required"})
                                return
                        conn.execute(
                            """
                            INSERT INTO exam_consents (user_id, exam_id, consented_camera, consented_at)
                            VALUES (?, ?, ?, ?)
                            ON CONFLICT(user_id, exam_id) DO UPDATE SET
                                consented_camera = excluded.consented_camera,
                                consented_at = excluded.consented_at
                            """,
                            (user["id"], exam_id, 1 if consented_camera else 0, iso_now()),
                        )
                        q_rows = conn.execute(
                            "SELECT id, question_type, marks, options_json FROM questions WHERE exam_id = ?",
                            (exam_id,),
                        ).fetchall()
                        if not q_rows:
                            self.send_json(400, {"error": "This exam does not have any questions yet"})
                            return
                        rng = secrets.SystemRandom()
                        q_list = list(q_rows)
                        pool_count = int(exam["pool_count"] or 0) if "pool_count" in exam.keys() else 0
                        if 0 < pool_count < len(q_list):
                            q_list = rng.sample(q_list, pool_count)
                        rng.shuffle(q_list)
                        order_data = []
                        total_marks = 0
                        for q in q_list:
                            total_marks += int(q["marks"] or 1)
                            q_type = q["question_type"] or "mcq"
                            if q_type == "mcq":
                                opt_indices = [0, 1, 2, 3]
                                rng.shuffle(opt_indices)
                            elif q_type == "true_false":
                                opt_indices = [0, 1]
                            else:
                                opt_indices = []
                            order_data.append({"question_id": q["id"], "option_order": opt_indices})
                        telemetry_key = secrets.token_hex(32)
                        cur = conn.execute(
                            """
                            INSERT INTO attempts (
                                user_id, exam_id, question_order_json, start_time,
                                status, total_marks, telemetry_key, last_event_seq
                            ) VALUES (?, ?, ?, ?, 'in_progress', ?, ?, 0)
                            """,
                            (user["id"], exam_id, json.dumps(order_data), iso_now(), total_marks, telemetry_key),
                        )
                        conn.commit()
                        attempt = conn.execute("SELECT * FROM attempts WHERE id = ?", (cur.lastrowid,)).fetchone()

                    order_data = json.loads(attempt["question_order_json"])
                    ans_rows = conn.execute(
                        "SELECT question_id, chosen_option, chosen_text FROM answers WHERE attempt_id = ?",
                        (attempt["id"],),
                    ).fetchall()
                    saved_original = {a["question_id"]: a["chosen_option"] for a in ans_rows}
                    saved_text_map = {a["question_id"]: a["chosen_text"] for a in ans_rows if a["chosen_text"]}

                    shuffled_questions = []
                    saved_display_answers: dict[int, int] = {}
                    saved_text_answers: dict[int, str] = {}
                    for entry in order_data:
                        q = conn.execute(
                            "SELECT id, question_type, text, options_json, marks FROM questions WHERE id = ?",
                            (entry["question_id"],),
                        ).fetchone()
                        if not q:
                            continue
                        q_type = q["question_type"] or "mcq"
                        orig_opts = json.loads(q["options_json"])
                        opt_order = entry["option_order"]
                        display_opts = [orig_opts[i] for i in opt_order] if opt_order else orig_opts
                        shuffled_questions.append(
                            {
                                "id": q["id"],
                                "question_type": q_type,
                                "text": q["text"],
                                "options": display_opts,
                                "marks": int(q["marks"] or 1),
                            }
                        )
                        if q_type == "short_answer":
                            if q["id"] in saved_text_map:
                                saved_text_answers[q["id"]] = saved_text_map[q["id"]]
                        elif q["id"] in saved_original:
                            orig_choice = saved_original[q["id"]]
                            if orig_choice in opt_order:
                                saved_display_answers[q["id"]] = opt_order.index(orig_choice)

                    exam_proctoring_config = parse_proctoring_config(
                        exam["proctoring_config_json"] if "proctoring_config_json" in exam.keys() else "{}"
                    )
                    registered_descriptor = (
                        load_stored_face_descriptor(user["face_descriptor_json"])
                        if "face_descriptor_json" in user.keys()
                        else None
                    )
                    self.send_json(
                        200,
                        {
                            "attempt": {
                                "id": attempt["id"],
                                "exam_id": exam_id,
                                "exam_title": exam["title"],
                                "duration_minutes": exam["duration_minutes"],
                                "remaining_seconds": compute_remaining_seconds(attempt, exam["duration_minutes"]),
                                "max_violations": exam["max_violations"],
                                "violation_count": attempt["violation_count"],
                                "require_webcam": bool(exam["require_webcam"]),
                                "proctoring_config": exam_proctoring_config,
                                "registered_face_descriptor": registered_descriptor,
                                "telemetry_key": attempt["telemetry_key"],
                                "next_event_seq": int(attempt["last_event_seq"] or 0) + 1,
                            },
                            "questions": shuffled_questions,
                            "saved_answers": saved_display_answers,
                            "saved_text_answers": saved_text_answers,
                        },
                    )
                    return

                m = re.fullmatch(r"/api/attempts/(\d+)/heartbeat", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] != "student":
                        self.send_json(403, {"error": "Student login required"})
                        return
                    attempt_id = int(m.group(1))
                    attempt = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
                    if not attempt or attempt["user_id"] != user["id"]:
                        self.send_json(404, {"error": "Attempt not found"})
                        return
                    if attempt["status"] != "in_progress":
                        self.send_json(
                            200,
                            {
                                "remaining_seconds": 0,
                                "server_time": iso_now(),
                                "status": attempt["status"],
                            },
                        )
                        return
                    exam = conn.execute("SELECT * FROM exams WHERE id = ?", (attempt["exam_id"],)).fetchone()
                    remaining = compute_remaining_seconds(attempt, exam["duration_minutes"])
                    if remaining <= 0:
                        closed = finalize_attempt(conn, attempt_id, "time_expired")
                        self.send_json(
                            200,
                            {
                                "remaining_seconds": 0,
                                "server_time": iso_now(),
                                "status": closed["status"],
                            },
                        )
                        return
                    self.send_json(
                        200,
                        {
                            "remaining_seconds": remaining,
                            "server_time": iso_now(),
                            "status": "in_progress",
                        },
                    )
                    return

                m = re.fullmatch(r"/api/attempts/(\d+)/answer", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] != "student":
                        self.send_json(403, {"error": "Student login required"})
                        return
                    attempt_id = int(m.group(1))
                    attempt = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
                    if not attempt or attempt["user_id"] != user["id"]:
                        self.send_json(404, {"error": "Attempt not found"})
                        return
                    if attempt["status"] != "in_progress":
                        self.send_json(409, {"error": "Attempt is already closed"})
                        return
                    exam = conn.execute("SELECT * FROM exams WHERE id = ?", (attempt["exam_id"],)).fetchone()
                    start_dt = parse_iso(attempt["start_time"])
                    if utc_now() > start_dt + timedelta(minutes=exam["duration_minutes"], seconds=5):
                        closed = finalize_attempt(conn, attempt_id, "time_expired")
                        self.send_json(
                            408,
                            {
                                "error": "Exam time expired",
                                "auto_submitted": True,
                                "attempt_status": closed["status"],
                            },
                        )
                        return

                    question_id = int(body.get("question_id", 0))
                    order_data = json.loads(attempt["question_order_json"])
                    entry = next((e for e in order_data if e["question_id"] == question_id), None)
                    if not entry:
                        self.send_json(400, {"error": "Question does not belong to this attempt"})
                        return
                    q = conn.execute("SELECT * FROM questions WHERE id = ?", (question_id,)).fetchone()
                    if not q:
                        self.send_json(404, {"error": "Question not found"})
                        return

                    q_type = q["question_type"] or "mcq"
                    if q_type == "short_answer":
                        chosen_text = str(body.get("chosen_text", ""))[:1000]
                        conn.execute(
                            """
                            INSERT INTO answers (attempt_id, question_id, chosen_option, chosen_text)
                            VALUES (?, ?, 0, ?)
                            ON CONFLICT(attempt_id, question_id) DO UPDATE SET chosen_text = excluded.chosen_text
                            """,
                            (attempt_id, question_id, chosen_text),
                        )
                    else:
                        display_option = int(body.get("display_option", -1))
                        opt_order = entry["option_order"]
                        if display_option < 0 or display_option >= len(opt_order):
                            self.send_json(400, {"error": "Invalid option index"})
                            return
                        original_option = opt_order[display_option]
                        conn.execute(
                            """
                            INSERT INTO answers (attempt_id, question_id, chosen_option, chosen_text)
                            VALUES (?, ?, ?, '')
                            ON CONFLICT(attempt_id, question_id) DO UPDATE SET chosen_option = excluded.chosen_option
                            """,
                            (attempt_id, question_id, original_option),
                        )
                    conn.commit()
                    self.send_json(
                        200,
                        {
                            "ok": True,
                            "remaining_seconds": compute_remaining_seconds(attempt, exam["duration_minutes"]),
                        },
                    )
                    return

                m = re.fullmatch(r"/api/attempts/(\d+)/review", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    attempt_id = int(m.group(1))
                    attempt = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
                    if not attempt:
                        self.send_json(404, {"error": "Attempt not found"})
                        return
                    decision = str(body.get("review_decision", attempt["review_decision"] or "pending")).strip().lower()
                    if decision not in ("pending", "cleared", "confirmed_violation"):
                        self.send_json(400, {"error": "Invalid review decision"})
                        return
                    note = str(body.get("reviewer_note", "")).strip()[:500]
                    question_grades = body.get("question_grades")
                    if isinstance(question_grades, list):
                        for item in question_grades:
                            if not isinstance(item, dict):
                                continue
                            qid = int(item.get("question_id", 0))
                            q_row = conn.execute(
                                "SELECT id, marks FROM questions WHERE id = ? AND exam_id = ?",
                                (qid, attempt["exam_id"]),
                            ).fetchone()
                            if not q_row:
                                continue
                            raw_marks = item.get("awarded_marks")
                            if raw_marks is None:
                                continue
                            awarded = max(0, min(int(q_row["marks"] or 1), int(raw_marks)))
                            conn.execute(
                                """
                                INSERT INTO answers (attempt_id, question_id, chosen_option, chosen_text, awarded_marks)
                                VALUES (?, ?, 0, '', ?)
                                ON CONFLICT(attempt_id, question_id) DO UPDATE SET awarded_marks = excluded.awarded_marks
                                """,
                                (attempt_id, qid, awarded),
                            )

                    score, total_marks = recalculate_attempt_score(conn, attempt_id)
                    if body.get("void_score"):
                        score = 0
                    flagged = int(attempt["flagged_suspicious"])
                    if decision == "cleared":
                        flagged = 0
                    elif decision == "confirmed_violation":
                        flagged = 1

                    conn.execute(
                        """
                        UPDATE attempts
                        SET score = ?, total_marks = ?, flagged_suspicious = ?,
                            review_decision = ?, reviewer_note = ?, reviewed_at = ?, reviewed_by = ?
                        WHERE id = ?
                        """,
                        (score, total_marks, flagged, decision, note, iso_now(), user["id"], attempt_id),
                    )
                    exam = conn.execute("SELECT title, results_published FROM exams WHERE id = ?", (attempt["exam_id"],)).fetchone()
                    if exam and exam["results_published"]:
                        create_notification(
                            conn,
                            attempt["user_id"],
                            "Attempt Reviewed by Instructor",
                            f"Your submission for '{exam['title']}' has been reviewed ({decision.replace('_', ' ')}).",
                            attempt["exam_id"],
                        )
                    record_audit_log(
                        conn,
                        user,
                        "attempt_reviewed",
                        "attempt",
                        attempt_id,
                        f"Set review_decision={decision}, score={score}/{total_marks} on attempt #{attempt_id}",
                    )
                    conn.commit()
                    self.send_json(
                        200,
                        {
                            "ok": True,
                            "score": score,
                            "total_marks": total_marks,
                            "review_decision": decision,
                            "flagged_suspicious": bool(flagged),
                        },
                    )
                    return

                m = re.fullmatch(r"/api/attempts/(\d+)/violation", path)
                if m:
                    attempt_id = int(m.group(1))
                    allowed, retry_after = check_rate_limit(f"viol:{self.client_ip()}:{attempt_id}", 40, 60)
                    if not allowed:
                        self.send_json(429, {"error": f"Too many telemetry events. Retry in {retry_after}s."})
                        return
                    user = self.authenticate(conn)
                    if not user or user["role"] != "student":
                        self.send_json(403, {"error": "Student login required"})
                        return
                    attempt = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
                    if not attempt:
                        self.send_json(404, {"error": "Attempt not found"})
                        return
                    if attempt["user_id"] != user["id"]:
                        self.send_json(403, {"error": "Attempt belongs to another student"})
                        return
                    if attempt["status"] != "in_progress":
                        self.send_json(
                            200,
                            {
                                "violation_count": attempt["violation_count"],
                                "auto_submitted": True,
                                "status": attempt["status"],
                            },
                        )
                        return
                    v_type = str(body.get("type", "")).strip()
                    detail = str(body.get("detail", "")).strip()[:200]
                    if v_type not in (
                        "tab_switch",
                        "window_blur",
                        "exit_fullscreen",
                        "copy_paste",
                        "no_face",
                        "multiple_faces",
                        "face_mismatch",
                    ):
                        self.send_json(400, {"error": "Unknown violation type"})
                        return

                    exam = conn.execute("SELECT * FROM exams WHERE id = ?", (attempt["exam_id"],)).fetchone()
                    proctoring_cfg = parse_proctoring_config(
                        exam["proctoring_config_json"] if "proctoring_config_json" in exam.keys() else "{}"
                    )
                    if not is_violation_feature_enabled(v_type, proctoring_cfg, bool(exam["require_webcam"])):
                        self.send_json(
                            400,
                            {"error": f"Cheat detection feature '{v_type}' is disabled for this exam"},
                        )
                        return

                    ok_sig, sig_err = verify_signed_telemetry(
                        conn,
                        attempt,
                        v_type,
                        body.get("seq"),
                        body.get("client_ts"),
                        body.get("nonce"),
                        self.headers.get("X-Event-Signature"),
                    )
                    if not ok_sig:
                        conn.rollback()
                        self.send_json(400, {"error": sig_err or "Invalid telemetry signature"})
                        return

                    retention_until = (utc_now() + timedelta(days=FLAGGED_RETENTION_DAYS)).isoformat()
                    weight = record_violation_and_check(
                        conn,
                        attempt_id,
                        exam,
                        v_type,
                        detail,
                        retention_until=retention_until,
                    )
                    updated = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
                    chances_left = max(0, exam["max_violations"] - updated["violation_count"])
                    self.send_json(
                        200,
                        {
                            "violation_count": updated["violation_count"],
                            "max_violations": exam["max_violations"],
                            "chances_left": chances_left,
                            "weight": weight,
                            "deduplicated": weight == 0,
                            "risk_score": updated["risk_score"],
                            "risk_level": updated["risk_level"],
                            "auto_submitted": updated["status"] != "in_progress",
                            "status": updated["status"],
                            "retention_expires_at": retention_until,
                            "retention_days": FLAGGED_RETENTION_DAYS,
                        },
                    )
                    return

                m = re.fullmatch(r"/api/attempts/(\d+)/snapshot", path)
                if m:
                    self.send_json(
                        410,
                        {
                            "error": "Periodic snapshot uploads are disabled for privacy. Only violation frames may be uploaded via /violation_frame."
                        },
                    )
                    return

                m = re.fullmatch(r"/api/attempts/(\d+)/submit", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] != "student":
                        self.send_json(403, {"error": "Student login required"})
                        return
                    attempt_id = int(m.group(1))
                    attempt = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
                    if not attempt or attempt["user_id"] != user["id"]:
                        self.send_json(404, {"error": "Attempt not found"})
                        return
                    if attempt["status"] != "in_progress":
                        self.send_json(200, {"status": attempt["status"], "attempt_id": attempt_id})
                        return
                    exam = conn.execute("SELECT * FROM exams WHERE id = ?", (attempt["exam_id"],)).fetchone()
                    start_dt = parse_iso(attempt["start_time"])
                    status = (
                        "time_expired"
                        if utc_now() > start_dt + timedelta(minutes=exam["duration_minutes"], seconds=10)
                        else "submitted"
                    )
                    finalized = finalize_attempt(conn, attempt_id, status)
                    self.send_json(
                        200,
                        {
                            "attempt_id": finalized["id"],
                            "status": finalized["status"],
                            "score": finalized["score"],
                            "total_marks": finalized["total_marks"],
                        },
                    )
                    return

                self.send_json(404, {"error": "Not found"})
            finally:
                conn.close()

    def do_PUT(self) -> None:
        if not self.check_mutation_csrf():
            self.send_json(403, {"error": "CSRF check failed"})
            return
        path = urlparse(self.path).path
        body = self.read_json_body()
        if body is None:
            return

        with DB_LOCK:
            conn = get_conn()
            try:
                if path == "/api/auth/profile":
                    user = self.authenticate(conn)
                    if not user:
                        self.send_json(401, {"error": "Unauthorized"})
                        return
                    name = str(body.get("name", user["name"])).strip()
                    if len(name) < 2 or len(name) > 100:
                        self.send_json(400, {"error": "Full name must be between 2 and 100 characters"})
                        return
                    department = str(body.get("department", user["department"] or "")).strip()[:80]
                    student_id = str(body.get("student_id", user["student_id"] or "")).strip()[:40]
                    bio = str(body.get("bio", user["bio"] or "")).strip()[:300]
                    prefs_raw = body.get("preferences")
                    merged_prefs = (
                        parse_user_preferences(prefs_raw)
                        if isinstance(prefs_raw, dict)
                        else parse_user_preferences(user["preferences_json"])
                    )
                    conn.execute(
                        """
                        UPDATE users
                        SET name = ?, department = ?, student_id = ?, bio = ?, preferences_json = ?
                        WHERE id = ?
                        """,
                        (name, department, student_id, bio, json.dumps(merged_prefs), user["id"]),
                    )
                    updated = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
                    record_audit_log(
                        conn,
                        updated,
                        "profile_updated",
                        "user",
                        user["id"],
                        f"Updated profile & workspace preferences for {updated['email']}",
                    )
                    conn.commit()
                    self.send_json(200, {"user": serialize_user(updated)})
                    return

                m = re.fullmatch(r"/api/admin/users/(\d+)/role", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] != "admin":
                        self.send_json(403, {"error": "Admin access required"})
                        return
                    target_id = int(m.group(1))
                    role = str(body.get("role", "")).strip().lower()
                    if role not in ("admin", "teacher", "student"):
                        self.send_json(400, {"error": "Invalid role"})
                        return
                    if target_id == user["id"] and role != "admin":
                        self.send_json(400, {"error": "Cannot demote your own active Admin account"})
                        return
                    conn.execute("UPDATE users SET role = ? WHERE id = ?", (role, target_id))
                    updated = conn.execute("SELECT * FROM users WHERE id = ?", (target_id,)).fetchone()
                    if not updated:
                        self.send_json(404, {"error": "User not found"})
                        return
                    record_audit_log(
                        conn,
                        user,
                        "role_updated",
                        "user",
                        target_id,
                        f"Updated {updated['email']} role to {role}",
                    )
                    conn.commit()
                    self.send_json(200, {"user": serialize_user(updated)})
                    return

                m = re.fullmatch(r"/api/classes/(\d+)", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    cls_id = int(m.group(1))
                    existing_cls = conn.execute("SELECT * FROM classes WHERE id = ?", (cls_id,)).fetchone()
                    if not existing_cls:
                        self.send_json(404, {"error": "Class not found"})
                        return
                    if user["role"] == "teacher" and existing_cls["teacher_id"] != user["id"]:
                        self.send_json(403, {"error": "You can only edit your own classes"})
                        return
                    cls_name = str(body.get("name", existing_cls["name"])).strip()[:100]
                    if len(cls_name) < 2:
                        self.send_json(400, {"error": "Class name must be at least 2 characters"})
                        return
                    cls_subject = normalize_subject(body.get("subject", existing_cls["subject"]))
                    cls_section = str(body.get("section", existing_cls["section"] or "")).strip()[:60]
                    cls_desc = str(body.get("description", existing_cls["description"] or "")).strip()[:300]
                    join_code = existing_cls["join_code"]
                    if body.get("regenerate_code"):
                        join_code = generate_class_join_code(conn)
                    conn.execute(
                        """
                        UPDATE classes
                        SET name = ?, subject = ?, section = ?, description = ?, join_code = ?
                        WHERE id = ?
                        """,
                        (cls_name, cls_subject, cls_section, cls_desc, join_code, cls_id),
                    )
                    record_audit_log(
                        conn,
                        user,
                        "class_updated",
                        "class",
                        cls_id,
                        f"Updated class '{cls_name}'",
                    )
                    conn.commit()
                    updated_cls = conn.execute("SELECT * FROM classes WHERE id = ?", (cls_id,)).fetchone()
                    self.send_json(200, {"class": serialize_class(conn, updated_cls, include_roster=True)})
                    return

                m = re.fullmatch(r"/api/exams/(\d+)", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    exam_id = int(m.group(1))
                    existing = conn.execute("SELECT * FROM exams WHERE id = ?", (exam_id,)).fetchone()
                    if not existing:
                        self.send_json(404, {"error": "Exam not found"})
                        return
                    title = str(body.get("title", existing["title"])).strip()
                    exam_subject = normalize_subject(
                        body.get("subject", existing["subject"] if "subject" in existing.keys() else "")
                    )
                    description = str(body.get("description", existing["description"])).strip()
                    duration = int(body.get("duration_minutes", existing["duration_minutes"]))
                    start_time = str(body.get("start_time", existing["start_time"])).strip()
                    end_time = str(body.get("end_time", existing["end_time"])).strip()
                    max_violations = int(body.get("max_violations", existing["max_violations"]))
                    require_webcam = (
                        1 if body.get("require_webcam", bool(existing["require_webcam"])) else 0
                    )
                    results_published = (
                        1 if body.get("results_published", bool(existing["results_published"])) else 0
                    )
                    passing_pct = max(
                        0,
                        min(100, int(body.get("passing_percentage", existing["passing_percentage"] or 50))),
                    )
                    access_code = str(
                        body.get("access_code", existing["access_code"] if "access_code" in existing.keys() else "")
                    ).strip()[:32]
                    pool_count = max(
                        0,
                        min(200, int(body.get("pool_count", existing["pool_count"] if "pool_count" in existing.keys() else 0) or 0)),
                    )
                    weights = body.get("weights") or {}
                    existing_keys = existing.keys()
                    w_tab = max(0, int(weights.get("tab_switch", existing["weight_tab_switch"])))
                    w_fs = max(0, int(weights.get("exit_fullscreen", existing["weight_exit_fullscreen"])))
                    w_nf = max(0, int(weights.get("no_face", existing["weight_no_face"])))
                    w_mf = max(0, int(weights.get("multiple_faces", existing["weight_multiple_faces"])))
                    w_cp = max(0, int(weights.get("copy_paste", existing["weight_copy_paste"])))
                    existing_w_mm = (
                        int(existing["weight_face_mismatch"])
                        if "weight_face_mismatch" in existing_keys and existing["weight_face_mismatch"] is not None
                        else 4
                    )
                    w_mm = max(0, int(weights.get("face_mismatch", existing_w_mm)))
                    existing_cfg = parse_proctoring_config(
                        existing["proctoring_config_json"] if "proctoring_config_json" in existing_keys else "{}"
                    )
                    proctoring_config = (
                        parse_proctoring_config(body.get("proctoring_config"), base=existing_cfg)
                        if "proctoring_config" in body
                        else existing_cfg
                    )
                    existing_vis = (
                        existing["visibility_mode"]
                        if "visibility_mode" in existing_keys and existing["visibility_mode"] in ("all", "classes")
                        else "all"
                    )
                    existing_class_ids = [
                        int(r["class_id"])
                        for r in conn.execute("SELECT class_id FROM exam_classes WHERE exam_id = ?", (exam_id,)).fetchall()
                    ]
                    if "visibility_mode" in body or "class_ids" in body:
                        visibility_mode, class_ids, vis_err = validate_exam_class_assignment(
                            conn,
                            user,
                            body.get("visibility_mode", existing_vis),
                            body.get("class_ids", existing_class_ids),
                        )
                        if vis_err:
                            status_code = 403 if "own" in vis_err.lower() else 400
                            self.send_json(status_code, {"error": vis_err})
                            return
                        update_classes = True
                    else:
                        visibility_mode = existing_vis
                        class_ids = existing_class_ids
                        update_classes = False
                    thresholds = body.get("risk_thresholds") or {}
                    low_max = max(0, int(thresholds.get("low_max", existing["risk_low_max"])))
                    med_max = max(low_max + 1, int(thresholds.get("medium_max", existing["risk_medium_max"])))
                    if len(title) < 3 or duration < 1 or duration > 360 or max_violations < 1 or max_violations > 20:
                        self.send_json(400, {"error": "Invalid exam parameters"})
                        return
                    conn.execute(
                        """
                        UPDATE exams SET
                            title = ?, subject = ?, description = ?, duration_minutes = ?,
                            start_time = ?, end_time = ?, max_violations = ?,
                            require_webcam = ?, weight_tab_switch = ?, weight_exit_fullscreen = ?,
                            weight_no_face = ?, weight_multiple_faces = ?, weight_copy_paste = ?,
                            weight_face_mismatch = ?, proctoring_config_json = ?,
                            visibility_mode = ?, risk_low_max = ?, risk_medium_max = ?,
                            results_published = ?, passing_percentage = ?,
                            access_code = ?, pool_count = ?
                        WHERE id = ?
                        """,
                        (
                            title,
                            exam_subject,
                            description,
                            duration,
                            parse_iso(start_time).isoformat(),
                            parse_iso(end_time).isoformat(),
                            max_violations,
                            require_webcam,
                            w_tab,
                            w_fs,
                            w_nf,
                            w_mf,
                            w_cp,
                            w_mm,
                            json.dumps(proctoring_config),
                            visibility_mode,
                            low_max,
                            med_max,
                            results_published,
                            passing_pct,
                            access_code,
                            pool_count,
                            exam_id,
                        ),
                    )
                    if update_classes:
                        conn.execute("DELETE FROM exam_classes WHERE exam_id = ?", (exam_id,))
                        for cid in class_ids:
                            conn.execute(
                                "INSERT OR IGNORE INTO exam_classes (exam_id, class_id) VALUES (?, ?)",
                                (exam_id, cid),
                            )
                    record_audit_log(conn, user, "exam_updated", "exam", exam_id, f"Updated exam '{title}'")
                    conn.commit()
                    updated = conn.execute(
                        """
                        SELECT e.*, u.name AS creator_name,
                            (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) AS q_count,
                            (SELECT COALESCE(SUM(q.marks), 0) FROM questions q WHERE q.exam_id = e.id) AS total_marks
                        FROM exams e LEFT JOIN users u ON u.id = e.created_by WHERE e.id = ?
                        """,
                        (exam_id,),
                    ).fetchone()
                    assigned_map = get_exams_assigned_classes_map(conn, [exam_id], include_join_codes=True)
                    self.send_json(
                        200,
                        {
                            "exam": serialize_exam(
                                updated,
                                int(updated["q_count"]),
                                updated["creator_name"],
                                int(updated["total_marks"] or 0),
                                include_secret=True,
                                assigned_classes=assigned_map.get(exam_id, []),
                            )
                        },
                    )
                    return

                m = re.fullmatch(r"/api/question-bank/(\d+)", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    b_id = int(m.group(1))
                    existing_qb = conn.execute("SELECT * FROM question_bank WHERE id = ?", (b_id,)).fetchone()
                    if not existing_qb:
                        self.send_json(404, {"error": "Question bank item not found"})
                        return
                    default_subj = normalize_subject(existing_qb["subject"] if "subject" in existing_qb.keys() else "")
                    parsed_q, err_msg = parse_question_payload(body, default_subject=default_subj)
                    if err_msg or not parsed_q:
                        self.send_json(400, {"error": err_msg or "Invalid question payload"})
                        return
                    conn.execute(
                        """
                        UPDATE question_bank SET
                            question_type = ?, text = ?, options_json = ?, correct_option = ?,
                            accepted_answers_json = ?, marks = ?, subject = ?, topic = ?, difficulty = ?
                        WHERE id = ?
                        """,
                        (
                            parsed_q["question_type"],
                            parsed_q["text"],
                            json.dumps(parsed_q["options"]),
                            parsed_q["correct_option"],
                            json.dumps(parsed_q["accepted_answers"]),
                            parsed_q["marks"],
                            parsed_q["subject"],
                            parsed_q["topic"],
                            parsed_q["difficulty"],
                            b_id,
                        ),
                    )
                    conn.commit()
                    updated = conn.execute(
                        "SELECT qb.*, u.name AS creator_name FROM question_bank qb LEFT JOIN users u ON u.id = qb.created_by WHERE qb.id = ?",
                        (b_id,),
                    ).fetchone()
                    self.send_json(200, {"item": serialize_bank_item(updated)})
                    return

                m = re.fullmatch(r"/api/questions/(\d+)", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    q_id = int(m.group(1))
                    q = conn.execute("SELECT * FROM questions WHERE id = ?", (q_id,)).fetchone()
                    if not q:
                        self.send_json(404, {"error": "Question not found"})
                        return
                    default_subj = normalize_subject(q["subject"] if "subject" in q.keys() else "")
                    parsed_q, err_msg = parse_question_payload(body, default_subject=default_subj)
                    if err_msg or not parsed_q:
                        self.send_json(400, {"error": err_msg or "Invalid question payload"})
                        return
                    conn.execute(
                        """
                        UPDATE questions SET
                            question_type = ?, text = ?, options_json = ?, correct_option = ?,
                            accepted_answers_json = ?, marks = ?, subject = ?, topic = ?, difficulty = ?
                        WHERE id = ?
                        """,
                        (
                            parsed_q["question_type"],
                            parsed_q["text"],
                            json.dumps(parsed_q["options"]),
                            parsed_q["correct_option"],
                            json.dumps(parsed_q["accepted_answers"]),
                            parsed_q["marks"],
                            parsed_q["subject"],
                            parsed_q["topic"],
                            parsed_q["difficulty"],
                            q_id,
                        ),
                    )
                    conn.commit()
                    updated = conn.execute("SELECT * FROM questions WHERE id = ?", (q_id,)).fetchone()
                    self.send_json(200, {"question": serialize_question(updated)})
                    return

                self.send_json(404, {"error": "Not found"})
            finally:
                conn.close()

    def do_DELETE(self) -> None:
        if not self.check_mutation_csrf():
            self.send_json(403, {"error": "CSRF check failed"})
            return
        path = urlparse(self.path).path
        with DB_LOCK:
            conn = get_conn()
            try:
                m = re.fullmatch(r"/api/admin/users/(\d+)", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] != "admin":
                        self.send_json(403, {"error": "Admin access required"})
                        return
                    target_id = int(m.group(1))
                    if target_id == user["id"]:
                        self.send_json(400, {"error": "Cannot delete your own active account"})
                        return
                    target = conn.execute(
                        "SELECT email, face_image_path FROM users WHERE id = ?", (target_id,)
                    ).fetchone()
                    # Clean up all user data before deleting user
                    conn.execute("DELETE FROM attempts WHERE user_id = ?", (target_id,))
                    conn.execute("DELETE FROM answers WHERE attempt_id IN (SELECT id FROM attempts WHERE user_id = ?)", (target_id,))
                    conn.execute("DELETE FROM violations WHERE attempt_id IN (SELECT id FROM attempts WHERE user_id = ?)", (target_id,))
                    conn.execute("DELETE FROM snapshots WHERE attempt_id IN (SELECT id FROM attempts WHERE user_id = ?)", (target_id,))
                    conn.execute("DELETE FROM notifications WHERE user_id = ?", (target_id,))
                    conn.execute("DELETE FROM exam_consents WHERE user_id = ?", (target_id,))
                    conn.execute("DELETE FROM class_enrollments WHERE student_id = ?", (target_id,))
                    conn.execute("DELETE FROM exam_consents WHERE user_id = ?", (target_id,))
                    conn.execute("DELETE FROM classes WHERE teacher_id = ?", (target_id,))
                    conn.execute("DELETE FROM exams WHERE created_by = ?", (target_id,))
                    conn.execute("DELETE FROM question_bank WHERE created_by = ?", (target_id,))
                    conn.execute("DELETE FROM audit_logs WHERE actor_id = ?", (target_id,))
                    conn.execute("DELETE FROM profiles WHERE id = ?", (target_id,))

                    conn.execute("DELETE FROM users WHERE id = ?", (target_id,))
                    record_audit_log(
                        conn,
                        user,
                        "user_deleted",
                        "user",
                        target_id,
                        f"Deleted user {target['email'] if target else target_id} and all associated data",
                    )
                    conn.commit()
                    if target and (target["face_image_path"] or "").strip():
                        rel = target["face_image_path"].lstrip("/")
                        resolved = os.path.realpath(os.path.join(FACES_DIR, rel))
                        if resolved.startswith(FACES_DIR + os.sep) and os.path.isfile(resolved):
                            try:
                                os.remove(resolved)
                            except OSError:
                                pass
                    self.send_json(200, {"ok": True})
                    return

                m = re.fullmatch(r"/api/question-bank/(\d+)", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    b_id = int(m.group(1))
                    conn.execute("DELETE FROM question_bank WHERE id = ?", (b_id,))
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

                m = re.fullmatch(r"/api/classes/(\d+)", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    cls_id = int(m.group(1))
                    cls_row = conn.execute("SELECT * FROM classes WHERE id = ?", (cls_id,)).fetchone()
                    if not cls_row:
                        self.send_json(404, {"error": "Class not found"})
                        return
                    if user["role"] == "teacher" and cls_row["teacher_id"] != user["id"]:
                        self.send_json(403, {"error": "You can only delete your own classes"})
                        return
                    conn.execute("DELETE FROM classes WHERE id = ?", (cls_id,))
                    record_audit_log(
                        conn,
                        user,
                        "class_deleted",
                        "class",
                        cls_id,
                        f"Deleted class '{cls_row['name']}'",
                    )
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

                m = re.fullmatch(r"/api/classes/(\d+)/students/(\d+)", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    cls_id = int(m.group(1))
                    stu_id = int(m.group(2))
                    cls_row = conn.execute("SELECT * FROM classes WHERE id = ?", (cls_id,)).fetchone()
                    if not cls_row:
                        self.send_json(404, {"error": "Class not found"})
                        return
                    if user["role"] == "teacher" and cls_row["teacher_id"] != user["id"]:
                        self.send_json(403, {"error": "You can only manage students in your own classes"})
                        return
                    conn.execute(
                        "DELETE FROM class_enrollments WHERE class_id = ? AND student_id = ?",
                        (cls_id, stu_id),
                    )
                    record_audit_log(
                        conn,
                        user,
                        "class_student_removed",
                        "class",
                        cls_id,
                        f"Removed student #{stu_id} from '{cls_row['name']}'",
                    )
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

                m = re.fullmatch(r"/api/exams/(\d+)", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    exam_id = int(m.group(1))
                    conn.execute("DELETE FROM exams WHERE id = ?", (exam_id,))
                    record_audit_log(conn, user, "exam_deleted", "exam", exam_id, f"Deleted exam #{exam_id}")
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

                m = re.fullmatch(r"/api/questions/(\d+)", path)
                if m:
                    user = self.authenticate(conn)
                    if not user or user["role"] not in ("teacher", "admin"):
                        self.send_json(403, {"error": "Teacher or Admin access required"})
                        return
                    q_id = int(m.group(1))
                    conn.execute("DELETE FROM questions WHERE id = ?", (q_id,))
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

                self.send_json(404, {"error": "Not found"})
            finally:
                conn.close()


def record_violation_and_check(
    conn: sqlite3.Connection,
    attempt_id: int,
    exam: sqlite3.Row,
    v_type: str,
    detail: str,
    retention_until: str | None = None,
) -> int:
    exam_keys = exam.keys()
    weight_map = {
        "tab_switch": int(exam["weight_tab_switch"]),
        "window_blur": int(exam["weight_tab_switch"]),
        "exit_fullscreen": int(exam["weight_exit_fullscreen"]),
        "no_face": int(exam["weight_no_face"]),
        "multiple_faces": int(exam["weight_multiple_faces"]),
        "copy_paste": int(exam["weight_copy_paste"]),
        "face_mismatch": (
            int(exam["weight_face_mismatch"])
            if "weight_face_mismatch" in exam_keys and exam["weight_face_mismatch"] is not None
            else 4
        ),
    }
    weight = weight_map.get(v_type, 1)
    recent_dup = conn.execute(
        "SELECT created_at FROM violations WHERE attempt_id = ? AND type = ? ORDER BY id DESC LIMIT 1",
        (attempt_id, v_type),
    ).fetchone()
    if recent_dup:
        try:
            if (utc_now() - parse_iso(recent_dup["created_at"])).total_seconds() < 2.0:
                return 0
        except Exception:
            pass
    expires_at = retention_until or (utc_now() + timedelta(days=FLAGGED_RETENTION_DAYS)).isoformat()
    conn.execute(
        "INSERT INTO violations (attempt_id, type, detail, weight, retention_expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (attempt_id, v_type, detail, weight, expires_at, iso_now()),
    )
    viol_row = conn.execute(
        "SELECT COUNT(*) AS cnt, COALESCE(SUM(weight), 0) AS risk FROM violations WHERE attempt_id = ?",
        (attempt_id,),
    ).fetchone()
    v_count = int(viol_row["cnt"])
    risk_score = int(viol_row["risk"])
    risk_level = classify_risk_level(risk_score, int(exam["risk_low_max"]), int(exam["risk_medium_max"]))
    conn.execute(
        "UPDATE attempts SET violation_count = ?, risk_score = ?, risk_level = ? WHERE id = ?",
        (v_count, risk_score, risk_level, attempt_id),
    )
    conn.commit()

    if v_count >= int(exam["max_violations"]):
        finalize_attempt(conn, attempt_id, "auto_submitted", flagged_suspicious=True)

    return weight


def start_retention_worker() -> None:
    interval = max(300, int(os.environ.get("RETENTION_SWEEP_SECONDS", str(6 * 3600))))

    def _sweep_loop() -> None:
        while True:
            time.sleep(interval)
            with DB_LOCK:
                conn = get_conn()
                try:
                    purge_expired_flagged_moments(conn)
                except Exception:
                    pass
                finally:
                    conn.close()

    worker = threading.Thread(target=_sweep_loop, name="retention-purge-worker", daemon=True)
    worker.start()


def main() -> None:
    init_db()
    start_retention_worker()
    server = ThreadingHTTPServer((HOST, PORT), ExamAPIHandler)
    print(f"Python exam backend listening on http://{HOST}:{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
