import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SERVER_SETTINGS,
  buildSupabaseSqlEditorUrl,
  canAdminDeleteUser,
  canAdminModifyUserRole,
  clampServerSettingsPatch,
  computeAdminUserSummary,
  computeStudentOverview,
  computeTeacherOverview,
  filterAdminUsers,
  filterStudentExams,
  findUnauthorizedClassAssignments,
  isMaintenanceBlockedForRole,
  resolveOnboardingRole,
  resolvePostAuthRequirement,
  shouldForceSignOutOnSessionRevalidation,
  toPublicServerPolicy,
} from '../src/utils/rbac.ts';
import {
  buildRoutePath,
  defaultPathForRole,
  isPublicRoute,
  isRouteAllowedForRole,
  parseRoute,
} from '../src/utils/router.ts';
import {RollingQuotaTracker, SlidingWindowLimiter} from '../src/security/mailSecurity.ts';

test('router strictly isolates admin_server and cross-role routes', () => {
  const serverRoute = parseRoute('/admin/server');
  assert.equal(serverRoute.kind, 'admin_server');
  assert.equal(buildRoutePath(serverRoute), '/admin/server');
  assert.equal(isRouteAllowedForRole(serverRoute, 'admin'), true);
  assert.equal(isRouteAllowedForRole(serverRoute, 'teacher'), false);
  assert.equal(isRouteAllowedForRole(serverRoute, 'student'), false);

  const adminAuditRoute = parseRoute('/admin/audit');
  assert.equal(isRouteAllowedForRole(adminAuditRoute, 'admin'), true);
  assert.equal(isRouteAllowedForRole(adminAuditRoute, 'teacher'), false);
  assert.equal(isRouteAllowedForRole(adminAuditRoute, 'student'), false);

  const teacherExamsRoute = parseRoute('/teacher/exams');
  assert.equal(isRouteAllowedForRole(teacherExamsRoute, 'teacher'), true);
  assert.equal(isRouteAllowedForRole(teacherExamsRoute, 'student'), false);
  assert.equal(isRouteAllowedForRole(teacherExamsRoute, 'admin'), false);

  const studentRunRoute = parseRoute('/student/exams/ex_123');
  assert.equal(isRouteAllowedForRole(studentRunRoute, 'student'), true);
  assert.equal(isRouteAllowedForRole(studentRunRoute, 'teacher'), false);
  assert.equal(isRouteAllowedForRole(studentRunRoute, 'admin'), false);

  assert.equal(defaultPathForRole('admin'), '/admin/users');
  assert.equal(defaultPathForRole('teacher'), '/teacher/exams');
  assert.equal(defaultPathForRole('student'), '/student/exams');
  assert.equal(isPublicRoute(parseRoute('/login')), true);
  assert.equal(isPublicRoute(parseRoute('/admin-setup')), true);
  assert.equal(isPublicRoute(serverRoute), false);
});

test('canAdminModifyUserRole blocks self-change, non-admins, and demoting last admin', () => {
  assert.deepEqual(
    canAdminModifyUserRole({
      actorId: 'admin-1',
      actorRole: 'teacher',
      targetId: 'stu-1',
      targetCurrentRole: 'student',
      nextRole: 'teacher',
      totalAdminCount: 1,
    }),
    {allowed: false, reason: 'Only administrators can modify user roles.'},
  );

  assert.deepEqual(
    canAdminModifyUserRole({
      actorId: 'admin-1',
      actorRole: 'admin',
      targetId: 'admin-1',
      targetCurrentRole: 'admin',
      nextRole: 'teacher',
      totalAdminCount: 2,
    }),
    {allowed: false, reason: 'You cannot change your own administrator role.'},
  );

  assert.deepEqual(
    canAdminModifyUserRole({
      actorId: 'admin-1',
      actorRole: 'admin',
      targetId: 'admin-2',
      targetCurrentRole: 'admin',
      nextRole: 'teacher',
      totalAdminCount: 1,
    }),
    {allowed: false, reason: 'Cannot demote the last remaining administrator account.'},
  );

  assert.deepEqual(
    canAdminModifyUserRole({
      actorId: 'admin-1',
      actorRole: 'admin',
      targetId: 'admin-2',
      targetCurrentRole: 'admin',
      nextRole: 'teacher',
      totalAdminCount: 2,
    }),
    {allowed: true},
  );
});

