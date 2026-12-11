import type {
  ClassSummary,
  Exam,
  PublicServerPolicy,
  ServerSettings,
  StudentHistoryItem,
  User,
  UserRole,
} from '../types/index.ts';

export const DEFAULT_SERVER_SETTINGS: ServerSettings = {
  maintenance_mode: false,
  maintenance_message:
    'Scheduled server maintenance is active. New exam sessions and signups are temporarily paused.',
  allow_public_registration: true,
  allow_teacher_requests: true,
  enforce_single_student_session: true,
  evidence_retention_days: 30,
  mail_daily_quota_limit: 200,
  mail_rate_limit_per_minute: 5,
  portal_title: 'FairTest',
  support_email: '',
  announcement_banner: '',
  accent_theme: 'blue',
  max_exam_duration_minutes: 180,
  default_passing_percentage: 50,
  idle_timeout_minutes: 30,
  enforce_exam_io_lockdown: true,
  require_student_face_verification: true,
  allow_demo_seeding: true,
  updated_at: new Date(0).toISOString(),
};

const VALID_ACCENT_THEMES = new Set(['blue', 'indigo', 'emerald', 'slate']);

export function toPublicServerPolicy(settings: ServerSettings): PublicServerPolicy {
  const accent = VALID_ACCENT_THEMES.has(settings.accent_theme) ? settings.accent_theme : 'blue';
  return {
    maintenance_mode: Boolean(settings.maintenance_mode),
    maintenance_message: String(settings.maintenance_message || DEFAULT_SERVER_SETTINGS.maintenance_message),
    allow_public_registration: Boolean(settings.allow_public_registration),
    allow_teacher_requests: Boolean(settings.allow_teacher_requests),
    enforce_single_student_session: Boolean(settings.enforce_single_student_session),
    portal_title: String(settings.portal_title || 'FairTest').trim() || 'FairTest',
    support_email: String(settings.support_email || '').trim(),
    announcement_banner: String(settings.announcement_banner || '').trim(),
    accent_theme: accent,
    max_exam_duration_minutes: Math.max(
      30,
      Math.min(360, Math.round(Number(settings.max_exam_duration_minutes) || 180)),
    ),
    default_passing_percentage: Math.max(
      0,
      Math.min(100, Math.round(Number(settings.default_passing_percentage ?? 50))),
    ),
    idle_timeout_minutes: Math.max(
      10,
      Math.min(240, Math.round(Number(settings.idle_timeout_minutes) || 30)),
    ),
    evidence_retention_days: Math.max(
      7,
      Math.min(365, Math.round(Number(settings.evidence_retention_days) || 30)),
    ),
    enforce_exam_io_lockdown: settings.enforce_exam_io_lockdown !== false,
    require_student_face_verification: settings.require_student_face_verification !== false,
    allow_demo_seeding: settings.allow_demo_seeding !== false,
  };
}

