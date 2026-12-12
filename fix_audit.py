with open('backend/app.py', 'r') as f:
    content = f.read()

old = '''    last_row = conn.execute("SELECT entry_hash FROM audit_logs ORDER BY id DESC LIMIT 1").fetchone()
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
    conn.execute('''

new = '''    with AUDIT_LOG_LOCK:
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
        conn.execute('''

if old in content:
    content = content.replace(old, new)
    with open('backend/app.py', 'w') as f:
        f.write(content)
    print('Replacement done!')
else:
    print('Pattern not found!')
    # Find similar
    import re
    matches = list(re.finditer(r'last_row = conn.execute', content))
    for m in matches:
        start = max(0, m.start() - 50)
        end = min(len(content), m.end() + 200)
        print(f"Found at {m.start()}: {content[start:end]}")