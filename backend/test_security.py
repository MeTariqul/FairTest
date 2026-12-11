#!/usr/bin/env python3
"""Isolated security & privacy integration tests for FairTest backend."""

from __future__ import annotations

import hashlib
import hmac
import http.client
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
import uuid
from datetime import timedelta

# Configure isolated temp DB & snapshot directory BEFORE importing backend.app
TEST_TMPDIR = tempfile.mkdtemp(prefix="fairtest_sec_test_")
os.environ["EXAM_DB_PATH"] = os.path.join(TEST_TMPDIR, "test_exam.db")
os.environ["EXAM_SNAPSHOT_DIR"] = os.path.join(TEST_TMPDIR, "snapshots")
os.environ["APP_SIGNING_SECRET"] = "test-signing-secret-for-unit-suite-only"
os.environ["SESSION_IDLE_MINUTES"] = "30"
os.environ["SKIP_DEMO_SEED"] = "1"

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import app as backend  # noqa: E402

MINIMAL_JPEG = (
    b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    b"\xff\xdb\x00C\x00\x08\x06\x06\x07\x06\x05\x08\x07\x07\x07\t\t\x08\n\x0c"
    b"\xff\xd9"
)


def sign_telemetry(key: str, attempt_id: int, v_type: str, seq: int, client_ts: int, nonce: str) -> str:
    canonical = f"{attempt_id}|{v_type}|{seq}|{client_ts}|{nonce}"
    return hmac.new(key.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256).hexdigest()