export function clampServerSettingsPatch(
  raw: Record<string, unknown>,
  current: ServerSettings,
): {ok: true; next: ServerSettings} | {ok: false; error: string} {
  const next: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    ...current,
    updated_at: new Date().toISOString(),
  };

  if (raw.maintenance_mode !== undefined) {
    if (typeof raw.maintenance_mode !== 'boolean') {
      return {ok: false, error: 'maintenance_mode must be a boolean.'};
    }
    next.maintenance_mode = raw.maintenance_mode;
  }

  if (raw.maintenance_message !== undefined) {
    const msg = String(raw.maintenance_message ?? '').trim().slice(0, 400);
    next.maintenance_message =
      msg || DEFAULT_SERVER_SETTINGS.maintenance_message;
  }

  if (raw.allow_public_registration !== undefined) {
    if (typeof raw.allow_public_registration !== 'boolean') {
      return {ok: false, error: 'allow_public_registration must be a boolean.'};
    }
    next.allow_public_registration = raw.allow_public_registration;
  }

  if (raw.allow_teacher_requests !== undefined) {
    if (typeof raw.allow_teacher_requests !== 'boolean') {
      return {ok: false, error: 'allow_teacher_requests must be a boolean.'};
    }
    next.allow_teacher_requests = raw.allow_teacher_requests;
  }

  if (raw.enforce_single_student_session !== undefined) {
    if (typeof raw.enforce_single_student_session !== 'boolean') {
      return {ok: false, error: 'enforce_single_student_session must be a boolean.'};
    }
    next.enforce_single_student_session = raw.enforce_single_student_session;
  }

  if (raw.evidence_retention_days !== undefined) {
    const days = Number(raw.evidence_retention_days);
    if (!Number.isFinite(days)) {
      return {ok: false, error: 'evidence_retention_days must be a valid number.'};
    }
    next.evidence_retention_days = Math.max(7, Math.min(365, Math.round(days)));
  }

  if (raw.mail_daily_quota_limit !== undefined) {
    const limit = Number(raw.mail_daily_quota_limit);
    if (!Number.isFinite(limit)) {
      return {ok: false, error: 'mail_daily_quota_limit must be a valid number.'};
    }
    next.mail_daily_quota_limit = Math.max(10, Math.min(2000, Math.round(limit)));
  }

  if (raw.mail_rate_limit_per_minute !== undefined) {
    const rpm = Number(raw.mail_rate_limit_per_minute);
    if (!Number.isFinite(rpm)) {
      return {ok: false, error: 'mail_rate_limit_per_minute must be a valid number.'};
    }
    next.mail_rate_limit_per_minute = Math.max(1, Math.min(60, Math.round(rpm)));
  }

  if (raw.portal_title !== undefined) {
    const cleanTitle = String(raw.portal_title ?? '').trim().slice(0, 48);
    next.portal_title = cleanTitle || DEFAULT_SERVER_SETTINGS.portal_title;
  }

  if (raw.support_email !== undefined) {
    const cleanEmail = String(raw.support_email ?? '').trim().slice(0, 120);
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return {ok: false, error: 'support_email must be blank or a valid email address.'};
    }
    next.support_email = cleanEmail;
  }

  if (raw.announcement_banner !== undefined) {
    next.announcement_banner = String(raw.announcement_banner ?? '').trim().slice(0, 320);
  }

  if (raw.accent_theme !== undefined) {
    const theme = String(raw.accent_theme ?? '').trim();
    if (!VALID_ACCENT_THEMES.has(theme)) {
      return {ok: false, error: 'accent_theme must be blue, indigo, emerald, or slate.'};
    }
    next.accent_theme = theme as ServerSettings['accent_theme'];
  }

  if (raw.max_exam_duration_minutes !== undefined) {
    const maxDur = Number(raw.max_exam_duration_minutes);
    if (!Number.isFinite(maxDur)) {
      return {ok: false, error: 'max_exam_duration_minutes must be a valid number.'};
    }
    next.max_exam_duration_minutes = Math.max(30, Math.min(360, Math.round(maxDur)));
  }

  if (raw.default_passing_percentage !== undefined) {
    const passPct = Number(raw.default_passing_percentage);
    if (!Number.isFinite(passPct)) {
      return {ok: false, error: 'default_passing_percentage must be a valid number.'};
    }
    next.default_passing_percentage = Math.max(0, Math.min(100, Math.round(passPct)));
  }

  if (raw.idle_timeout_minutes !== undefined) {
    const idleMins = Number(raw.idle_timeout_minutes);
    if (!Number.isFinite(idleMins)) {
      return {ok: false, error: 'idle_timeout_minutes must be a valid number.'};
    }
    next.idle_timeout_minutes = Math.max(10, Math.min(240, Math.round(idleMins)));
  }

  if (raw.enforce_exam_io_lockdown !== undefined) {
    if (typeof raw.enforce_exam_io_lockdown !== 'boolean') {
      return {ok: false, error: 'enforce_exam_io_lockdown must be a boolean.'};
    }
    next.enforce_exam_io_lockdown = raw.enforce_exam_io_lockdown;
  }

  if (raw.require_student_face_verification !== undefined) {
    if (typeof raw.require_student_face_verification !== 'boolean') {
      return {ok: false, error: 'require_student_face_verification must be a boolean.'};
    }
    next.require_student_face_verification = raw.require_student_face_verification;
  }

  if (raw.allow_demo_seeding !== undefined) {
    if (typeof raw.allow_demo_seeding !== 'boolean') {
      return {ok: false, error: 'allow_demo_seeding must be a boolean.'};
    }
    next.allow_demo_seeding = raw.allow_demo_seeding;
  }

  return {ok: true, next};
}

