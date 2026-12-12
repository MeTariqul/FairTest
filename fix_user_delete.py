with open('backend/app.py', 'r') as f:
    content = f.read()

old = '''                    conn.execute("DELETE FROM users WHERE id = ?", (target_id,))
                    record_audit_log(
                        conn,
                        user,
                        "user_deleted",
                        "user",
                        target_id,
                        f"Deleted user {target['email'] if target else target_id}",
                    )
                    conn.commit()'''

new = '''                    # Clean up all user data before deleting user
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
                    conn.commit()'''

if old in content:
    content = content.replace(old, new)
    with open('backend/app.py', 'w') as f:
        f.write(content)
    print('User deletion cleanup added!')
else:
    print('Pattern not found!')
    # Find similar
    import re
    matches = list(re.finditer(r'DELETE FROM users WHERE id', content))
    for m in re.finditer(r'DELETE FROM users WHERE id', content):
        start = max(0, m.start() - 100)
        end = min(len(content), m.end() + 200)
        print(f"Found at {m.start()}: {content[start:end]}")