test('canAdminDeleteUser protects self and last remaining admin', () => {
  assert.equal(
    canAdminDeleteUser({
      actorId: 'admin-1',
      actorRole: 'admin',
      targetId: 'admin-1',
      targetCurrentRole: 'admin',
      totalAdminCount: 2,
    }).allowed,
    false,
  );

  assert.equal(
    canAdminDeleteUser({
      actorId: 'admin-1',
      actorRole: 'admin',
      targetId: 'admin-2',
      targetCurrentRole: 'admin',
      totalAdminCount: 1,
    }).allowed,
    false,
  );

  assert.equal(
    canAdminDeleteUser({
      actorId: 'admin-1',
      actorRole: 'student',
      targetId: 'stu-2',
      targetCurrentRole: 'student',
      totalAdminCount: 1,
    }).allowed,
    false,
  );

  assert.equal(
    canAdminDeleteUser({
      actorId: 'admin-1',
      actorRole: 'admin',
      targetId: 'stu-2',
      targetCurrentRole: 'student',
      totalAdminCount: 1,
    }).allowed,
    true,
  );
});

test('findUnauthorizedClassAssignments restricts teachers to owned classes only', () => {
  const classes = [
    {id: 'cls-a', teacher_id: 't-1'},
    {id: 'cls-b', teacher_id: 't-2'},
    {id: 'cls-c', teacher_id: null},
  ];

  assert.deepEqual(
    findUnauthorizedClassAssignments({
      actorRole: 'admin',
      actorId: 'admin-1',
      requestedClassIds: ['cls-a', 'cls-b', 'cls-c'],
      classes,
    }),
    [],
  );

  assert.deepEqual(
    findUnauthorizedClassAssignments({
      actorRole: 'teacher',
      actorId: 't-1',
      requestedClassIds: ['cls-a', 'cls-b', 'cls-missing'],
      classes,
    }),
    ['cls-b', 'cls-missing'],
  );

  assert.deepEqual(
    findUnauthorizedClassAssignments({
      actorRole: 'student',
      actorId: 's-1',
      requestedClassIds: ['cls-a'],
      classes,
    }),
    ['cls-a'],
  );
});

test('clampServerSettingsPatch validates types, clamps bounds, and derives public policy', () => {
  const badBool = clampServerSettingsPatch(
    {maintenance_mode: 'yes'},
    DEFAULT_SERVER_SETTINGS,
  );
  assert.equal(badBool.ok, false);

  const badNum = clampServerSettingsPatch(
    {evidence_retention_days: Number.NaN},
    DEFAULT_SERVER_SETTINGS,
  );
  assert.equal(badNum.ok, false);

  const patched = clampServerSettingsPatch(
    {
      maintenance_mode: true,
      maintenance_message: '  Planned maintenance window  ',
      allow_public_registration: false,
      allow_teacher_requests: false,
      enforce_single_student_session: true,
      evidence_retention_days: 999,
      mail_daily_quota_limit: 2,
      mail_rate_limit_per_minute: 250,
    },
    DEFAULT_SERVER_SETTINGS,
  );
  assert.equal(patched.ok, true);
  if (patched.ok) {
    assert.equal(patched.next.evidence_retention_days, 365);
    assert.equal(patched.next.mail_daily_quota_limit, 10);
    assert.equal(patched.next.mail_rate_limit_per_minute, 60);
    assert.equal(patched.next.maintenance_message, 'Planned maintenance window');

    const policy = toPublicServerPolicy(patched.next);
    assert.equal(policy.maintenance_mode, true);
    assert.equal(policy.allow_public_registration, false);
    assert.equal(policy.allow_teacher_requests, false);
    assert.equal(policy.enforce_single_student_session, true);
    assert.equal(isMaintenanceBlockedForRole(policy, 'admin'), false);
    assert.equal(isMaintenanceBlockedForRole(policy, 'teacher'), true);
    assert.equal(isMaintenanceBlockedForRole(policy, 'student'), true);
    assert.equal(isMaintenanceBlockedForRole(policy, null), true);
  }
});