export function canAdminModifyUserRole(params: {
  actorId: string;
  actorRole: UserRole;
  targetId: string;
  targetCurrentRole: UserRole;
  nextRole: UserRole;
  totalAdminCount: number;
}): {allowed: true} | {allowed: false; reason: string} {
  if (params.actorRole !== 'admin') {
    return {allowed: false, reason: 'Only administrators can modify user roles.'};
  }
  if (params.targetId === params.actorId) {
    return {allowed: false, reason: 'You cannot change your own administrator role.'};
  }
  if (
    params.targetCurrentRole === 'admin' &&
    params.nextRole !== 'admin' &&
    params.totalAdminCount <= 1
  ) {
    return {
      allowed: false,
      reason: 'Cannot demote the last remaining administrator account.',
    };
  }
  return {allowed: true};
}

export function canAdminDeleteUser(params: {
  actorId: string;
  actorRole: UserRole;
  targetId: string;
  targetCurrentRole: UserRole;
  totalAdminCount: number;
}): {allowed: true} | {allowed: false; reason: string} {
  if (params.actorRole !== 'admin') {
    return {allowed: false, reason: 'Administrator access required.'};
  }
  if (params.targetId === params.actorId) {
    return {allowed: false, reason: 'Cannot delete your own active admin account.'};
  }
  if (params.targetCurrentRole === 'admin' && params.totalAdminCount <= 1) {
    return {
      allowed: false,
      reason: 'Cannot delete the last remaining administrator account.',
    };
  }
  return {allowed: true};
}

export function findUnauthorizedClassAssignments(params: {
  actorRole: UserRole;
  actorId: string;
  requestedClassIds: string[];
  classes: Array<{id: string; teacher_id: string | null}>;
}): string[] {
  if (params.actorRole === 'admin') {
    return [];
  }
  if (params.actorRole !== 'teacher') {
    return [...params.requestedClassIds];
  }
  const ownerByClass = new Map<string, string | null>(
    params.classes.map((c) => [c.id, c.teacher_id]),
  );
  const unauthorized: string[] = [];
  for (const cid of params.requestedClassIds) {
    const owner = ownerByClass.get(cid);
    if (!owner || owner !== params.actorId) {
      unauthorized.push(cid);
    }
  }
  return unauthorized;
}

export function isMaintenanceBlockedForRole(
  policy: Pick<PublicServerPolicy, 'maintenance_mode'>,
  role: UserRole | null | undefined,
): boolean {
  if (!policy.maintenance_mode) return false;
  return role !== 'admin';
}

export function resolvePostAuthRequirement(params: {
  role: UserRole;
  faceRegistered: boolean;
  requestedRole?: string | null;
}): 'ready' | 'needs_onboarding' {
  // Face registration is optional at signup/login and mandatory when starting camera-enabled exams.
  void params;
  return 'ready';
}

export function resolveOnboardingRole(params: {
  currentRole?: UserRole | null;
  requestedRole?: string | null;
  pendingRole?: string | null;
}): 'student' | 'teacher' {
  if (
    params.currentRole === 'teacher' ||
    params.requestedRole === 'teacher' ||
    params.pendingRole === 'teacher'
  ) {
    return 'teacher';
  }
  return 'student';
}

