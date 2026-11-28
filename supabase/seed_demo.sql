-- FairTest Comprehensive Demo Dataset Seed Script (Supabase SQL Editor)
-- Prerequisites: Run supabase/schema.sql first.
-- Safe to re-run (idempotent via ON CONFLICT DO NOTHING).
-- Creates 5 ready-to-sign-in accounts (password: DemoPass123! — for local/staging testing only):
--   Admin:     admin.demo@fairtest.edu
--   Teacher:   teacher.demo@fairtest.edu
--   Student 1: nadia.demo@fairtest.edu  (Mixed study-guide accuracy + medium/high risk samples)
--   Student 2: rafiq.demo@fairtest.edu  (High-risk auto-submitted & confirmed violation samples)
--   Student 3: tania.demo@fairtest.edu  (Clean high-scoring + in-progress + held-review samples)

do $$
declare
  v_admin_id uuid := 'a0000000-0000-4000-8000-000000000001';
  v_teacher_id uuid := 'b0000000-0000-4000-8000-000000000002';
  v_s1_id uuid := 'c0000000-0000-4000-8000-000000000003';
  v_s2_id uuid := 'c0000000-0000-4000-8000-000000000004';
  v_s3_id uuid := 'c0000000-0000-4000-8000-000000000005';
  v_pw_hash text := crypt('DemoPass123!', gen_salt('bf'));
  v_now timestamptz := now();
  v_now_iso text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_open_start text := to_char((now() - interval '10 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_open_end text := to_char((now() + interval '14 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_upcoming_start text := to_char((now() + interval '1 day') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_upcoming_end text := to_char((now() + interval '10 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_closed_start text := to_char((now() - interval '10 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_closed_end text := to_char((now() - interval '2 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_ret_iso text := to_char((now() + interval '30 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_avatar_svg text := 'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22120%22%20height%3D%22120%22%20viewBox%3D%220%200%20120%20120%22%3E%3Crect%20width%3D%22120%22%20height%3D%22120%22%20rx%3D%2216%22%20fill%3D%22%231e3a8a%22%2F%3E%3Ccircle%20cx%3D%2260%22%20cy%3D%2246%22%20r%3D%2220%22%20fill%3D%22%23dbeafe%22%2F%3E%3Cpath%20d%3D%22M26%20102c0-18%2015-30%2034-30s34%2012%2034%2030%22%20fill%3D%22%23dbeafe%22%2F%3E%3C%2Fsvg%3E';
  v_svg_amber text := 'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%20viewBox%3D%220%200%20320%20180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%231c1917%22%2F%3E%3Crect%20x%3D%2210%22%20y%3D%2210%22%20width%3D%22300%22%20height%3D%22160%22%20rx%3D%228%22%20fill%3D%22none%22%20stroke%3D%22%23d97706%22%20stroke-width%3D%222%22%2F%3E%3Crect%20x%3D%2218%22%20y%3D%2218%22%20width%3D%22130%22%20height%3D%2222%22%20rx%3D%224%22%20fill%3D%22%23d97706%22%2F%3E%3Ctext%20x%3D%2226%22%20y%3D%2233%22%20font-family%3D%22monospace%22%20font-size%3D%2211%22%20fill%3D%22%23fff%22%3EFLAGGED%3A%20TAB%20SWITCH%3C%2Ftext%3E%3C%2Fsvg%3E';
  v_svg_red text := 'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%20viewBox%3D%220%200%20320%20180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%231f1215%22%2F%3E%3Crect%20x%3D%2210%22%20y%3D%2210%22%20width%3D%22300%22%20height%3D%22160%22%20rx%3D%228%22%20fill%3D%22none%22%20stroke%3D%22%23dc2626%22%20stroke-width%3D%222%22%2F%3E%3Crect%20x%3D%2218%22%20y%3D%2218%22%20width%3D%22136%22%20height%3D%2222%22%20rx%3D%224%22%20fill%3D%22%23dc2626%22%2F%3E%3Ctext%20x%3D%2226%22%20y%3D%2233%22%20font-family%3D%22monospace%22%20font-size%3D%2211%22%20fill%3D%22%23fff%22%3EFLAGGED%3A%20FACE%20CHECK%3C%2Ftext%3E%3C%2Fsvg%3E';
begin
  -- 1. Demo Auth Users
  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token
  )
  values
    (v_admin_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin.demo@fairtest.edu', v_pw_hash, v_now, '{"provider":"email","providers":["email"]}'::jsonb, '{"name":"Dr. Tariq Hasan","role":"admin"}'::jsonb, v_now, v_now, '', ''),
    (v_teacher_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'teacher.demo@fairtest.edu', v_pw_hash, v_now, '{"provider":"email","providers":["email"]}'::jsonb, '{"name":"Prof. Ariful Islam","role":"teacher"}'::jsonb, v_now, v_now, '', ''),
    (v_s1_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'nadia.demo@fairtest.edu', v_pw_hash, v_now, '{"provider":"email","providers":["email"]}'::jsonb, '{"name":"Nadia Rahman","role":"student"}'::jsonb, v_now, v_now, '', ''),
    (v_s2_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rafiq.demo@fairtest.edu', v_pw_hash, v_now, '{"provider":"email","providers":["email"]}'::jsonb, '{"name":"Rafiq Chowdhury","role":"student"}'::jsonb, v_now, v_now, '', ''),
    (v_s3_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tania.demo@fairtest.edu', v_pw_hash, v_now, '{"provider":"email","providers":["email"]}'::jsonb, '{"name":"Tania Karim","role":"student"}'::jsonb, v_now, v_now, '', '')
  on conflict (id) do nothing;

  insert into auth.identities (id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at)
  values
    (v_admin_id, v_admin_id, jsonb_build_object('sub', v_admin_id::text, 'email', 'admin.demo@fairtest.edu'), 'email', v_admin_id::text, v_now, v_now, v_now),
    (v_teacher_id, v_teacher_id, jsonb_build_object('sub', v_teacher_id::text, 'email', 'teacher.demo@fairtest.edu'), 'email', v_teacher_id::text, v_now, v_now, v_now),
    (v_s1_id, v_s1_id, jsonb_build_object('sub', v_s1_id::text, 'email', 'nadia.demo@fairtest.edu'), 'email', v_s1_id::text, v_now, v_now, v_now),
    (v_s2_id, v_s2_id, jsonb_build_object('sub', v_s2_id::text, 'email', 'rafiq.demo@fairtest.edu'), 'email', v_s2_id::text, v_now, v_now, v_now),
    (v_s3_id, v_s3_id, jsonb_build_object('sub', v_s3_id::text, 'email', 'tania.demo@fairtest.edu'), 'email', v_s3_id::text, v_now, v_now, v_now)
  on conflict do nothing;

  -- 2. Profiles & Private Info
  insert into public.profiles (id, name, role, department, bio, face_registered, face_descriptor_ready)
  values
    (v_admin_id, 'Dr. Tariq Hasan', 'admin', 'Department Administration', 'Academic integrity coordinator and system administrator.', true, false),
    (v_teacher_id, 'Prof. Ariful Islam', 'teacher', 'Computer Science & Engineering', 'Lead instructor for Operating Systems, Databases, and Algorithms.', true, false),
    (v_s1_id, 'Nadia Rahman', 'student', 'Computer Science & Engineering', 'Senior CS undergraduate.', true, false),
    (v_s2_id, 'Rafiq Chowdhury', 'student', 'Computer Science & Engineering', 'Junior CS undergraduate.', true, false),
    (v_s3_id, 'Tania Karim', 'student', 'Software Engineering', 'Honors cohort student.', true, false)
  on conflict (id) do nothing;

  insert into public.user_private_info (user_id, email, student_id, face_image_data, face_descriptor, face_registered_at)
  values
    (v_admin_id, 'admin.demo@fairtest.edu', '', v_avatar_svg, '[]'::jsonb, v_now_iso),
    (v_teacher_id, 'teacher.demo@fairtest.edu', '', v_avatar_svg, '[]'::jsonb, v_now_iso),
    (v_s1_id, 'nadia.demo@fairtest.edu', 'CSE-2026-014', v_avatar_svg, '[]'::jsonb, v_now_iso),
    (v_s2_id, 'rafiq.demo@fairtest.edu', 'CSE-2026-029', v_avatar_svg, '[]'::jsonb, v_now_iso),
    (v_s3_id, 'tania.demo@fairtest.edu', 'SWE-2026-041', v_avatar_svg, '[]'::jsonb, v_now_iso)
  on conflict (user_id) do nothing;

  -- 3. Classes
  insert into public.classes (id, name, subject, section, description, join_code, teacher_id, teacher_name)
  values
    ('CLS-OS301', 'CS-301 · Operating Systems', 'Operating Systems', 'Fall 2026 — Section A', 'Core undergraduate systems cohort for midterm, camera-optional practice, and upcoming quizzes.', 'OS301A', v_teacher_id, 'Prof. Ariful Islam'),
    ('CLS-DB204', 'CS-204 · Database Systems', 'Database Systems', 'Fall 2026 — Section B', 'Relational algebra, indexing, and ACID transactions cohort (Access Code: DB2026).', 'DB204B', v_teacher_id, 'Prof. Ariful Islam'),
    ('CLS-SEC410', 'CS-410 · Web & Network Security', 'Web Security', 'Lab Cohort C', 'Dedicated practical lab unlocked with Class ID & Join Code.', 'SEC410C', v_teacher_id, 'Prof. Ariful Islam'),
    ('CLS-ALG310', 'CS-310 · Algorithms & Data Structures', 'Data Structures & Algorithms', 'Honors Cohort D', 'Multi-topic diagnostic assessment cohort showcasing Study Guide mastery & analytics.', 'ALG310D', v_teacher_id, 'Prof. Ariful Islam')
  on conflict (id) do nothing;

  -- 4. Enrollments (Leave CLS-SEC410 un-enrolled for Nadia & Tania to test Zoom-style join)
  insert into public.class_enrollments (id, class_id, class_name, subject, section, teacher_name, join_code, student_uid, student_name, student_department, enrolled_by)
  values
    ('CLS-OS301_' || v_s1_id::text, 'CLS-OS301', 'CS-301 · Operating Systems', 'Operating Systems', 'Fall 2026 — Section A', 'Prof. Ariful Islam', 'OS301A', v_s1_id, 'Nadia Rahman', 'Computer Science & Engineering', v_teacher_id),
    ('CLS-DB204_' || v_s1_id::text, 'CLS-DB204', 'CS-204 · Database Systems', 'Database Systems', 'Fall 2026 — Section B', 'Prof. Ariful Islam', 'DB204B', v_s1_id, 'Nadia Rahman', 'Computer Science & Engineering', v_teacher_id),
    ('CLS-ALG310_' || v_s1_id::text, 'CLS-ALG310', 'CS-310 · Algorithms & Data Structures', 'Data Structures & Algorithms', 'Honors Cohort D', 'Prof. Ariful Islam', 'ALG310D', v_s1_id, 'Nadia Rahman', 'Computer Science & Engineering', v_teacher_id),
    ('CLS-OS301_' || v_s2_id::text, 'CLS-OS301', 'CS-301 · Operating Systems', 'Operating Systems', 'Fall 2026 — Section A', 'Prof. Ariful Islam', 'OS301A', v_s2_id, 'Rafiq Chowdhury', 'Computer Science & Engineering', v_teacher_id),
    ('CLS-DB204_' || v_s2_id::text, 'CLS-DB204', 'CS-204 · Database Systems', 'Database Systems', 'Fall 2026 — Section B', 'Prof. Ariful Islam', 'DB204B', v_s2_id, 'Rafiq Chowdhury', 'Computer Science & Engineering', v_teacher_id),
    ('CLS-SEC410_' || v_s2_id::text, 'CLS-SEC410', 'CS-410 · Web & Network Security', 'Web Security', 'Lab Cohort C', 'Prof. Ariful Islam', 'SEC410C', v_s2_id, 'Rafiq Chowdhury', 'Computer Science & Engineering', v_teacher_id),
    ('CLS-OS301_' || v_s3_id::text, 'CLS-OS301', 'CS-301 · Operating Systems', 'Operating Systems', 'Fall 2026 — Section A', 'Prof. Ariful Islam', 'OS301A', v_s3_id, 'Tania Karim', 'Software Engineering', v_teacher_id),
    ('CLS-DB204_' || v_s3_id::text, 'CLS-DB204', 'CS-204 · Database Systems', 'Database Systems', 'Fall 2026 — Section B', 'Prof. Ariful Islam', 'DB204B', v_s3_id, 'Tania Karim', 'Software Engineering', v_teacher_id),
    ('CLS-ALG310_' || v_s3_id::text, 'CLS-ALG310', 'CS-310 · Algorithms & Data Structures', 'Data Structures & Algorithms', 'Honors Cohort D', 'Prof. Ariful Islam', 'ALG310D', v_s3_id, 'Tania Karim', 'Software Engineering', v_teacher_id)
  on conflict (class_id, student_uid) do nothing;

  -- 5. Question Bank (12 core items across 4 subjects, 3 formats, 3 difficulties)
  insert into public.question_bank (id, question_type, text, options, correct_option, accepted_answers, marks, subject, topic, difficulty, created_by, creator_name)
  values
    ('qb_demo_1', 'mcq', 'Which scheduling algorithm can suffer from the convoy effect when a CPU-bound process runs ahead of I/O-bound processes?', '["First-Come, First-Served (FCFS)","Shortest Remaining Time First","Round Robin","Multilevel Feedback Queue"]'::jsonb, 0, '[]'::jsonb, 2, 'Operating Systems', 'CPU Scheduling', 'medium', v_teacher_id, 'Prof. Ariful Islam'),
    ('qb_demo_2', 'true_false', 'Virtual memory allows a process to execute even if its entire address space is not loaded in physical RAM.', '["True","False"]'::jsonb, 0, '[]'::jsonb, 1, 'Operating Systems', 'Memory Management', 'easy', v_teacher_id, 'Prof. Ariful Islam'),
    ('qb_demo_3', 'short_answer', 'What acronym names the hardware cache storing recent virtual-to-physical page translations?', '[]'::jsonb, -1, '["TLB","Translation Lookaside Buffer"]'::jsonb, 2, 'Operating Systems', 'Paging', 'medium', v_teacher_id, 'Prof. Ariful Islam'),
    ('qb_demo_4', 'mcq', 'Which isolation level prevents dirty reads and non-repeatable reads, while still permitting phantom reads in standard SQL?', '["Read Uncommitted","Read Committed","Repeatable Read","Serializable"]'::jsonb, 2, '[]'::jsonb, 2, 'Database Systems', 'Transactions', 'hard', v_teacher_id, 'Prof. Ariful Islam'),
    ('qb_demo_5', 'true_false', 'A B+ Tree stores all record pointers in leaf nodes linked sequentially for fast range scans.', '["True","False"]'::jsonb, 0, '[]'::jsonb, 1, 'Database Systems', 'Indexing', 'easy', v_teacher_id, 'Prof. Ariful Islam'),
    ('qb_demo_6', 'short_answer', 'Which SQL clause filters grouped aggregate rows after a GROUP BY operation?', '[]'::jsonb, -1, '["HAVING"]'::jsonb, 2, 'Database Systems', 'SQL Queries', 'medium', v_teacher_id, 'Prof. Ariful Islam'),
    ('qb_demo_7', 'mcq', 'Which HTTP response header instructs browsers to prevent clickjacking inside third-party iframes?', '["Content-Security-Policy: frame-ancestors","Access-Control-Allow-Origin","Cache-Control: no-store","Strict-Transport-Security"]'::jsonb, 0, '[]'::jsonb, 2, 'Web Security', 'Browser Security', 'medium', v_teacher_id, 'Prof. Ariful Islam'),
    ('qb_demo_8', 'true_false', 'Prepared statements prevent SQL injection by separating SQL structure from user-supplied parameters.', '["True","False"]'::jsonb, 0, '[]'::jsonb, 1, 'Web Security', 'Injection Defense', 'easy', v_teacher_id, 'Prof. Ariful Islam'),
    ('qb_demo_9', 'short_answer', 'What acronym describes Cross-Site Request Forgery attacks?', '[]'::jsonb, -1, '["CSRF","XSRF"]'::jsonb, 2, 'Web Security', 'Session Security', 'hard', v_teacher_id, 'Prof. Ariful Islam'),
    ('qb_demo_10', 'mcq', 'What is the worst-case search complexity in a balanced Binary Search Tree (such as AVL)?', '["O(1)","O(log n)","O(n)","O(n log n)"]'::jsonb, 1, '[]'::jsonb, 2, 'Data Structures & Algorithms', 'Trees', 'easy', v_teacher_id, 'Prof. Ariful Islam'),
    ('qb_demo_11', 'true_false', 'Breadth-First Search uses a FIFO queue and finds shortest paths in unweighted graphs.', '["True","False"]'::jsonb, 0, '[]'::jsonb, 1, 'Data Structures & Algorithms', 'Graph Traversal', 'easy', v_teacher_id, 'Prof. Ariful Islam'),
    ('qb_demo_12', 'short_answer', 'Which sorting algorithm divides the array in half and achieves O(n log n) worst-case time?', '[]'::jsonb, -1, '["Merge Sort","Mergesort"]'::jsonb, 2, 'Data Structures & Algorithms', 'Sorting', 'medium', v_teacher_id, 'Prof. Ariful Islam')
  on conflict (id) do nothing;

  -- 6. Exams covering all archetypes
  insert into public.exams (
    id, title, subject, description, duration_minutes, start_time, end_time,
    max_violations, require_webcam, proctoring_config, visibility_mode,
    assigned_class_ids, assigned_classes, results_published, passing_percentage,
    weights, risk_thresholds, question_count, pool_count, has_access_code, total_marks,
    created_by, creator_name
  )
  values
    (
      'exam_demo_os_midterm',
      'CS-301: Operating Systems Midterm (Class-Based)',
      'Operating Systems',
      'Class-scoped midterm covering deadlocks, synchronization, and paging. Mandatory webcam + all 6 detectors.',
      25, v_open_start, v_open_end, 3, true,
      '{"detect_tab_switch":true,"detect_fullscreen_exit":true,"detect_copy_paste":true,"detect_no_face":true,"detect_multiple_faces":true,"detect_face_match":true}'::jsonb,
      'classes', '["CLS-OS301"]'::jsonb,
      '[{"id":"CLS-OS301","name":"CS-301 · Operating Systems","subject":"Operating Systems","section":"Fall 2026 — Section A","join_code":"OS301A"}]'::jsonb,
      true, 50,
      '{"tab_switch":3,"exit_fullscreen":3,"no_face":2,"multiple_faces":4,"copy_paste":1,"face_mismatch":4}'::jsonb,
      '{"low_max":5,"medium_max":12}'::jsonb,
      3, 0, false, 5, v_teacher_id, 'Prof. Ariful Islam'
    ),
    (
      'exam_demo_sec_code',
      'CS-410: Web Security Practical (Class ID + Join Code)',
      'Web Security',
      'Zoom-style session unlocked with Class ID CLS-SEC410 and Join Code SEC410C.',
      20, v_open_start, v_open_end, 3, true,
      '{"detect_tab_switch":true,"detect_fullscreen_exit":true,"detect_copy_paste":true,"detect_no_face":true,"detect_multiple_faces":true,"detect_face_match":true}'::jsonb,
      'class_code', '["CLS-SEC410"]'::jsonb,
      '[{"id":"CLS-SEC410","name":"CS-410 · Web & Network Security","subject":"Web Security","section":"Lab Cohort C","join_code":"SEC410C"}]'::jsonb,
      true, 60,
      '{"tab_switch":3,"exit_fullscreen":3,"no_face":2,"multiple_faces":4,"copy_paste":1,"face_mismatch":4}'::jsonb,
      '{"low_max":5,"medium_max":12}'::jsonb,
      3, 0, false, 5, v_teacher_id, 'Prof. Ariful Islam'
    ),
    (
      'exam_demo_db_pool',
      'CS-204: Database Systems Pool Exam (Access Code + Held Review)',
      'Database Systems',
      'Random 3-of-4 pool with Access Code DB2026 and teacher-held grade publication.',
      30, v_open_start, v_open_end, 3, true,
      '{"detect_tab_switch":true,"detect_fullscreen_exit":true,"detect_copy_paste":true,"detect_no_face":true,"detect_multiple_faces":true,"detect_face_match":true}'::jsonb,
      'classes', '["CLS-DB204"]'::jsonb,
      '[{"id":"CLS-DB204","name":"CS-204 · Database Systems","subject":"Database Systems","section":"Fall 2026 — Section B","join_code":"DB204B"}]'::jsonb,
      false, 55,
      '{"tab_switch":3,"exit_fullscreen":3,"no_face":2,"multiple_faces":4,"copy_paste":1,"face_mismatch":4}'::jsonb,
      '{"low_max":5,"medium_max":12}'::jsonb,
      4, 3, true, 7, v_teacher_id, 'Prof. Ariful Islam'
    ),
    (
      'exam_demo_db_closed',
      'CS-204: SQL Indexing & Transactions Archive (Closed Window)',
      'Database Systems',
      'Ended assessment window demonstrating closed-state locking and historical grade/analytics review.',
      20, v_closed_start, v_closed_end, 3, false,
      '{"detect_tab_switch":true,"detect_fullscreen_exit":true,"detect_copy_paste":true,"detect_no_face":false,"detect_multiple_faces":false,"detect_face_match":false}'::jsonb,
      'classes', '["CLS-DB204"]'::jsonb,
      '[{"id":"CLS-DB204","name":"CS-204 · Database Systems","subject":"Database Systems","section":"Fall 2026 — Section B","join_code":"DB204B"}]'::jsonb,
      true, 60,
      '{"tab_switch":3,"exit_fullscreen":3,"no_face":2,"multiple_faces":4,"copy_paste":1,"face_mismatch":4}'::jsonb,
      '{"low_max":5,"medium_max":12}'::jsonb,
      4, 0, false, 8, v_teacher_id, 'Prof. Ariful Islam'
    ),
    (
      'exam_demo_os_upcoming',
      'CS-301: Concurrency & Deadlocks Quiz (Upcoming Schedule)',
      'Operating Systems',
      'Scheduled future assessment demonstrating upcoming window lock until start time opens.',
      20, v_upcoming_start, v_upcoming_end, 3, true,
      '{"detect_tab_switch":true,"detect_fullscreen_exit":true,"detect_copy_paste":true,"detect_no_face":true,"detect_multiple_faces":true,"detect_face_match":true}'::jsonb,
      'classes', '["CLS-OS301"]'::jsonb,
      '[{"id":"CLS-OS301","name":"CS-301 · Operating Systems","subject":"Operating Systems","section":"Fall 2026 — Section A","join_code":"OS301A"}]'::jsonb,
      true, 50,
      '{"tab_switch":3,"exit_fullscreen":3,"no_face":2,"multiple_faces":4,"copy_paste":1,"face_mismatch":4}'::jsonb,
      '{"low_max":5,"medium_max":12}'::jsonb,
      2, 0, false, 3, v_teacher_id, 'Prof. Ariful Islam'
    ),
    (
      'exam_demo_alg_diag',
      'CS-310: Algorithms & Complexity Diagnostic (Study Guide Showcase)',
      'Data Structures & Algorithms',
      'Balanced diagnostic across Dynamic Programming, Graph Traversal, and Hash Tables covering Easy, Medium, and Hard prompts.',
      30, v_open_start, v_open_end, 3, false,
      '{"detect_tab_switch":true,"detect_fullscreen_exit":true,"detect_copy_paste":true,"detect_no_face":false,"detect_multiple_faces":false,"detect_face_match":false}'::jsonb,
      'classes', '["CLS-ALG310"]'::jsonb,
      '[{"id":"CLS-ALG310","name":"CS-310 · Algorithms & Data Structures","subject":"Data Structures & Algorithms","section":"Honors Cohort D","join_code":"ALG310D"}]'::jsonb,
      true, 60,
      '{"tab_switch":3,"exit_fullscreen":3,"no_face":2,"multiple_faces":4,"copy_paste":1,"face_mismatch":4}'::jsonb,
      '{"low_max":5,"medium_max":12}'::jsonb,
      6, 0, false, 12, v_teacher_id, 'Prof. Ariful Islam'
    )
  on conflict (id) do nothing;

  insert into public.exam_secrets (exam_id, access_code)
  values ('exam_demo_db_pool', 'DB2026')
  on conflict (exam_id) do nothing;

  -- 7. Exam Questions & Answer Keys
  insert into public.exam_questions (id, exam_id, question_type, text, options, marks, subject, topic, difficulty, created_by)
  values
    ('eq_os_1', 'exam_demo_os_midterm', 'mcq', 'Which condition is NOT one of the four Coffman conditions required for deadlock?', '["Mutual Exclusion","Hold and Wait","Preemptive Scheduling","Circular Wait"]'::jsonb, 2, 'Operating Systems', 'Deadlocks', 'medium', v_teacher_id),
    ('eq_os_2', 'exam_demo_os_midterm', 'true_false', 'A mutex lock enforces ownership so only the thread that acquired it can release it.', '["True","False"]'::jsonb, 1, 'Operating Systems', 'Synchronization', 'easy', v_teacher_id),
    ('eq_os_3', 'exam_demo_os_midterm', 'short_answer', 'Name the CPU hardware register that holds the base physical address of the current page table on x86.', '[]'::jsonb, 2, 'Operating Systems', 'Paging', 'hard', v_teacher_id),

    ('eq_sec_1', 'exam_demo_sec_code', 'mcq', 'Which cookie attribute prevents JavaScript from reading a session token?', '["SameSite=Lax","HttpOnly","Path=/","Max-Age"]'::jsonb, 2, 'Web Security', 'Cookies & Auth', 'medium', v_teacher_id),
    ('eq_sec_2', 'exam_demo_sec_code', 'true_false', 'Row-Level Security enforces authorization inside PostgreSQL.', '["True","False"]'::jsonb, 1, 'Web Security', 'Access Control', 'easy', v_teacher_id),
    ('eq_sec_3', 'exam_demo_sec_code', 'short_answer', 'What acronym refers to injecting untrusted scripts into web pages?', '[]'::jsonb, 2, 'Web Security', 'Browser Security', 'medium', v_teacher_id),

    ('eq_dbp_1', 'exam_demo_db_pool', 'mcq', 'Which ACID property guarantees committed transactions survive crashes?', '["Atomicity","Consistency","Isolation","Durability"]'::jsonb, 2, 'Database Systems', 'Transactions', 'easy', v_teacher_id),
    ('eq_dbp_2', 'exam_demo_db_pool', 'mcq', 'Which normal form eliminates transitive dependencies on non-prime attributes?', '["1NF","2NF","3NF","Unnormalized"]'::jsonb, 2, 'Database Systems', 'Normalization', 'medium', v_teacher_id),
    ('eq_dbp_3', 'exam_demo_db_pool', 'true_false', 'A foreign key constraint guarantees referential integrity.', '["True","False"]'::jsonb, 1, 'Database Systems', 'Constraints', 'easy', v_teacher_id),
    ('eq_dbp_4', 'exam_demo_db_pool', 'short_answer', 'Which SQL command removes all rows from a table faster than an unfiltered DELETE?', '[]'::jsonb, 2, 'Database Systems', 'SQL Queries', 'medium', v_teacher_id),

    ('eq_dbc_1', 'exam_demo_db_closed', 'mcq', 'Which index structure supports O(1) equality lookups without range ordering?', '["B+ Tree Index","Hash Index","R-Tree Index","Bitmap Index"]'::jsonb, 2, 'Database Systems', 'Indexing', 'easy', v_teacher_id),
    ('eq_dbc_2', 'exam_demo_db_closed', 'true_false', 'Dirty reads occur when a transaction reads uncommitted changes written by another transaction.', '["True","False"]'::jsonb, 2, 'Database Systems', 'Transactions', 'medium', v_teacher_id),
    ('eq_dbc_3', 'exam_demo_db_closed', 'short_answer', 'What SQL keyword pairs with ORDER BY to sort descending?', '[]'::jsonb, 2, 'Database Systems', 'SQL Queries', 'easy', v_teacher_id),
    ('eq_dbc_4', 'exam_demo_db_closed', 'mcq', 'Which protocol holds exclusive locks until commit to prevent cascading aborts?', '["Basic Timestamp Ordering","Strict Two-Phase Locking","Optimistic Validation","Read Uncommitted"]'::jsonb, 2, 'Database Systems', 'Transactions', 'hard', v_teacher_id),

    ('eq_up_1', 'exam_demo_os_upcoming', 'mcq', 'Which primitive tracks available resource units with wait() and signal()?', '["Semaphore","Spinlock","Interrupt","Page Frame"]'::jsonb, 2, 'Operating Systems', 'Synchronization', 'easy', v_teacher_id),
    ('eq_up_2', 'exam_demo_os_upcoming', 'true_false', 'Banker algorithm checks safe states for deadlock avoidance.', '["True","False"]'::jsonb, 1, 'Operating Systems', 'Deadlocks', 'medium', v_teacher_id),

    ('eq_alg_1', 'exam_demo_alg_diag', 'mcq', 'What is the time complexity of Bellman-Ford on V vertices and E edges?', '["O(V + E)","O(V * E)","O(E log V)","O(V^3)"]'::jsonb, 2, 'Data Structures & Algorithms', 'Dynamic Programming', 'hard', v_teacher_id),
    ('eq_alg_2', 'exam_demo_alg_diag', 'short_answer', 'Name the top-down dynamic programming technique that caches recursive subproblem outputs.', '[]'::jsonb, 2, 'Data Structures & Algorithms', 'Dynamic Programming', 'medium', v_teacher_id),
    ('eq_alg_3', 'exam_demo_alg_diag', 'mcq', 'Which traversal guarantees the shortest unweighted path length from a source vertex?', '["Breadth-First Search","Depth-First Search","Topological Sort","Kruskal MST"]'::jsonb, 2, 'Data Structures & Algorithms', 'Graph Traversal', 'easy', v_teacher_id),
    ('eq_alg_4', 'exam_demo_alg_diag', 'true_false', 'Topological sorting is valid on directed graphs containing cycles.', '["True","False"]'::jsonb, 2, 'Data Structures & Algorithms', 'Graph Traversal', 'medium', v_teacher_id),
    ('eq_alg_5', 'exam_demo_alg_diag', 'mcq', 'Which collision resolution method stores colliding keys in per-bucket linked lists?', '["Separate Chaining","Linear Probing","Quadratic Probing","Double Hashing"]'::jsonb, 2, 'Data Structures & Algorithms', 'Hash Tables & Sorting', 'easy', v_teacher_id),
    ('eq_alg_6', 'exam_demo_alg_diag', 'true_false', 'Merge Sort guarantees O(n log n) worst-case running time regardless of input order.', '["True","False"]'::jsonb, 2, 'Data Structures & Algorithms', 'Hash Tables & Sorting', 'easy', v_teacher_id)
  on conflict (id) do nothing;

  insert into public.exam_answer_keys (question_id, exam_id, question_type, correct_option, accepted_answers, marks)
  values
    ('eq_os_1', 'exam_demo_os_midterm', 'mcq', 2, '[]'::jsonb, 2),
    ('eq_os_2', 'exam_demo_os_midterm', 'true_false', 0, '[]'::jsonb, 1),
    ('eq_os_3', 'exam_demo_os_midterm', 'short_answer', -1, '["CR3","Control Register 3"]'::jsonb, 2),
    ('eq_sec_1', 'exam_demo_sec_code', 'mcq', 1, '[]'::jsonb, 2),
    ('eq_sec_2', 'exam_demo_sec_code', 'true_false', 0, '[]'::jsonb, 1),
    ('eq_sec_3', 'exam_demo_sec_code', 'short_answer', -1, '["XSS","Cross-Site Scripting"]'::jsonb, 2),
    ('eq_dbp_1', 'exam_demo_db_pool', 'mcq', 3, '[]'::jsonb, 2),
    ('eq_dbp_2', 'exam_demo_db_pool', 'mcq', 2, '[]'::jsonb, 2),
    ('eq_dbp_3', 'exam_demo_db_pool', 'true_false', 0, '[]'::jsonb, 1),
    ('eq_dbp_4', 'exam_demo_db_pool', 'short_answer', -1, '["TRUNCATE","TRUNCATE TABLE"]'::jsonb, 2),
    ('eq_dbc_1', 'exam_demo_db_closed', 'mcq', 1, '[]'::jsonb, 2),
    ('eq_dbc_2', 'exam_demo_db_closed', 'true_false', 0, '[]'::jsonb, 2),
    ('eq_dbc_3', 'exam_demo_db_closed', 'short_answer', -1, '["DESC"]'::jsonb, 2),
    ('eq_dbc_4', 'exam_demo_db_closed', 'mcq', 1, '[]'::jsonb, 2),
    ('eq_up_1', 'exam_demo_os_upcoming', 'mcq', 0, '[]'::jsonb, 2),
    ('eq_up_2', 'exam_demo_os_upcoming', 'true_false', 0, '[]'::jsonb, 1),
    ('eq_alg_1', 'exam_demo_alg_diag', 'mcq', 1, '[]'::jsonb, 2),
    ('eq_alg_2', 'exam_demo_alg_diag', 'short_answer', -1, '["Memoization"]'::jsonb, 2),
    ('eq_alg_3', 'exam_demo_alg_diag', 'mcq', 0, '[]'::jsonb, 2),
    ('eq_alg_4', 'exam_demo_alg_diag', 'true_false', 1, '[]'::jsonb, 2),
    ('eq_alg_5', 'exam_demo_alg_diag', 'mcq', 0, '[]'::jsonb, 2),
    ('eq_alg_6', 'exam_demo_alg_diag', 'true_false', 0, '[]'::jsonb, 2)
  on conflict (question_id) do nothing;

  -- 8. Student Attempts across ALL statuses, risk levels, and review decisions
  insert into public.attempts (
    id, exam_id, exam_title, enrolled_class_id, user_id, student_name, student_email,
    question_ids, option_orders, answers, text_answers, question_grades,
    start_time, submit_time, status, score, total_marks, violation_count,
    risk_score, risk_level, flagged_suspicious, review_decision, reviewer_note
  )
  values
    -- Nadia: Study Guide Showcase (mixed accuracy across 3 topics, 1 skipped)
    (
      'att_demo_nadia_alg', 'exam_demo_alg_diag', 'CS-310: Algorithms & Complexity Diagnostic (Study Guide Showcase)',
      'CLS-ALG310', v_s1_id, 'Nadia Rahman', 'nadia.demo@fairtest.edu',
      '["eq_alg_1","eq_alg_2","eq_alg_3","eq_alg_4","eq_alg_5","eq_alg_6"]'::jsonb,
      '{}'::jsonb,
      '{"eq_alg_1":2,"eq_alg_3":0,"eq_alg_5":0,"eq_alg_6":0}'::jsonb,
      '{"eq_alg_2":"recursion"}'::jsonb,
      '{}'::jsonb,
      to_char((v_now - interval '3 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      to_char((v_now - interval '3 days' + interval '22 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'submitted', 6, 12, 0, 0, 'low', false, 'cleared', ''
    ),
    -- Nadia: Closed Archive Exam (medium risk, 2 warnings, cleared)
    (
      'att_demo_nadia_dbc', 'exam_demo_db_closed', 'CS-204: SQL Indexing & Transactions Archive (Closed Window)',
      'CLS-DB204', v_s1_id, 'Nadia Rahman', 'nadia.demo@fairtest.edu',
      '["eq_dbc_1","eq_dbc_2","eq_dbc_3","eq_dbc_4"]'::jsonb,
      '{}'::jsonb,
      '{"eq_dbc_1":1,"eq_dbc_2":1,"eq_dbc_4":1}'::jsonb,
      '{"eq_dbc_3":"DESC"}'::jsonb,
      '{}'::jsonb,
      to_char((v_now - interval '5 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      to_char((v_now - interval '5 days' + interval '16 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'submitted', 6, 8, 2, 6, 'medium', true, 'cleared', 'Brief tab notification confirmed benign.'
    ),
    -- Nadia: Held Pool Exam (unpublished)
    (
      'att_demo_nadia_dbp', 'exam_demo_db_pool', 'CS-204: Database Systems Pool Exam (Access Code + Held Review)',
      'CLS-DB204', v_s1_id, 'Nadia Rahman', 'nadia.demo@fairtest.edu',
      '["eq_dbp_1","eq_dbp_2","eq_dbp_3"]'::jsonb,
      '{}'::jsonb,
      '{"eq_dbp_1":3,"eq_dbp_2":2,"eq_dbp_3":0}'::jsonb,
      '{}'::jsonb,
      '{}'::jsonb,
      to_char((v_now - interval '1 day') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      to_char((v_now - interval '1 day' + interval '18 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'submitted', 5, 5, 0, 0, 'low', false, 'pending', ''
    ),
    -- Rafiq: High-Risk Auto-Submitted OS Midterm (pending review)
    (
      'att_demo_rafiq_os', 'exam_demo_os_midterm', 'CS-301: Operating Systems Midterm (Class-Based)',
      'CLS-OS301', v_s2_id, 'Rafiq Chowdhury', 'rafiq.demo@fairtest.edu',
      '["eq_os_1","eq_os_2","eq_os_3"]'::jsonb,
      '{}'::jsonb,
      '{"eq_os_1":2,"eq_os_2":0}'::jsonb,
      '{"eq_os_3":"CR3"}'::jsonb,
      '{}'::jsonb,
      to_char((v_now - interval '2 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      to_char((v_now - interval '2 days' + interval '9 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'auto_submitted', 5, 5, 3, 14, 'high', true, 'pending', ''
    ),
    -- Rafiq: Confirmed Violation (zeroed score)
    (
      'att_demo_rafiq_sec', 'exam_demo_sec_code', 'CS-410: Web Security Practical (Class ID + Join Code)',
      'CLS-SEC410', v_s2_id, 'Rafiq Chowdhury', 'rafiq.demo@fairtest.edu',
      '["eq_sec_1","eq_sec_2","eq_sec_3"]'::jsonb,
      '{}'::jsonb,
      '{"eq_sec_1":1,"eq_sec_2":0}'::jsonb,
      '{"eq_sec_3":"XSS"}'::jsonb,
      '{}'::jsonb,
      to_char((v_now - interval '3 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      to_char((v_now - interval '3 days' + interval '11 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'auto_submitted', 0, 5, 4, 15, 'high', true, 'confirmed_violation', 'Multiple faces and face mismatch confirmed in proctoring snapshots.'
    ),
    -- Tania: Time Expired on OS Midterm + Clean Diagnostic
    (
      'att_demo_tania_os', 'exam_demo_os_midterm', 'CS-301: Operating Systems Midterm (Class-Based)',
      'CLS-OS301', v_s3_id, 'Tania Karim', 'tania.demo@fairtest.edu',
      '["eq_os_1","eq_os_2","eq_os_3"]'::jsonb,
      '{}'::jsonb,
      '{"eq_os_1":2,"eq_os_2":0}'::jsonb,
      '{"eq_os_3":"Control Register 3"}'::jsonb,
      '{}'::jsonb,
      to_char((v_now - interval '2 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      to_char((v_now - interval '2 days' + interval '25 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'time_expired', 5, 5, 0, 0, 'low', false, 'cleared', ''
    ),
    (
      'att_demo_tania_alg', 'exam_demo_alg_diag', 'CS-310: Algorithms & Complexity Diagnostic (Study Guide Showcase)',
      'CLS-ALG310', v_s3_id, 'Tania Karim', 'tania.demo@fairtest.edu',
      '["eq_alg_1","eq_alg_2","eq_alg_3","eq_alg_4","eq_alg_5","eq_alg_6"]'::jsonb,
      '{}'::jsonb,
      '{"eq_alg_1":1,"eq_alg_3":0,"eq_alg_4":1,"eq_alg_5":0,"eq_alg_6":0}'::jsonb,
      '{"eq_alg_2":"Memoization"}'::jsonb,
      '{}'::jsonb,
      to_char((v_now - interval '1 day') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      to_char((v_now - interval '1 day' + interval '19 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'submitted', 12, 12, 0, 0, 'low', false, 'cleared', ''
    )
  on conflict (id) do nothing;

  -- 9. Violations & Flagged Snapshots across all 7 detector types
  insert into public.attempt_violations (id, attempt_id, exam_id, user_id, type, detail, weight, retention_expires_at)
  values
    ('viol_demo_1', 'att_demo_nadia_dbc', 'exam_demo_db_closed', v_s1_id, 'tab_switch', 'Visibility changed briefly during Q2', 3, v_ret_iso),
    ('viol_demo_2', 'att_demo_nadia_dbc', 'exam_demo_db_closed', v_s1_id, 'window_blur', 'Window focus lost to OS notification', 3, v_ret_iso),
    ('viol_demo_3', 'att_demo_rafiq_os', 'exam_demo_os_midterm', v_s2_id, 'tab_switch', 'Switched browser tab during Q1', 3, v_ret_iso),
    ('viol_demo_4', 'att_demo_rafiq_os', 'exam_demo_os_midterm', v_s2_id, 'exit_fullscreen', 'Exited fullscreen exam mode', 3, v_ret_iso),
    ('viol_demo_5', 'att_demo_rafiq_os', 'exam_demo_os_midterm', v_s2_id, 'no_face', 'No face detected in webcam frame for 4s', 2, v_ret_iso),
    ('viol_demo_6', 'att_demo_rafiq_os', 'exam_demo_os_midterm', v_s2_id, 'face_mismatch', 'Face descriptor distance 0.77 > 0.60', 6, v_ret_iso),
    ('viol_demo_7', 'att_demo_rafiq_sec', 'exam_demo_sec_code', v_s2_id, 'copy_paste', 'Blocked Ctrl+C clipboard shortcut', 1, v_ret_iso),
    ('viol_demo_8', 'att_demo_rafiq_sec', 'exam_demo_sec_code', v_s2_id, 'multiple_faces', 'Detected 2 faces in camera feed', 4, v_ret_iso),
    ('viol_demo_9', 'att_demo_rafiq_sec', 'exam_demo_sec_code', v_s2_id, 'face_mismatch', 'Primary face did not match registered student', 5, v_ret_iso),
    ('viol_demo_10', 'att_demo_rafiq_sec', 'exam_demo_sec_code', v_s2_id, 'tab_switch', 'Left exam tab exceeding max warnings', 5, v_ret_iso)
  on conflict (id) do nothing;

  insert into public.attempt_snapshots (id, attempt_id, exam_id, user_id, image_url, face_count, status, violation_type, retention_expires_at)
  values
    ('snap_demo_1', 'att_demo_nadia_dbc', 'exam_demo_db_closed', v_s1_id, v_svg_amber, 1, 'tab_switch', 'tab_switch', v_ret_iso),
    ('snap_demo_2', 'att_demo_rafiq_os', 'exam_demo_os_midterm', v_s2_id, v_svg_amber, 0, 'no_face', 'no_face', v_ret_iso),
    ('snap_demo_3', 'att_demo_rafiq_os', 'exam_demo_os_midterm', v_s2_id, v_svg_red, 1, 'face_mismatch', 'face_mismatch', v_ret_iso),
    ('snap_demo_4', 'att_demo_rafiq_sec', 'exam_demo_sec_code', v_s2_id, v_svg_red, 2, 'multiple_faces', 'multiple_faces', v_ret_iso)
  on conflict (id) do nothing;

  -- 10. Notifications
  insert into public.notifications (id, user_id, title, message, exam_id, is_read)
  values
    ('notif_demo_s1_1', v_s1_id, 'Results Published: CS-310 Diagnostic', 'Your score (6/12) and Study Guide topic breakdown are now available.', 'exam_demo_alg_diag', false),
    ('notif_demo_s1_2', v_s1_id, 'Submission Received (Held)', 'Your attempt for CS-204 Database Pool Exam is awaiting instructor release.', 'exam_demo_db_pool', false),
    ('notif_demo_s2_1', v_s2_id, 'Integrity Ruling Recorded', 'Instructor marked CS-410 Web Security Practical as Confirmed Violation.', 'exam_demo_sec_code', false),
    ('notif_demo_s3_1', v_s3_id, 'Results Published: CS-310 Diagnostic', 'Your score (12/12) has been published.', 'exam_demo_alg_diag', false)
  on conflict (id) do nothing;
end;
$$;