test('mail rate limiters support live limit updates, usage counting, and resets', () => {
  const windowLimiter = new SlidingWindowLimiter(2, 60_000);
  const t0 = 1_700_000_000_000;
  assert.equal(windowLimiter.getLimit(), 2);
  assert.equal(windowLimiter.consume('admin@fairtest.edu', t0).allowed, true);
  assert.equal(windowLimiter.consume('admin@fairtest.edu', t0 + 100).allowed, true);
  assert.equal(windowLimiter.consume('admin@fairtest.edu', t0 + 200).allowed, false);
  assert.equal(windowLimiter.getActiveCount(t0 + 300), 2);

  windowLimiter.setLimit(4);
  assert.equal(windowLimiter.getLimit(), 4);
  assert.equal(windowLimiter.consume('admin@fairtest.edu', t0 + 400).allowed, true);

  windowLimiter.clear();
  assert.equal(windowLimiter.getActiveCount(t0 + 500), 0);

  const quotaTracker = new RollingQuotaTracker(50, 86_400_000);
  assert.equal(quotaTracker.consume('admin@fairtest.edu', 30, t0).allowed, true);
  assert.equal(quotaTracker.getTotalUsed(t0 + 100), 30);
  assert.equal(quotaTracker.consume('admin@fairtest.edu', 25, t0 + 200).allowed, false);
  quotaTracker.setLimit(80);
  assert.equal(quotaTracker.consume('admin@fairtest.edu', 25, t0 + 300).allowed, true);
  assert.equal(quotaTracker.getTotalUsed(t0 + 400), 55);
  quotaTracker.clear();
  assert.equal(quotaTracker.getTotalUsed(t0 + 500), 0);
});

test('resolvePostAuthRequirement allows accounts without face registration until camera-enabled exam start', () => {
  assert.equal(
    resolvePostAuthRequirement({role: 'admin', faceRegistered: false, requestedRole: 'student'}),
    'ready',
  );
  assert.equal(
    resolvePostAuthRequirement({role: 'admin', faceRegistered: true}),
    'ready',
  );
  assert.equal(
    resolvePostAuthRequirement({role: 'student', faceRegistered: false}),
    'ready',
  );
  assert.equal(
    resolvePostAuthRequirement({role: 'teacher', faceRegistered: false}),
    'ready',
  );
  assert.equal(
    resolvePostAuthRequirement({role: 'teacher', faceRegistered: true}),
    'ready',
  );
  assert.equal(
    resolveOnboardingRole({currentRole: 'student', requestedRole: 'teacher', pendingRole: null}),
    'teacher',
  );
  assert.equal(
    resolveOnboardingRole({currentRole: 'student', requestedRole: 'student', pendingRole: 'student'}),
    'student',
  );
});

test('shouldForceSignOutOnSessionRevalidation detects admin session revocation and second-tab takeover', () => {
  assert.deepEqual(
    shouldForceSignOutOnSessionRevalidation({
      revalidating: false,
      role: 'student',
      serverActiveSessionId: '',
      localSessionId: 'loc-1',
      enforceSingleStudentSession: true,
      sessionLockEstablished: true,
    }),
    {forceSignOut: false, reason: null},
  );

  assert.deepEqual(
    shouldForceSignOutOnSessionRevalidation({
      revalidating: true,
      role: 'student',
      serverActiveSessionId: '',
      localSessionId: 'loc-1',
      enforceSingleStudentSession: true,
      sessionLockEstablished: true,
    }),
    {forceSignOut: true, reason: 'revoked'},
  );

  assert.deepEqual(
    shouldForceSignOutOnSessionRevalidation({
      revalidating: true,
      role: 'student',
      serverActiveSessionId: 'other-browser-id',
      localSessionId: 'loc-1',
      enforceSingleStudentSession: true,
      sessionLockEstablished: true,
    }),
    {forceSignOut: true, reason: 'conflict'},
  );

  assert.deepEqual(
    shouldForceSignOutOnSessionRevalidation({
      revalidating: true,
      role: 'student',
      serverActiveSessionId: 'other-browser-id',
      localSessionId: 'loc-1',
      enforceSingleStudentSession: false,
      sessionLockEstablished: true,
    }),
    {forceSignOut: false, reason: null},
  );

  assert.deepEqual(
    shouldForceSignOutOnSessionRevalidation({
      revalidating: true,
      role: 'teacher',
      serverActiveSessionId: '',
      localSessionId: 'loc-1',
      enforceSingleStudentSession: true,
      sessionLockEstablished: true,
    }),
    {forceSignOut: false, reason: null},
  );
});