export function shouldForceSignOutOnSessionRevalidation(params: {
  revalidating: boolean;
  role: UserRole;
  serverActiveSessionId: string;
  localSessionId: string;
  enforceSingleStudentSession: boolean;
  sessionLockEstablished: boolean;
}): {forceSignOut: boolean; reason: 'revoked' | 'conflict' | null} {
  if (!params.revalidating || params.role !== 'student') {
    return {forceSignOut: false, reason: null};
  }
  const serverId = params.serverActiveSessionId.trim();
  const localId = params.localSessionId.trim();

  if (params.sessionLockEstablished && !serverId) {
    return {forceSignOut: true, reason: 'revoked'};
  }
  if (params.enforceSingleStudentSession && serverId && serverId !== localId) {
    return {forceSignOut: true, reason: 'conflict'};
  }
  return {forceSignOut: false, reason: null};
}

export type AdminUserFilter =
  | 'all'
  | 'student'
  | 'teacher'
  | 'admin'
  | 'pending_teacher'
  | 'unverified_email'
  | 'locked_session';

export interface AdminUserSummary {
  totalUsers: number;
  adminCount: number;
  teacherCount: number;
  studentCount: number;
  pendingTeacherCount: number;
  unverifiedEmailCount: number;
  lockedSessionCount: number;
}

export function computeAdminUserSummary(
  users: Array<
    Pick<User, 'role' | 'teacher_approval_status' | 'email_confirmed' | 'active_sessions'>
  >,
): AdminUserSummary {
  let adminCount = 0;
  let teacherCount = 0;
  let studentCount = 0;
  let pendingTeacherCount = 0;
  let unverifiedEmailCount = 0;
  let lockedSessionCount = 0;

  for (const u of users) {
    if (u.role === 'admin') adminCount += 1;
    else if (u.role === 'teacher') teacherCount += 1;
    else studentCount += 1;

    if (u.teacher_approval_status === 'pending') pendingTeacherCount += 1;
    if (u.email_confirmed === false) unverifiedEmailCount += 1;
    if ((u.active_sessions ?? 0) > 0) lockedSessionCount += 1;
  }

  return {
    totalUsers: users.length,
    adminCount,
    teacherCount,
    studentCount,
    pendingTeacherCount,
    unverifiedEmailCount,
    lockedSessionCount,
  };
}

export function filterAdminUsers<
  T extends Pick<
    User,
    | 'name'
    | 'email'
    | 'role'
    | 'department'
    | 'student_id'
    | 'teacher_approval_status'
    | 'email_confirmed'
    | 'active_sessions'
  >,
>(users: T[], search: string, filter: AdminUserFilter): T[] {
  const q = search.trim().toLowerCase();
  return users.filter((u) => {
    if (filter === 'pending_teacher') {
      if (u.teacher_approval_status !== 'pending') return false;
    } else if (filter === 'unverified_email') {
      if (u.email_confirmed !== false) return false;
    } else if (filter === 'locked_session') {
      if ((u.active_sessions ?? 0) <= 0) return false;
    } else if (filter !== 'all') {
      if (u.role !== filter) return false;
    }

    if (!q) return true;
    return (
      u.name.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      (u.department || '').toLowerCase().includes(q) ||
      (u.student_id || '').toLowerCase().includes(q)
    );
  });
}

export interface TeacherOverview {
  classCount: number;
  totalEnrolledStudents: number;
  examCount: number;
  openExamCount: number;
  totalAttempts: number;
  flaggedAttempts: number;
}

export function computeTeacherOverview(
  exams: Array<Pick<Exam, 'schedule_state' | 'attempt_count' | 'flagged_count'>>,
  classes: Array<Pick<ClassSummary, 'student_count'>>,
): TeacherOverview {
  let totalEnrolledStudents = 0;
  for (const cls of classes) {
    totalEnrolledStudents += Math.max(0, Number(cls.student_count ?? 0));
  }
  let openExamCount = 0;
  let totalAttempts = 0;
  let flaggedAttempts = 0;
  for (const exam of exams) {
    if (exam.schedule_state === 'open') openExamCount += 1;
    totalAttempts += Math.max(0, Number(exam.attempt_count ?? 0));
    flaggedAttempts += Math.max(0, Number(exam.flagged_count ?? 0));
  }
  return {
    classCount: classes.length,
    totalEnrolledStudents,
    examCount: exams.length,
    openExamCount,
    totalAttempts,
    flaggedAttempts,
  };
}