def build_multipart(fields: dict[str, str], file_field: str, filename: str, data: bytes) -> tuple[str, bytes]:
    boundary = f"----ProctorBoundary{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for k, v in fields.items():
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(f'Content-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode("utf-8"))
    chunks.append(f"--{boundary}\r\n".encode("utf-8"))
    chunks.append(
        f'Content-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
        f"Content-Type: image/jpeg\r\n\r\n".encode("utf-8")
    )
    chunks.append(data)
    chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    return f"multipart/form-data; boundary={boundary}", b"".join(chunks)


class SecurityIntegrationTests(unittest.TestCase):
    server: backend.ThreadingHTTPServer
    thread: threading.Thread
    port: int
    admin_token: str
    teacher_token: str
    student_token: str
    student2_token: str
    student1_id: int
    student1_face_url: str
    webcam_exam_id: int
    attempt_id: int
    telemetry_key: str
    next_seq: int
    signed_snap_url: str

    @classmethod
    def register_with_face(
        cls,
        name: str,
        email: str,
        password: str,
        role: str,
        img_bytes: bytes = MINIMAL_JPEG,
        face_descriptor: str | None = None,
    ) -> tuple[int, dict | bytes, http.client.HTTPMessage]:
        fields = {"name": name, "email": email, "password": password, "role": role}
        if face_descriptor is not None:
            fields["face_descriptor"] = face_descriptor
        ct, raw = build_multipart(
            fields,
            "face",
            "face.jpg",
            img_bytes,
        )
        return cls.req(
            "POST",
            "/api/auth/register",
            extra_headers={"Content-Type": ct},
            raw_body=raw,
        )

    @classmethod
    def setUpClass(cls) -> None:
        backend.init_db()
        cls.server = backend.ThreadingHTTPServer(("127.0.0.1", 0), backend.ExamAPIHandler)
        cls.port = int(cls.server.server_address[1])
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

        # Bootstrap Admin, Teacher, Student 1, Student 2
        st, admin_res, _ = cls.req(
            "POST",
            "/api/auth/claim-admin",
            {"name": "Admin One", "email": "admin@test.edu", "password": "Password123!"},
        )
        assert st == 201, admin_res
        cls.admin_token = admin_res["token"]

        st, teacher_res, _ = cls.register_with_face(
            "Teacher One",
            "teacher@test.edu",
            "Password123!",
            "teacher",
        )
        assert st == 201, teacher_res
        cls.teacher_token = teacher_res["token"]

        st, stu1_res, _ = cls.register_with_face(
            "Student One",
            "student1@test.edu",
            "Password123!",
            "student",
        )
        assert st == 201, stu1_res
        cls.student_token = stu1_res["token"]
        cls.student1_id = int(stu1_res["user"]["id"])
        cls.student1_face_url = str(stu1_res["user"]["face_image_url"] or "")

        st, stu2_res, _ = cls.register_with_face(
            "Student Two",
            "student2@test.edu",
            "Password123!",
            "student",
        )
        assert st == 201, stu2_res
        cls.student2_token = stu2_res["token"]

        # Find seeded webcam exam
        st, exams_res, _ = cls.req("GET", "/api/exams", token=cls.student_token)
        assert st == 200
        webcam_exam = next(ex for ex in exams_res["exams"] if ex["require_webcam"])
        cls.webcam_exam_id = int(webcam_exam["id"])
        cls.attempt_id = 0
        cls.telemetry_key = ""
        cls.next_seq = 1
        cls.signed_snap_url = ""

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        shutil.rmtree(TEST_TMPDIR, ignore_errors=True)

    @classmethod
    def req(
        cls,
        method: str,
        path: str,
        body: dict | None = None,
        token: str | None = None,
        extra_headers: dict[str, str] | None = None,
        raw_body: bytes | None = None,
    ) -> tuple[int, dict | bytes, http.client.HTTPMessage]:
        conn = http.client.HTTPConnection("127.0.0.1", cls.port, timeout=5)
        headers: dict[str, str] = {"X-Requested-With": "XMLHttpRequest"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        payload: bytes | None = raw_body
        if body is not None and raw_body is None:
            headers["Content-Type"] = "application/json"
            payload = json.dumps(body).encode("utf-8")
        if extra_headers:
            headers.update(extra_headers)
        conn.request(method, path, body=payload, headers=headers)
        resp = conn.getresponse()
        raw = resp.read()
        resp_headers = resp.headers
        conn.close()
        ct = resp_headers.get("Content-Type", "")
        if "application/json" in ct and raw:
            return resp.status, json.loads(raw.decode("utf-8")), resp_headers
        return resp.status, raw, resp_headers

    def test_01_security_headers_and_consent_required(self) -> None:
        st, _, headers = self.req(
            "GET",
            "/api/health",
            extra_headers={"X-Forwarded-Proto": "https"},
        )
        self.assertEqual(st, 200)
        self.assertEqual(headers.get("X-Content-Type-Options"), "nosniff")
        self.assertIn("default-src", headers.get("Content-Security-Policy", ""))
        self.assertIn("max-age=31536000", headers.get("Strict-Transport-Security", ""))

        # Missing consent must be rejected for webcam exam
        st, err_res, _ = self.req(
            "POST",
            f"/api/exams/{self.webcam_exam_id}/start",
            {"consented_camera": False},
            token=self.student_token,
        )
        self.assertEqual(st, 400)
        self.assertIn("consent", err_res["error"].lower())

        # Start with consent succeeds and returns telemetry_key
        st, start_res, _ = self.req(
            "POST",
            f"/api/exams/{self.webcam_exam_id}/start",
            {"consented_camera": True},
            token=self.student_token,
        )
        self.assertEqual(st, 200)
        attempt = start_res["attempt"]
        self.__class__.attempt_id = int(attempt["id"])
        self.__class__.telemetry_key = attempt["telemetry_key"]
        self.__class__.next_seq = int(attempt["next_event_seq"])
        self.assertTrue(len(self.telemetry_key) >= 32)

    def test_02_signed_telemetry_anti_replay_and_clock_skew(self) -> None:
        aid = self.attempt_id
        key = self.telemetry_key
        now_ts = int(time.time())

        # Unsigned request fails
        st, _, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/violation",
            {"type": "tab_switch", "detail": "unsigned", "seq": 1, "client_ts": now_ts, "nonce": "nonce-12345678"},
            token=self.student_token,
        )
        self.assertEqual(st, 400)

        # Forged signature fails
        st, _, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/violation",
            {"type": "tab_switch", "detail": "forged", "seq": 1, "client_ts": now_ts, "nonce": "nonce-12345678"},
            token=self.student_token,
            extra_headers={"X-Event-Signature": "0" * 64},
        )
        self.assertEqual(st, 400)

        # Stale timestamp (>60s skew) fails
        stale_ts = now_ts - 180
        nonce_stale = f"nonce-{uuid.uuid4().hex}"
        sig_stale = sign_telemetry(key, aid, "tab_switch", self.next_seq, stale_ts, nonce_stale)
        st, _, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/violation",
            {"type": "tab_switch", "detail": "stale", "seq": self.next_seq, "client_ts": stale_ts, "nonce": nonce_stale},
            token=self.student_token,
            extra_headers={"X-Event-Signature": sig_stale},
        )
        self.assertEqual(st, 400)

        # Valid signed violation succeeds
        nonce_ok = f"nonce-{uuid.uuid4().hex}"
        sig_ok = sign_telemetry(key, aid, "tab_switch", self.next_seq, now_ts, nonce_ok)
        st, res_ok, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/violation",
            {"type": "tab_switch", "detail": "switched tab", "seq": self.next_seq, "client_ts": now_ts, "nonce": nonce_ok},
            token=self.student_token,
            extra_headers={"X-Event-Signature": sig_ok},
        )
        self.assertEqual(st, 200)
        self.assertEqual(res_ok["violation_count"], 1)
        self.__class__.next_seq += 1

        # Replaying same nonce even with next seq fails
        sig_replay = sign_telemetry(key, aid, "tab_switch", self.next_seq, now_ts, nonce_ok)
        st, res_rep, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/violation",
            {"type": "tab_switch", "detail": "replay", "seq": self.next_seq, "client_ts": now_ts, "nonce": nonce_ok},
            token=self.student_token,
            extra_headers={"X-Event-Signature": sig_replay},
        )
        self.assertEqual(st, 400)
        self.assertIn("replay", res_rep["error"].lower())

        # Reusing old seq fails
        nonce_old_seq = f"nonce-{uuid.uuid4().hex}"
        sig_old_seq = sign_telemetry(key, aid, "tab_switch", 1, now_ts, nonce_old_seq)
        st, _, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/violation",
            {"type": "tab_switch", "detail": "old seq", "seq": 1, "client_ts": now_ts, "nonce": nonce_old_seq},
            token=self.student_token,
            extra_headers={"X-Event-Signature": sig_old_seq},
        )
        self.assertEqual(st, 400)

    def test_03_violation_frame_upload_validation_and_idor(self) -> None:
        aid = self.attempt_id
        key = self.telemetry_key
        now_ts = int(time.time())

        # Legacy periodic snapshot endpoint disabled (410 Gone)
        st, _, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/snapshot",
            {"image_data": "", "face_count": 1},
            token=self.student_token,
        )
        self.assertEqual(st, 410)

        # Invalid binary payload rejected (400)
        nonce_bad = f"nonce-{uuid.uuid4().hex}"
        sig_bad = sign_telemetry(key, aid, "no_face", self.next_seq, now_ts, nonce_bad)
        ct_bad, raw_bad = build_multipart(
            {"violation_type": "no_face", "seq": str(self.next_seq), "client_ts": str(now_ts), "nonce": nonce_bad},
            "frame",
            "evil.exe",
            b"MZ\x90\x00not-an-image",
        )
        st, _, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/violation_frame",
            token=self.student_token,
            extra_headers={"Content-Type": ct_bad, "X-Event-Signature": sig_bad},
            raw_body=raw_bad,
        )
        self.assertEqual(st, 400)

        # Oversize payload (>500 KB) rejected (413)
        ct_big, raw_big = build_multipart(
            {"violation_type": "no_face", "seq": str(self.next_seq), "client_ts": str(now_ts), "nonce": nonce_bad},
            "frame",
            "huge.jpg",
            b"\xff\xd8\xff" + b"\x00" * (510 * 1024) + b"\xff\xd9",
        )
        st, _, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/violation_frame",
            token=self.student_token,
            extra_headers={"Content-Type": ct_big, "X-Event-Signature": sig_bad},
            raw_body=raw_big,
        )
        self.assertEqual(st, 413)

        # Cross-student IDOR rejected (403)
        nonce_idor = f"nonce-{uuid.uuid4().hex}"
        sig_idor = sign_telemetry(key, aid, "no_face", self.next_seq, now_ts, nonce_idor)
        ct_idor, raw_idor = build_multipart(
            {"violation_type": "no_face", "seq": str(self.next_seq), "client_ts": str(now_ts), "nonce": nonce_idor},
            "frame",
            "frame.jpg",
            MINIMAL_JPEG,
        )
        st, _, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/violation_frame",
            token=self.student2_token,
            extra_headers={"Content-Type": ct_idor, "X-Event-Signature": sig_idor},
            raw_body=raw_idor,
        )
        self.assertEqual(st, 403)

        # Valid violation frame upload succeeds
        nonce_ok = f"nonce-{uuid.uuid4().hex}"
        sig_ok = sign_telemetry(key, aid, "no_face", self.next_seq, now_ts, nonce_ok)
        ct_ok, raw_ok = build_multipart(
            {"violation_type": "no_face", "seq": str(self.next_seq), "client_ts": str(now_ts), "nonce": nonce_ok},
            "frame",
            "frame.jpg",
            MINIMAL_JPEG,
        )
        st, frame_res, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/violation_frame",
            token=self.student_token,
            extra_headers={"Content-Type": ct_ok, "X-Event-Signature": sig_ok},
            raw_body=raw_ok,
        )
        self.assertEqual(st, 201, frame_res)
        self.assertTrue(frame_res["signed_url"].startswith("/api/snapshots/"))
        self.__class__.signed_snap_url = frame_res["signed_url"]
        self.__class__.next_seq += 1

    def test_04_signed_snapshot_access_rbac_and_audit_chain(self) -> None:
        # Student cannot view signed snapshot URL
        st, _, _ = self.req("GET", self.signed_snap_url, token=self.student_token)
        self.assertEqual(st, 403)

        # Tampered signature fails
        tampered_url = self.signed_snap_url[:-4] + "dead"
        st, _, _ = self.req("GET", tampered_url, token=self.teacher_token)
        self.assertEqual(st, 403)

        # Teacher with valid signed URL succeeds and logs snapshot_viewed
        st, img_bytes, headers = self.req("GET", self.signed_snap_url, token=self.teacher_token)
        self.assertEqual(st, 200)
        self.assertEqual(img_bytes, MINIMAL_JPEG)
        self.assertIn("no-store", headers.get("Cache-Control", ""))

        # Admin audit log shows verified hash chain and snapshot_viewed entry
        st, audit_res, _ = self.req("GET", "/api/admin/audit-logs", token=self.admin_token)
        self.assertEqual(st, 200)
        self.assertTrue(audit_res["chain_valid"])
        self.assertGreater(audit_res["verified_count"], 0)
        actions = [entry["action"] for entry in audit_res["logs"]]
        self.assertIn("violation_frame_uploaded", actions)
        self.assertIn("snapshot_viewed", actions)

        # Verify tampering breaks chain detection on a copy check
        conn = backend.get_conn()
        try:
            row = conn.execute("SELECT id, detail FROM audit_logs ORDER BY id DESC LIMIT 1").fetchone()
            conn.execute("UPDATE audit_logs SET detail = 'TAMPERED' WHERE id = ?", (row["id"],))
            ok, _ = backend.verify_audit_log_chain(conn)
            self.assertFalse(ok)
            conn.rollback()
        finally:
            conn.close()

    def test_05_heartbeat_closed_attempt_lockout_and_idle_timeout(self) -> None:
        aid = self.attempt_id

        # Heartbeat works while active
        st, hb, _ = self.req("POST", f"/api/attempts/{aid}/heartbeat", {}, token=self.student_token)
        self.assertEqual(st, 200)
        self.assertEqual(hb["status"], "in_progress")
        self.assertGreater(hb["remaining_seconds"], 0)

        # Submit exam and confirm uploading violation frame to closed attempt returns 409
        st, sub, _ = self.req("POST", f"/api/attempts/{aid}/submit", {}, token=self.student_token)
        self.assertEqual(st, 200)
        now_ts = int(time.time())
        nonce_closed = f"nonce-{uuid.uuid4().hex}"
        sig_closed = sign_telemetry(self.telemetry_key, aid, "no_face", self.next_seq, now_ts, nonce_closed)
        ct_closed, raw_closed = build_multipart(
            {"violation_type": "no_face", "seq": str(self.next_seq), "client_ts": str(now_ts), "nonce": nonce_closed},
            "frame",
            "frame.jpg",
            MINIMAL_JPEG,
        )
        st, _, _ = self.req(
            "POST",
            f"/api/attempts/{aid}/violation_frame",
            token=self.student_token,
            extra_headers={"Content-Type": ct_closed, "X-Event-Signature": sig_closed},
            raw_body=raw_closed,
        )
        self.assertEqual(st, 409)

        # Brute-force lockout after 5 wrong passwords on teacher account
        for idx in range(4):
            st, _, _ = self.req(
                "POST",
                "/api/auth/login",
                {"email": "teacher@test.edu", "password": f"wrong-{idx}"},
            )
            self.assertEqual(st, 401)
        st, lock_res, _ = self.req(
            "POST",
            "/api/auth/login",
            {"email": "teacher@test.edu", "password": "wrong-5"},
        )
        self.assertEqual(st, 429)
        self.assertIn("locked", lock_res["error"].lower())

        # Session idle timeout: push student2's last_seen_at past 30 min -> 401
        stale_iso = (backend.utc_now() - timedelta(minutes=35)).isoformat()
        conn = backend.get_conn()
        try:
            conn.execute("UPDATE sessions SET last_seen_at = ? WHERE token = ?", (stale_iso, self.student2_token))
            conn.commit()
        finally:
            conn.close()
        st, _, _ = self.req("GET", "/api/auth/me", token=self.student2_token)
        self.assertEqual(st, 401)

    def test_06_snapshot_retention_purge(self) -> None:
        # Verify report exposes 30-day retention metadata and expiration timestamps on flagged moments
        st, rep_res, _ = self.req(
            "GET",
            f"/api/attempts/{self.attempt_id}/report",
            token=self.teacher_token,
        )
        self.assertEqual(st, 200)
        self.assertEqual(rep_res["evidence_retention_days"], 30)
        self.assertGreaterEqual(len(rep_res["violations"]), 2)
        for viol in rep_res["violations"]:
            self.assertTrue(viol.get("retention_expires_at"))
            delta_days = (backend.parse_iso(viol["retention_expires_at"]) - backend.parse_iso(viol["created_at"])).total_seconds() / 86400
            self.assertAlmostEqual(delta_days, 30.0, delta=0.05)

        # Also test browser flagged-moment frame upload (e.g. tab_switch) on a fresh exam attempt
        st, exams_res, _ = self.req("GET", "/api/exams", token=self.student_token)
        self.assertEqual(st, 200)
        other_exam = next(ex for ex in exams_res["exams"] if int(ex["id"]) != self.webcam_exam_id)
        st, s_res, _ = self.req(
            "POST",
            f"/api/exams/{other_exam['id']}/start",
            {"consented_camera": True},
            token=self.student_token,
        )
        self.assertEqual(st, 200)
        new_aid = int(s_res["attempt"]["id"])
        new_key = s_res["attempt"]["telemetry_key"]
        new_seq = int(s_res["attempt"]["next_event_seq"])
        now_ts = int(time.time())
        nonce_tab = f"nonce-{uuid.uuid4().hex}"
        sig_tab = sign_telemetry(new_key, new_aid, "tab_switch", new_seq, now_ts, nonce_tab)
        ct_tab, raw_tab = build_multipart(
            {
                "violation_type": "tab_switch",
                "detail": "Switched tab during exam",
                "seq": str(new_seq),
                "client_ts": str(now_ts),
                "nonce": nonce_tab,
            },
            "frame",
            "tab_flag.jpg",
            MINIMAL_JPEG,
        )
        st, tab_res, _ = self.req(
            "POST",
            f"/api/attempts/{new_aid}/violation_frame",
            token=self.student_token,
            extra_headers={"Content-Type": ct_tab, "X-Event-Signature": sig_tab},
            raw_body=raw_tab,
        )
        self.assertEqual(st, 201, tab_res)
        self.assertEqual(tab_res["retention_days"], 30)
        self.assertTrue(tab_res.get("retention_expires_at"))

        # Expire only attempt 1's flagged moments (>30d old) and ensure new_aid remains untouched
        past_iso = (backend.utc_now() - timedelta(days=1)).isoformat()
        conn = backend.get_conn()
        try:
            conn.execute("UPDATE snapshots SET retention_expires_at = ? WHERE attempt_id = ?", (past_iso, self.attempt_id))
            conn.execute("UPDATE violations SET retention_expires_at = ? WHERE attempt_id = ?", (past_iso, self.attempt_id))
            conn.commit()
        finally:
            conn.close()

        st, purge_res, _ = self.req(
            "POST",
            "/api/admin/purge-expired-snapshots",
            {},
            token=self.admin_token,
        )
        self.assertEqual(st, 200)
        self.assertGreaterEqual(purge_res["purged_snapshots"], 1)
        self.assertGreaterEqual(purge_res["purged_violations"], 2)
        self.assertEqual(purge_res["purged_count"], purge_res["purged_snapshots"] + purge_res["purged_violations"])

        # Unexpired attempt still retains its flagged moment and frame
        st, new_rep, _ = self.req("GET", f"/api/attempts/{new_aid}/report", token=self.teacher_token)
        self.assertEqual(st, 200)
        self.assertEqual(len(new_rep["violations"]), 1)
        self.assertEqual(len(new_rep["snapshots"]), 1)
        self.assertEqual(new_rep["snapshots"][0]["violation_type"], "tab_switch")

    def test_07_profile_settings_password_and_demo_seed(self) -> None:
        # Update profile & preferences as admin
        st, prof_res, _ = self.req(
            "PUT",
            "/api/auth/profile",
            {
                "name": "Admin Updated",
                "department": "Integrity Compliance",
                "student_id": "",
                "bio": "Oversees proctoring rules.",
                "preferences": {
                    "email_notifications": False,
                    "compact_tables": True,
                    "high_contrast_timer": True,
                    "timezone": "Asia/Dhaka",
                    "default_exam_duration": 45,
                    "default_max_violations": 4,
                },
            },
            token=self.admin_token,
        )
        self.assertEqual(st, 200, prof_res)
        self.assertEqual(prof_res["user"]["name"], "Admin Updated")
        self.assertEqual(prof_res["user"]["department"], "Integrity Compliance")
        self.assertEqual(prof_res["user"]["preferences"]["default_exam_duration"], 45)
        self.assertTrue(prof_res["user"]["preferences"]["compact_tables"])

        # Verify persisted via /api/auth/me
        st, me_res, _ = self.req("GET", "/api/auth/me", token=self.admin_token)
        self.assertEqual(st, 200)
        self.assertEqual(me_res["user"]["preferences"]["timezone"], "Asia/Dhaka")

        # Change password fails with wrong current password
        st, _, _ = self.req(
            "POST",
            "/api/auth/change-password",
            {"current_password": "WrongPassword!", "new_password": "NewPassword456!"},
            token=self.student_token,
        )
        self.assertEqual(st, 403)

        # Change password succeeds with valid current password
        st, pw_res, _ = self.req(
            "POST",
            "/api/auth/change-password",
            {"current_password": "Password123!", "new_password": "NewPassword456!"},
            token=self.student_token,
        )
        self.assertEqual(st, 200)
        self.assertTrue(pw_res["ok"])

        # Revoke other sessions works cleanly
        st, sess_res, _ = self.req("POST", "/api/auth/logout-other-sessions", {}, token=self.admin_token)
        self.assertEqual(st, 200)
        self.assertIn("revoked_count", sess_res)

        # Verify idempotent demo data seeding creates all 3 roles cleanly without duplicating
        os.environ["SKIP_DEMO_SEED"] = "0"
        conn = backend.get_conn()
        try:
            backend.seed_demo_data(conn)
            first_user_count = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            first_exam_count = conn.execute("SELECT COUNT(*) FROM exams").fetchone()[0]
            backend.seed_demo_data(conn)
            second_user_count = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            second_exam_count = conn.execute("SELECT COUNT(*) FROM exams").fetchone()[0]
            self.assertEqual(first_user_count, second_user_count)
            self.assertEqual(first_exam_count, second_exam_count)
            roles = {
                r["role"]
                for r in conn.execute(
                    "SELECT role FROM users WHERE email IN ('admin@fairtest.edu', 'teacher@fairtest.edu', 'student@fairtest.edu')"
                ).fetchall()
            }
            self.assertEqual(roles, {"admin", "teacher", "student"})
        finally:
            os.environ["SKIP_DEMO_SEED"] = "1"
            conn.close()

    def test_08_access_code_question_pool_legacy_snapshot_and_csv_import(self) -> None:
        # Teacher creates an exam protected by an access code and question pool draw of 2
        now_dt = backend.utc_now()
        st, create_res, _ = self.req(
            "POST",
            "/api/exams",
            {
                "title": "CS-450 Security Pool Exam",
                "description": "Access code and randomized question pool check",
                "duration_minutes": 25,
                "start_time": (now_dt - timedelta(minutes=5)).isoformat(),
                "end_time": (now_dt + timedelta(hours=2)).isoformat(),
                "max_violations": 3,
                "require_webcam": False,
                "results_published": True,
                "passing_percentage": 50,
                "access_code": "FALL-2026-SEC",
                "pool_count": 2,
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, create_res)
        pool_exam_id = int(create_res["exam"]["id"])
        self.assertEqual(create_res["exam"]["access_code"], "FALL-2026-SEC")
        self.assertTrue(create_res["exam"]["has_access_code"])

        # Add 3 MCQ questions to the pool
        for idx in range(1, 4):
            st_q, _, _ = self.req(
                "POST",
                f"/api/exams/{pool_exam_id}/questions",
                {
                    "question_type": "mcq",
                    "text": f"Pool question {idx}: Which layer handles routing?",
                    "options": ["Physical", "Data Link", "Network", "Transport"],
                    "correct_option": 2,
                    "marks": 1,
                },
                token=self.teacher_token,
            )
            self.assertEqual(st_q, 201)

        # Student sees has_access_code=True and effective_question_count=2, never raw access_code
        st, stu_exams, _ = self.req("GET", "/api/exams", token=self.student_token)
        self.assertEqual(st, 200)
        stu_exam = next(ex for ex in stu_exams["exams"] if int(ex["id"]) == pool_exam_id)
        self.assertTrue(stu_exam["has_access_code"])
        self.assertEqual(stu_exam["effective_question_count"], 2)
        self.assertNotIn("access_code", stu_exam)

        # Missing/wrong access code rejected with 403
        st, wrong_res, _ = self.req(
            "POST",
            f"/api/exams/{pool_exam_id}/start",
            {"consented_camera": True, "access_code": "WRONG-CODE"},
            token=self.student_token,
        )
        self.assertEqual(st, 403, wrong_res)

        # Valid access code starts attempt and draws exactly 2 questions
        st, ok_start, _ = self.req(
            "POST",
            f"/api/exams/{pool_exam_id}/start",
            {"consented_camera": True, "access_code": "FALL-2026-SEC"},
            token=self.student_token,
        )
        self.assertEqual(st, 200, ok_start)
        self.assertEqual(len(ok_start["questions"]), 2)

        # Legacy un-signed snapshot route returns 410 Gone
        st, _, _ = self.req("GET", "/snapshots/attempt_1/legacy.jpg", token=self.teacher_token)
        self.assertEqual(st, 410)

        # Admin bulk CSV import creates valid student/teacher rows and skips invalid/admin rows
        csv_payload = "\n".join(
            [
                "name,email,password,role",
                "Batch Student,batch.student@test.edu,CampusPass2026!,student",
                "Batch Teacher,batch.teacher@test.edu,FacultyPass2026!,teacher",
                "Blocked Admin,blocked.admin@test.edu,AdminPass2026!,admin",
                "Duplicate Student,batch.student@test.edu,CampusPass2026!,student",
            ]
        )
        st, csv_res, _ = self.req(
            "POST",
            "/api/admin/users/import-csv",
            {"csv_text": csv_payload},
            token=self.admin_token,
        )
        self.assertEqual(st, 200, csv_res)
        self.assertEqual(csv_res["created_count"], 2)
        self.assertEqual(csv_res["skipped_count"], 2)

        st, audit_res, _ = self.req("GET", "/api/admin/audit-logs", token=self.admin_token)
        self.assertEqual(st, 200)
        self.assertTrue(audit_res["chain_valid"])
        self.assertIn("users_bulk_imported", [e["action"] for e in audit_res["logs"]])

    def test_09_single_student_session_block_and_takeover(self) -> None:
        # Student 1 currently has an active session (self.student_token); second login returns 409
        st, block_res, _ = self.req(
            "POST",
            "/api/auth/login",
            {"email": "student1@test.edu", "password": "NewPassword456!"},
        )
        self.assertEqual(st, 409, block_res)
        self.assertTrue(block_res.get("can_takeover"))

        # Explicit force_takeover revokes old session and issues one active replacement token
        st, take_res, _ = self.req(
            "POST",
            "/api/auth/login",
            {"email": "student1@test.edu", "password": "NewPassword456!", "force_takeover": True},
        )
        self.assertEqual(st, 200, take_res)
        new_token = take_res["token"]

        # Old token must now be invalid (401)
        st, _, _ = self.req("GET", "/api/auth/me", token=self.student_token)
        self.assertEqual(st, 401)

        # New token works and takeover event is logged in audit chain
        st, me_res, _ = self.req("GET", "/api/auth/me", token=new_token)
        self.assertEqual(st, 200)
        self.assertEqual(me_res["user"]["email"], "student1@test.edu")
        self.__class__.student_token = new_token

        st, audit_res, _ = self.req("GET", "/api/admin/audit-logs", token=self.admin_token)
        self.assertEqual(st, 200)
        self.assertTrue(audit_res["chain_valid"])
        self.assertIn("student_session_takeover", [e["action"] for e in audit_res["logs"]])

    def test_10_subject_wise_question_storage(self) -> None:
        # Create two Question Bank items under distinct subjects
        st, qb1_res, _ = self.req(
            "POST",
            "/api/question-bank",
            {
                "question_type": "mcq",
                "text": "Which transport protocol guarantees ordered, reliable byte-stream delivery?",
                "options": ["UDP", "TCP", "ICMP", "ARP"],
                "correct_option": 1,
                "marks": 2,
                "subject": "Computer Networks",
                "topic": "Transport Layer",
                "difficulty": "easy",
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, qb1_res)
        self.assertEqual(qb1_res["item"]["subject"], "Computer Networks")
        qb1_id = qb1_res["item"]["id"]

        st, qb2_res, _ = self.req(
            "POST",
            "/api/question-bank",
            {
                "question_type": "true_false",
                "text": "B+ trees store all data records or pointers at the leaf level.",
                "options": ["True", "False"],
                "correct_option": 0,
                "marks": 1,
                "subject": "Database Systems",
                "topic": "Indexing",
                "difficulty": "medium",
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, qb2_res)
        qb2_id = qb2_res["item"]["id"]

        # GET /api/question-bank returns subject counts and filters cleanly by ?subject=
        st, all_qb, _ = self.req("GET", "/api/question-bank", token=self.teacher_token)
        self.assertEqual(st, 200, all_qb)
        subject_counts = {s["subject"]: s["count"] for s in all_qb["subjects"]}
        self.assertGreaterEqual(subject_counts.get("Computer Networks", 0), 1)
        self.assertGreaterEqual(subject_counts.get("Database Systems", 0), 1)

        st, net_qb, _ = self.req(
            "GET",
            "/api/question-bank?subject=Computer%20Networks",
            token=self.teacher_token,
        )
        self.assertEqual(st, 200, net_qb)
        self.assertTrue(all(item["subject"] == "Computer Networks" for item in net_qb["items"]))
        self.assertIn(qb1_id, [item["id"] for item in net_qb["items"]])
        self.assertNotIn(qb2_id, [item["id"] for item in net_qb["items"]])

        # PUT /api/question-bank/:id updates subject and topic
        st, qb_upd, _ = self.req(
            "PUT",
            f"/api/question-bank/{qb1_id}",
            {
                "question_type": "mcq",
                "text": "Which transport protocol guarantees ordered, reliable byte-stream delivery?",
                "options": ["UDP", "TCP", "ICMP", "ARP"],
                "correct_option": 1,
                "marks": 2,
                "subject": "Systems Networking",
                "topic": "TCP",
                "difficulty": "easy",
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 200, qb_upd)
        self.assertEqual(qb_upd["item"]["subject"], "Systems Networking")

        # Create an exam with an explicit subject
        now = backend.utc_now()
        st, ex_res, _ = self.req(
            "POST",
            "/api/exams",
            {
                "title": "CN-310: Networks Quiz",
                "subject": "Systems Networking",
                "description": "Subject-tagged quiz",
                "duration_minutes": 20,
                "start_time": (now - timedelta(minutes=5)).isoformat(),
                "end_time": (now + timedelta(days=1)).isoformat(),
                "max_violations": 3,
                "require_webcam": False,
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, ex_res)
        self.assertEqual(ex_res["exam"]["subject"], "Systems Networking")
        subj_exam_id = ex_res["exam"]["id"]

        # Question created without explicit subject inherits parent exam subject; save_to_bank keeps it
        st, q_inh, _ = self.req(
            "POST",
            f"/api/exams/{subj_exam_id}/questions",
            {
                "question_type": "short_answer",
                "text": "Which layer in the OSI model handles routing between networks?",
                "accepted_answers": ["Network", "Network layer", "Layer 3"],
                "marks": 2,
                "topic": "OSI Model",
                "difficulty": "easy",
                "save_to_bank": True,
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, q_inh)
        self.assertEqual(q_inh["question"]["subject"], "Systems Networking")

        # Import bank question preserves its subject onto the exam question
        st, imp_res, _ = self.req(
            "POST",
            f"/api/exams/{subj_exam_id}/import-bank",
            {"bank_ids": [qb1_id]},
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, imp_res)
        self.assertEqual(imp_res["imported"][0]["subject"], "Systems Networking")

        # Clone exam preserves both exam subject and question subjects
        st, clone_res, _ = self.req(
            "POST",
            f"/api/exams/{subj_exam_id}/clone",
            {},
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, clone_res)
        self.assertEqual(clone_res["exam"]["subject"], "Systems Networking")

        st, clone_detail, _ = self.req(
            "GET",
            f"/api/exams/{clone_res['exam']['id']}",
            token=self.teacher_token,
        )
        self.assertEqual(st, 200, clone_detail)
        self.assertEqual(len(clone_detail["questions"]), 2)
        self.assertTrue(all(q["subject"] == "Systems Networking" for q in clone_detail["questions"]))

    def test_11_face_registration_and_signed_face_access(self) -> None:
        # 1. JSON-only registration without face photo must fail (400)
        st, err_json, _ = self.req(
            "POST",
            "/api/auth/register",
            {
                "name": "No Face User",
                "email": "noface@test.edu",
                "password": "Password123!",
                "role": "student",
            },
        )
        self.assertEqual(st, 400, err_json)

        # 2. Multipart registration missing face file field must fail (400)
        ct_nofield, raw_nofield = build_multipart(
            {
                "name": "Wrong Field",
                "email": "wrongfield@test.edu",
                "password": "Password123!",
                "role": "student",
            },
            "avatar",
            "face.jpg",
            MINIMAL_JPEG,
        )
        st, _, _ = self.req(
            "POST",
            "/api/auth/register",
            extra_headers={"Content-Type": ct_nofield},
            raw_body=raw_nofield,
        )
        self.assertEqual(st, 400)

        # 3. Corrupt binary payload rejected (400)
        st, _, _ = self.register_with_face(
            "Bad Binary",
            "badbin@test.edu",
            "Password123!",
            "student",
            img_bytes=b"MZ\x90\x00not-an-image",
        )
        self.assertEqual(st, 400)

        # 4. Oversize (> 500 KB) rejected (413)
        st, _, _ = self.register_with_face(
            "Too Big",
            "toobig@test.edu",
            "Password123!",
            "student",
            img_bytes=b"\xff\xd8\xff" + b"\x00" * (510 * 1024) + b"\xff\xd9",
        )
        self.assertEqual(st, 413)

        # 5. Valid registration sets face_registered and signed URL
        st, peer_res, _ = self.register_with_face(
            "Face Verified Peer",
            "peer.face@test.edu",
            "Password123!",
            "student",
        )
        self.assertEqual(st, 201, peer_res)
        self.assertTrue(peer_res["user"]["face_registered"])
        self.assertTrue(peer_res["user"]["face_registered_at"])
        peer_face_url = peer_res["user"]["face_image_url"]
        peer_token = peer_res["token"]
        self.assertTrue(peer_face_url.startswith(f"/api/users/{peer_res['user']['id']}/face"))

        # 6. Signed URL access: owner, teacher, admin allowed (200, no-store); other student blocked (403); tampered sig blocked (403)
        st, bytes_owner, hdr_owner = self.req("GET", peer_face_url, token=peer_token)
        self.assertEqual(st, 200)
        self.assertEqual(bytes_owner, MINIMAL_JPEG)
        self.assertIn("no-store", hdr_owner.get("Cache-Control", ""))

        st, bytes_teacher, _ = self.req("GET", peer_face_url, token=self.teacher_token)
        self.assertEqual(st, 200)
        self.assertEqual(bytes_teacher, MINIMAL_JPEG)

        st, bytes_admin, _ = self.req("GET", peer_face_url, token=self.admin_token)
        self.assertEqual(st, 200)
        self.assertEqual(bytes_admin, MINIMAL_JPEG)

        st, _, _ = self.req("GET", peer_face_url, token=self.student_token)
        self.assertEqual(st, 403)

        tampered_face_url = peer_face_url[:-4] + "cafe"
        st, _, _ = self.req("GET", tampered_face_url, token=self.teacher_token)
        self.assertEqual(st, 403)

        # 7. Cheat report exposes student's registered face URL for teacher review
        st, rep_res, _ = self.req("GET", f"/api/attempts/{self.attempt_id}/report", token=self.teacher_token)
        self.assertEqual(st, 200, rep_res)
        self.assertTrue(rep_res["attempt"]["student_face_registered"])
        self.assertTrue(str(rep_res["attempt"]["student_face_url"]).startswith(f"/api/users/{self.student1_id}/face"))

        # 8. Authenticated user can update registered face via POST /api/auth/register-face (PNG supported too)
        minimal_png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xff\xff?\x00\x05\xfe\x02\xfeA\x95\xd7\x90\x00\x00\x00\x00IEND\xaeB`\x82"
        ct_upd, raw_upd = build_multipart({}, "face", "updated.png", minimal_png)
        st, upd_res, _ = self.req(
            "POST",
            "/api/auth/register-face",
            token=peer_token,
            extra_headers={"Content-Type": ct_upd},
            raw_body=raw_upd,
        )
        self.assertEqual(st, 200, upd_res)
        self.assertTrue(upd_res["user"]["face_registered"])
        updated_url = upd_res["user"]["face_image_url"]

        st, bytes_upd, _ = self.req("GET", updated_url, token=peer_token)
        self.assertEqual(st, 200)
        self.assertEqual(bytes_upd, minimal_png)

        # Audit log reflects user_registered and user_face_updated with valid hash chain
        st, audit_res, _ = self.req("GET", "/api/admin/audit-logs", token=self.admin_token)
        self.assertEqual(st, 200)
        self.assertTrue(audit_res["chain_valid"])
        actions = [e["action"] for e in audit_res["logs"]]
        self.assertIn("user_registered", actions)
        self.assertIn("user_face_updated", actions)

    def test_12_face_descriptor_and_teacher_proctoring_toggles(self) -> None:
        valid_vec = [round((i % 10) * 0.05 - 0.2, 4) for i in range(128)]
        updated_vec = [round((i % 8) * 0.06 - 0.15, 4) for i in range(128)]

        # 1. Invalid face_descriptor (wrong length) is rejected (400)
        st, bad_desc_res, _ = self.register_with_face(
            "Bad Descriptor",
            "baddesc@test.edu",
            "Password123!",
            "student",
            face_descriptor=json.dumps([0.1, 0.2, 0.3]),
        )
        self.assertEqual(st, 400, bad_desc_res)

        # 2. Valid 128-float face_descriptor persists on registration
        st, bio_res, _ = self.register_with_face(
            "Biometric Student",
            "biometric.stu@test.edu",
            "Password123!",
            "student",
            face_descriptor=json.dumps(valid_vec),
        )
        self.assertEqual(st, 201, bio_res)
        self.assertTrue(bio_res["user"]["face_descriptor_ready"])
        self.assertEqual(len(bio_res["user"]["face_descriptor"]), 128)
        bio_token = bio_res["token"]

        # Admin user list exposes face_descriptor_ready without leaking raw 128-d vector
        st, admin_users, _ = self.req("GET", "/api/admin/users", token=self.admin_token)
        self.assertEqual(st, 200, admin_users)
        bio_admin_row = next(u for u in admin_users["users"] if u["email"] == "biometric.stu@test.edu")
        self.assertTrue(bio_admin_row["face_descriptor_ready"])
        self.assertNotIn("face_descriptor", bio_admin_row)

        # Updating face photo + descriptor via /api/auth/register-face updates descriptor
        ct_upd, raw_upd = build_multipart(
            {"face_descriptor": json.dumps(updated_vec)},
            "face",
            "updated.jpg",
            MINIMAL_JPEG,
        )
        st, upd_res, _ = self.req(
            "POST",
            "/api/auth/register-face",
            token=bio_token,
            extra_headers={"Content-Type": ct_upd},
            raw_body=raw_upd,
        )
        self.assertEqual(st, 200, upd_res)
        self.assertEqual(upd_res["user"]["face_descriptor"], updated_vec)

        # 3. Creating an exam with defaults enables require_webcam + all 6 proctoring features
        now_dt = backend.utc_now()
        st, def_exam_res, _ = self.req(
            "POST",
            "/api/exams",
            {
                "title": "Default Proctoring Exam",
                "subject": "Computer Networks",
                "description": "Defaults all proctoring checks ON",
                "duration_minutes": 20,
                "start_time": (now_dt - timedelta(minutes=5)).isoformat(),
                "end_time": (now_dt + timedelta(hours=2)).isoformat(),
                "max_violations": 4,
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, def_exam_res)
        def_exam = def_exam_res["exam"]
        self.assertTrue(def_exam["require_webcam"])
        self.assertEqual(
            def_exam["proctoring_config"],
            {
                "detect_tab_switch": True,
                "detect_fullscreen_exit": True,
                "detect_copy_paste": True,
                "detect_no_face": True,
                "detect_multiple_faces": True,
                "detect_face_match": True,
            },
        )
        self.assertEqual(def_exam["weights"]["face_mismatch"], 4)

        # Add a question and start attempt -> verifies registered_face_descriptor & proctoring_config returned
        st, _, _ = self.req(
            "POST",
            f"/api/exams/{def_exam['id']}/questions",
            {
                "question_type": "true_false",
                "text": "TCP uses a three-way handshake.",
                "options": ["True", "False"],
                "correct_option": 0,
                "marks": 1,
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 201)

        st, start_def, _ = self.req(
            "POST",
            f"/api/exams/{def_exam['id']}/start",
            {"consented_camera": True},
            token=bio_token,
        )
        self.assertEqual(st, 200, start_def)
        self.assertEqual(start_def["attempt"]["registered_face_descriptor"], updated_vec)
        self.assertTrue(start_def["attempt"]["proctoring_config"]["detect_face_match"])

        # Upload a face_mismatch flagged frame when enabled -> succeeds (201) and adds weight 4
        def_aid = int(start_def["attempt"]["id"])
        def_key = start_def["attempt"]["telemetry_key"]
        def_seq = int(start_def["attempt"]["next_event_seq"])
        now_ts = int(time.time())
        nonce_mm = f"nonce-{uuid.uuid4().hex}"
        sig_mm = sign_telemetry(def_key, def_aid, "face_mismatch", def_seq, now_ts, nonce_mm)
        ct_mm, raw_mm = build_multipart(
            {
                "violation_type": "face_mismatch",
                "detail": "Live face did not match registered profile (dist 0.81)",
                "seq": str(def_seq),
                "client_ts": str(now_ts),
                "nonce": nonce_mm,
            },
            "frame",
            "mismatch.jpg",
            MINIMAL_JPEG,
        )
        st, mm_res, _ = self.req(
            "POST",
            f"/api/attempts/{def_aid}/violation_frame",
            token=bio_token,
            extra_headers={"Content-Type": ct_mm, "X-Event-Signature": sig_mm},
            raw_body=raw_mm,
        )
        self.assertEqual(st, 201, mm_res)

        st, mm_rep, _ = self.req("GET", f"/api/attempts/{def_aid}/report", token=self.teacher_token)
        self.assertEqual(st, 200)
        self.assertEqual(mm_rep["attempt"]["risk_score"], 4)
        self.assertEqual(mm_rep["violations"][0]["type"], "face_mismatch")

        # 4. Teacher toggles camera OFF and selectively turns off copy_paste & no_face -> cloned & updated cleanly
        st, upd_exam_res, _ = self.req(
            "PUT",
            f"/api/exams/{def_exam['id']}",
            {
                "require_webcam": False,
                "proctoring_config": {
                    "detect_tab_switch": True,
                    "detect_fullscreen_exit": True,
                    "detect_copy_paste": False,
                    "detect_no_face": False,
                    "detect_multiple_faces": True,
                    "detect_face_match": False,
                },
                "weights": {
                    "tab_switch": 3,
                    "exit_fullscreen": 3,
                    "no_face": 2,
                    "multiple_faces": 4,
                    "copy_paste": 1,
                    "face_mismatch": 6,
                },
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 200, upd_exam_res)
        self.assertFalse(upd_exam_res["exam"]["require_webcam"])
        self.assertFalse(upd_exam_res["exam"]["proctoring_config"]["detect_copy_paste"])
        self.assertFalse(upd_exam_res["exam"]["proctoring_config"]["detect_face_match"])
        self.assertEqual(upd_exam_res["exam"]["weights"]["face_mismatch"], 6)

        st, clone_res, _ = self.req(
            "POST",
            f"/api/exams/{def_exam['id']}/clone",
            {},
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, clone_res)
        self.assertFalse(clone_res["exam"]["require_webcam"])
        self.assertFalse(clone_res["exam"]["proctoring_config"]["detect_copy_paste"])
        self.assertEqual(clone_res["exam"]["weights"]["face_mismatch"], 6)

        # Disabled violation features must be rejected (400) by backend on /violation and /violation_frame
        st, start_clone, _ = self.req(
            "POST",
            f"/api/exams/{clone_res['exam']['id']}/start",
            {"consented_camera": False},
            token=bio_token,
        )
        self.assertEqual(st, 200, start_clone)
        c_aid = int(start_clone["attempt"]["id"])
        c_key = start_clone["attempt"]["telemetry_key"]
        c_seq = int(start_clone["attempt"]["next_event_seq"])

        for disabled_type in ("copy_paste", "face_mismatch", "no_face", "multiple_faces"):
            nonce_dis = f"nonce-{uuid.uuid4().hex}"
            sig_dis = sign_telemetry(c_key, c_aid, disabled_type, c_seq, now_ts, nonce_dis)
            st, dis_res, _ = self.req(
                "POST",
                f"/api/attempts/{c_aid}/violation",
                {
                    "type": disabled_type,
                    "detail": "should be rejected",
                    "seq": c_seq,
                    "client_ts": now_ts,
                    "nonce": nonce_dis,
                },
                token=bio_token,
                extra_headers={"X-Event-Signature": sig_dis},
            )
            self.assertEqual(st, 400, f"Expected 400 for {disabled_type}, got {st}: {dis_res}")

    def test_13_classes_and_scoped_exam_visibility(self) -> None:
        # 1. Student cannot create a class or view student directory
        st, _, _ = self.req(
            "POST",
            "/api/classes",
            {"name": "Illegal Class", "subject": "CS"},
            token=self.student_token,
        )
        self.assertEqual(st, 403)

        st, _, _ = self.req("GET", "/api/classes/students", token=self.student_token)
        self.assertEqual(st, 403)

        # 2. Teacher creates a class (and second teacher exists for ownership verification)
        st, t2_res, _ = self.req(
            "POST",
            "/api/admin/users",
            {
                "name": "Second Teacher",
                "email": "teacher2.cls@test.edu",
                "password": "Password123!",
                "role": "teacher",
            },
            token=self.admin_token,
        )
        self.assertEqual(st, 201, t2_res)
        st, t2_login, _ = self.req(
            "POST",
            "/api/auth/login",
            {"email": "teacher2.cls@test.edu", "password": "Password123!"},
        )
        self.assertEqual(st, 200, t2_login)
        t2_token = t2_login["token"]

        st, cls_res, _ = self.req(
            "POST",
            "/api/classes",
            {
                "name": "CS-410 Distributed Systems",
                "subject": "Distributed Systems",
                "section": "Section A",
                "description": "Fall cohort",
                "join_code": "DIST410",
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, cls_res)
        cls_obj = cls_res["class"]
        cls_id = int(cls_obj["id"])
        self.assertEqual(cls_obj["join_code"], "DIST410")
        self.assertEqual(cls_obj["student_count"], 0)

        # Duplicate join code rejected
        st, dup_cls, _ = self.req(
            "POST",
            "/api/classes",
            {"name": "Dup Class", "subject": "CS", "join_code": "dist410"},
            token=self.teacher_token,
        )
        self.assertEqual(st, 409, dup_cls)

        # Second teacher cannot mutate or enroll into first teacher's class, or scope exam to it
        st, _, _ = self.req(
            "PUT",
            f"/api/classes/{cls_id}",
            {"name": "Hijack"},
            token=t2_token,
        )
        self.assertEqual(st, 403)

        st, stu_dir, _ = self.req("GET", "/api/classes/students", token=self.teacher_token)
        self.assertEqual(st, 200, stu_dir)
        stu1_row = next(s for s in stu_dir["students"] if s["email"] == "student1@test.edu")
        stu2_row = next(s for s in stu_dir["students"] if s["email"] == "student2@test.edu")

        # 3. Scoped exam validation: empty class_ids fails (400), foreign class_id fails (403)
        now_dt = backend.utc_now()
        st, empty_scope, _ = self.req(
            "POST",
            "/api/exams",
            {
                "title": "Missing Class Scope Exam",
                "subject": "Distributed Systems",
                "description": "Should fail",
                "duration_minutes": 15,
                "start_time": (now_dt - timedelta(minutes=5)).isoformat(),
                "end_time": (now_dt + timedelta(hours=2)).isoformat(),
                "visibility_mode": "classes",
                "class_ids": [],
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 400, empty_scope)

        st, foreign_scope, _ = self.req(
            "POST",
            "/api/exams",
            {
                "title": "Foreign Class Scope Exam",
                "subject": "Distributed Systems",
                "description": "Should fail",
                "duration_minutes": 15,
                "start_time": (now_dt - timedelta(minutes=5)).isoformat(),
                "end_time": (now_dt + timedelta(hours=2)).isoformat(),
                "visibility_mode": "classes",
                "class_ids": [cls_id],
            },
            token=t2_token,
        )
        self.assertEqual(st, 403, foreign_scope)

        # Create class-scoped exam by owning teacher
        st, scoped_res, _ = self.req(
            "POST",
            "/api/exams",
            {
                "title": "CS-410 Midterm (Cohort Only)",
                "subject": "Distributed Systems",
                "description": "Only for CS-410 students",
                "duration_minutes": 20,
                "start_time": (now_dt - timedelta(minutes=5)).isoformat(),
                "end_time": (now_dt + timedelta(hours=2)).isoformat(),
                "require_webcam": False,
                "visibility_mode": "classes",
                "class_ids": [cls_id],
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, scoped_res)
        scoped_exam = scoped_res["exam"]
        scoped_exam_id = int(scoped_exam["id"])
        self.assertEqual(scoped_exam["visibility_mode"], "classes")
        self.assertEqual([c["id"] for c in scoped_exam["assigned_classes"]], [cls_id])

        st, _, _ = self.req(
            "POST",
            f"/api/exams/{scoped_exam_id}/questions",
            {
                "question_type": "true_false",
                "text": "Lamport clocks establish a partial ordering of events.",
                "options": ["True", "False"],
                "correct_option": 0,
                "marks": 2,
            },
            token=self.teacher_token,
        )
        self.assertEqual(st, 201)

        # Re-login student2 (previous test expired student2_token)
        st, s2_login, _ = self.req(
            "POST",
            "/api/auth/login",
            {"email": "student2@test.edu", "password": "Password123!", "force_takeover": True},
        )
        self.assertEqual(st, 200, s2_login)
        s2_token = s2_login["token"]

        # 4. Unenrolled students cannot see or start the scoped exam
        st, s1_exams, _ = self.req("GET", "/api/exams", token=self.student_token)
        self.assertEqual(st, 200)
        self.assertNotIn(scoped_exam_id, [e["id"] for e in s1_exams["exams"]])

        st, s2_exams, _ = self.req("GET", "/api/exams", token=s2_token)
        self.assertEqual(st, 200)
        self.assertNotIn(scoped_exam_id, [e["id"] for e in s2_exams["exams"]])

        st, s2_start_denied, _ = self.req(
            "POST",
            f"/api/exams/{scoped_exam_id}/start",
            {"consented_camera": False},
            token=s2_token,
        )
        self.assertEqual(st, 403, s2_start_denied)

        # 5. Teacher enrolls student1 directly; student2 self-joins via join code
        st, enr_res, _ = self.req(
            "POST",
            f"/api/classes/{cls_id}/enroll",
            {"student_ids": [stu1_row["id"]]},
            token=self.teacher_token,
        )
        self.assertEqual(st, 200, enr_res)
        self.assertEqual(enr_res["added_count"], 1)
        self.assertEqual(enr_res["class"]["student_count"], 1)

        st, s1_exams_after, _ = self.req("GET", "/api/exams", token=self.student_token)
        self.assertEqual(st, 200)
        self.assertIn(scoped_exam_id, [e["id"] for e in s1_exams_after["exams"]])

        st, join_res, _ = self.req(
            "POST",
            "/api/classes/join",
            {"join_code": "DIST410"},
            token=s2_token,
        )
        self.assertEqual(st, 200, join_res)
        self.assertFalse(join_res["already_enrolled"])

        # Student2 now sees and can start the scoped exam
        st, s2_exams_after, _ = self.req("GET", "/api/exams", token=s2_token)
        self.assertEqual(st, 200)
        self.assertIn(scoped_exam_id, [e["id"] for e in s2_exams_after["exams"]])

        st, s2_start_ok, _ = self.req(
            "POST",
            f"/api/exams/{scoped_exam_id}/start",
            {"consented_camera": False},
            token=s2_token,
        )
        self.assertEqual(st, 200, s2_start_ok)

        # 6. Clone preserves visibility_mode & assigned_classes
        st, clone_scoped, _ = self.req(
            "POST",
            f"/api/exams/{scoped_exam_id}/clone",
            {},
            token=self.teacher_token,
        )
        self.assertEqual(st, 201, clone_scoped)
        self.assertEqual(clone_scoped["exam"]["visibility_mode"], "classes")
        self.assertEqual([c["id"] for c in clone_scoped["exam"]["assigned_classes"]], [cls_id])

        # 7. Removing student1 via teacher endpoint revokes access to unattempted scoped exams
        st, del_stu, _ = self.req(
            "DELETE",
            f"/api/classes/{cls_id}/students/{stu1_row['id']}",
            token=self.teacher_token,
        )
        self.assertEqual(st, 200, del_stu)
        st, s1_exams_revoked, _ = self.req("GET", "/api/exams", token=self.student_token)
        self.assertEqual(st, 200)
        self.assertNotIn(scoped_exam_id, [e["id"] for e in s1_exams_revoked["exams"]])
        self.assertNotIn(clone_scoped["exam"]["id"], [e["id"] for e in s1_exams_revoked["exams"]])

        # Student1 can rejoin, then leave via /leave -> revokes unattempted clone
        st, rejoin_res, _ = self.req(
            "POST",
            "/api/classes/join",
            {"join_code": "DIST410"},
            token=self.student_token,
        )
        self.assertEqual(st, 200, rejoin_res)
        st, leave_res, _ = self.req(
            "POST",
            f"/api/classes/{cls_id}/leave",
            {},
            token=self.student_token,
        )
        self.assertEqual(st, 200, leave_res)
        st, s1_exams_left, _ = self.req("GET", "/api/exams", token=self.student_token)
        self.assertNotIn(scoped_exam_id, [e["id"] for e in s1_exams_left["exams"]])
        self.assertNotIn(stu2_row["id"], [s["id"] for s in cls_obj.get("students", [])])


if __name__ == "__main__":
    unittest.main()