test('computeAdminUserSummary and filterAdminUsers accurately categorize and filter accounts', () => {
  const users = [
    {
      id: '1',
      name: 'Alice Admin',
      email: 'alice@uni.edu',
      role: 'admin' as const,
      teacher_approval_status: 'approved' as const,
      email_confirmed: true,
      active_sessions: 1,
      department: 'IT',
      student_id: '',
    },
    {
      id: '2',
      name: 'Tom Teacher',
      email: 'tom@uni.edu',
      role: 'teacher' as const,
      teacher_approval_status: 'approved' as const,
      email_confirmed: true,
      active_sessions: 0,
      department: 'CS',
      student_id: '',
    },
    {
      id: '3',
      name: 'Pending Pat',
      email: 'pat@uni.edu',
      role: 'student' as const,
      teacher_approval_status: 'pending' as const,
      email_confirmed: false,
      active_sessions: 0,
      department: 'Math',
      student_id: '',
    },
    {
      id: '4',
      name: 'Sam Student',
      email: 'sam@uni.edu',
      role: 'student' as const,
      teacher_approval_status: 'none' as const,
      email_confirmed: true,
      active_sessions: 1,
      department: 'Physics',
      student_id: 'ST-404',
    },
  ];

  const summary = computeAdminUserSummary(users);
  assert.deepEqual(summary, {
    totalUsers: 4,
    adminCount: 1,
    teacherCount: 1,
    studentCount: 2,
    pendingTeacherCount: 1,
    unverifiedEmailCount: 1,
    lockedSessionCount: 2,
  });

  assert.equal(filterAdminUsers(users, '', 'pending_teacher').length, 1);
  assert.equal(filterAdminUsers(users, '', 'unverified_email').length, 1);
  assert.equal(filterAdminUsers(users, '', 'locked_session').length, 2);
  assert.equal(filterAdminUsers(users, 'st-404', 'student').length, 1);
  assert.equal(filterAdminUsers(users, 'physics', 'teacher').length, 0);
});

test('computeTeacherOverview, computeStudentOverview, and filterStudentExams compute accurate metrics', () => {
  const teacherOverview = computeTeacherOverview(
    [
      {schedule_state: 'open', attempt_count: 14, flagged_count: 2},
      {schedule_state: 'closed', attempt_count: 10, flagged_count: 1},
    ],
    [{student_count: 18}, {student_count: 12}],
  );
  assert.deepEqual(teacherOverview, {
    classCount: 2,
    totalEnrolledStudents: 30,
    examCount: 2,
    openExamCount: 1,
    totalAttempts: 24,
    flaggedAttempts: 3,
  });

  const exams = [
    {
      id: 'ex-1',
      title: 'OS Midterm',
      subject: 'Operating Systems',
      description: 'Kernel and scheduling',
      schedule_state: 'open' as const,
      assigned_class_ids: ['cls-os'],
      my_attempt: null,
    },
    {
      id: 'ex-2',
      title: 'Algorithms Quiz',
      subject: 'Algorithms',
      description: 'Graphs',
      schedule_state: 'open' as const,
      assigned_class_ids: ['cls-alg'],
      my_attempt: {
        id: 'att-2',
        status: 'submitted' as const,
        score: 16,
        total_marks: 20,
        violation_count: 0,
        risk_score: 0,
        risk_level: 'low' as const,
        results_published: true,
        retake_allowed: true,
      },
    },
    {
      id: 'ex-3',
      title: 'Security Final',
      subject: 'Security',
      description: 'Auth',
      schedule_state: 'closed' as const,
      assigned_class_ids: ['cls-sec'],
      my_attempt: {
        id: 'att-3',
        status: 'in_progress' as const,
        score: null,
        total_marks: 30,
        violation_count: 0,
        risk_score: 0,
        risk_level: 'low' as const,
        results_published: false,
        retake_allowed: false,
      },
    },
  ];

  const studentOverview = computeStudentOverview(exams, ['cls-os', 'cls-alg'], [
    {status: 'submitted', results_published: true, score: 16, total_marks: 20},
    {status: 'submitted', results_published: true, score: 9, total_marks: 10},
    {status: 'in_progress', results_published: false, score: null, total_marks: 30},
  ]);

  assert.deepEqual(studentOverview, {
    openExamCount: 2,
    inProgressCount: 1,
    retakeReadyCount: 1,
    enrolledClassCount: 2,
    completedCount: 2,
    publishedAvgPct: 85,
  });

  assert.equal(filterStudentExams(exams, 'all', 'retake_ready', '').length, 1);
  assert.equal(filterStudentExams(exams, 'cls-os', 'open', 'kernel').length, 1);
  assert.equal(filterStudentExams(exams, 'all', 'in_progress', '').length, 1);
  assert.equal(filterStudentExams(exams, 'all', 'closed', '').length, 1);
});