export type StudentExamStatusFilter =
  | 'all'
  | 'open'
  | 'in_progress'
  | 'retake_ready'
  | 'upcoming'
  | 'closed';

export interface StudentOverview {
  openExamCount: number;
  inProgressCount: number;
  retakeReadyCount: number;
  enrolledClassCount: number;
  completedCount: number;
  publishedAvgPct: number | null;
}

export function computeStudentOverview(
  exams: Array<Pick<Exam, 'schedule_state' | 'my_attempt'>>,
  classes: unknown[],
  history: Array<Pick<StudentHistoryItem, 'status' | 'results_published' | 'score' | 'total_marks'>>,
): StudentOverview {
  let openExamCount = 0;
  let inProgressCount = 0;
  let retakeReadyCount = 0;

  for (const exam of exams) {
    const attempt = exam.my_attempt;
    if (attempt?.status === 'in_progress') {
      inProgressCount += 1;
    } else if (attempt?.retake_allowed) {
      retakeReadyCount += 1;
    }
    if (
      exam.schedule_state === 'open' &&
      (!attempt || attempt.status === 'in_progress' || Boolean(attempt.retake_allowed))
    ) {
      openExamCount += 1;
    }
  }

  let completedCount = 0;
  let pctSum = 0;
  let gradedCount = 0;
  for (const h of history) {
    if (h.status !== 'in_progress') {
      completedCount += 1;
    }
    if (
      h.status !== 'in_progress' &&
      h.results_published &&
      h.score !== null &&
      h.total_marks > 0
    ) {
      pctSum += (h.score / h.total_marks) * 100;
      gradedCount += 1;
    }
  }

  return {
    openExamCount,
    inProgressCount,
    retakeReadyCount,
    enrolledClassCount: classes.length,
    completedCount,
    publishedAvgPct: gradedCount > 0 ? Math.round(pctSum / gradedCount) : null,
  };
}

export function filterStudentExams<
  T extends Pick<
    Exam,
    'title' | 'subject' | 'description' | 'schedule_state' | 'assigned_class_ids' | 'my_attempt'
  >,
>(
  exams: T[],
  classFilter: string,
  statusFilter: StudentExamStatusFilter,
  search: string,
): T[] {
  const q = search.trim().toLowerCase();
  return exams.filter((exam) => {
    if (classFilter !== 'all' && !(exam.assigned_class_ids || []).includes(classFilter)) {
      return false;
    }
    const attempt = exam.my_attempt;
    if (statusFilter === 'open') {
      if (exam.schedule_state !== 'open') return false;
    } else if (statusFilter === 'in_progress') {
      if (attempt?.status !== 'in_progress') return false;
    } else if (statusFilter === 'retake_ready') {
      if (!attempt?.retake_allowed || attempt.status === 'in_progress') return false;
    } else if (statusFilter === 'upcoming') {
      if (exam.schedule_state !== 'upcoming') return false;
    } else if (statusFilter === 'closed') {
      if (exam.schedule_state !== 'closed') return false;
    }

    if (!q) return true;
    return (
      exam.title.toLowerCase().includes(q) ||
      exam.subject.toLowerCase().includes(q) ||
      (exam.description || '').toLowerCase().includes(q)
    );
  });
}

export function buildSupabaseSqlEditorUrl(host: string): string | null {
  const cleanHost = String(host || '').trim().toLowerCase();
  const match = cleanHost.match(/^([a-z0-9-]+)\.supabase\.co$/);
  if (!match?.[1]) return null;
  return `https://supabase.com/dashboard/project/${match[1]}/sql/new`;
}