test('buildSupabaseSqlEditorUrl resolves Supabase dashboard SQL Editor URL safely', () => {
  assert.equal(
    buildSupabaseSqlEditorUrl('dfsnoqbkeaosqolihovk.supabase.co'),
    'https://supabase.com/dashboard/project/dfsnoqbkeaosqolihovk/sql/new',
  );
  assert.equal(
    buildSupabaseSqlEditorUrl('DFSNOQBKEAOSQOLIHOVK.SUPABASE.CO'),
    'https://supabase.com/dashboard/project/dfsnoqbkeaosqolihovk/sql/new',
  );
  assert.equal(buildSupabaseSqlEditorUrl('localhost:54321'), null);
  assert.equal(buildSupabaseSqlEditorUrl(''), null);
});

test('SQL sync script and migrations 0004/0005 are upgrade-safe on legacy schemas', () => {
  const rootDir = process.cwd();
  const files = [
    path.join(rootDir, 'supabase', 'schema.sql'),
    path.join(rootDir, 'supabase', 'migrations', '0004_rbac_and_server_controls.sql'),
    path.join(rootDir, 'supabase', 'migrations', '0005_role_access_and_dashboard_improvements.sql'),
  ];

  for (const filePath of files) {
    const sql = fs.readFileSync(filePath, 'utf8');
    const dollarCount = (sql.match(/\$\$/g) || []).length;
    assert.equal(dollarCount % 2, 0, `${path.basename(filePath)} must have balanced $$ delimiters`);
    assert.match(
      sql,
      /alter table public\.profiles add column if not exists teacher_approval_status/i,
      `${path.basename(filePath)} must ensure teacher_approval_status exists`,
    );
    assert.match(
      sql,
      /alter table public\.profiles add column if not exists requested_role/i,
      `${path.basename(filePath)} must ensure requested_role exists`,
    );
  }

  const schemaSql = fs.readFileSync(files[0], 'utf8');
  assert.match(schemaSql, /create table if not exists public\.system_settings/i);
  assert.match(schemaSql, /p\.oid::regprocedure::text/i);
  assert.match(schemaSql, /admin_get_server_db_stats/i);
  assert.match(schemaSql, /complete_user_onboarding/i);
  assert.match(schemaSql, /fairtest\.allow_role_bootstrap/i);

  const mig0005 = fs.readFileSync(files[2], 'utf8');
  const addColIdx = mig0005.indexOf('add column if not exists teacher_approval_status');
  const updateIdx = mig0005.indexOf('update public.profiles');
  assert.ok(addColIdx !== -1 && updateIdx !== -1 && addColIdx < updateIdx, '0005 must add teacher_approval_status before updating profiles');

  const mig0008Path = path.join(
    rootDir,
    'supabase',
    'migrations',
    '0008_optional_signup_face_and_exam_gate.sql',
  );
  const mig0008 = fs.readFileSync(mig0008Path, 'utf8');
  assert.equal((mig0008.match(/\$\$/g) || []).length % 2, 0);
  assert.match(schemaSql, /FACE_REGISTRATION_REQUIRED/);
  assert.match(mig0008, /FACE_REGISTRATION_REQUIRED/);
  assert.match(schemaSql, /v_face_registered := \(v_assigned_role = 'admin'\) or v_has_descriptor or v_has_photo/);
  assert.match(mig0008, /v_face_registered := \(v_assigned_role = 'admin'\) or v_has_descriptor or v_has_photo/);
});
