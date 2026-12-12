import type {SupabaseClient, User as SupabaseAuthUser} from '@supabase/supabase-js';
import {getSupabaseClient, isSupabaseConfigured} from '../config/supabase';
import type {
  ActiveAttemptSession,
  AdminServerDbStats,
  AdminServerOverview,
  AppNotification,
  AttemptResult,
  AttemptStatus,
  AuditLogEntry,
  BiometricProfile,
  CheatReport,
  CheatReportAnswerItem,
  ClassStudentMember,
  ClassSummary,
  DifficultyLevel,
  EmailDispatchRecord,
  EmailDispatchStatus,
  EmailDispatchSummary,
  Exam,
  ExamAnalytics,
  ExamClassRef,
  ExamVisibilityMode,
  ProctoringConfig,
  PublicServerPolicy,
  QuestionAnalyticsItem,
  QuestionBankItem,
  QuestionReviewItem,
  QuestionType,
  ReviewDecision,
  RiskLevel,
  RiskThresholds,
  ServerSettings,
  SnapshotRecord,
  StudentAttemptSummary,
  StudentHistoryItem,
  StudentQuestion,
  SubjectSummary,
  TeacherAttemptRow,
  TeacherQuestion,
  User,
  UserPreferences,
  UserRole,
  ViolationRecord,
  ViolationType,
  ViolationWeights,
} from '../types/index';
import {
  buildAuditLogCanonical,
  buildScoreBuckets,
  classifyAuthLoginError,
  classifyAuthMailDeliveryError,
  classifySignUpOutcome,
  computeRemainingSeconds,
  createInitialBiometricProfile,
  csvEscapeCell,
  DEFAULT_PROCTORING_CONFIG,
  DEFAULT_THRESHOLDS,
  DEFAULT_WEIGHTS,
  isStudentEligibleForExam,
  isSupabaseSchemaMissingError,
  isValidClassIdFormat,
  isValidJoinCodeFormat,
  matchShortAnswer,
  normalizeAuthEmail,
  normalizeClassId,
  normalizeDescriptorList,
  normalizeIsoTimestamp,
  normalizeJoinCode,
  normalizeProctoringConfig,
  normalizeRegistrationRole,
  normalizeRiskThresholds,
  normalizeVisibilityMode,
  parseFiniteIntInRange,
  parseStoredFaceDescriptors,
  quantizeFaceDescriptor,
  serializeBiometricProfile,
  sha256HexString,
  sortAnalyticsQuestionsHardestFirst,
  validateExamScheduleWindow,
  verifyAuditLogEntryHash,
  type RegistrationRole,
} from '../utils/examLogic';
import {
  buildDemoExamSpecs,
  DEMO_CLASS_SPECS,
  DEMO_QUESTION_BANK,
} from '../data/demoData';
import {
  isValidEmailAddress,
  normalizeEmailAddress,
  type CustomMailCategory,
  type MailDeliveryMode,
  type MailPriority,
} from '../utils/mailLogic';
import {
  DEFAULT_USER_PREFERENCES,
  normalizeUserPreferences,
} from '../utils/preferences';
import {
  canAdminDeleteUser,
  canAdminModifyUserRole,
  clampServerSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
  findUnauthorizedClassAssignments,
  resolveOnboardingRole,
  resolvePostAuthRequirement,
  shouldForceSignOutOnSessionRevalidation,
  toPublicServerPolicy,
} from '../utils/rbac';

export interface MailStatusResponse {
  configured: boolean;
  provider: string;
  sender_masked: string | null;
  from_name: string;
}

export interface SendCustomMailPayload {
  to: string[];
  cc?: string[];
  subject: string;
  message: string;
  category: CustomMailCategory;
  priority?: MailPriority;
  deliveryMode?: MailDeliveryMode;
  replyTo?: string;
  actionLabel?: string;
  actionUrl?: string;
}

export interface SendCustomMailResponse {
  ok: boolean;
  sent_count: number;
  failed_count: number;
  recipients_count: number;
  sender_name?: string;
  failures?: Array<{recipient: string; error: string}>;
  message_id?: string;
}

export interface MailRecipientCandidate {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  department?: string;
  email_notifications: boolean;
}

async function resolveAccessTokenForApi(sb: SupabaseClient): Promise<string | null> {
  if (memoryToken) return memoryToken;
  try {
    const {data} = await sb.auth.getSession();
    const tok = data.session?.access_token || null;
    if (tok) setAuthToken(tok);
    return tok;
  } catch {
    return null;
  }
}

async function filterEmailNotificationOptIns(
  sb: SupabaseClient,
  candidates: Array<{userId: string; email: string}>,
): Promise<string[]> {
  const cleanCandidates = candidates
    .map((c) => ({userId: c.userId, email: normalizeEmailAddress(c.email)}))
    .filter((c) => Boolean(c.userId) && isValidEmailAddress(c.email));
  if (cleanCandidates.length === 0) return [];

  const uniqueIds = Array.from(new Set(cleanCandidates.map((c) => c.userId)));
  const optedOut = new Set<string>();
  try {
    const {data} = await sb.from('profiles').select('id, preferences').in('id', uniqueIds);
    for (const row of data || []) {
      const prefs = (row.preferences as Partial<UserPreferences> | null) || null;
      if (prefs && prefs.email_notifications === false) {
        optedOut.add(String(row.id));
      }
    }
  } catch {
    // If preferences query fails, default to opt-in
  }

  return Array.from(
    new Set(cleanCandidates.filter((c) => !optedOut.has(c.userId)).map((c) => c.email)),
  );
}

async function sendMailBestEffort(
  sb: SupabaseClient,
  payload: SendCustomMailPayload,
): Promise<void> {
  if (typeof window === 'undefined' || payload.to.length === 0) return;
  const token = await resolveAccessTokenForApi(sb);
  if (!token) return;
  try {
    await fetch('/api/mail/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    // Never block academic grading/publishing if mail server is unconfigured or unreachable
  }
}

let memoryToken: string | null = null;
const SESSION_STORAGE_KEY = 'fairtest_active_session_id';
const STUDENT_LOCK_ESTABLISHED_KEY = 'fairtest_student_lock_established';
const PENDING_BIO_PREFIX = 'fairtest_pending_bio:';
const EVIDENCE_RETENTION_DAYS = 30;
const recentViolationCache = new Map<string, number>();

interface PendingRegistrationBio {
  name: string;
  role: RegistrationRole;
  faceDataUrl?: string;
  faceDescriptors?: number[][] | null;
  savedAt: string;
}

function savePendingRegistrationBio(email: string, data: PendingRegistrationBio): void {
  if (typeof window === 'undefined') return;
  const clean = normalizeAuthEmail(email);
  if (!clean) return;
  try {
    window.localStorage.setItem(`${PENDING_BIO_PREFIX}${clean}`, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

function consumePendingRegistrationBio(email: string): PendingRegistrationBio | null {
  if (typeof window === 'undefined') return null;
  const clean = normalizeAuthEmail(email);
  if (!clean) return null;
  try {
    const key = `${PENDING_BIO_PREFIX}${clean}`;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    window.localStorage.removeItem(key);
    return JSON.parse(raw) as PendingRegistrationBio;
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;

  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export interface QuestionInputPayload {
  question_type: QuestionType;
  text: string;
  options: string[];
  correct_option: number;
  accepted_answers: string[];
  marks: number;
  subject: string;
  topic: string;
  difficulty: DifficultyLevel;
  save_to_bank?: boolean;
}

const DEFAULT_PREFERENCES: UserPreferences = DEFAULT_USER_PREFERENCES;

function requireSupabase(): SupabaseClient {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured) {
    throw new ApiError(
      503,
      'Supabase is not configured yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to your environment and run supabase/schema.sql.',
    );
  }
  return client;
}

function throwSupabaseError(
  error: {message?: string; code?: string} | null,
  fallbackMsg: string,
  defaultStatus = 400,
): never {
  const code = error?.code || '';
  const msg = error?.message || fallbackMsg;
  if (isSupabaseSchemaMissingError(code, msg)) {
    throw new ApiError(
      503,
      'Supabase database schema is not initialized yet. Run supabase/schema.sql in your Supabase Dashboard SQL Editor and reload.',
    );
  }
  if (code === '42501') {
    throw new ApiError(403, msg);
  }
  if (code === 'PGRST116') {
    throw new ApiError(404, msg);
  }
  if (code === '23505') {
    throw new ApiError(409, msg);
  }
  throw new ApiError(defaultStatus, msg);
}

function throwExamRpcError(
  error: {message?: string; code?: string} | null,
  fallbackMsg: string,
): never {
  const msg = error?.message || fallbackMsg;
  if (isSupabaseSchemaMissingError(error?.code, msg) || msg.includes('PGRST202')) {
    throw new ApiError(
      503,
      'Database RPCs are outdated. Run supabase/migrations/0001_phase0_security_hardening.sql (or updated supabase/schema.sql) in the Supabase SQL Editor.',
    );
  }
  if (msg.includes('EXAM_NOT_FOUND')) throw new ApiError(404, 'Exam not found.');
  if (msg.includes('ATTEMPT_NOT_FOUND')) throw new ApiError(404, 'Exam attempt not found.');
  if (msg.includes('ALREADY_SUBMITTED')) throw new ApiError(409, 'You have already submitted this exam.');
  if (msg.includes('ATTEMPT_ALREADY_ENDED')) throw new ApiError(409, 'Exam attempt has already ended.');
  if (msg.includes('EXAM_TIME_EXPIRED')) throw new ApiError(409, 'Exam time has expired.');
  if (msg.includes('EXAM_NOT_OPEN_YET')) throw new ApiError(403, 'This exam has not opened yet.');
  if (msg.includes('EXAM_SCHEDULE_CLOSED')) throw new ApiError(403, 'This exam schedule has closed.');
  if (msg.includes('NO_QUESTIONS')) throw new ApiError(400, 'This exam does not have any questions yet.');
  if (msg.includes('CAMERA_REQUIRED')) {
    throw new ApiError(400, 'Camera consent and live video feed are required for this exam.');
  }
  if (msg.includes('FACE_REGISTRATION_REQUIRED')) {
    throw new ApiError(
      403,
      'Biometric face registration is required before starting a camera-enabled exam.',
    );
  }
  if (msg.includes('INVALID_ACCESS_CODE')) throw new ApiError(403, 'Invalid exam access code.');
  if (msg.includes('NOT_ENROLLED_IN_CLASS')) {
    throw new ApiError(403, 'You must be enrolled in one of this exam’s assigned classes to start.');
  }
  if (msg.includes('MAINTENANCE_MODE_ACTIVE')) {
    throw new ApiError(
      403,
      'Server maintenance mode is active. Starting new exam sessions is temporarily paused.',
    );
  }
  if (msg.includes('INVALID_VIOLATION_TYPE')) {
    throw new ApiError(400, 'Invalid violation type.');
  }
  throwSupabaseError(error, fallbackMsg, 500);
}

function getOrCreateLocalSessionId(): string {
  if (typeof window === 'undefined' || !window.sessionStorage) {
    return `sess_${Math.random().toString(36).slice(2, 12)}`;
  }
  let existing = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
  if (!existing) {
    existing =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `sess_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, existing);
  }
  return existing;
}

function rotateLocalSessionId(): string {
  const fresh =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `sess_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  if (typeof window !== 'undefined' && window.sessionStorage) {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, fresh);
  }
  return fresh;
}

function markStudentSessionLockEstablished(): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.setItem(STUDENT_LOCK_ESTABLISHED_KEY, '1');
  } catch {
    // Ignore storage errors
  }
}

function isStudentSessionLockEstablished(): boolean {
  if (typeof window === 'undefined' || !window.sessionStorage) return false;
  try {
    return window.sessionStorage.getItem(STUDENT_LOCK_ESTABLISHED_KEY) === '1';
  } catch {
    return false;
  }
}

function clearStudentSessionLockEstablished(): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.removeItem(STUDENT_LOCK_ESTABLISHED_KEY);
  } catch {
    // Ignore storage errors
  }
}

function makeDocId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${rand}`;
}

function generateJoinCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function tsToIso(value: unknown, fallback?: string): string {
  return normalizeIsoTimestamp(value, fallback);
}

function computeScheduleState(startIso: string, endIso: string): 'upcoming' | 'open' | 'closed' {
  const now = Date.now();
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isNaN(start) && now < start) return 'upcoming';
  if (!Number.isNaN(end) && now > end) return 'closed';
  return 'open';
}

async function sha256Hex(input: string): Promise<string> {
  return sha256HexString(input);
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Unable to read image blob'));
    reader.readAsDataURL(blob);
  });
}

async function blobToBoundedDataUrl(blob: Blob, maxChars = 115000): Promise<string> {
  const direct = await blobToDataUrl(blob);
  if (direct.length <= maxChars || typeof document === 'undefined') {
    return direct.slice(0, maxChars);
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Unable to decode captured frame'));
    el.src = direct;
  });
  const targetWidth = Math.min(320, img.naturalWidth || 320);
  const ratio = img.naturalWidth > 0 ? targetWidth / img.naturalWidth : 1;
  const targetHeight = Math.max(120, Math.round((img.naturalHeight || 240) * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return direct.slice(0, maxChars);
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
  for (const quality of [0.7, 0.55, 0.4, 0.25]) {
    const encoded = canvas.toDataURL('image/jpeg', quality);
    if (encoded.length <= maxChars) return encoded;
  }
  return canvas.toDataURL('image/jpeg', 0.2).slice(0, maxChars);
}

async function requireAuthSessionUser(): Promise<{
  sb: SupabaseClient;
  authUser: SupabaseAuthUser;
  accessToken: string;
}> {
  const sb = requireSupabase();
  const {data, error} = await sb.auth.getSession();
  if (error || !data.session?.user) {
    throw new ApiError(401, 'Authentication required. Please sign in to continue.');
  }
  setAuthToken(data.session.access_token);
  return {
    sb,
    authUser: data.session.user,
    accessToken: data.session.access_token,
  };
}

async function fetchUserRecord(sb: SupabaseClient, uid: string): Promise<{
  user: User;
  activeSessionId: string;
} | null> {
  const {data: profileRow, error: profileErr} = await sb
    .from('profiles')
    .select('*')
    .eq('id', uid)
    .maybeSingle();

  if (profileErr) {
    throwSupabaseError(profileErr, 'Unable to load user profile', 500);
  }
  if (!profileRow) return null;

  const {data: privRow} = await sb
    .from('user_private_info')
    .select('*')
    .eq('user_id', uid)
    .maybeSingle();

  const privateData = (privRow || {}) as Record<string, unknown>;
  const parsedFaces = parseStoredFaceDescriptors(privateData.face_descriptor);

  const activeSessionId = String(profileRow.active_session_id || '');

  return {
    activeSessionId,
    user: {
      id: uid,
      name: String(profileRow.name || ''),
      email: String(privateData.email || ''),
      role: (profileRow.role as UserRole) || 'student',
      requested_role: profileRow.requested_role === 'teacher' ? 'teacher' : 'student',
      teacher_approval_status:
        (profileRow.teacher_approval_status as User['teacher_approval_status']) || 'none',
      department: String(profileRow.department || ''),
      student_id: String(privateData.student_id || ''),
      bio: String(profileRow.bio || ''),
      preferences: normalizeUserPreferences(
        (profileRow.preferences as Partial<UserPreferences>) || null,
      ),
      face_registered: Boolean(profileRow.face_registered),
      face_descriptor_ready: Boolean(profileRow.face_descriptor_ready),
      face_descriptor: parsedFaces.primary,
      face_descriptors: parsedFaces.all,
      face_biometric_profile: parsedFaces.profile,
      face_angle_count: parsedFaces.all.length || (profileRow.face_registered ? 1 : 0),
      face_registered_at: privateData.face_registered_at
        ? String(privateData.face_registered_at)
        : null,
      face_image_url: privateData.face_image_data ? String(privateData.face_image_data) : null,
      created_at: tsToIso(profileRow.created_at),
      active_sessions: activeSessionId ? 1 : 0,
    },
  };
}

async function requireSignedInUser(): Promise<{sb: SupabaseClient; user: User}> {
  const {sb, authUser} = await requireAuthSessionUser();
  const res = await fetchUserRecord(sb, authUser.id);
  if (!res) {
    throw new ApiError(404, 'Account onboarding incomplete. Please register your face profile.');
  }
  return {sb, user: res.user};
}

async function appendAuditLog(
  sb: SupabaseClient,
  params: {
    actor: Pick<User, 'id' | 'name' | 'role'>;
    action: string;
    targetType: string;
    targetId: string;
    detail: string;
  },
): Promise<void> {
  const logId = makeDocId('log');
  const createdAtIso = new Date().toISOString();
  let prevHash = 'CHAIN_HEAD';
  if (params.actor.role === 'admin') {
    try {
      const {data} = await sb
        .from('audit_logs')
        .select('entry_hash')
        .order('created_at', {ascending: false})
        .limit(1);
      if (data && data.length > 0 && data[0].entry_hash) {
        prevHash = String(data[0].entry_hash);
      } else {
        prevHash = 'GENESIS';
      }
    } catch {
      prevHash = 'CHAIN_HEAD';
    }
  }
  const actionSlice = params.action.slice(0, 80);
  const targetTypeSlice = params.targetType.slice(0, 60);
  const targetIdSlice = params.targetId.slice(0, 260);
  const detailSlice = params.detail.slice(0, 600);
  const canonical = buildAuditLogCanonical({
    prevHash,
    actorId: params.actor.id,
    action: actionSlice,
    targetType: targetTypeSlice,
    targetId: targetIdSlice,
    detail: detailSlice,
    createdAtIso,
  });
  const entryHash = await sha256Hex(canonical);
  try {
    await sb.from('audit_logs').insert({
      id: logId,
      actor_id: params.actor.id,
      actor_name: params.actor.name.slice(0, 100),
      actor_role: params.actor.role,
      action: actionSlice,
      target_type: targetTypeSlice,
      target_id: targetIdSlice,
      detail: detailSlice,
      prev_hash: prevHash,
      entry_hash: entryHash,
      created_at: createdAtIso,
    });
  } catch {
    // Non-blocking audit trail write
  }
}

function mapExamDoc(data: Record<string, unknown>, extra?: Partial<Exam>): Exam {
  const startIso = String(data.start_time || new Date().toISOString());
  const endIso = String(data.end_time || new Date(Date.now() + 86_400_000).toISOString());
  const qCount = Number(data.question_count ?? 0);
  const poolCount = Number(data.pool_count ?? 0);
  const assignedClasses = Array.isArray(data.assigned_classes)
    ? (data.assigned_classes as ExamClassRef[])
    : [];
  const assignedClassIds = Array.isArray(data.assigned_class_ids)
    ? (data.assigned_class_ids as string[])
    : assignedClasses.map((c) => c.id);

  return {
    id: String(data.id || ''),
    title: String(data.title || ''),
    subject: String(data.subject || 'General'),
    description: String(data.description || ''),
    duration_minutes: Number(data.duration_minutes ?? 20),
    start_time: startIso,
    end_time: endIso,
    schedule_state: computeScheduleState(startIso, endIso),
    max_violations: Number(data.max_violations ?? 3),
    require_webcam: Boolean(data.require_webcam ?? true),
    proctoring_config: normalizeProctoringConfig(
      (data.proctoring_config as Partial<ProctoringConfig>) || null,
    ),
    visibility_mode: normalizeVisibilityMode(data.visibility_mode as string),
    assigned_class_ids: assignedClassIds,
    assigned_classes: assignedClasses,
    results_published: Boolean(data.results_published ?? true),
    passing_percentage: Number(data.passing_percentage ?? 50),
    weights: {...DEFAULT_WEIGHTS, ...((data.weights as Partial<ViolationWeights>) || {})},
    risk_thresholds: {
      ...DEFAULT_THRESHOLDS,
      ...((data.risk_thresholds as Partial<RiskThresholds>) || {}),
    },
    question_count: qCount,
    pool_count: poolCount,
    effective_question_count: poolCount > 0 && poolCount < qCount ? poolCount : qCount,
    has_access_code: Boolean(data.has_access_code),
    total_marks: Number(data.total_marks ?? 0),
    created_by: data.created_by ? String(data.created_by) : null,
    creator_name: String(data.creator_name || 'Instructor'),
    created_at: tsToIso(data.created_at),
    ...extra,
  };
}

function getOptionAtOrder(
  options: string[],
  displayIdx: number | undefined,
  order?: number[],
): number | null {
  if (
    displayIdx === undefined ||
    displayIdx === null ||
    !Number.isInteger(displayIdx) ||
    displayIdx < 0
  ) {
    return null;
  }
  if (Array.isArray(order) && displayIdx < order.length) {
    return order[displayIdx];
  }
  return displayIdx < options.length ? displayIdx : null;
}

interface GradedAttemptComputation {
  score: number;
  totalMarks: number;
  items: QuestionReviewItem[];
}

function computeGradedAttempt(params: {
  questionIds: string[];
  questionsMap: Map<string, Record<string, unknown>>;
  keysMap: Map<string, Record<string, unknown>>;
  optionOrders: Record<string, number[]>;
  answers: Record<string, number>;
  textAnswers: Record<string, string>;
  questionGrades: Record<string, number>;
}): GradedAttemptComputation {
  let score = 0;
  let totalMarks = 0;
  const items: QuestionReviewItem[] = [];

  const orderedIds =
    params.questionIds.length > 0 ? params.questionIds : Array.from(params.questionsMap.keys());

  for (const qId of orderedIds) {
    const qDoc = params.questionsMap.get(qId);
    const keyDoc = params.keysMap.get(qId);
    if (!qDoc) continue;

    const qType = (qDoc.question_type as QuestionType) || 'mcq';
    const options = Array.isArray(qDoc.options) ? (qDoc.options as string[]) : [];
    const marks = Number(keyDoc?.marks ?? qDoc.marks ?? 1);
    const correctOption = Number(keyDoc?.correct_option ?? 0);
    const acceptedAnswers = Array.isArray(keyDoc?.accepted_answers)
      ? (keyDoc.accepted_answers as string[])
      : [];

    totalMarks += marks;
    const hasManualOverride = Object.prototype.hasOwnProperty.call(params.questionGrades, qId);

    const qSubject = String(qDoc.subject || 'General');
    const qTopic = String(qDoc.topic || '');
    const qDifficulty = (qDoc.difficulty as DifficultyLevel) || 'medium';

    if (qType === 'short_answer') {
      const chosenText = String(params.textAnswers[qId] ?? '');
      const autoCorrect =
        acceptedAnswers.length > 0 ? matchShortAnswer(chosenText, acceptedAnswers) : false;
      const awarded = hasManualOverride
        ? Math.max(0, Math.min(marks, Number(params.questionGrades[qId]) || 0))
        : autoCorrect
          ? marks
          : 0;
      score += awarded;
      items.push({
        question_id: qId,
        question_type: qType,
        subject: qSubject,
        topic: qTopic,
        difficulty: qDifficulty,
        text: String(qDoc.text || ''),
        options,
        chosen_option: null,
        chosen_text: chosenText,
        correct_option: -1,
        accepted_answers: acceptedAnswers,
        marks,
        awarded_marks: awarded,
        is_correct: awarded >= marks,
        manually_graded: hasManualOverride || acceptedAnswers.length === 0,
      });
    } else {
      const displayIdx = params.answers[qId];
      const order = params.optionOrders[qId];
      const chosenOrigIdx = getOptionAtOrder(options, displayIdx, order);
      const isCorrect = chosenOrigIdx !== null && chosenOrigIdx === correctOption;
      const awarded = hasManualOverride
        ? Math.max(0, Math.min(marks, Number(params.questionGrades[qId]) || 0))
        : isCorrect
          ? marks
          : 0;
      score += awarded;
      items.push({
        question_id: qId,
        question_type: qType,
        subject: qSubject,
        topic: qTopic,
        difficulty: qDifficulty,
        text: String(qDoc.text || ''),
        options,
        chosen_option: chosenOrigIdx,
        chosen_text: '',
        correct_option: correctOption,
        accepted_answers: [],
        marks,
        awarded_marks: awarded,
        is_correct: awarded >= marks,
        manually_graded: hasManualOverride,
      });
    }
  }

  return {score, totalMarks, items};
}

async function resolveAssignedClassRefs(
  sb: SupabaseClient,
  classIds: string[],
  currentUser?: Pick<User, 'id' | 'role'>,
): Promise<{
  assigned_class_ids: string[];
  assigned_classes: ExamClassRef[];
}> {
  const uniqueIds = Array.from(new Set(classIds.map((id) => id.trim()).filter(Boolean))).slice(0, 50);
  if (uniqueIds.length === 0) {
    return {assigned_class_ids: [], assigned_classes: []};
  }
  const {data, error} = await sb
    .from('classes')
    .select('id, name, subject, section, join_code, teacher_id')
    .in('id', uniqueIds);
  if (error || !data) {
    return {assigned_class_ids: [], assigned_classes: []};
  }
  if (currentUser && currentUser.role === 'teacher') {
    const unauthorized = findUnauthorizedClassAssignments({
      actorRole: currentUser.role,
      actorId: currentUser.id,
      requestedClassIds: uniqueIds,
      classes: data.map((r) => ({
        id: String(r.id),
        teacher_id: r.teacher_id ? String(r.teacher_id) : null,
      })),
    });
    if (unauthorized.length > 0) {
      throw new ApiError(403, 'Teachers may only assign exams to classes they own.');
    }
  }
  const validIds: string[] = [];
  const refs: ExamClassRef[] = [];
  for (const row of data) {
    validIds.push(String(row.id));
    refs.push({
      id: String(row.id),
      name: String(row.name || ''),
      subject: String(row.subject || 'General'),
      section: String(row.section || ''),
      join_code: row.join_code ? String(row.join_code) : undefined,
    });
  }
  return {assigned_class_ids: validIds, assigned_classes: refs};
}

async function assertExamOwnershipIfTeacher(
  sb: SupabaseClient,
  examId: string,
  currentUser: Pick<User, 'id' | 'role'>,
): Promise<void> {
  if (currentUser.role === 'admin') return;
  const {data: row, error} = await sb
    .from('exams')
    .select('id, created_by')
    .eq('id', examId)
    .maybeSingle();
  if (error) throwSupabaseError(error, 'Failed to verify exam ownership.', 500);
  if (!row) throw new ApiError(404, 'Exam not found.');
  if (String(row.created_by || '') !== currentUser.id) {
    throw new ApiError(403, 'Teachers may only manage exams they created.');
  }
}

async function recomputeExamTotals(
  sb: SupabaseClient,
  examId: string,
): Promise<{question_count: number; total_marks: number}> {
  const {data, error} = await sb
    .from('exam_questions')
    .select('marks')
    .eq('exam_id', examId);
  if (error) {
    throwSupabaseError(error, 'Unable to recompute exam totals', 500);
  }
  const rows = data || [];
  let totalMarks = 0;
  for (const r of rows) {
    totalMarks += Number(r.marks ?? 1);
  }
  const questionCount = rows.length;
  const {error: updErr} = await sb
    .from('exams')
    .update({
      question_count: questionCount,
      total_marks: totalMarks,
      updated_at: new Date().toISOString(),
    })
    .eq('id', examId);
  if (updErr) {
    throwSupabaseError(updErr, 'Unable to update exam totals', 500);
  }
  return {question_count: questionCount, total_marks: totalMarks};
}

export const api = {
  // ---------------------------------------------------------------------------
  // Supabase Auth & Session Lock
  // ---------------------------------------------------------------------------
  session: async (options?: {revalidating?: boolean}): Promise<{
    user: User | null;
    needsOnboarding?: boolean;
    onboardingProfile?: {name: string; email: string; requested_role?: RegistrationRole};
    sessionConflict?: boolean;
    sessionRevoked?: boolean;
  }> => {
    const sb = getSupabaseClient();
    if (!sb || !isSupabaseConfigured) {
      setAuthToken(null);
      return {user: null};
    }

    const {data, error} = await sb.auth.getSession();
    if (error || !data.session?.user) {
      setAuthToken(null);
      return {user: null};
    }

    const authUser = data.session.user;
    setAuthToken(data.session.access_token);

    let record = await fetchUserRecord(sb, authUser.id);
    if (!record) {
      const metaName = String(
        authUser.user_metadata?.full_name ||
          authUser.user_metadata?.name ||
          authUser.email?.split('@')[0] ||
          'Student',
      );
      const requestedRole = normalizeRegistrationRole(
        authUser.user_metadata?.requested_role as string | undefined,
      );
      return {
        user: null,
        needsOnboarding: true,
        onboardingProfile: {
          name: metaName,
          email: authUser.email || '',
          requested_role: requestedRole,
        },
      };
    }

    const authRequirement = resolvePostAuthRequirement({
      role: record.user.role,
      faceRegistered: Boolean(record.user.face_registered),
      requestedRole: record.user.requested_role,
    });

    if (record.user.role === 'admin') {
      // Discard any lingering pre-confirmation bio payload so admins never stall
      consumePendingRegistrationBio(record.user.email || authUser.email || '');
    } else {
      const pending = consumePendingRegistrationBio(record.user.email || authUser.email || '');
      const onboardingRole = resolveOnboardingRole({
        currentRole: record.user.role,
        requestedRole: record.user.requested_role,
        pendingRole: pending?.role,
      });
      const isTeacherApplicant = onboardingRole === 'teacher';
      if (pending && !record.user.face_registered) {
        const descriptorCandidates = !isTeacherApplicant
          ? normalizeDescriptorList(pending.faceDescriptors)
          : [];
        const bioProfile =
          !isTeacherApplicant && descriptorCandidates.length > 0
            ? createInitialBiometricProfile(descriptorCandidates)
            : null;
        const primaryVector = bioProfile?.centroid ?? bioProfile?.anchors[0] ?? [];
        const faceDataUrl = isTeacherApplicant ? pending.faceDataUrl || '' : '';
        const hasStudentBio = !isTeacherApplicant && primaryVector.length === 128;
        const hasTeacherPhoto = isTeacherApplicant && faceDataUrl.length > 0;
        if (hasStudentBio || hasTeacherPhoto) {
          const {error: onboardErr} = await sb.rpc('complete_user_onboarding', {
            p_name: (pending.name || record.user.name).slice(0, 100),
            p_face_image_data: faceDataUrl,
            p_face_descriptor:
              primaryVector.length === 128 ? quantizeFaceDescriptor(primaryVector) : [],
            p_student_id: '',
            p_session_id: getOrCreateLocalSessionId(),
            p_role: onboardingRole,
          });
          if (!onboardErr) {
            if (bioProfile) {
              await sb
                .from('user_private_info')
                .update({
                  face_descriptor: serializeBiometricProfile(bioProfile),
                  updated_at: new Date().toISOString(),
                })
                .eq('user_id', authUser.id);
            }
            const refreshed = await fetchUserRecord(sb, authUser.id);
            if (refreshed) record = refreshed;
          }
        }
      }
      if (authRequirement === 'needs_onboarding') {
        return {
          user: null,
          needsOnboarding: true,
          onboardingProfile: {
            name: record.user.name,
            email: record.user.email || authUser.email || '',
            requested_role: onboardingRole,
          },
        };
      }
    }

    const localSessionId = getOrCreateLocalSessionId();
    if (record.user.role === 'student') {
      const policy = await api.getPublicServerPolicy();
      const revalCheck = shouldForceSignOutOnSessionRevalidation({
        revalidating: Boolean(options?.revalidating),
        role: record.user.role,
        serverActiveSessionId: record.activeSessionId,
        localSessionId,
        enforceSingleStudentSession: policy.enforce_single_student_session,
        sessionLockEstablished: isStudentSessionLockEstablished(),
      });
      if (revalCheck.forceSignOut) {
        clearStudentSessionLockEstablished();
        setAuthToken(null);
        try {
          await sb.auth.signOut();
        } catch {
          // Ignore sign-out errors during revocation enforcement
        }
        return {
          user: null,
          sessionConflict: revalCheck.reason === 'conflict',
          sessionRevoked: revalCheck.reason === 'revoked',
        };
      }

      if (record.activeSessionId && record.activeSessionId !== localSessionId) {
        if (policy.enforce_single_student_session) {
          return {user: null, sessionConflict: true};
        }
      }
      if (!record.activeSessionId || record.activeSessionId !== localSessionId) {
        try {
          await sb
            .from('profiles')
            .update({
              active_session_id: localSessionId,
              active_session_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq('id', authUser.id);
        } catch {
          // Best-effort session lock restoration
        }
      }
      markStudentSessionLockEstablished();
    }

    return {user: record.user};
  },

  login: async (payload: {
    email: string;
    password: string;
    forceTakeover?: boolean;
  }): Promise<{token: string; user: User}> => {
    const sb = requireSupabase();
    const cleanEmail = normalizeAuthEmail(payload.email);
    const {data, error} = await sb.auth.signInWithPassword({
      email: cleanEmail,
      password: payload.password,
    });
    if (error || !data.session?.user) {
      const classified = classifyAuthLoginError(error?.message);
      throw new ApiError(401, classified.message, {
        auth_error_code: classified.code,
        email: cleanEmail,
        show_resend_confirmation: classified.showResendConfirmation,
        show_password_reset: classified.showPasswordReset,
      });
    }

    const authUser = data.session.user;
    const token = data.session.access_token;
    setAuthToken(token);

    let record = await fetchUserRecord(sb, authUser.id);
    if (!record) {
      const metaName = String(
        authUser.user_metadata?.full_name ||
          authUser.user_metadata?.name ||
          authUser.email?.split('@')[0] ||
          '',
      );
      const requestedRole = normalizeRegistrationRole(
        authUser.user_metadata?.requested_role as string | undefined,
      );
      throw new ApiError(404, 'Complete your profile and photo registration to continue.', {
        needs_onboarding: true,
        default_name: metaName,
        email: authUser.email || '',
        requested_role: requestedRole,
      });
    }

    const loginAuthReq = resolvePostAuthRequirement({
      role: record.user.role,
      faceRegistered: Boolean(record.user.face_registered),
      requestedRole: record.user.requested_role,
    });

    if (record.user.role === 'admin') {
      consumePendingRegistrationBio(record.user.email || authUser.email || '');
    } else {
      const pending = consumePendingRegistrationBio(record.user.email || authUser.email || '');
      const onboardingRole = resolveOnboardingRole({
        currentRole: record.user.role,
        requestedRole: record.user.requested_role,
        pendingRole: pending?.role,
      });
      const isTeacherApplicant = onboardingRole === 'teacher';
      if (pending && !record.user.face_registered) {
        const descriptorCandidates = !isTeacherApplicant
          ? normalizeDescriptorList(pending.faceDescriptors)
          : [];
        const bioProfile =
          !isTeacherApplicant && descriptorCandidates.length > 0
            ? createInitialBiometricProfile(descriptorCandidates)
            : null;
        const primaryVector = bioProfile?.centroid ?? bioProfile?.anchors[0] ?? [];
        const faceDataUrl = isTeacherApplicant ? pending.faceDataUrl || '' : '';
        const hasStudentBio = !isTeacherApplicant && primaryVector.length === 128;
        const hasTeacherPhoto = isTeacherApplicant && faceDataUrl.length > 0;
        if (hasStudentBio || hasTeacherPhoto) {
          const {error: onboardErr} = await sb.rpc('complete_user_onboarding', {
            p_name: (pending.name || record.user.name).slice(0, 100),
            p_face_image_data: faceDataUrl,
            p_face_descriptor:
              primaryVector.length === 128 ? quantizeFaceDescriptor(primaryVector) : [],
            p_student_id: '',
            p_session_id: getOrCreateLocalSessionId(),
            p_role: onboardingRole,
          });
          if (!onboardErr) {
            if (bioProfile) {
              await sb
                .from('user_private_info')
                .update({
                  face_descriptor: serializeBiometricProfile(bioProfile),
                  updated_at: new Date().toISOString(),
                })
                .eq('user_id', authUser.id);
            }
            const refreshed = await fetchUserRecord(sb, authUser.id);
            if (refreshed) record = refreshed;
          }
        }
      }
      if (loginAuthReq === 'needs_onboarding') {
        throw new ApiError(404, 'Complete your profile setup to continue.', {
          needs_onboarding: true,
          default_name: record.user.name,
          email: record.user.email || authUser.email || '',
          requested_role: onboardingRole,
        });
      }
    }

    const localSessionId = getOrCreateLocalSessionId();
    if (
      record.user.role === 'student' &&
      record.activeSessionId &&
      record.activeSessionId !== localSessionId &&
      !payload.forceTakeover
    ) {
      const policy = await api.getPublicServerPolicy();
      if (policy.enforce_single_student_session) {
        throw new ApiError(
          409,
          'Active session already exists for this student account. Second login is blocked while another session is open.',
          {can_takeover: true},
        );
      }
    }

    const {error: updErr} = await sb
      .from('profiles')
      .update({
        active_session_id: localSessionId,
        active_session_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', authUser.id);
    if (updErr) {
      throwSupabaseError(updErr, 'Unable to update active session lock.', 500);
    }

    const updated = await fetchUserRecord(sb, authUser.id);
    if (!updated) {
      throw new ApiError(500, 'Unable to load user profile after sign-in.');
    }

    if (updated.user.role === 'student') {
      markStudentSessionLockEstablished();
    }

    if (payload.forceTakeover) {
      await appendAuditLog(sb, {
        actor: updated.user,
        action: 'session_takeover',
        targetType: 'user',
        targetId: updated.user.id,
        detail: 'Student took over active browser session',
      });
    }

    return {token, user: updated.user};
  },

  takeoverSession: async (): Promise<{token: string; user: User}> => {
    const {sb, authUser, accessToken} = await requireAuthSessionUser();
    const localSessionId = getOrCreateLocalSessionId();
    const {error: updErr} = await sb
      .from('profiles')
      .update({
        active_session_id: localSessionId,
        active_session_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', authUser.id);
    if (updErr) {
      throwSupabaseError(updErr, 'Unable to take over session.', 500);
    }
    const updated = await fetchUserRecord(sb, authUser.id);
    if (!updated) {
      throw new ApiError(404, 'Account onboarding incomplete.');
    }
    if (updated.user.role === 'student') {
      markStudentSessionLockEstablished();
    }
    await appendAuditLog(sb, {
      actor: updated.user,
      action: 'session_takeover',
      targetType: 'user',
      targetId: updated.user.id,
      detail: 'Student took over active browser session',
    });
    return {token: accessToken, user: updated.user};
  },

  register: async (payload: {
    name: string;
    email: string;
    password: string;
    role?: RegistrationRole;
    faceBlob?: Blob | null;
    faceDescriptor?: number[] | null;
    faceDescriptors?: number[][] | null;
  }): Promise<{
    token?: string;
    user?: User;
    needsEmailConfirmation?: boolean;
    message?: string;
  }> => {
    const sb = requireSupabase();
    const cleanName = payload.name.trim();
    const cleanEmail = normalizeAuthEmail(payload.email);
    const requestedRole = normalizeRegistrationRole(payload.role);
    if (cleanName.length < 2) {
      throw new ApiError(400, 'Please enter your full name (at least 2 characters).');
    }
    const policy = await api.getPublicServerPolicy();
    if (!policy.allow_public_registration) {
      throw new ApiError(
        403,
        'New public account registration is currently disabled by an administrator.',
      );
    }
    if (requestedRole === 'teacher' && !policy.allow_teacher_requests) {
      throw new ApiError(
        403,
        'Teacher access requests are currently disabled by an administrator.',
      );
    }
    const {data, error} = await sb.auth.signUp({
      email: cleanEmail,
      password: payload.password,
      options: {
        data: {
          full_name: cleanName.slice(0, 100),
          requested_role: requestedRole,
        },
        emailRedirectTo:
          typeof window !== 'undefined' ? `${window.location.origin}/login` : undefined,
      },
    });
    if (error) {
      const classified = classifyAuthMailDeliveryError(error.message);
      throw new ApiError(400, classified.message);
    }
    const outcome = classifySignUpOutcome({
      hasSession: Boolean(data.session),
      identitiesCount: Array.isArray(data.user?.identities) ? data.user.identities.length : null,
    });
    if (outcome === 'already_exists') {
      throw new ApiError(
        409,
        `An account for ${cleanEmail} already exists (or is awaiting email confirmation). Sign in with your existing password, resend the confirmation email, or reset your password.`,
        {
          already_exists: true,
          email: cleanEmail,
          show_resend_confirmation: true,
          show_password_reset: true,
        },
      );
    }
    if (outcome === 'needs_confirmation' || !data.session) {
      const pendingBioProfile =
        requestedRole === 'student'
          ? createInitialBiometricProfile(
              normalizeDescriptorList(
                payload.faceDescriptors && payload.faceDescriptors.length > 0
                  ? payload.faceDescriptors
                  : payload.faceDescriptor,
              ),
            )
          : null;
      const pendingPhotoUrl =
        payload.faceBlob && requestedRole === 'teacher'
          ? await blobToBoundedDataUrl(payload.faceBlob, 115000)
          : '';
      savePendingRegistrationBio(cleanEmail, {
        name: cleanName,
        role: requestedRole,
        faceDataUrl: pendingPhotoUrl,
        faceDescriptors: pendingBioProfile ? pendingBioProfile.anchors : null,
        savedAt: new Date().toISOString(),
      });
      return {
        needsEmailConfirmation: true,
        message: `Account created for ${cleanEmail}. Check your inbox (and Spam/Junk folder) for the Supabase confirmation link, then sign in to finish setup.`,
      };
    }

    const token = data.session.access_token;
    setAuthToken(token);
    const onboarded = await api.completeOnboarding({
      name: cleanName,
      role: requestedRole,
      faceBlob: payload.faceBlob ?? null,
      faceDescriptor: payload.faceDescriptor,
      faceDescriptors: payload.faceDescriptors,
    });
    return {
      token: onboarded.token,
      user: onboarded.user,
      needsEmailConfirmation: false,
    };
  },

  resendConfirmationEmail: async (email: string): Promise<{message: string}> => {
    const sb = requireSupabase();
    const cleanEmail = normalizeAuthEmail(email);
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new ApiError(400, 'Enter your email address first to resend confirmation.');
    }
    const {error} = await sb.auth.resend({
      type: 'signup',
      email: cleanEmail,
      options: {
        emailRedirectTo:
          typeof window !== 'undefined' ? `${window.location.origin}/login` : undefined,
      },
    });
    if (error) {
      const classified = classifyAuthMailDeliveryError(error.message);
      throw new ApiError(400, classified.message);
    }
    return {
      message: `Confirmation request sent to ${cleanEmail} via Supabase Auth. Check your inbox and Spam/Junk folder, then open the link before signing in.`,
    };
  },

  requestPasswordReset: async (email: string): Promise<{message: string}> => {
    const sb = requireSupabase();
    const cleanEmail = normalizeAuthEmail(email);
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new ApiError(400, 'Enter your email address first to receive a password reset link.');
    }

    // Use custom server-side endpoint with internal SMTP
    const token = await resolveAccessTokenForApi(sb);
    if (!token) {
      throw new ApiError(401, 'Authentication required to send password reset email.');
    }

    const res = await fetch('/api/auth/password-reset', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({email: cleanEmail}),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({message: 'Failed to send reset email'}));
      throw new ApiError(res.status, err.message || 'Failed to send password reset email');
    }

    return {
      message: `If an account exists for ${cleanEmail}, a password reset link has been sent via our internal mail service. Check your inbox (and Spam/Junk folder).`,
    };
  },

  // Custom password reset using internal SMTP (bypasses Supabase Auth email)
  requestPasswordResetCustom: async (email: string): Promise<{message: string}> => {
    const sb = requireSupabase();
    const cleanEmail = normalizeAuthEmail(email);
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new ApiError(400, 'Enter your email address first to receive a password reset link.');
    }

    // Call server-side endpoint to generate link and send via internal SMTP
    const token = await resolveAccessTokenForApi(sb);
    if (!token) {
      throw new ApiError(401, 'Authentication required to send password reset email.');
    }

    const res = await fetch('/api/auth/password-reset', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({email: cleanEmail}),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({message: 'Failed to send reset email'}));
      throw new ApiError(res.status, err.message || 'Failed to send password reset email');
    }

    return {
      message: `If an account exists for ${cleanEmail}, a password reset link has been sent via our internal mail service. Check your inbox (and Spam/Junk folder).`,
    };
  },

  updateRecoveredPassword: async (newPassword: string): Promise<{ok: boolean}> => {
    const sb = requireSupabase();
    if (newPassword.length < 6) {
      throw new ApiError(400, 'New password must be at least 6 characters.');
    }
    const {error} = await sb.auth.updateUser({password: newPassword});
    if (error) {
      throw new ApiError(400, error.message || 'Unable to update password.');
    }
    return {ok: true};
  },

  completeOnboarding: async (payload: {
    name: string;
    role?: RegistrationRole;
    faceBlob?: Blob | null;
    faceDescriptor?: number[] | null;
    faceDescriptors?: number[][] | null;
  }): Promise<{token: string; user: User}> => {
    const {sb, authUser, accessToken} = await requireAuthSessionUser();
    const cleanName = payload.name.trim();
    const requestedRole = normalizeRegistrationRole(payload.role);
    if (cleanName.length < 2) {
      throw new ApiError(400, 'Please enter your full name (at least 2 characters).');
    }

    // Store raw photo only for teacher profile picture; student biometrics store compact vectors only
    const faceDataUrl =
      payload.faceBlob && requestedRole === 'teacher'
        ? await blobToBoundedDataUrl(payload.faceBlob, 115000)
        : '';
    const descriptorCandidates =
      requestedRole === 'student'
        ? normalizeDescriptorList(
            payload.faceDescriptors && payload.faceDescriptors.length > 0
              ? payload.faceDescriptors
              : payload.faceDescriptor,
          )
        : [];
    const bioProfile =
      requestedRole === 'student' ? createInitialBiometricProfile(descriptorCandidates) : null;
    const primaryVector = bioProfile?.centroid ?? bioProfile?.anchors[0] ?? [];
    const localSessionId = getOrCreateLocalSessionId();

    const {data: assignedRole, error: rpcErr} = await sb.rpc('complete_user_onboarding', {
      p_name: cleanName.slice(0, 100),
      p_face_image_data: faceDataUrl,
      p_face_descriptor: primaryVector.length === 128 ? quantizeFaceDescriptor(primaryVector) : [],
      p_student_id: '',
      p_session_id: localSessionId,
      p_role: requestedRole,
    });

    if (rpcErr) {
      if (isSupabaseSchemaMissingError(rpcErr.code, rpcErr.message)) {
        throw new ApiError(
          400,
          'Run the updated supabase/schema.sql in your Supabase SQL Editor once to enable Teacher & Student registration.',
        );
      }
      throwSupabaseError(rpcErr, 'Unable to save registration.', 500);
    }

    if (bioProfile) {
      const {error: privBioErr} = await sb
        .from('user_private_info')
        .update({
          face_descriptor: serializeBiometricProfile(bioProfile),
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', authUser.id);
      if (privBioErr) {
        throwSupabaseError(privBioErr, 'Unable to save biometric face signature.', 500);
      }
    }

    const res = await fetchUserRecord(sb, authUser.id);
    if (!res) {
      throw new ApiError(500, 'Unable to load profile after onboarding.');
    }

    if (res.user.role === 'student') {
      markStudentSessionLockEstablished();
    }

    await appendAuditLog(sb, {
      actor: res.user,
      action: 'user_registered',
      targetType: 'user',
      targetId: res.user.id,
      detail: `Completed profile onboarding as ${String(assignedRole || res.user.role)}`,
    });

    return {token: accessToken, user: res.user};
  },

  registerFace: async (
    faceBlob?: Blob | null,
    faceDescriptor?: number[] | null,
    faceDescriptors?: number[][] | null,
  ): Promise<{user: User}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    const faceDataUrl =
      faceBlob && currentUser.role !== 'student'
        ? await blobToBoundedDataUrl(faceBlob, 115000)
        : '';
    const descriptorCandidates = normalizeDescriptorList(
      faceDescriptors && faceDescriptors.length > 0 ? faceDescriptors : faceDescriptor,
    );
    const bioProfile =
      descriptorCandidates.length > 0
        ? createInitialBiometricProfile(descriptorCandidates)
        : null;
    if (currentUser.role === 'student' && !bioProfile) {
      throw new ApiError(400, 'A valid 128-D biometric face signature is required.');
    }
    const storedDescriptor = bioProfile ? serializeBiometricProfile(bioProfile) : [];
    const nowIso = new Date().toISOString();

    const [{error: profErr}, {error: privErr}] = await Promise.all([
      sb
        .from('profiles')
        .update({
          face_registered: true,
          face_descriptor_ready: Boolean(bioProfile),
          updated_at: nowIso,
        })
        .eq('id', currentUser.id),
      sb
        .from('user_private_info')
        .update({
          face_image_data: faceDataUrl,
          face_descriptor: storedDescriptor,
          face_registered_at: nowIso,
          updated_at: nowIso,
        })
        .eq('user_id', currentUser.id),
    ]);

    if (profErr) throwSupabaseError(profErr, 'Failed to update biometric status.', 500);
    if (privErr) throwSupabaseError(privErr, 'Failed to save biometric data.', 500);

    const updated = await requireSignedInUser();
    return {user: updated.user};
  },

  updateBiometricProfile: async (profile: BiometricProfile): Promise<{user: User}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    const cleanProfile = serializeBiometricProfile(profile);
    if (cleanProfile.anchors.length === 0) {
      throw new ApiError(400, 'Biometric profile must contain at least one anchor signature.');
    }
    const nowIso = new Date().toISOString();

    const [{error: privErr}, {error: profErr}] = await Promise.all([
      sb
        .from('user_private_info')
        .update({
          face_descriptor: cleanProfile,
          updated_at: nowIso,
        })
        .eq('user_id', currentUser.id),
      currentUser.face_descriptor_ready && currentUser.face_registered
        ? Promise.resolve({error: null})
        : sb
            .from('profiles')
            .update({
              face_registered: true,
              face_descriptor_ready: true,
              updated_at: nowIso,
            })
            .eq('id', currentUser.id),
    ]);

    if (profErr) throwSupabaseError(profErr, 'Failed to update biometric readiness.', 500);
    if (privErr) throwSupabaseError(privErr, 'Failed to save self-learned biometric data.', 500);

    const updated = await fetchUserRecord(sb, currentUser.id);
    if (!updated) throw new ApiError(404, 'User profile not found.');
    return {user: updated.user};
  },

  updateProfile: async (payload: {
    name: string;
    department: string;
    student_id: string;
    bio: string;
    preferences: UserPreferences;
  }): Promise<{user: User}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    const nowIso = new Date().toISOString();

    const [{error: profErr}, {error: privErr}] = await Promise.all([
      sb
        .from('profiles')
        .update({
          name: payload.name.trim().slice(0, 100),
          department: payload.department.trim().slice(0, 100),
          bio: payload.bio.trim().slice(0, 300),
          preferences: normalizeUserPreferences({
            ...DEFAULT_PREFERENCES,
            ...payload.preferences,
          }),
          updated_at: nowIso,
        })
        .eq('id', currentUser.id),
      sb
        .from('user_private_info')
        .update({
          student_id: payload.student_id.trim().slice(0, 40),
          updated_at: nowIso,
        })
        .eq('user_id', currentUser.id),
    ]);

    if (profErr) throwSupabaseError(profErr, 'Failed to update profile.', 500);
    if (privErr) throwSupabaseError(privErr, 'Failed to update student registration ID.', 500);

    const updated = await requireSignedInUser();
    return {user: updated.user};
  },

  logoutOtherSessions: async (): Promise<{ok: boolean; revoked_count: number}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    const newSessionId = rotateLocalSessionId();
    const nowIso = new Date().toISOString();
    const {error} = await sb
      .from('profiles')
      .update({
        active_session_id: newSessionId,
        active_session_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', currentUser.id);
    if (error) throwSupabaseError(error, 'Failed to revoke other sessions.', 500);
    return {ok: true, revoked_count: 1};
  },

  logout: async (): Promise<{ok: boolean}> => {
    const sb = getSupabaseClient();
    if (sb) {
      const {data} = await sb.auth.getSession();
      const uid = data.session?.user?.id;
      if (uid) {
        try {
          await sb
            .from('profiles')
            .update({
              active_session_id: '',
              active_session_at: null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', uid);
        } catch {
          // Ignore if profile not created yet
        }
      }
      await sb.auth.signOut();
    }
    clearStudentSessionLockEstablished();
    setAuthToken(null);
    return {ok: true};
  },

  // ---------------------------------------------------------------------------
  // Notifications
  // ---------------------------------------------------------------------------
  listNotifications: async (): Promise<{notifications: AppNotification[]}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    const {data, error} = await sb
      .from('notifications')
      .select('*')
      .eq('user_id', currentUser.id)
      .order('created_at', {ascending: false});

    if (error) throwSupabaseError(error, 'Failed to load notifications.', 500);

    const notifications: AppNotification[] = (data || []).map((row) => ({
      id: String(row.id),
      title: String(row.title || ''),
      message: String(row.message || ''),
      exam_id: row.exam_id ? String(row.exam_id) : null,
      is_read: Boolean(row.is_read),
      created_at: tsToIso(row.created_at),
    }));
    return {notifications};
  },

  markNotificationRead: async (id?: string): Promise<{ok: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (id) {
      const {error} = await sb
        .from('notifications')
        .update({is_read: true})
        .eq('id', id)
        .eq('user_id', currentUser.id);
      if (error) throwSupabaseError(error, 'Failed to mark notification read.', 500);
      return {ok: true};
    }
    const {error} = await sb
      .from('notifications')
      .update({is_read: true})
      .eq('user_id', currentUser.id)
      .eq('is_read', false);
    if (error) throwSupabaseError(error, 'Failed to mark notifications read.', 500);
    return {ok: true};
  },

  // ---------------------------------------------------------------------------
  // Admin Governance
  // ---------------------------------------------------------------------------
  listUsers: async (): Promise<{users: User[]}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }

    const [
      {data: profilesData, error: profErr},
      {data: privData, error: privErr},
      authStatusRes,
    ] = await Promise.all([
      sb.from('profiles').select('*').order('created_at', {ascending: false}),
      sb.from('user_private_info').select('*'),
      sb.rpc('admin_list_user_auth_statuses'),
    ]);

    if (profErr) throwSupabaseError(profErr, 'Failed to load user profiles.', 500);
    if (privErr) throwSupabaseError(privErr, 'Failed to load private user records.', 500);

    const authConfirmedByUid = new Map<string, boolean>();
    if (!authStatusRes.error && Array.isArray(authStatusRes.data)) {
      for (const item of authStatusRes.data as Array<{
        user_id?: unknown;
        email_confirmed?: unknown;
      }>) {
        if (item.user_id) {
          authConfirmedByUid.set(String(item.user_id), Boolean(item.email_confirmed));
        }
      }
    }

    const privByUid = new Map<string, Record<string, unknown>>(
      (privData || []).map((p) => [String(p.user_id), p as Record<string, unknown>]),
    );

    const users: User[] = (profilesData || []).map((row) => {
      const uid = String(row.id);
      const priv = privByUid.get(uid) || {};
      const parsedFaces = parseStoredFaceDescriptors(priv.face_descriptor);
      return {
        id: uid,
        name: String(row.name || ''),
        email: String(priv.email || ''),
        role: (row.role as UserRole) || 'student',
        requested_role: row.requested_role === 'teacher' ? 'teacher' : 'student',
        teacher_approval_status:
          (row.teacher_approval_status as User['teacher_approval_status']) || 'none',
        department: String(row.department || ''),
        student_id: String(priv.student_id || ''),
        bio: String(row.bio || ''),
        preferences: normalizeUserPreferences(
          (row.preferences as Partial<UserPreferences>) || null,
        ),
        face_registered: Boolean(row.face_registered),
        face_descriptor_ready: Boolean(row.face_descriptor_ready),
        face_angle_count: parsedFaces.all.length || (row.face_registered ? 1 : 0),
        face_registered_at: priv.face_registered_at ? String(priv.face_registered_at) : null,
        face_image_url: priv.face_image_data ? String(priv.face_image_data) : null,
        created_at: tsToIso(row.created_at),
        active_sessions: row.active_session_id ? 1 : 0,
        email_confirmed: authConfirmedByUid.has(uid) ? authConfirmedByUid.get(uid)! : null,
      };
    });

    return {users};
  },

  updateUserRole: async (targetId: string, role: UserRole): Promise<{user: User}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Only administrators can modify user roles.');
    }

    const {data: roleRows, error: listErr} = await sb.from('profiles').select('id, role');
    if (listErr) throwSupabaseError(listErr, 'Failed to verify existing admin accounts.', 500);

    const parsedProfiles = (roleRows || []).map((r) => ({
      id: String(r.id),
      role: ((r.role as UserRole) || 'student'),
    }));
    const targetEntry = parsedProfiles.find((p) => p.id === targetId);
    if (!targetEntry) {
      throw new ApiError(404, 'User not found.');
    }
    const adminCount = parsedProfiles.filter((p) => p.role === 'admin').length;
    const check = canAdminModifyUserRole({
      actorId: currentUser.id,
      actorRole: currentUser.role,
      targetId,
      targetCurrentRole: targetEntry.role,
      nextRole: role,
      totalAdminCount: adminCount,
    });
    if (!check.allowed) {
      const reason = 'reason' in check ? check.reason : 'Role change is not permitted.';
      throw new ApiError(400, reason);
    }

    const {error: rpcErr} = await sb.rpc('admin_update_user_role', {
      p_target_user_id: targetId,
      p_role: role,
    });
    if (rpcErr) {
      if (isSupabaseSchemaMissingError(rpcErr.code, rpcErr.message)) {
        const nextApproval = role === 'teacher' ? 'approved' : undefined;
        const {error} = await sb
          .from('profiles')
          .update({
            role,
            ...(nextApproval ? {teacher_approval_status: nextApproval} : {}),
            updated_at: new Date().toISOString(),
          })
          .eq('id', targetId);
        if (error) throwSupabaseError(error, 'Failed to update user role.', 500);
      } else {
        throwSupabaseError(rpcErr, 'Failed to update user role.', 500);
      }
    }

    const updated = await fetchUserRecord(sb, targetId);
    if (!updated) throw new ApiError(404, 'User not found');

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'role_updated',
      targetType: 'user',
      targetId,
      detail: `Changed ${updated.user.name}'s role to ${role}`,
    });

    return {user: updated.user};
  },

  revokeUserSession: async (targetId: string): Promise<{ok: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }

    const {error} = await sb
      .from('profiles')
      .update({
        active_session_id: '',
        active_session_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', targetId);
    if (error) throwSupabaseError(error, 'Failed to revoke session.', 500);

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'session_revoked',
      targetType: 'user',
      targetId,
      detail: 'Administrator released active session lock',
    });

    return {ok: true};
  },

  deleteUser: async (targetId: string): Promise<{ok: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }

    const {data: roleRows, error: listErr} = await sb.from('profiles').select('id, role');
    if (listErr) throwSupabaseError(listErr, 'Failed to verify existing admin accounts.', 500);
    const parsedProfiles = (roleRows || []).map((r) => ({
      id: String(r.id),
      role: ((r.role as UserRole) || 'student'),
    }));
    const targetEntry = parsedProfiles.find((p) => p.id === targetId);
    if (!targetEntry) {
      throw new ApiError(404, 'User not found.');
    }
    const adminCount = parsedProfiles.filter((p) => p.role === 'admin').length;
    const delCheck = canAdminDeleteUser({
      actorId: currentUser.id,
      actorRole: currentUser.role,
      targetId,
      targetCurrentRole: targetEntry.role,
      totalAdminCount: adminCount,
    });
    if (!delCheck.allowed) {
      const reason =
        'reason' in delCheck ? delCheck.reason : 'Account deletion is not permitted.';
      throw new ApiError(400, reason);
    }

    const {error: rpcErr} = await sb.rpc('admin_delete_user', {
      p_target_user_id: targetId,
    });
    if (rpcErr) {
      if (isSupabaseSchemaMissingError(rpcErr.code, rpcErr.message)) {
        throw new ApiError(
          400,
          'Run the updated supabase/schema.sql in your Supabase SQL Editor once so deleted user accounts are removed from login access as well.',
        );
      }
      if (rpcErr.message?.includes('CANNOT_DELETE_LAST_ADMIN')) {
        throw new ApiError(400, 'Cannot delete the last remaining administrator account.');
      }
      throwSupabaseError(rpcErr, 'Failed to delete user account.', 500);
    }

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'user_deleted',
      targetType: 'user',
      targetId,
      detail: 'Administrator permanently deleted user account and login credentials',
    });
    return {ok: true};
  },

  confirmUserEmail: async (targetId: string): Promise<{ok: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }

    const {error: rpcErr} = await sb.rpc('admin_confirm_user_email', {
      p_target_user_id: targetId,
    });
    if (rpcErr) {
      if (isSupabaseSchemaMissingError(rpcErr.code, rpcErr.message)) {
        throw new ApiError(
          400,
          'Run the updated supabase/schema.sql in your Supabase SQL Editor once to enable admin email verification.',
        );
      }
      throwSupabaseError(rpcErr, 'Failed to confirm user email.', 500);
    }

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'email_verified_by_admin',
      targetType: 'user',
      targetId,
      detail: 'Administrator manually confirmed user email verification status',
    });
    return {ok: true};
  },

  reviewTeacherRequest: async (targetId: string, approve: boolean): Promise<{user: User}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }

    const {error: rpcErr} = await sb.rpc('admin_review_teacher_request', {
      p_target_user_id: targetId,
      p_approve: approve,
    });
    if (rpcErr) {
      throwSupabaseError(rpcErr, 'Failed to review teacher access request.', 500);
    }

    const updated = await fetchUserRecord(sb, targetId);
    if (!updated) throw new ApiError(404, 'User not found.');

    await appendAuditLog(sb, {
      actor: currentUser,
      action: approve ? 'teacher_request_approved' : 'teacher_request_rejected',
      targetType: 'user',
      targetId,
      detail: `${approve ? 'Approved' : 'Rejected'} teacher access request for ${updated.user.name}`,
    });

    return {user: updated.user};
  },

  listAuditLogs: async (): Promise<{
    logs: AuditLogEntry[];
    chain_valid: boolean;
    verified_count: number;
  }> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }

    const {data, error} = await sb
      .from('audit_logs')
      .select('*')
      .order('created_at', {ascending: false})
      .limit(200);
    if (error) throwSupabaseError(error, 'Failed to load audit logs.', 500);

    const logs: AuditLogEntry[] = [];
    let chainValid = true;
    let verifiedCount = 0;

    for (const row of data || []) {
      const actorId = String(row.actor_id || '');
      const action = String(row.action || '');
      const targetType = String(row.target_type || '');
      const targetId = String(row.target_id || '');
      const detail = String(row.detail || '');
      const prevHash = String(row.prev_hash || '');
      const entryHash = String(row.entry_hash || '');
      const createdAtIso = tsToIso(row.created_at);
      const status = await verifyAuditLogEntryHash({
        prevHash,
        actorId,
        action,
        targetType,
        targetId,
        detail,
        createdAt: row.created_at,
        entryHash,
      });
      if (status === 'verified') {
        verifiedCount += 1;
      } else if (status === 'mismatch') {
        chainValid = false;
      }

      logs.push({
        id: String(row.id),
        actor_id: actorId || null,
        actor_name: String(row.actor_name || ''),
        actor_role: String(row.actor_role || ''),
        action,
        target_type: targetType,
        target_id: targetId || null,
        detail,
        prev_hash: prevHash,
        entry_hash: entryHash,
        created_at: createdAtIso,
      });
    }

    return {logs, chain_valid: chainValid, verified_count: verifiedCount};
  },

  // ---------------------------------------------------------------------------
  // Classes & Student Cohorts
  // ---------------------------------------------------------------------------
  listClasses: async (): Promise<{classes: ClassSummary[]}> => {
    const {sb, user: currentUser} = await requireSignedInUser();

    if (currentUser.role === 'student') {
      const [{data: enrollments, error: enrErr}, {data: examsData, error: exErr}] =
        await Promise.all([
          sb
            .from('class_enrollments')
            .select('*')
            .eq('student_uid', currentUser.id)
            .order('created_at', {ascending: false}),
          sb.from('exams').select('id, visibility_mode, assigned_class_ids'),
        ]);

      if (enrErr) throwSupabaseError(enrErr, 'Failed to load enrolled classes.', 500);
      if (exErr) throwSupabaseError(exErr, 'Failed to load exam counts.', 500);

      const examCountByClass = new Map<string, number>();
      for (const ex of examsData || []) {
        const mode = normalizeVisibilityMode(ex.visibility_mode as string);
        if ((mode === 'classes' || mode === 'class_code') && Array.isArray(ex.assigned_class_ids)) {
          for (const cid of ex.assigned_class_ids as string[]) {
            examCountByClass.set(cid, (examCountByClass.get(cid) ?? 0) + 1);
          }
        }
      }

      const classIds = (enrollments || []).map((e) => String(e.class_id));
      const classMetaById = new Map<string, Record<string, unknown>>();
      if (classIds.length > 0) {
        const {data: clsRows} = await sb
          .from('classes')
          .select('id, description, teacher_id, created_at')
          .in('id', classIds);
        for (const r of clsRows || []) {
          classMetaById.set(String(r.id), r as Record<string, unknown>);
        }
      }

      const classes: ClassSummary[] = (enrollments || []).map((enr) => {
        const classId = String(enr.class_id || '');
        const meta = classMetaById.get(classId);
        return {
          id: classId,
          name: String(enr.class_name || ''),
          subject: String(enr.subject || 'General'),
          section: String(enr.section || ''),
          description: meta ? String(meta.description || '') : '',
          join_code: String(enr.join_code || ''),
          teacher_id: meta?.teacher_id ? String(meta.teacher_id) : null,
          teacher_name: String(enr.teacher_name || 'Instructor'),
          student_count: 1,
          exam_count: examCountByClass.get(classId) ?? 0,
          created_at: meta ? tsToIso(meta.created_at) : tsToIso(enr.created_at),
          enrolled_at: tsToIso(enr.created_at),
        };
      });

      return {classes};
    }

    const [{data: classRows, error: clsErr}, {data: enrollRows, error: enrErr}, {data: examRows, error: exErr}] =
      await Promise.all([
        sb.from('classes').select('*').order('created_at', {ascending: false}),
        sb.from('class_enrollments').select('*'),
        sb.from('exams').select('id, visibility_mode, assigned_class_ids'),
      ]);

    if (clsErr) throwSupabaseError(clsErr, 'Failed to load classes.', 500);
    if (enrErr) throwSupabaseError(enrErr, 'Failed to load class rosters.', 500);
    if (exErr) throwSupabaseError(exErr, 'Failed to load exam counts.', 500);

    const examCountByClass = new Map<string, number>();
    for (const ex of examRows || []) {
      const mode = normalizeVisibilityMode(ex.visibility_mode as string);
      if ((mode === 'classes' || mode === 'class_code') && Array.isArray(ex.assigned_class_ids)) {
        for (const cid of ex.assigned_class_ids as string[]) {
          examCountByClass.set(cid, (examCountByClass.get(cid) ?? 0) + 1);
        }
      }
    }

    const rosterByClass = new Map<string, ClassStudentMember[]>();
    for (const enr of enrollRows || []) {
      const classId = String(enr.class_id || '');
      const list = rosterByClass.get(classId) ?? [];
      list.push({
        id: String(enr.student_uid || ''),
        name: String(enr.student_name || ''),
        email: '',
        student_id: '',
        department: String(enr.student_department || ''),
        enrolled_at: tsToIso(enr.created_at),
      });
      rosterByClass.set(classId, list);
    }

    const classes: ClassSummary[] = (classRows || [])
      .filter((row) => currentUser.role === 'admin' || String(row.teacher_id || '') === currentUser.id)
      .map((row) => {
        const cid = String(row.id);
        const students = (rosterByClass.get(cid) ?? []).sort((a, b) => a.name.localeCompare(b.name));
        return {
          id: cid,
          name: String(row.name || ''),
          subject: String(row.subject || 'General'),
          section: String(row.section || ''),
          description: String(row.description || ''),
          join_code: String(row.join_code || ''),
          teacher_id: row.teacher_id ? String(row.teacher_id) : null,
          teacher_name: String(row.teacher_name || 'Instructor'),
          student_count: students.length,
          exam_count: examCountByClass.get(cid) ?? 0,
          created_at: tsToIso(row.created_at),
          students,
        };
      });

    return {classes};
  },

  listClassStudents: async (): Promise<{students: ClassStudentMember[]}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const {data: profRows, error} = await sb
      .from('profiles')
      .select('id, name, department')
      .eq('role', 'student')
      .order('name', {ascending: true});
    if (error) throwSupabaseError(error, 'Failed to load student directory.', 500);

    const privByUid = new Map<string, {email: string; student_id: string}>();
    if (currentUser.role === 'admin') {
      const {data: privRows} = await sb
        .from('user_private_info')
        .select('user_id, email, student_id');
      for (const p of privRows || []) {
        privByUid.set(String(p.user_id), {
          email: String(p.email || ''),
          student_id: String(p.student_id || ''),
        });
      }
    }

    const students: ClassStudentMember[] = (profRows || []).map((row) => {
      const uid = String(row.id);
      const priv = privByUid.get(uid);
      return {
        id: uid,
        name: String(row.name || ''),
        email: priv?.email || '',
        student_id: priv?.student_id || '',
        department: String(row.department || ''),
      };
    });

    return {students};
  },

  createClass: async (payload: {
    id?: string;
    name: string;
    subject: string;
    section?: string;
    description?: string;
    join_code?: string;
  }): Promise<{class: ClassSummary}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Only teachers and administrators can create classes.');
    }

    const cleanName = payload.name.trim();
    if (cleanName.length < 2) {
      throw new ApiError(400, 'Class name must be at least 2 characters.');
    }
    const cleanSubject = payload.subject.trim() || 'General';
    const cleanSection = (payload.section || '').trim().slice(0, 60);
    const cleanDesc = (payload.description || '').trim().slice(0, 300);

    let classId = payload.id ? normalizeClassId(payload.id) : `CLS-${generateJoinCode()}`;
    if (payload.id && !isValidClassIdFormat(classId)) {
      throw new ApiError(
        400,
        'Class ID must be 3–48 letters, numbers, hyphens, or underscores (e.g. CLS-OS301).',
      );
    }

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const {data: existingId} = await sb
        .from('classes')
        .select('id')
        .eq('id', classId)
        .maybeSingle();
      if (!existingId) break;
      if (payload.id) {
        throw new ApiError(409, `Class ID "${classId}" is already in use.`);
      }
      classId = `CLS-${generateJoinCode()}`;
    }

    let code = payload.join_code ? normalizeJoinCode(payload.join_code) : generateJoinCode();
    if (!isValidJoinCodeFormat(code)) {
      throw new ApiError(400, 'Join code must be 4–12 uppercase letters, numbers, or hyphens.');
    }

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const {data: existingCode} = await sb
        .from('classes')
        .select('id')
        .eq('join_code', code)
        .maybeSingle();
      if (!existingCode) break;
      if (payload.join_code) {
        throw new ApiError(409, `Join code "${code}" is already in use by another class.`);
      }
      code = generateJoinCode();
    }

    const nowIso = new Date().toISOString();
    const {error} = await sb.from('classes').insert({
      id: classId,
      name: cleanName.slice(0, 100),
      subject: cleanSubject.slice(0, 80),
      section: cleanSection,
      description: cleanDesc,
      join_code: code,
      teacher_id: currentUser.id,
      teacher_name: currentUser.name.slice(0, 100),
      created_at: nowIso,
      updated_at: nowIso,
    });
    if (error) throwSupabaseError(error, 'Failed to create class.', 500);

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'class_created',
      targetType: 'class',
      targetId: classId,
      detail: `Created class "${cleanName}" (ID: ${classId}, Join Code: ${code})`,
    });

    return {
      class: {
        id: classId,
        name: cleanName,
        subject: cleanSubject,
        section: cleanSection,
        description: cleanDesc,
        join_code: code,
        teacher_id: currentUser.id,
        teacher_name: currentUser.name,
        student_count: 0,
        exam_count: 0,
        created_at: nowIso,
        students: [],
      },
    };
  },

  updateClass: async (
    classId: string,
    payload: {
      name?: string;
      subject?: string;
      section?: string;
      description?: string;
      join_code?: string;
      regenerate_code?: boolean;
    },
  ): Promise<{class: ClassSummary}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const {data: existing, error: getErr} = await sb
      .from('classes')
      .select('*')
      .eq('id', classId)
      .maybeSingle();
    if (getErr) throwSupabaseError(getErr, 'Failed to load class.', 500);
    if (!existing) throw new ApiError(404, 'Class not found.');
    if (currentUser.role === 'teacher' && String(existing.teacher_id || '') !== currentUser.id) {
      throw new ApiError(403, 'Teachers may only modify classes they own.');
    }

    const nextName = (payload.name ?? String(existing.name || '')).trim().slice(0, 100);
    const nextSubject =
      (payload.subject ?? String(existing.subject || 'General')).trim().slice(0, 80) || 'General';
    const nextSection = (payload.section ?? String(existing.section || '')).trim().slice(0, 60);
    const nextDesc = (payload.description ?? String(existing.description || '')).trim().slice(0, 300);
    let nextCode = String(existing.join_code || '');

    if (payload.join_code !== undefined) {
      const cleaned = normalizeJoinCode(payload.join_code);
      if (cleaned === '') {
        nextCode = generateJoinCode();
        for (let i = 0; i < 5; i += 1) {
          const {data: clash} = await sb
            .from('classes')
            .select('id')
            .eq('join_code', nextCode)
            .neq('id', classId)
            .maybeSingle();
          if (!clash) break;
          nextCode = generateJoinCode();
        }
      } else {
        if (!isValidJoinCodeFormat(cleaned)) {
          throw new ApiError(400, 'Join code must be 4–12 uppercase letters, numbers, or hyphens.');
        }
        const {data: clash} = await sb
          .from('classes')
          .select('id')
          .eq('join_code', cleaned)
          .neq('id', classId)
          .maybeSingle();
        if (clash) {
          throw new ApiError(409, `Join code "${cleaned}" is already in use by another class.`);
        }
        nextCode = cleaned;
      }
    } else if (payload.regenerate_code) {
      nextCode = generateJoinCode();
      for (let i = 0; i < 5; i += 1) {
        const {data: clash} = await sb
          .from('classes')
          .select('id')
          .eq('join_code', nextCode)
          .maybeSingle();
        if (!clash) break;
        nextCode = generateJoinCode();
      }
    }

    const nowIso = new Date().toISOString();
    const {error: updErr} = await sb
      .from('classes')
      .update({
        name: nextName,
        subject: nextSubject,
        section: nextSection,
        description: nextDesc,
        join_code: nextCode,
        updated_at: nowIso,
      })
      .eq('id', classId);
    if (updErr) throwSupabaseError(updErr, 'Failed to update class.', 500);

    await sb
      .from('class_enrollments')
      .update({
        class_name: nextName,
        subject: nextSubject,
        section: nextSection,
        join_code: nextCode,
        updated_at: nowIso,
      })
      .eq('class_id', classId);

    const all = await api.listClasses();
    const updated = all.classes.find((c) => c.id === classId);
    if (!updated) throw new ApiError(404, 'Class not found after update');
    return {class: updated};
  },

  deleteClass: async (classId: string): Promise<{ok: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const {data: existing} = await sb
      .from('classes')
      .select('name, teacher_id')
      .eq('id', classId)
      .maybeSingle();
    if (!existing) throw new ApiError(404, 'Class not found.');
    if (currentUser.role === 'teacher' && String(existing.teacher_id || '') !== currentUser.id) {
      throw new ApiError(403, 'Teachers may only delete classes they own.');
    }

    const {error} = await sb.from('classes').delete().eq('id', classId);
    if (error) throwSupabaseError(error, 'Failed to delete class.', 500);

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'class_deleted',
      targetType: 'class',
      targetId: classId,
      detail: `Deleted class "${String(existing.name || classId)}"`,
    });
    return {ok: true};
  },

  enrollClassStudents: async (
    classId: string,
    payload: {student_ids?: string[]; emails?: string[]},
  ): Promise<{added_count: number; class: ClassSummary}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const {data: clsData, error: clsErr} = await sb
      .from('classes')
      .select('*')
      .eq('id', classId)
      .maybeSingle();
    if (clsErr) throwSupabaseError(clsErr, 'Failed to load class.', 500);
    if (!clsData) throw new ApiError(404, 'Class not found.');
    if (currentUser.role === 'teacher' && String(clsData.teacher_id || '') !== currentUser.id) {
      throw new ApiError(403, 'Teachers may only enroll students into classes they own.');
    }

    const targetUids = new Set<string>(
      (payload.student_ids ?? []).map((id) => id.trim()).filter(Boolean),
    );

    const rawInputs = (payload.emails ?? []).map((s) => s.trim()).filter(Boolean);
    let addedCount = 0;

    if (rawInputs.length > 0) {
      for (const raw of rawInputs) {
        const {data: rpcData, error: rpcErr} = await sb.rpc('enroll_student_in_owned_class', {
          p_class_id: classId,
          p_identifier: raw,
        });
        if (rpcErr) {
          throwSupabaseError(rpcErr, 'Failed to enroll student by identifier.', 500);
        }
        const parsed = (rpcData && typeof rpcData === 'object' ? rpcData : {}) as Record<
          string,
          unknown
        >;
        if (parsed.added) {
          addedCount += 1;
        }
      }
    }

    const uidList = Array.from(targetUids);

    if (uidList.length > 0) {
      if (currentUser.role === 'teacher') {
        for (const stuUid of uidList) {
          const {data: rpcData, error: rpcErr} = await sb.rpc('enroll_student_in_owned_class', {
            p_class_id: classId,
            p_identifier: stuUid,
          });
          if (rpcErr) {
            throwSupabaseError(rpcErr, 'Failed to enroll student(s).', 500);
          }
          const parsed = (rpcData && typeof rpcData === 'object' ? rpcData : {}) as Record<
            string,
            unknown
          >;
          if (parsed.added) {
            addedCount += 1;
          }
        }
      } else {
        const [{data: existingEnrollments}, {data: stuProfiles}] = await Promise.all([
          sb.from('class_enrollments').select('student_uid').eq('class_id', classId),
          sb.from('profiles').select('id, name, department').in('id', uidList),
        ]);

        const alreadySet = new Set(
          (existingEnrollments || []).map((e) => String(e.student_uid)),
        );
        const stuMap = new Map(
          (stuProfiles || []).map((s) => [String(s.id), s as Record<string, unknown>]),
        );

        const nowIso = new Date().toISOString();
        const rowsToInsert: Array<Record<string, unknown>> = [];
        for (const stuUid of uidList) {
          if (alreadySet.has(stuUid)) continue;
          const stuData = stuMap.get(stuUid);
          if (!stuData) continue;
          rowsToInsert.push({
            id: `${classId}_${stuUid}`,
            class_id: classId,
            class_name: String(clsData.name || '').slice(0, 100),
            subject: String(clsData.subject || 'General').slice(0, 80),
            section: String(clsData.section || '').slice(0, 60),
            teacher_name: String(clsData.teacher_name || currentUser.name).slice(0, 100),
            join_code: String(clsData.join_code || ''),
            student_uid: stuUid,
            student_name: String(stuData.name || 'Student').slice(0, 100),
            student_department: String(stuData.department || '').slice(0, 100),
            enrolled_by: currentUser.id,
            created_at: nowIso,
            updated_at: nowIso,
          });
        }

        if (rowsToInsert.length > 0) {
          const {error: insErr} = await sb.from('class_enrollments').insert(rowsToInsert);
          if (insErr) throwSupabaseError(insErr, 'Failed to enroll student(s).', 500);
          addedCount += rowsToInsert.length;
        }
      }
    }

    const classesRes = await api.listClasses();
    const updatedClass = classesRes.classes.find((c) => c.id === classId);
    if (!updatedClass) throw new ApiError(404, 'Class not found.');

    return {added_count: addedCount, class: updatedClass};
  },

  removeClassStudent: async (classId: string, studentId: string): Promise<{ok: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }
    if (currentUser.role === 'teacher') {
      const {data: clsRow} = await sb
        .from('classes')
        .select('teacher_id')
        .eq('id', classId)
        .maybeSingle();
      if (!clsRow) throw new ApiError(404, 'Class not found.');
      if (String(clsRow.teacher_id || '') !== currentUser.id) {
        throw new ApiError(403, 'Teachers may only manage rosters for classes they own.');
      }
    }
    const {error} = await sb
      .from('class_enrollments')
      .delete()
      .eq('class_id', classId)
      .eq('student_uid', studentId);
    if (error) throwSupabaseError(error, 'Failed to remove student from class.', 500);
    return {ok: true};
  },

  joinClassByCode: async (
    joinCode: string,
  ): Promise<{ok: boolean; already_enrolled: boolean; class: ClassSummary}> => {
    const {sb} = await requireSignedInUser();
    const code = normalizeJoinCode(joinCode);
    if (!isValidJoinCodeFormat(code)) {
      throw new ApiError(400, 'Enter a valid 4–12 character join code.');
    }

    const {data, error} = await sb.rpc('join_class_by_code', {p_join_code: code});
    if (error) {
      if (error.message.includes('CLASS_NOT_FOUND')) {
        throw new ApiError(404, 'No class found with that join code.');
      }
      if (error.message.includes('INVALID_JOIN_CODE_FORMAT')) {
        throw new ApiError(400, 'Enter a valid 4–12 character join code.');
      }
      throwSupabaseError(error, 'Unable to join class.', 500);
    }

    const resData = (data || {}) as {
      already_enrolled?: boolean;
      class?: Record<string, unknown>;
    };
    const clsRaw = resData.class || {};
    const classId = String(clsRaw.id || '');
    const classesRes = await api.listClasses();
    const joinedClass = classesRes.classes.find((c) => c.id === classId) || {
      id: classId,
      name: String(clsRaw.name || ''),
      subject: String(clsRaw.subject || 'General'),
      section: String(clsRaw.section || ''),
      description: String(clsRaw.description || ''),
      join_code: String(clsRaw.join_code || code),
      teacher_id: clsRaw.teacher_id ? String(clsRaw.teacher_id) : null,
      teacher_name: String(clsRaw.teacher_name || 'Instructor'),
      student_count: 1,
      exam_count: 0,
      created_at: tsToIso(clsRaw.created_at),
      enrolled_at: new Date().toISOString(),
    };

    return {
      ok: true,
      already_enrolled: Boolean(resData.already_enrolled),
      class: joinedClass,
    };
  },

  joinClassExamByCredentials: async (
    classIdInput: string,
    joinCodeInput: string,
  ): Promise<{
    ok: boolean;
    already_enrolled: boolean;
    class: ClassSummary;
    target_exam_id: string | null;
    target_attempt_id?: string | null;
  }> => {
    const {sb} = await requireSignedInUser();
    const cleanClassId = classIdInput.trim();
    const code = normalizeJoinCode(joinCodeInput);
    if (!isValidClassIdFormat(cleanClassId)) {
      throw new ApiError(400, 'Enter a valid Class ID (e.g. CLS-SEC410).');
    }
    if (!isValidJoinCodeFormat(code)) {
      throw new ApiError(400, 'Enter a valid 4–12 character Join Code.');
    }

    let alreadyEnrolled = false;
    let rpcClassRaw: Record<string, unknown> = {};
    let rpcExamId: string | null = null;

    const {data, error} = await sb.rpc('join_class_exam_by_credentials', {
      p_class_id: cleanClassId,
      p_join_code: code,
    });

    if (error) {
      if (error.message.includes('INVALID_CLASS_CREDENTIALS')) {
        throw new ApiError(404, 'No class matched that Class ID and Join Code.');
      }
      if (error.message.includes('INVALID_CLASS_ID_FORMAT')) {
        throw new ApiError(400, 'Enter a valid Class ID.');
      }
      if (error.message.includes('INVALID_JOIN_CODE_FORMAT')) {
        throw new ApiError(400, 'Enter a valid 4–12 character Join Code.');
      }
      if (error.message.includes('PROFILE_NOT_FOUND')) {
        throw new ApiError(404, 'Complete your profile registration before joining a class.');
      }
      if (isSupabaseSchemaMissingError(error.code, error.message)) {
        const fallback = await api.joinClassByCode(code);
        if (fallback.class.id.toLowerCase() !== cleanClassId.toLowerCase()) {
          if (!fallback.already_enrolled) {
            await api.leaveClass(fallback.class.id).catch(() => {
              // Ignore cleanup error
            });
          }
          throw new ApiError(404, 'Class ID and Join Code do not match.');
        }
        alreadyEnrolled = fallback.already_enrolled;
        rpcClassRaw = fallback.class as unknown as Record<string, unknown>;
      } else {
        throwSupabaseError(error, 'Unable to verify Class ID and Join Code.', 500);
      }
    } else {
      const resData = (data || {}) as {
        already_enrolled?: boolean;
        target_exam_id?: string;
        class?: Record<string, unknown>;
      };
      alreadyEnrolled = Boolean(resData.already_enrolled);
      rpcClassRaw = resData.class || {};
      rpcExamId = resData.target_exam_id ? String(resData.target_exam_id) : null;
    }

    const resolvedClassId = String(rpcClassRaw.id || cleanClassId);
    const [classesRes, examsRes] = await Promise.all([api.listClasses(), api.listExams()]);
    const joinedClass = classesRes.classes.find((c) => c.id === resolvedClassId) || {
      id: resolvedClassId,
      name: String(rpcClassRaw.name || ''),
      subject: String(rpcClassRaw.subject || 'General'),
      section: String(rpcClassRaw.section || ''),
      description: String(rpcClassRaw.description || ''),
      join_code: String(rpcClassRaw.join_code || code),
      teacher_id: rpcClassRaw.teacher_id ? String(rpcClassRaw.teacher_id) : null,
      teacher_name: String(rpcClassRaw.teacher_name || 'Instructor'),
      student_count: 1,
      exam_count: 0,
      created_at: tsToIso(rpcClassRaw.created_at),
      enrolled_at: new Date().toISOString(),
    };

    const classExams = examsRes.exams.filter(
      (ex) =>
        (ex.assigned_class_ids ?? []).includes(resolvedClassId) ||
        (ex.assigned_classes ?? []).some((c) => c.id === resolvedClassId),
    );
    const isActionable = (ex: Exam) =>
      !ex.my_attempt || ex.my_attempt.status === 'in_progress';
    const preferredExam =
      classExams.find(
        (ex) =>
          ex.visibility_mode === 'class_code' &&
          ex.schedule_state === 'open' &&
          ex.question_count > 0 &&
          isActionable(ex),
      ) ||
      classExams.find((ex) => ex.visibility_mode === 'class_code' && isActionable(ex)) ||
      classExams.find(
        (ex) => ex.schedule_state === 'open' && ex.question_count > 0 && isActionable(ex),
      ) ||
      classExams.find(isActionable) ||
      classExams.find((ex) => ex.visibility_mode === 'class_code') ||
      classExams[0];

    const completedAttemptId =
      preferredExam?.my_attempt && preferredExam.my_attempt.status !== 'in_progress'
        ? preferredExam.my_attempt.id
        : null;

    return {
      ok: true,
      already_enrolled: alreadyEnrolled,
      class: joinedClass,
      target_exam_id: completedAttemptId ? null : preferredExam?.id || rpcExamId || null,
      target_attempt_id: completedAttemptId,
    };
  },

  leaveClass: async (classId: string): Promise<{ok: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    const {error} = await sb
      .from('class_enrollments')
      .delete()
      .eq('class_id', classId)
      .eq('student_uid', currentUser.id);
    if (error) throwSupabaseError(error, 'Failed to leave class.', 500);
    return {ok: true};
  },

  // ---------------------------------------------------------------------------
  // Question Bank
  // ---------------------------------------------------------------------------
  listQuestionBank: async (
    subject?: string,
  ): Promise<{items: QuestionBankItem[]; subjects: SubjectSummary[]}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Question Bank is restricted to teachers and admins.');
    }

    const {data, error} = await sb
      .from('question_bank')
      .select('*')
      .order('created_at', {ascending: false});
    if (error) throwSupabaseError(error, 'Failed to load question bank.', 500);

    const subjectCounts = new Map<string, number>();
    const allItems: QuestionBankItem[] = (data || []).map((row) => {
      const subj = String(row.subject || 'General').trim() || 'General';
      subjectCounts.set(subj, (subjectCounts.get(subj) ?? 0) + 1);
      return {
        id: String(row.id),
        question_type: (row.question_type as QuestionType) || 'mcq',
        text: String(row.text || ''),
        options: Array.isArray(row.options) ? (row.options as string[]) : [],
        correct_option: Number(row.correct_option ?? 0),
        accepted_answers: Array.isArray(row.accepted_answers)
          ? (row.accepted_answers as string[])
          : [],
        marks: Number(row.marks ?? 1),
        subject: subj,
        topic: String(row.topic || ''),
        difficulty: (row.difficulty as DifficultyLevel) || 'medium',
        created_by: row.created_by ? String(row.created_by) : null,
        creator_name: String(row.creator_name || 'Instructor'),
        created_at: tsToIso(row.created_at),
      };
    });

    const subjects: SubjectSummary[] = Array.from(subjectCounts.entries())
      .map(([subj, count]) => ({subject: subj, count}))
      .sort((a, b) => a.subject.localeCompare(b.subject));

    const filtered =
      subject && subject !== 'all'
        ? allItems.filter((item) => item.subject.toLowerCase() === subject.toLowerCase())
        : allItems;

    return {items: filtered, subjects};
  },

  createQuestionBankItem: async (
    payload: QuestionInputPayload,
  ): Promise<{item: QuestionBankItem}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }
    const itemId = makeDocId('qb');
    const cleanSubject = payload.subject.trim() || 'General';
    const nowIso = new Date().toISOString();
    const {error} = await sb.from('question_bank').insert({
      id: itemId,
      question_type: payload.question_type,
      text: payload.text.trim().slice(0, 2000),
      options: payload.options.slice(0, 10),
      correct_option: payload.correct_option,
      accepted_answers: payload.accepted_answers.slice(0, 20),
      marks: Math.max(1, Math.min(100, Number(payload.marks) || 1)),
      subject: cleanSubject.slice(0, 80),
      topic: (payload.topic || '').trim().slice(0, 80),
      difficulty: payload.difficulty || 'medium',
      created_by: currentUser.id,
      creator_name: currentUser.name.slice(0, 100),
      created_at: nowIso,
      updated_at: nowIso,
    });
    if (error) throwSupabaseError(error, 'Failed to create question bank item.', 500);

    return {
      item: {
        id: itemId,
        question_type: payload.question_type,
        text: payload.text.trim(),
        options: payload.options,
        correct_option: payload.correct_option,
        accepted_answers: payload.accepted_answers,
        marks: payload.marks,
        subject: cleanSubject,
        topic: payload.topic || '',
        difficulty: payload.difficulty || 'medium',
        created_by: currentUser.id,
        creator_name: currentUser.name,
        created_at: nowIso,
      },
    };
  },

  updateQuestionBankItem: async (
    itemId: string,
    payload: QuestionInputPayload,
  ): Promise<{item: QuestionBankItem}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }
    if (currentUser.role === 'teacher') {
      const {data: existingItem} = await sb
        .from('question_bank')
        .select('created_by')
        .eq('id', itemId)
        .maybeSingle();
      if (!existingItem) throw new ApiError(404, 'Question bank item not found.');
      if (String(existingItem.created_by || '') !== currentUser.id) {
        throw new ApiError(403, 'Teachers may only edit question bank items they created.');
      }
    }
    const cleanSubject = payload.subject.trim() || 'General';
    const nowIso = new Date().toISOString();

    const {data, error} = await sb
      .from('question_bank')
      .update({
        question_type: payload.question_type,
        text: payload.text.trim().slice(0, 2000),
        options: payload.options.slice(0, 10),
        correct_option: payload.correct_option,
        accepted_answers: payload.accepted_answers.slice(0, 20),
        marks: Math.max(1, Math.min(100, Number(payload.marks) || 1)),
        subject: cleanSubject.slice(0, 80),
        topic: (payload.topic || '').trim().slice(0, 80),
        difficulty: payload.difficulty || 'medium',
        updated_at: nowIso,
      })
      .eq('id', itemId)
      .select('*')
      .single();

    if (error) throwSupabaseError(error, 'Failed to update question bank item.', 500);

    return {
      item: {
        id: itemId,
        question_type: payload.question_type,
        text: payload.text.trim(),
        options: payload.options,
        correct_option: payload.correct_option,
        accepted_answers: payload.accepted_answers,
        marks: payload.marks,
        subject: cleanSubject,
        topic: payload.topic || '',
        difficulty: payload.difficulty || 'medium',
        created_by: data?.created_by ? String(data.created_by) : currentUser.id,
        creator_name: String(data?.creator_name || currentUser.name),
        created_at: tsToIso(data?.created_at),
      },
    };
  },

  deleteQuestionBankItem: async (itemId: string): Promise<{ok: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }
    if (currentUser.role === 'teacher') {
      const {data: existingItem} = await sb
        .from('question_bank')
        .select('created_by')
        .eq('id', itemId)
        .maybeSingle();
      if (!existingItem) throw new ApiError(404, 'Question bank item not found.');
      if (String(existingItem.created_by || '') !== currentUser.id) {
        throw new ApiError(403, 'Teachers may only delete question bank items they created.');
      }
    }
    const {error} = await sb.from('question_bank').delete().eq('id', itemId);
    if (error) throwSupabaseError(error, 'Failed to delete question bank item.', 500);
    return {ok: true};
  },

  importBankQuestions: async (
    examId: string,
    bankIds: string[],
  ): Promise<{imported: TeacherQuestion[]}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }
    await assertExamOwnershipIfTeacher(sb, examId, currentUser);
    if (bankIds.length === 0) return {imported: []};

    const {data: bankRows, error: bankErr} = await sb
      .from('question_bank')
      .select('*')
      .in('id', bankIds);
    if (bankErr) throwSupabaseError(bankErr, 'Failed to load selected bank items.', 500);

    const nowIso = new Date().toISOString();
    const qRows: Array<Record<string, unknown>> = [];
    const keyRows: Array<Record<string, unknown>> = [];
    const imported: TeacherQuestion[] = [];

    for (const b of bankRows || []) {
      const qId = makeDocId('q');
      const qType = (b.question_type as QuestionType) || 'mcq';
      const options = Array.isArray(b.options) ? (b.options as string[]) : [];
      const correctOption = Number(b.correct_option ?? 0);
      const acceptedAnswers = Array.isArray(b.accepted_answers)
        ? (b.accepted_answers as string[])
        : [];
      const marks = Number(b.marks ?? 1);
      const subject = String(b.subject || 'General');
      const topic = String(b.topic || '');
      const difficulty = (b.difficulty as DifficultyLevel) || 'medium';
      const text = String(b.text || '');

      qRows.push({
        id: qId,
        exam_id: examId,
        question_type: qType,
        text,
        options,
        marks,
        subject,
        topic,
        difficulty,
        created_by: currentUser.id,
        created_at: nowIso,
        updated_at: nowIso,
      });

      keyRows.push({
        question_id: qId,
        exam_id: examId,
        question_type: qType,
        correct_option: correctOption,
        accepted_answers: acceptedAnswers,
        marks,
        updated_at: nowIso,
      });

      imported.push({
        id: qId,
        exam_id: examId,
        question_type: qType,
        text,
        options,
        correct_option: correctOption,
        accepted_answers: acceptedAnswers,
        marks,
        subject,
        topic,
        difficulty,
      });
    }

    if (qRows.length > 0) {
      const {error: qErr} = await sb.from('exam_questions').insert(qRows);
      if (qErr) throwSupabaseError(qErr, 'Failed to import questions.', 500);
      const {error: kErr} = await sb.from('exam_answer_keys').insert(keyRows);
      if (kErr) throwSupabaseError(kErr, 'Failed to import answer keys.', 500);
      await recomputeExamTotals(sb, examId);
    }

    return {imported};
  },

  // ---------------------------------------------------------------------------
  // Exams & Questions
  // ---------------------------------------------------------------------------
  listExams: async (): Promise<{exams: Exam[]}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    const {data: examRows, error: exErr} = await sb
      .from('exams')
      .select('*')
      .order('created_at', {ascending: false});
    if (exErr) throwSupabaseError(exErr, 'Failed to load exams.', 500);

    const examsRaw = examRows || [];

    if (currentUser.role === 'student') {
      const [{data: attemptRows, error: attErr}, {data: enrollRows, error: enrErr}] =
        await Promise.all([
          sb.from('attempts').select('*').eq('user_id', currentUser.id),
          sb.from('class_enrollments').select('class_id').eq('student_uid', currentUser.id),
        ]);

      if (attErr) throwSupabaseError(attErr, 'Failed to load attempts.', 500);
      if (enrErr) throwSupabaseError(enrErr, 'Failed to load class enrollments.', 500);

      const examMetaMap = new Map<string, Record<string, unknown>>(
        examsRaw.map((e) => [String(e.id), e as Record<string, unknown>]),
      );
      const attemptsByExam = new Map<string, StudentAttemptSummary>();

      for (const a of attemptRows || []) {
        const examId = String(a.exam_id || '');
        const exMeta = examMetaMap.get(examId);
        const resultsPublished = Boolean(exMeta?.results_published);
        const status = (a.status as AttemptStatus) || 'submitted';
        const resolvedScore: number | null =
          status === 'in_progress' || !resultsPublished ? null : Number(a.score ?? 0);
        const resolvedTotalMarks = Number(a.total_marks ?? exMeta?.total_marks ?? 0);

        attemptsByExam.set(examId, {
          id: String(a.id),
          status,
          score: resolvedScore,
          total_marks: resolvedTotalMarks,
          violation_count: Number(a.violation_count ?? 0),
          risk_score: Number(a.risk_score ?? 0),
          risk_level: (a.risk_level as RiskLevel) || 'low',
          results_published: resultsPublished,
          review_decision: (a.review_decision as ReviewDecision) || 'pending',
          retake_allowed: Boolean(a.retake_allowed),
          retake_count: Number(a.retake_count ?? 0),
          retake_granted_at: a.retake_granted_at ? String(a.retake_granted_at) : null,
        });
      }

      const enrolledClassIds = (enrollRows || []).map((e) => String(e.class_id || ''));

      const exams = examsRaw
        .map((row) =>
          mapExamDoc(row as Record<string, unknown>, {
            my_attempt: attemptsByExam.get(String(row.id)) ?? null,
          }),
        )
        .filter((ex) => isStudentEligibleForExam(ex, enrolledClassIds));

      return {exams};
    }

    const [{data: attemptRows, error: attErr}, {data: secretRows}] = await Promise.all([
      sb.from('attempts').select('exam_id, flagged_suspicious'),
      sb.from('exam_secrets').select('exam_id, access_code'),
    ]);
    if (attErr) throwSupabaseError(attErr, 'Failed to load exam attempt counts.', 500);

    const countsByExam = new Map<string, {attempts: number; flagged: number}>();
    for (const a of attemptRows || []) {
      const exId = String(a.exam_id || '');
      const cur = countsByExam.get(exId) ?? {attempts: 0, flagged: 0};
      cur.attempts += 1;
      if (a.flagged_suspicious) cur.flagged += 1;
      countsByExam.set(exId, cur);
    }

    const secretMap = new Map<string, string>(
      (secretRows || []).map((s) => [String(s.exam_id), String(s.access_code || '')]),
    );

    const exams = examsRaw.map((row) => {
      const eid = String(row.id);
      const counts = countsByExam.get(eid) ?? {attempts: 0, flagged: 0};
      return mapExamDoc(row as Record<string, unknown>, {
        attempt_count: counts.attempts,
        flagged_count: counts.flagged,
        access_code: row.has_access_code ? secretMap.get(eid) || '' : '',
      });
    });

    return {exams};
  },

  getExamDetail: async (examId: string): Promise<{exam: Exam; questions: TeacherQuestion[]}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const [
      {data: examRow, error: exErr},
      {data: qRows, error: qErr},
      {data: kRows, error: kErr},
      {data: secretRow},
    ] = await Promise.all([
      sb.from('exams').select('*').eq('id', examId).maybeSingle(),
      sb.from('exam_questions').select('*').eq('exam_id', examId).order('created_at', {ascending: true}),
      sb.from('exam_answer_keys').select('*').eq('exam_id', examId),
      sb.from('exam_secrets').select('access_code').eq('exam_id', examId).maybeSingle(),
    ]);

    if (exErr) throwSupabaseError(exErr, 'Failed to load exam.', 500);
    if (qErr) throwSupabaseError(qErr, 'Failed to load exam questions.', 500);
    if (kErr) throwSupabaseError(kErr, 'Failed to load answer keys.', 500);
    if (!examRow) throw new ApiError(404, 'Exam not found.');
    if (currentUser.role === 'teacher' && String(examRow.created_by || '') !== currentUser.id) {
      throw new ApiError(403, 'Teachers may only manage exams they created.');
    }

    const keyMap = new Map(
      (kRows || []).map((k) => [String(k.question_id), k as Record<string, unknown>]),
    );

    const questions: TeacherQuestion[] = (qRows || []).map((q) => {
      const k = keyMap.get(String(q.id)) || {};
      return {
        id: String(q.id),
        exam_id: examId,
        question_type: (q.question_type as QuestionType) || 'mcq',
        text: String(q.text || ''),
        options: Array.isArray(q.options) ? (q.options as string[]) : [],
        correct_option: Number(k.correct_option ?? 0),
        accepted_answers: Array.isArray(k.accepted_answers)
          ? (k.accepted_answers as string[])
          : [],
        marks: Number(q.marks ?? 1),
        subject: String(q.subject || examRow.subject || 'General'),
        topic: String(q.topic || ''),
        difficulty: (q.difficulty as DifficultyLevel) || 'medium',
      };
    });

    return {
      exam: mapExamDoc(examRow as Record<string, unknown>, {
        access_code: examRow.has_access_code ? String(secretRow?.access_code || '') : '',
      }),
      questions,
    };
  },

  createExam: async (payload: {
    title: string;
    subject?: string;
    description: string;
    duration_minutes: number;
    start_time: string;
    end_time: string;
    max_violations: number;
    require_webcam: boolean;
    proctoring_config?: ProctoringConfig;
    visibility_mode?: ExamVisibilityMode;
    class_ids?: string[];
    results_published: boolean;
    passing_percentage: number;
    access_code?: string;
    pool_count?: number;
    weights: ViolationWeights;
    risk_thresholds?: {low_max: number; medium_max: number};
  }): Promise<{exam: Exam}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const examId = makeDocId('ex');
    const cleanCode = (payload.access_code || '').trim();
    const hasAccessCode = cleanCode.length > 0;
    const accessCodeHash = hasAccessCode ? await sha256Hex(cleanCode) : '';
    const visibilityMode: ExamVisibilityMode = normalizeVisibilityMode(payload.visibility_mode);
    const classRefs = await resolveAssignedClassRefs(sb, payload.class_ids ?? [], currentUser);

    if (classRefs.assigned_class_ids.length === 0) {
      throw new ApiError(
        400,
        visibilityMode === 'class_code'
          ? 'Select at least one class for a Zoom-style Class ID & Join Code exam.'
          : 'Select at least one class for a class-based exam.',
      );
    }

    const scheduleCheck = validateExamScheduleWindow(payload.start_time, payload.end_time);
    if (scheduleCheck.valid === false) {
      throw new ApiError(400, scheduleCheck.error);
    }

    const mergedThresholds = {
      ...DEFAULT_THRESHOLDS,
      ...(payload.risk_thresholds || {}),
    };
    const normalizedThresholds = normalizeRiskThresholds(
      mergedThresholds.low_max,
      mergedThresholds.medium_max,
      DEFAULT_THRESHOLDS,
    );

    const nowIso = new Date().toISOString();
    const examRecord = {
      id: examId,
      title: payload.title.trim().slice(0, 140),
      subject: (payload.subject || 'General').trim().slice(0, 80) || 'General',
      description: payload.description.trim().slice(0, 1000),
      duration_minutes: parseFiniteIntInRange(payload.duration_minutes, 20, 1, 360),
      start_time: scheduleCheck.startIso,
      end_time: scheduleCheck.endIso,
      max_violations: parseFiniteIntInRange(payload.max_violations, 3, 1, 50),
      require_webcam: Boolean(payload.require_webcam),
      proctoring_config: normalizeProctoringConfig(payload.proctoring_config),
      visibility_mode: visibilityMode,
      assigned_class_ids: classRefs.assigned_class_ids,
      assigned_classes: classRefs.assigned_classes,
      results_published: Boolean(payload.results_published),
      passing_percentage: parseFiniteIntInRange(payload.passing_percentage, 50, 0, 100),
      weights: {...DEFAULT_WEIGHTS, ...payload.weights},
      risk_thresholds: normalizedThresholds,
      question_count: 0,
      pool_count: parseFiniteIntInRange(payload.pool_count, 0, 0, 500),
      has_access_code: hasAccessCode,
      access_code_hash: accessCodeHash,
      total_marks: 0,
      created_by: currentUser.id,
      creator_name: currentUser.name.slice(0, 100),
      created_at: nowIso,
      updated_at: nowIso,
    };

    const {error: insErr} = await sb.from('exams').insert(examRecord);
    if (insErr) {
      if (insErr.code === '23514' && insErr.message?.includes('visibility_mode')) {
        throw new ApiError(
          400,
          'Run the updated supabase/schema.sql in your Supabase SQL Editor once to enable Class ID & Join Code exams.',
        );
      }
      throwSupabaseError(insErr, 'Failed to create exam.', 500);
    }

    if (hasAccessCode) {
      const {error: secErr} = await sb.from('exam_secrets').insert({
        exam_id: examId,
        access_code: cleanCode.slice(0, 64),
        updated_at: nowIso,
      });
      if (secErr) throwSupabaseError(secErr, 'Failed to store exam access code.', 500);
    }

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'exam_created',
      targetType: 'exam',
      targetId: examId,
      detail: `Created exam "${examRecord.title}" (${visibilityMode}: ${classRefs.assigned_class_ids.length} class(es))`,
    });

    return {
      exam: mapExamDoc({
        ...examRecord,
        access_code: cleanCode,
      }),
    };
  },

  updateExam: async (
    examId: string,
    payload: Partial<{
      title: string;
      subject: string;
      description: string;
      duration_minutes: number;
      start_time: string;
      end_time: string;
      max_violations: number;
      require_webcam: boolean;
      proctoring_config: ProctoringConfig;
      visibility_mode: ExamVisibilityMode;
      class_ids: string[];
      results_published: boolean;
      passing_percentage: number;
      access_code: string;
      pool_count: number;
      weights: ViolationWeights;
      risk_thresholds: {low_max: number; medium_max: number};
    }>,
  ): Promise<{exam: Exam}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const {data: existing, error: getErr} = await sb
      .from('exams')
      .select('*')
      .eq('id', examId)
      .maybeSingle();
    if (getErr) throwSupabaseError(getErr, 'Failed to load exam.', 500);
    if (!existing) throw new ApiError(404, 'Exam not found.');
    if (currentUser.role === 'teacher' && String(existing.created_by || '') !== currentUser.id) {
      throw new ApiError(403, 'Teachers may only modify exams they created.');
    }

    const existingMode = normalizeVisibilityMode(existing.visibility_mode as string);
    const visibilityMode: ExamVisibilityMode = normalizeVisibilityMode(
      payload.visibility_mode ?? existingMode,
    );

    let assignedClassIds = Array.isArray(existing.assigned_class_ids)
      ? (existing.assigned_class_ids as string[])
      : [];
    let assignedClasses = Array.isArray(existing.assigned_classes)
      ? (existing.assigned_classes as ExamClassRef[])
      : [];

    if (payload.class_ids !== undefined) {
      const refs = await resolveAssignedClassRefs(sb, payload.class_ids, currentUser);
      assignedClassIds = refs.assigned_class_ids;
      assignedClasses = refs.assigned_classes;
    }

    if (assignedClassIds.length === 0) {
      throw new ApiError(
        400,
        visibilityMode === 'class_code'
          ? 'Select at least one class for a Zoom-style Class ID & Join Code exam.'
          : 'Select at least one class for a class-based exam.',
      );
    }

    const cleanCode =
      payload.access_code !== undefined ? payload.access_code.trim() : undefined;
    const hasAccessCode =
      cleanCode !== undefined ? cleanCode.length > 0 : Boolean(existing.has_access_code);
    const accessCodeHash =
      cleanCode !== undefined
        ? hasAccessCode
          ? await sha256Hex(cleanCode)
          : ''
        : String(existing.access_code_hash || '');

    const scheduleCheck = validateExamScheduleWindow(
      payload.start_time ?? String(existing.start_time),
      payload.end_time ?? String(existing.end_time),
    );
    if (scheduleCheck.valid === false) {
      throw new ApiError(400, scheduleCheck.error);
    }

    const mergedThresholds = {
      ...DEFAULT_THRESHOLDS,
      ...((existing.risk_thresholds as Partial<RiskThresholds>) || {}),
      ...(payload.risk_thresholds || {}),
    };
    const normalizedThresholds = normalizeRiskThresholds(
      mergedThresholds.low_max,
      mergedThresholds.medium_max,
      DEFAULT_THRESHOLDS,
    );

    const nowIso = new Date().toISOString();
    const {data: updatedRow, error: updErr} = await sb
      .from('exams')
      .update({
        title: (payload.title ?? String(existing.title || '')).trim().slice(0, 140),
        subject:
          ((payload.subject ?? String(existing.subject || 'General')).trim() || 'General').slice(
            0,
            80,
          ),
        description: (payload.description ?? String(existing.description || ''))
          .trim()
          .slice(0, 1000),
        duration_minutes: parseFiniteIntInRange(
          payload.duration_minutes ?? existing.duration_minutes,
          20,
          1,
          360,
        ),
        start_time: scheduleCheck.startIso,
        end_time: scheduleCheck.endIso,
        max_violations: parseFiniteIntInRange(
          payload.max_violations ?? existing.max_violations,
          3,
          1,
          50,
        ),
        require_webcam: payload.require_webcam ?? Boolean(existing.require_webcam ?? true),
        proctoring_config: normalizeProctoringConfig(
          payload.proctoring_config ?? (existing.proctoring_config as ProctoringConfig),
        ),
        visibility_mode: visibilityMode,
        assigned_class_ids: assignedClassIds,
        assigned_classes: assignedClasses,
        results_published:
          payload.results_published ?? Boolean(existing.results_published ?? true),
        passing_percentage: parseFiniteIntInRange(
          payload.passing_percentage ?? existing.passing_percentage,
          50,
          0,
          100,
        ),
        weights: {
          ...DEFAULT_WEIGHTS,
          ...((existing.weights as Partial<ViolationWeights>) || {}),
          ...(payload.weights || {}),
        },
        risk_thresholds: normalizedThresholds,
        pool_count: parseFiniteIntInRange(payload.pool_count ?? existing.pool_count, 0, 0, 500),
        has_access_code: hasAccessCode,
        access_code_hash: accessCodeHash,
        updated_at: nowIso,
      })
      .eq('id', examId)
      .select('*')
      .single();

    if (updErr) {
      if (updErr.code === '23514' && updErr.message?.includes('visibility_mode')) {
        throw new ApiError(
          400,
          'Run the updated supabase/schema.sql in your Supabase SQL Editor once to enable Class ID & Join Code exams.',
        );
      }
      throwSupabaseError(updErr, 'Failed to update exam.', 500);
    }

    if (cleanCode !== undefined) {
      if (hasAccessCode) {
        await sb.from('exam_secrets').upsert({
          exam_id: examId,
          access_code: cleanCode.slice(0, 64),
          updated_at: nowIso,
        });
      } else {
        await sb.from('exam_secrets').delete().eq('exam_id', examId);
      }
    }

    return {exam: mapExamDoc((updatedRow || {}) as Record<string, unknown>)};
  },

  cloneExam: async (examId: string): Promise<{exam: Exam}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const detail = await api.getExamDetail(examId);
    const src = detail.exam;
    const created = await api.createExam({
      title: `${src.title} (Copy)`.slice(0, 140),
      subject: src.subject,
      description: src.description,
      duration_minutes: src.duration_minutes,
      start_time: src.start_time,
      end_time: src.end_time,
      max_violations: src.max_violations,
      require_webcam: src.require_webcam,
      proctoring_config: src.proctoring_config,
      visibility_mode: src.visibility_mode,
      class_ids: src.assigned_class_ids,
      results_published: src.results_published,
      passing_percentage: src.passing_percentage,
      access_code: src.access_code || '',
      pool_count: src.pool_count,
      weights: src.weights,
      risk_thresholds: src.risk_thresholds,
    });

    if (detail.questions.length > 0) {
      const nowIso = new Date().toISOString();
      const qRows: Array<Record<string, unknown>> = [];
      const kRows: Array<Record<string, unknown>> = [];
      for (const q of detail.questions) {
        const newQId = makeDocId('q');
        qRows.push({
          id: newQId,
          exam_id: created.exam.id,
          question_type: q.question_type,
          text: q.text,
          options: q.options,
          marks: q.marks,
          subject: q.subject,
          topic: q.topic,
          difficulty: q.difficulty,
          created_by: currentUser.id,
          created_at: nowIso,
          updated_at: nowIso,
        });
        kRows.push({
          question_id: newQId,
          exam_id: created.exam.id,
          question_type: q.question_type,
          correct_option: q.correct_option,
          accepted_answers: q.accepted_answers,
          marks: q.marks,
          updated_at: nowIso,
        });
      }
      await sb.from('exam_questions').insert(qRows);
      await sb.from('exam_answer_keys').insert(kRows);
      await recomputeExamTotals(sb, created.exam.id);
    }

    const {data: finalRow} = await sb
      .from('exams')
      .select('*')
      .eq('id', created.exam.id)
      .single();
    return {exam: mapExamDoc((finalRow || {}) as Record<string, unknown>)};
  },

  deleteExam: async (examId: string): Promise<{ok: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }
    await assertExamOwnershipIfTeacher(sb, examId, currentUser);

    const {error} = await sb.from('exams').delete().eq('id', examId);
    if (error) throwSupabaseError(error, 'Failed to delete exam.', 500);

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'exam_deleted',
      targetType: 'exam',
      targetId: examId,
      detail: 'Deleted exam and its question pool',
    });
    return {ok: true};
  },

  addQuestion: async (
    examId: string,
    payload: QuestionInputPayload,
  ): Promise<{question: TeacherQuestion}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }
    await assertExamOwnershipIfTeacher(sb, examId, currentUser);

    const qId = makeDocId('q');
    const subject = (payload.subject || 'General').trim().slice(0, 80) || 'General';
    const topic = (payload.topic || '').trim().slice(0, 80);
    const difficulty = payload.difficulty || 'medium';
    const marks = Math.max(1, Math.min(100, Number(payload.marks) || 1));
    const nowIso = new Date().toISOString();

    const {error: qErr} = await sb.from('exam_questions').insert({
      id: qId,
      exam_id: examId,
      question_type: payload.question_type,
      text: payload.text.trim().slice(0, 2000),
      options: payload.options.slice(0, 10),
      marks,
      subject,
      topic,
      difficulty,
      created_by: currentUser.id,
      created_at: nowIso,
      updated_at: nowIso,
    });
    if (qErr) throwSupabaseError(qErr, 'Failed to add question.', 500);

    const {error: kErr} = await sb.from('exam_answer_keys').insert({
      question_id: qId,
      exam_id: examId,
      question_type: payload.question_type,
      correct_option: payload.correct_option,
      accepted_answers: payload.accepted_answers.slice(0, 20),
      marks,
      updated_at: nowIso,
    });
    if (kErr) throwSupabaseError(kErr, 'Failed to save question answer key.', 500);

    if (payload.save_to_bank) {
      const bankId = makeDocId('qb');
      await sb.from('question_bank').insert({
        id: bankId,
        question_type: payload.question_type,
        text: payload.text.trim().slice(0, 2000),
        options: payload.options.slice(0, 10),
        correct_option: payload.correct_option,
        accepted_answers: payload.accepted_answers.slice(0, 20),
        marks,
        subject,
        topic,
        difficulty,
        created_by: currentUser.id,
        creator_name: currentUser.name.slice(0, 100),
        created_at: nowIso,
        updated_at: nowIso,
      });
    }

    await recomputeExamTotals(sb, examId);

    return {
      question: {
        id: qId,
        exam_id: examId,
        question_type: payload.question_type,
        text: payload.text.trim(),
        options: payload.options,
        correct_option: payload.correct_option,
        accepted_answers: payload.accepted_answers,
        marks,
        subject,
        topic,
        difficulty,
      },
    };
  },

  updateQuestion: async (
    examId: string,
    questionId: string,
    payload: QuestionInputPayload,
  ): Promise<{question: TeacherQuestion}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }
    await assertExamOwnershipIfTeacher(sb, examId, currentUser);

    const subject = (payload.subject || 'General').trim().slice(0, 80) || 'General';
    const topic = (payload.topic || '').trim().slice(0, 80);
    const difficulty = payload.difficulty || 'medium';
    const marks = Math.max(1, Math.min(100, Number(payload.marks) || 1));
    const nowIso = new Date().toISOString();

    const [{error: qErr}, {error: kErr}] = await Promise.all([
      sb
        .from('exam_questions')
        .update({
          question_type: payload.question_type,
          text: payload.text.trim().slice(0, 2000),
          options: payload.options.slice(0, 10),
          marks,
          subject,
          topic,
          difficulty,
          updated_at: nowIso,
        })
        .eq('id', questionId)
        .eq('exam_id', examId),
      sb
        .from('exam_answer_keys')
        .update({
          question_type: payload.question_type,
          correct_option: payload.correct_option,
          accepted_answers: payload.accepted_answers.slice(0, 20),
          marks,
          updated_at: nowIso,
        })
        .eq('question_id', questionId)
        .eq('exam_id', examId),
    ]);

    if (qErr) throwSupabaseError(qErr, 'Failed to update question.', 500);
    if (kErr) throwSupabaseError(kErr, 'Failed to update answer key.', 500);

    await recomputeExamTotals(sb, examId);

    return {
      question: {
        id: questionId,
        exam_id: examId,
        question_type: payload.question_type,
        text: payload.text.trim(),
        options: payload.options,
        correct_option: payload.correct_option,
        accepted_answers: payload.accepted_answers,
        marks,
        subject,
        topic,
        difficulty,
      },
    };
  },

  deleteQuestion: async (examId: string, questionId: string): Promise<{ok: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }
    await assertExamOwnershipIfTeacher(sb, examId, currentUser);
    const {error} = await sb
      .from('exam_questions')
      .delete()
      .eq('id', questionId)
      .eq('exam_id', examId);
    if (error) throwSupabaseError(error, 'Failed to delete question.', 500);

    await recomputeExamTotals(sb, examId);
    return {ok: true};
  },

  publishExamResults: async (examId: string): Promise<{ok: boolean; notified_count: number}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const [{data: examRow, error: exErr}, {data: attRows}, {data: qRows}, {data: kRows}] =
      await Promise.all([
        sb.from('exams').select('id, title, created_by').eq('id', examId).maybeSingle(),
        sb.from('attempts').select('*').eq('exam_id', examId),
        sb.from('exam_questions').select('*').eq('exam_id', examId),
        sb.from('exam_answer_keys').select('*').eq('exam_id', examId),
      ]);

    if (exErr) throwSupabaseError(exErr, 'Failed to load exam.', 500);
    if (!examRow) throw new ApiError(404, 'Exam not found.');
    if (currentUser.role === 'teacher' && String(examRow.created_by || '') !== currentUser.id) {
      throw new ApiError(403, 'Teachers may only publish results for exams they created.');
    }

    const examTitle = String(examRow.title || 'Exam');
    const qMap = new Map(
      (qRows || []).map((q) => [String(q.id), q as Record<string, unknown>]),
    );
    const kMap = new Map(
      (kRows || []).map((k) => [String(k.question_id), k as Record<string, unknown>]),
    );

    const nowIso = new Date().toISOString();
    const {error: pubErr} = await sb
      .from('exams')
      .update({results_published: true, updated_at: nowIso})
      .eq('id', examId);
    if (pubErr) throwSupabaseError(pubErr, 'Failed to publish exam results.', 500);

    let notifiedCount = 0;
    const notifRows: Array<Record<string, unknown>> = [];

    for (const a of attRows || []) {
      if (a.status === 'in_progress') continue;
      const computed = computeGradedAttempt({
        questionIds: Array.isArray(a.question_ids) ? (a.question_ids as string[]) : [],
        questionsMap: qMap,
        keysMap: kMap,
        optionOrders: (a.option_orders as Record<string, number[]>) || {},
        answers: (a.answers as Record<string, number>) || {},
        textAnswers: (a.text_answers as Record<string, string>) || {},
        questionGrades: (a.question_grades as Record<string, number>) || {},
      });

      const finalScore =
        a.review_decision === 'confirmed_violation' && Number(a.score) === 0 ? 0 : computed.score;

      await sb
        .from('attempts')
        .update({
          score: finalScore,
          total_marks: computed.totalMarks,
          updated_at: nowIso,
        })
        .eq('id', String(a.id));

      notifRows.push({
        id: makeDocId('ntf'),
        user_id: String(a.user_id),
        title: `Results Published: ${examTitle}`.slice(0, 140),
        message: `Your verified score (${finalScore}/${computed.totalMarks}) and answer review are now available.`,
        exam_id: examId,
        is_read: false,
        created_at: nowIso,
      });
      notifiedCount += 1;
    }

    if (notifRows.length > 0) {
      await sb.from('notifications').insert(notifRows);
    }

    const emailCandidates = (attRows || [])
      .filter((a) => a.status !== 'in_progress')
      .map((a) => ({
        userId: String(a.user_id || ''),
        email: String(a.student_email || ''),
      }));
    const emailTargets = await filterEmailNotificationOptIns(sb, emailCandidates);
    if (emailTargets.length > 0 && typeof window !== 'undefined') {
      await sendMailBestEffort(sb, {
        to: emailTargets,
        subject: `Results Published: ${examTitle}`.slice(0, 180),
        message: `Hello,\n\nResults and answer reviews for "${examTitle}" have been published on FairTest.\n\nSign in to inspect your verified score, question feedback, and study guide analytics.`,
        category: 'results_published',
        priority: 'normal',
        deliveryMode: 'individual',
        actionLabel: 'View Exam History',
        actionUrl: `${window.location.origin}/student/history`,
      });
    }

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'results_published',
      targetType: 'exam',
      targetId: examId,
      detail: `Published results for "${examTitle}" and notified ${notifiedCount} student(s)`,
    });

    return {ok: true, notified_count: notifiedCount};
  },

  seedSampleData: async (): Promise<{
    created_classes: number;
    created_exams: number;
    created_bank_items: number;
    created_attempts: number;
    created_violations: number;
    demo_classes: Array<{id: string; name: string; join_code: string; exam_type: string}>;
  }> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const [{data: existingClasses}, {data: existingExams}, {data: existingBank}] = await Promise.all([
      sb.from('classes').select('id, name, join_code'),
      sb.from('exams').select('id, title'),
      sb.from('question_bank').select('id, text'),
    ]);

    let createdClasses = 0;
    let createdExams = 0;
    let createdBankItems = 0;

    const classById = new Map<string, {id: string; name: string; join_code: string}>();
    const classByCode = new Map<string, {id: string; name: string; join_code: string}>();
    for (const row of existingClasses || []) {
      const entry = {
        id: String(row.id),
        name: String(row.name || ''),
        join_code: String(row.join_code || ''),
      };
      classById.set(entry.id, entry);
      classByCode.set(entry.join_code, entry);
    }

    const resolvedClassIds: Record<
      string,
      {id: string; name: string; join_code: string; exam_type: string}
    > = {};
    const teacherTag = currentUser.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || 'TCHR';
    for (const spec of DEMO_CLASS_SPECS) {
      const scopedId = currentUser.role === 'admin' ? spec.id : `${spec.id}-${teacherTag}`;
      const found =
        classById.get(spec.id) ||
        classByCode.get(spec.join_code) ||
        classById.get(scopedId);
      if (found) {
        resolvedClassIds[spec.id] = {...found, exam_type: spec.exam_type};
      } else {
        try {
          const res = await api.createClass({
            id: spec.id,
            name: spec.name,
            subject: spec.subject,
            section: spec.section,
            description: spec.description,
            join_code: spec.join_code,
          });
          createdClasses += 1;
          resolvedClassIds[spec.id] = {
            id: res.class.id,
            name: res.class.name,
            join_code: res.class.join_code,
            exam_type: spec.exam_type,
          };
        } catch (classErr) {
          if (
            currentUser.role !== 'admin' &&
            classErr instanceof ApiError &&
            classErr.status === 409
          ) {
            const scopedRes = await api.createClass({
              id: scopedId,
              name: spec.name,
              subject: spec.subject,
              section: spec.section,
              description: spec.description,
              join_code: `${spec.join_code.slice(0, 4)}${teacherTag.slice(0, 2)}`,
            });
            createdClasses += 1;
            resolvedClassIds[spec.id] = {
              id: scopedRes.class.id,
              name: scopedRes.class.name,
              join_code: scopedRes.class.join_code,
              exam_type: spec.exam_type,
            };
          } else {
            throw classErr;
          }
        }
      }
    }

    const existingBankTexts = new Set(
      (existingBank || []).map((b) => String(b.text || '').trim().toLowerCase()),
    );

    for (const item of DEMO_QUESTION_BANK) {
      if (existingBankTexts.has(item.text.trim().toLowerCase())) continue;
      await api.createQuestionBankItem(item);
      existingBankTexts.add(item.text.trim().toLowerCase());
      createdBankItems += 1;
    }

    const existingExamTitles = new Set(
      (existingExams || []).map((e) => String(e.title || '').trim().toLowerCase()),
    );

    const demoExamSpecs = buildDemoExamSpecs({
      os: resolvedClassIds['CLS-OS301'].id,
      db: resolvedClassIds['CLS-DB204'].id,
      sec: resolvedClassIds['CLS-SEC410'].id,
      alg: resolvedClassIds['CLS-ALG310'].id,
    });

    for (const spec of demoExamSpecs) {
      if (existingExamTitles.has(spec.payload.title.trim().toLowerCase())) continue;
      const created = await api.createExam(spec.payload);
      for (const q of spec.questions) {
        await api.addQuestion(created.exam.id, q);
      }
      existingExamTitles.add(spec.payload.title.trim().toLowerCase());
      createdExams += 1;
    }

    let createdAttempts = 0;
    let createdViolations = 0;
    try {
      const {data: actRes, error: actErr} = await sb.rpc('seed_demo_student_activity');
      if (!actErr && actRes && typeof actRes === 'object') {
        const parsed = actRes as Record<string, unknown>;
        createdAttempts = Number(parsed.attempt_count ?? 0);
        createdViolations = Number(parsed.violation_count ?? 0);
      }
    } catch {
      // Optional RPC if schema.sql has not been re-applied yet
    }

    return {
      created_classes: createdClasses,
      created_exams: createdExams,
      created_bank_items: createdBankItems,
      created_attempts: createdAttempts,
      created_violations: createdViolations,
      demo_classes: DEMO_CLASS_SPECS.map((spec) => resolvedClassIds[spec.id]),
    };
  },

  seedStudentDemoData: async (): Promise<{
    joined_classes: number;
    created_attempts: number;
    created_violations: number;
    missing_instructor_demo: boolean;
  }> => {
    const {sb} = await requireSignedInUser();
    const standardDemoJoinCodes = ['OS301A', 'DB204B', 'ALG310D'];
    let joinedClasses = 0;
    let anyDemoClassFound = false;

    for (const code of standardDemoJoinCodes) {
      const {data, error} = await sb.rpc('join_class_by_code', {p_join_code: code});
      if (!error && data && typeof data === 'object') {
        anyDemoClassFound = true;
        if (!(data as Record<string, unknown>).already_enrolled) {
          joinedClasses += 1;
        }
      }
    }

    if (!anyDemoClassFound) {
      return {
        joined_classes: 0,
        created_attempts: 0,
        created_violations: 0,
        missing_instructor_demo: true,
      };
    }

    return {
      joined_classes: joinedClasses,
      created_attempts: 0,
      created_violations: 0,
      missing_instructor_demo: false,
    };
  },

  // ---------------------------------------------------------------------------
  // Student Exam Flow & Proctoring
  // ---------------------------------------------------------------------------
  startOrResumeExam: async (
    examId: string,
    consentedCamera: boolean = true,
    accessCode: string = '',
  ): Promise<{
    attempt: ActiveAttemptSession;
    questions: StudentQuestion[];
    saved_answers: Record<string, number>;
    saved_text_answers: Record<string, string>;
  }> => {
    const {sb, user: currentUser} = await requireSignedInUser();

    const {data: rpcData, error: rpcErr} = await sb.rpc('start_attempt', {
      p_exam_id: examId,
      p_access_code: accessCode.trim(),
      p_consented_camera: consentedCamera,
      p_student_face_registered: Boolean(currentUser.face_registered),
      p_student_face_data: (currentUser.face_image_url || '').slice(0, 120000),
    });

    if (rpcErr) {
      throwExamRpcError(rpcErr, 'Failed to start exam attempt.');
    }

    const res = (rpcData && typeof rpcData === 'object' ? rpcData : {}) as Record<string, unknown>;
    if (res.expired === true) {
      throw new ApiError(409, 'Exam time has expired and your attempt was finalized.');
    }

    const att = (res.attempt && typeof res.attempt === 'object' ? res.attempt : {}) as Record<
      string,
      unknown
    >;
    const attemptId = String(att.id || `${examId}_${currentUser.id}`);
    const examTitle = String(att.exam_title || 'Exam');

    if (!res.resumed) {
      await appendAuditLog(sb, {
        actor: currentUser,
        action: res.retake ? 'attempt_retake_started' : 'attempt_started',
        targetType: 'attempt',
        targetId: attemptId,
        detail: res.retake
          ? `Started instructor-approved retake #${Number(res.retake_count ?? 1)} for "${examTitle}"`
          : `Started attempt for "${examTitle}"`,
      });
    }

    const rawQuestions = Array.isArray(res.questions)
      ? (res.questions as Array<Record<string, unknown>>)
      : [];
    const questions: StudentQuestion[] = rawQuestions.map((q) => ({
      id: String(q.id || ''),
      question_type: (q.question_type as QuestionType) || 'mcq',
      text: String(q.text || ''),
      options: Array.isArray(q.options) ? q.options.map((o) => String(o)) : [],
      marks: Number(q.marks ?? 1),
    }));

    return {
      attempt: {
        id: attemptId,
        exam_id: String(att.exam_id || examId),
        exam_title: examTitle,
        duration_minutes: Number(att.duration_minutes ?? 20),
        remaining_seconds: Number(att.remaining_seconds ?? 0),
        max_violations: Number(att.max_violations ?? 3),
        violation_count: Number(att.violation_count ?? 0),
        require_webcam: Boolean(att.require_webcam),
        proctoring_config: normalizeProctoringConfig(
          (att.proctoring_config as Partial<ProctoringConfig>) || null,
        ),
        registered_face_descriptor: currentUser.face_descriptor ?? null,
        registered_face_descriptors:
          currentUser.face_descriptors && currentUser.face_descriptors.length > 0
            ? currentUser.face_descriptors
            : currentUser.face_descriptor
              ? [currentUser.face_descriptor]
              : null,
        registered_biometric_profile: currentUser.face_biometric_profile ?? null,
        telemetry_key: `${attemptId}:${currentUser.id}`,
        next_event_seq: Number(att.violation_count ?? 0) + 1,
      },
      questions,
      saved_answers: (res.saved_answers as Record<string, number>) || {},
      saved_text_answers: (res.saved_text_answers as Record<string, string>) || {},
    };
  },

  heartbeatAttempt: async (
    attemptId: string,
  ): Promise<{remaining_seconds: number; server_time: string; status: string}> => {
    const sb = requireSupabase();
    const {data, error} = await sb.rpc('heartbeat_attempt', {
      p_attempt_id: attemptId,
    });
    if (error) {
      throwExamRpcError(error, 'Heartbeat check failed.');
    }
    const parsed = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    return {
      remaining_seconds: Number(parsed.remaining_seconds ?? 0),
      server_time: String(parsed.server_time || new Date().toISOString()),
      status: String(parsed.status || 'in_progress'),
    };
  },

  saveAnswer: async (
    attemptId: string,
    questionId: string,
    displayOption: number,
  ): Promise<{ok: boolean; remaining_seconds: number}> => {
    const sb = requireSupabase();
    const {data, error} = await sb.rpc('save_answers', {
      p_attempt_id: attemptId,
      p_answers: {[questionId]: displayOption},
      p_text_answers: {},
    });
    if (error) {
      throwExamRpcError(error, 'Failed to save answer.');
    }
    const parsed = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    return {
      ok: true,
      remaining_seconds: Number(parsed.remaining_seconds ?? 0),
    };
  },

  saveTextAnswer: async (
    attemptId: string,
    questionId: string,
    chosenText: string,
  ): Promise<{ok: boolean; remaining_seconds: number}> => {
    const sb = requireSupabase();
    const {data, error} = await sb.rpc('save_answers', {
      p_attempt_id: attemptId,
      p_answers: {},
      p_text_answers: {[questionId]: chosenText.slice(0, 2000)},
    });
    if (error) {
      throwExamRpcError(error, 'Failed to save text answer.');
    }
    const parsed = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    return {
      ok: true,
      remaining_seconds: Number(parsed.remaining_seconds ?? 0),
    };
  },

  reportViolation: async (
    attemptId: string,
    type: ViolationType,
    detail: string,
    _telemetry?: {telemetryKey: string; seq: number},
  ) => {
    const {sb} = await requireSignedInUser();
    const dedupeKey = `${attemptId}:${type}`;
    const lastMs = recentViolationCache.get(dedupeKey) ?? 0;
    if (Date.now() - lastMs < 3000) {
      const {data: attRow} = await sb
        .from('attempts')
        .select('violation_count, risk_score, risk_level, status, exam_id')
        .eq('id', attemptId)
        .maybeSingle();
      return {
        violation_count: Number(attRow?.violation_count ?? 0),
        max_violations: 3,
        chances_left: 0,
        weight: 0,
        deduplicated: true,
        risk_score: Number(attRow?.risk_score ?? 0),
        risk_level: String(attRow?.risk_level || 'low'),
        auto_submitted: attRow?.status === 'auto_submitted',
        status: String(attRow?.status || 'in_progress'),
        retention_days: EVIDENCE_RETENTION_DAYS,
      };
    }

    let {data, error} = await sb.rpc('log_violation', {
      p_attempt_id: attemptId,
      p_type: type,
      p_detail: detail.slice(0, 500),
      p_snapshot_data: null,
      p_face_count: 1,
    });
    if (error && type === 'network_io' && (error.message || '').includes('INVALID_VIOLATION_TYPE')) {
      const fallbackRes = await sb.rpc('log_violation', {
        p_attempt_id: attemptId,
        p_type: 'copy_paste',
        p_detail: `[Connection Lockdown] ${detail}`.slice(0, 500),
        p_snapshot_data: null,
        p_face_count: 1,
      });
      data = fallbackRes.data;
      error = fallbackRes.error;
    }
    if (error) {
      throwExamRpcError(error, 'Failed to record violation.');
    }
    const parsed = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!parsed.deduplicated) {
      recentViolationCache.set(dedupeKey, Date.now());
    }
    return {
      violation_count: Number(parsed.violation_count ?? 0),
      max_violations: Number(parsed.max_violations ?? 3),
      chances_left: Number(parsed.chances_left ?? 0),
      weight: Number(parsed.weight ?? 0),
      deduplicated: Boolean(parsed.deduplicated),
      risk_score: Number(parsed.risk_score ?? 0),
      risk_level: String(parsed.risk_level || 'low'),
      auto_submitted: Boolean(parsed.auto_submitted),
      status: String(parsed.status || 'in_progress'),
      retention_expires_at: parsed.retention_expires_at
        ? String(parsed.retention_expires_at)
        : undefined,
      retention_days: Number(parsed.retention_days ?? EVIDENCE_RETENTION_DAYS),
    };
  },

  uploadViolationFrame: async (
    attemptId: string,
    frameBlob: Blob,
    violationType: ViolationType,
    _telemetry: {telemetryKey: string; seq: number},
    detail?: string,
  ) => {
    const {sb} = await requireSignedInUser();
    const dedupeKey = `${attemptId}:${violationType}`;
    const lastMs = recentViolationCache.get(dedupeKey) ?? 0;
    const isClientDeduped = Date.now() - lastMs < 3000;

    let imageData: string | null = null;
    if (!isClientDeduped) {
      imageData = await blobToBoundedDataUrl(frameBlob, 115000);
    }

    const faceCount =
      violationType === 'no_face' ? 0 : violationType === 'multiple_faces' ? 2 : 1;

    let {data, error} = await sb.rpc('log_violation', {
      p_attempt_id: attemptId,
      p_type: violationType,
      p_detail: (detail || `Camera integrity alert: ${violationType}`).slice(0, 500),
      p_snapshot_data: imageData,
      p_face_count: faceCount,
    });
    if (error && violationType === 'network_io' && (error.message || '').includes('INVALID_VIOLATION_TYPE')) {
      const fallbackRes = await sb.rpc('log_violation', {
        p_attempt_id: attemptId,
        p_type: 'copy_paste',
        p_detail: `[Connection Lockdown] ${detail || 'Blocked connection or external I/O'}`.slice(0, 500),
        p_snapshot_data: imageData,
        p_face_count: faceCount,
      });
      data = fallbackRes.data;
      error = fallbackRes.error;
    }
    if (error) {
      throwExamRpcError(error, 'Failed to store violation snapshot.');
    }

    const parsed = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!parsed.deduplicated) {
      recentViolationCache.set(dedupeKey, Date.now());
    }

    return {
      ok: true,
      snapshot_id: parsed.snapshot_id ? String(parsed.snapshot_id) : '',
      signed_url: '',
      violation_type: violationType,
      deduplicated: Boolean(parsed.deduplicated),
      violation_count: Number(parsed.violation_count ?? 0),
      max_violations: Number(parsed.max_violations ?? 3),
      chances_left: Number(parsed.chances_left ?? 0),
      auto_submitted: Boolean(parsed.auto_submitted),
      retention_expires_at: parsed.retention_expires_at
        ? String(parsed.retention_expires_at)
        : undefined,
      retention_days: Number(parsed.retention_days ?? EVIDENCE_RETENTION_DAYS),
    };
  },

  submitAttempt: async (
    attemptId: string,
  ): Promise<{attempt_id: string; status: string; score: number; total_marks: number}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    const {data, error} = await sb.rpc('submit_attempt', {
      p_attempt_id: attemptId,
      p_status: 'submitted',
    });
    if (error) {
      throwExamRpcError(error, 'Failed to submit exam attempt.');
    }

    const parsed = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!parsed.already_ended) {
      await appendAuditLog(sb, {
        actor: currentUser,
        action: 'attempt_submitted',
        targetType: 'attempt',
        targetId: attemptId,
        detail: `Submitted exam attempt ${attemptId}`,
      });
    }

    return {
      attempt_id: String(parsed.attempt_id || attemptId),
      status: String(parsed.status || 'submitted'),
      score: Number(parsed.score ?? 0),
      total_marks: Number(parsed.total_marks ?? 0),
    };
  },

  getAttemptResult: async (
    attemptId: string,
  ): Promise<{result: AttemptResult; review: QuestionReviewItem[]}> => {
    const sb = requireSupabase();
    const {data: a, error: attErr} = await sb
      .from('attempts')
      .select('*')
      .eq('id', attemptId)
      .maybeSingle();
    if (attErr) throwSupabaseError(attErr, 'Failed to load attempt result.', 500);
    if (!a) throw new ApiError(404, 'Attempt result not found.');

    const examId = String(a.exam_id || '');
    const {data: examRow} = await sb.from('exams').select('*').eq('id', examId).maybeSingle();
    const exam = mapExamDoc(
      ((examRow || {id: examId, title: a.exam_title}) as Record<string, unknown>),
    );

    let score: number | null = null;
    let totalMarks = Number(a.total_marks ?? 0);
    let review: QuestionReviewItem[] = [];

    if (exam.results_published && a.status !== 'in_progress') {
      score = Number(a.score ?? 0);
      try {
        const [{data: qRows}, {data: kRows}] = await Promise.all([
          sb.from('exam_questions').select('*').eq('exam_id', examId),
          sb.from('exam_answer_keys').select('*').eq('exam_id', examId),
        ]);
        const qMap = new Map(
          (qRows || []).map((q) => [String(q.id), q as Record<string, unknown>]),
        );
        const kMap = new Map(
          (kRows || []).map((k) => [String(k.question_id), k as Record<string, unknown>]),
        );
        const computed = computeGradedAttempt({
          questionIds: Array.isArray(a.question_ids) ? (a.question_ids as string[]) : [],
          questionsMap: qMap,
          keysMap: kMap,
          optionOrders: (a.option_orders as Record<string, number[]>) || {},
          answers: (a.answers as Record<string, number>) || {},
          textAnswers: (a.text_answers as Record<string, string>) || {},
          questionGrades: (a.question_grades as Record<string, number>) || {},
        });
        totalMarks = Number(a.total_marks ?? computed.totalMarks);
        review = computed.items;
      } catch {
        review = [];
      }
    }

    return {
      result: {
        id: attemptId,
        exam_id: examId,
        exam_title: String(a.exam_title || exam.title),
        student_name: String(a.student_name || ''),
        student_email: String(a.student_email || ''),
        status: (a.status as AttemptStatus) || 'submitted',
        results_published: exam.results_published,
        passing_percentage: exam.passing_percentage,
        score,
        total_marks: totalMarks,
        violation_count: Number(a.violation_count ?? 0),
        max_violations: exam.max_violations,
        review_decision: (a.review_decision as ReviewDecision) || 'pending',
        reviewer_note: String(a.reviewer_note || ''),
        start_time: String(a.start_time || ''),
        submit_time: a.submit_time ? String(a.submit_time) : null,
        retake_allowed: Boolean(a.retake_allowed),
        retake_count: Number(a.retake_count ?? 0),
      },
      review,
    };
  },

  getStudentHistory: async (): Promise<{history: StudentHistoryItem[]}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    const [{data: attRows, error: attErr}, {data: examRows, error: exErr}] = await Promise.all([
      sb.from('attempts').select('*').eq('user_id', currentUser.id),
      sb.from('exams').select('*'),
    ]);

    if (attErr) throwSupabaseError(attErr, 'Failed to load attempt history.', 500);
    if (exErr) throwSupabaseError(exErr, 'Failed to load exam metadata.', 500);

    const examMap = new Map(
      (examRows || []).map((e) => [String(e.id), mapExamDoc(e as Record<string, unknown>)]),
    );

    const history: StudentHistoryItem[] = await Promise.all(
      (attRows || [])
        .filter((a) => a.status !== 'in_progress')
        .map(async (a) => {
          const examId = String(a.exam_id || '');
          const exam = examMap.get(examId);
          const resultsPublished = Boolean(exam?.results_published);
          let score: number | null = null;
          let totalMarks = Number(a.total_marks ?? 0);
          let review: QuestionReviewItem[] = [];

          if (resultsPublished) {
            try {
              const res = await api.getAttemptResult(String(a.id));
              score = res.result.score;
              totalMarks = res.result.total_marks;
              review = res.review;
            } catch {
              score = Number(a.score ?? 0);
            }
          }

          return {
            id: String(a.id),
            exam_id: examId,
            exam_title: String(a.exam_title || exam?.title || 'Exam'),
            subject: exam?.subject || 'General',
            start_time: String(a.start_time || ''),
            submit_time: a.submit_time ? String(a.submit_time) : null,
            status: (a.status as AttemptStatus) || 'submitted',
            results_published: resultsPublished,
            passing_percentage: exam?.passing_percentage ?? 50,
            score,
            total_marks: totalMarks,
            violation_count: Number(a.violation_count ?? 0),
            risk_score: Number(a.risk_score ?? 0),
            risk_level: (a.risk_level as RiskLevel) || 'low',
            review_decision: (a.review_decision as ReviewDecision) || 'pending',
            review,
            retake_allowed: Boolean(a.retake_allowed),
            retake_count: Number(a.retake_count ?? 0),
          };
        }),
    );

    history.sort(
      (a, b) => Date.parse(b.submit_time || b.start_time) - Date.parse(a.submit_time || a.start_time),
    );
    return {history};
  },

  downloadStudentHistoryCsv: async (): Promise<Blob> => {
    const {history} = await api.getStudentHistory();
    const rows = [
      [
        'Exam',
        'Status',
        'Score',
        'Total Marks',
        'Violations',
        'Risk Level',
        'Review Decision',
        'Submitted',
      ],
      ...history.map((h) => [
        csvEscapeCell(h.exam_title),
        csvEscapeCell(h.status),
        csvEscapeCell(h.results_published && h.score !== null ? h.score : 'Pending'),
        csvEscapeCell(h.total_marks),
        csvEscapeCell(h.violation_count),
        csvEscapeCell(h.risk_level),
        csvEscapeCell(h.review_decision),
        csvEscapeCell(h.submit_time || h.start_time),
      ]),
    ];
    return new Blob([rows.map((r) => r.join(',')).join('\n')], {
      type: 'text/csv;charset=utf-8',
    });
  },

  // ---------------------------------------------------------------------------
  // Teacher Submissions, Grading, Cheat Reports & Analytics
  // ---------------------------------------------------------------------------
  listExamAttempts: async (
    examId: string,
  ): Promise<{exam: Exam; attempts: TeacherAttemptRow[]}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const [{data: examRow, error: exErr}, {data: attRows, error: attErr}, {data: qRows}, {data: kRows}] =
      await Promise.all([
        sb.from('exams').select('*').eq('id', examId).maybeSingle(),
        sb.from('attempts').select('*').eq('exam_id', examId),
        sb.from('exam_questions').select('*').eq('exam_id', examId),
        sb.from('exam_answer_keys').select('*').eq('exam_id', examId),
      ]);

    if (exErr) throwSupabaseError(exErr, 'Failed to load exam.', 500);
    if (attErr) throwSupabaseError(attErr, 'Failed to load exam attempts.', 500);
    if (!examRow) throw new ApiError(404, 'Exam not found.');
    if (currentUser.role === 'teacher' && String(examRow.created_by || '') !== currentUser.id) {
      throw new ApiError(403, 'Teachers may only inspect attempts for exams they created.');
    }

    const exam = mapExamDoc(examRow as Record<string, unknown>);
    const qMap = new Map(
      (qRows || []).map((q) => [String(q.id), q as Record<string, unknown>]),
    );
    const kMap = new Map(
      (kRows || []).map((k) => [String(k.question_id), k as Record<string, unknown>]),
    );

    const attempts: TeacherAttemptRow[] = (attRows || [])
      .map((a) => {
        const computed = computeGradedAttempt({
          questionIds: Array.isArray(a.question_ids) ? (a.question_ids as string[]) : [],
          questionsMap: qMap,
          keysMap: kMap,
          optionOrders: (a.option_orders as Record<string, number[]>) || {},
          answers: (a.answers as Record<string, number>) || {},
          textAnswers: (a.text_answers as Record<string, string>) || {},
          questionGrades: (a.question_grades as Record<string, number>) || {},
        });
        const finalScore =
          a.review_decision === 'confirmed_violation' && Number(a.score) === 0
            ? 0
            : a.status === 'in_progress'
              ? 0
              : computed.score;

        return {
          id: String(a.id),
          user_id: String(a.user_id || ''),
          student_name: String(a.student_name || ''),
          student_email: String(a.student_email || ''),
          exam_id: examId,
          start_time: String(a.start_time || ''),
          submit_time: a.submit_time ? String(a.submit_time) : null,
          status: (a.status as AttemptStatus) || 'submitted',
          score: finalScore,
          total_marks: computed.totalMarks || Number(a.total_marks ?? 0),
          violation_count: Number(a.violation_count ?? 0),
          risk_score: Number(a.risk_score ?? 0),
          risk_level: (a.risk_level as RiskLevel) || 'low',
          flagged_suspicious: Boolean(a.flagged_suspicious),
          review_decision: (a.review_decision as ReviewDecision) || 'pending',
          reviewer_note: String(a.reviewer_note || ''),
          retake_allowed: Boolean(a.retake_allowed),
          retake_count: Number(a.retake_count ?? 0),
          retake_granted_at: a.retake_granted_at ? String(a.retake_granted_at) : null,
        };
      })
      .sort(
        (a, b) =>
          Date.parse(b.submit_time || b.start_time) - Date.parse(a.submit_time || a.start_time),
      );

    return {exam, attempts};
  },

  getCheatReport: async (attemptId: string): Promise<CheatReport> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const {data: a, error: attErr} = await sb
      .from('attempts')
      .select('*')
      .eq('id', attemptId)
      .maybeSingle();
    if (attErr) throwSupabaseError(attErr, 'Failed to load cheat report.', 500);
    if (!a) throw new ApiError(404, 'Attempt not found.');

    const examId = String(a.exam_id || '');
    const [{data: examRow}, {data: qRows}, {data: kRows}, {data: vRows}, {data: sRows}] =
      await Promise.all([
        sb.from('exams').select('*').eq('id', examId).maybeSingle(),
        sb.from('exam_questions').select('*').eq('exam_id', examId),
        sb.from('exam_answer_keys').select('*').eq('exam_id', examId),
        sb
          .from('attempt_violations')
          .select('*')
          .eq('attempt_id', attemptId)
          .order('created_at', {ascending: true}),
        sb
          .from('attempt_snapshots')
          .select('*')
          .eq('attempt_id', attemptId)
          .order('created_at', {ascending: true}),
      ]);

    if (
      currentUser.role === 'teacher' &&
      (!examRow || String(examRow.created_by || '') !== currentUser.id)
    ) {
      throw new ApiError(403, 'Teachers may only inspect cheat reports for exams they created.');
    }

    const exam = mapExamDoc(
      ((examRow || {id: examId, title: a.exam_title}) as Record<string, unknown>),
    );
    const qMap = new Map(
      (qRows || []).map((q) => [String(q.id), q as Record<string, unknown>]),
    );
    const kMap = new Map(
      (kRows || []).map((k) => [String(k.question_id), k as Record<string, unknown>]),
    );

    const computed = computeGradedAttempt({
      questionIds: Array.isArray(a.question_ids) ? (a.question_ids as string[]) : [],
      questionsMap: qMap,
      keysMap: kMap,
      optionOrders: (a.option_orders as Record<string, number[]>) || {},
      answers: (a.answers as Record<string, number>) || {},
      textAnswers: (a.text_answers as Record<string, string>) || {},
      questionGrades: (a.question_grades as Record<string, number>) || {},
    });

    const finalScore =
      a.review_decision === 'confirmed_violation' && Number(a.score) === 0 ? 0 : computed.score;

    const violations: ViolationRecord[] = (vRows || []).map((v) => ({
      id: String(v.id),
      attempt_id: attemptId,
      type: (v.type as ViolationType) || 'tab_switch',
      detail: String(v.detail || ''),
      weight: Number(v.weight ?? 1),
      retention_expires_at: v.retention_expires_at ? String(v.retention_expires_at) : null,
      created_at: tsToIso(v.created_at),
    }));

    const snapshots: SnapshotRecord[] = (sRows || []).map((s) => ({
      id: String(s.id),
      image_url: String(s.image_data || ''),
      face_count: Number(s.face_count ?? 0),
      status: (s.status as SnapshotRecord['status']) || 'no_face',
      violation_type: s.violation_type ? String(s.violation_type) : undefined,
      retention_expires_at: s.retention_expires_at ? String(s.retention_expires_at) : undefined,
      created_at: tsToIso(s.created_at),
    }));

    const answers: CheatReportAnswerItem[] = computed.items;

    return {
      attempt: {
        id: attemptId,
        user_id: String(a.user_id || ''),
        student_name: String(a.student_name || ''),
        student_email: String(a.student_email || ''),
        student_face_registered: Boolean(a.student_face_registered),
        student_face_url: a.student_face_data ? String(a.student_face_data) : null,
        exam_id: examId,
        exam_title: exam.title,
        duration_minutes: exam.duration_minutes,
        max_violations: exam.max_violations,
        start_time: String(a.start_time || ''),
        submit_time: a.submit_time ? String(a.submit_time) : null,
        status: (a.status as AttemptStatus) || 'submitted',
        score: finalScore,
        total_marks: computed.totalMarks,
        violation_count: Number(a.violation_count ?? 0),
        risk_score: Number(a.risk_score ?? 0),
        risk_level: (a.risk_level as RiskLevel) || 'low',
        risk_thresholds: exam.risk_thresholds,
        flagged_suspicious: Boolean(a.flagged_suspicious),
        review_decision: (a.review_decision as ReviewDecision) || 'pending',
        reviewer_note: String(a.reviewer_note || ''),
        reviewed_at: a.reviewed_at ? String(a.reviewed_at) : null,
        retake_allowed: Boolean(a.retake_allowed),
        retake_count: Number(a.retake_count ?? 0),
        retake_granted_at: a.retake_granted_at ? String(a.retake_granted_at) : null,
      },
      violations,
      snapshots,
      answers,
      evidence_retention_days: EVIDENCE_RETENTION_DAYS,
    };
  },

  reviewAttempt: async (
    attemptId: string,
    payload: {
      review_decision: ReviewDecision;
      reviewer_note: string;
      question_grades?: Array<{question_id: string; awarded_marks: number}>;
      void_score?: boolean;
    },
  ): Promise<{
    ok: boolean;
    score: number;
    total_marks: number;
    review_decision: ReviewDecision;
    flagged_suspicious: boolean;
  }> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const {data: a, error: attErr} = await sb
      .from('attempts')
      .select('*')
      .eq('id', attemptId)
      .maybeSingle();
    if (attErr) throwSupabaseError(attErr, 'Failed to load attempt.', 500);
    if (!a) throw new ApiError(404, 'Attempt not found.');

    const examId = String(a.exam_id || '');
    await assertExamOwnershipIfTeacher(sb, examId, currentUser);
    const [{data: qRows}, {data: kRows}] = await Promise.all([
      sb.from('exam_questions').select('*').eq('exam_id', examId),
      sb.from('exam_answer_keys').select('*').eq('exam_id', examId),
    ]);

    const qMap = new Map(
      (qRows || []).map((q) => [String(q.id), q as Record<string, unknown>]),
    );
    const kMap = new Map(
      (kRows || []).map((k) => [String(k.question_id), k as Record<string, unknown>]),
    );

    const nextGrades: Record<string, number> = {
      ...((a.question_grades as Record<string, number>) || {}),
    };
    if (payload.void_score) {
      for (const qId of qMap.keys()) {
        nextGrades[qId] = 0;
      }
    } else if (payload.question_grades) {
      for (const g of payload.question_grades) {
        nextGrades[g.question_id] = Number(g.awarded_marks) || 0;
      }
    }

    const computed = computeGradedAttempt({
      questionIds: Array.isArray(a.question_ids) ? (a.question_ids as string[]) : [],
      questionsMap: qMap,
      keysMap: kMap,
      optionOrders: (a.option_orders as Record<string, number[]>) || {},
      answers: (a.answers as Record<string, number>) || {},
      textAnswers: (a.text_answers as Record<string, string>) || {},
      questionGrades: nextGrades,
    });

    const finalScore = payload.void_score ? 0 : computed.score;
    const flagged = payload.review_decision === 'confirmed_violation';
    const nowIso = new Date().toISOString();

    const {error: updErr} = await sb
      .from('attempts')
      .update({
        question_grades: nextGrades,
        score: finalScore,
        total_marks: computed.totalMarks,
        flagged_suspicious: flagged,
        review_decision: payload.review_decision,
        reviewer_note: payload.reviewer_note.slice(0, 1000),
        reviewed_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', attemptId);
    if (updErr) throwSupabaseError(updErr, 'Failed to save integrity review.', 500);

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'attempt_reviewed',
      targetType: 'attempt',
      targetId: attemptId,
      detail: `Marked attempt ${payload.review_decision} (${finalScore}/${computed.totalMarks})`,
    });

    const studentEmail = String(a.student_email || '');
    const studentUid = String(a.user_id || '');
    if (studentUid && isValidEmailAddress(studentEmail) && typeof window !== 'undefined') {
      const emailTargets = await filterEmailNotificationOptIns(sb, [
        {userId: studentUid, email: studentEmail},
      ]);
      if (emailTargets.length > 0) {
        const decisionText =
          payload.review_decision === 'cleared'
            ? 'Cleared'
            : payload.review_decision === 'confirmed_violation'
              ? 'Confirmed Violation'
              : 'Pending Review';
        const noteLine = payload.reviewer_note.trim()
          ? `\n\nReviewer note: ${payload.reviewer_note.trim()}`
          : '';
        await sendMailBestEffort(sb, {
          to: emailTargets,
          subject: `Integrity Review Updated (${decisionText})`,
          message: `Hello ${String(a.student_name || 'Student')},\n\nAn instructor updated your exam integrity review to "${decisionText}" with score ${finalScore}/${computed.totalMarks}.${noteLine}\n\nSign in to FairTest to view full details.`,
          category: 'integrity_notice',
          priority: payload.review_decision === 'confirmed_violation' ? 'high' : 'normal',
          deliveryMode: 'individual',
          actionLabel: 'Open Attempt Details',
          actionUrl: `${window.location.origin}/student/attempts/${attemptId}`,
        });
      }
    }

    return {
      ok: true,
      score: finalScore,
      total_marks: computed.totalMarks,
      review_decision: payload.review_decision,
      flagged_suspicious: flagged,
    };
  },

  setExamStudentRetake: async (
    examId: string,
    studentUserId: string,
    allowRetake: boolean,
  ): Promise<{
    ok: boolean;
    attempt_id: string;
    retake_allowed: boolean;
    retake_granted_at: string | null;
  }> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const [{data: examRow, error: exErr}, {data: a, error: attErr}] = await Promise.all([
      sb.from('exams').select('id, title, duration_minutes, created_by').eq('id', examId).maybeSingle(),
      sb
        .from('attempts')
        .select('id, user_id, student_name, student_email, status, start_time, retake_allowed, retake_count')
        .eq('exam_id', examId)
        .eq('user_id', studentUserId)
        .maybeSingle(),
    ]);

    if (exErr) throwSupabaseError(exErr, 'Failed to load exam.', 500);
    if (attErr) {
      if (attErr.code === '42703' || attErr.message?.includes('retake_allowed')) {
        throw new ApiError(
          400,
          'Run the updated supabase/schema.sql in your Supabase SQL Editor once to enable student exam retakes.',
        );
      }
      throwSupabaseError(attErr, 'Failed to check student attempt.', 500);
    }
    if (!examRow) throw new ApiError(404, 'Exam not found.');
    if (currentUser.role === 'teacher' && String(examRow.created_by || '') !== currentUser.id) {
      throw new ApiError(403, 'Teachers may only manage retakes for exams they created.');
    }
    if (!a) {
      throw new ApiError(
        404,
        'No completed attempt found for this student yet. Students who have not started can already take the exam once.',
      );
    }

    const attemptId = String(a.id);
    const examTitle = String(examRow.title || 'Exam');
    const nowIso = new Date().toISOString();
    let nextStatus = String(a.status || 'submitted');

    if (nextStatus === 'in_progress') {
      const remaining = computeRemainingSeconds(
        String(a.start_time || ''),
        Number(examRow.duration_minutes ?? 20),
      );
      if (remaining > 0) {
        throw new ApiError(
          409,
          'This student currently has an active exam session in progress.',
        );
      }
      nextStatus = 'time_expired';
    }

    const {error: updErr} = await sb
      .from('attempts')
      .update({
        status: nextStatus,
        submit_time: nextStatus === 'time_expired' && a.status === 'in_progress' ? nowIso : undefined,
        retake_allowed: allowRetake,
        retake_granted_by: allowRetake ? currentUser.id : null,
        retake_granted_at: allowRetake ? nowIso : null,
        updated_at: nowIso,
      })
      .eq('id', attemptId);

    if (updErr) {
      if (updErr.code === '42703' || updErr.message?.includes('retake_allowed')) {
        throw new ApiError(
          400,
          'Run the updated supabase/schema.sql in your Supabase SQL Editor once to enable student exam retakes.',
        );
      }
      throwSupabaseError(updErr, 'Failed to update exam retake permission.', 500);
    }

    if (allowRetake) {
      try {
        await sb.from('notifications').insert({
          id: makeDocId('ntf'),
          user_id: studentUserId,
          title: `Retake Enabled: ${examTitle}`.slice(0, 140),
          message: `${currentUser.name} (${currentUser.role}) enabled an exam retake for "${examTitle}".`,
          exam_id: examId,
          is_read: false,
          created_at: nowIso,
        });
      } catch {
        // Non-blocking notification insert
      }

      const studentEmail = String(a.student_email || '');
      if (isValidEmailAddress(studentEmail) && typeof window !== 'undefined') {
        const emailTargets = await filterEmailNotificationOptIns(sb, [
          {userId: studentUserId, email: studentEmail},
        ]);
        if (emailTargets.length > 0) {
          await sendMailBestEffort(sb, {
            to: emailTargets,
            subject: `Retake Enabled: ${examTitle}`.slice(0, 180),
            message: `Hello ${String(a.student_name || 'Student')},\n\n${currentUser.name} (${currentUser.role}) enabled an exam retake for "${examTitle}".\n\nSign in to FairTest to start your fresh monitored exam attempt.`,
            category: 'retake_granted',
            priority: 'high',
            deliveryMode: 'individual',
            actionLabel: 'Open Available Exams',
            actionUrl: `${window.location.origin}/student/exams`,
          });
        }
      }
    }

    await appendAuditLog(sb, {
      actor: currentUser,
      action: allowRetake ? 'attempt_retake_enabled' : 'attempt_retake_disabled',
      targetType: 'attempt',
      targetId: attemptId,
      detail: `${allowRetake ? 'Enabled' : 'Disabled'} retake for ${String(a.student_name || studentUserId)} on "${examTitle}"`,
    });

    return {
      ok: true,
      attempt_id: attemptId,
      retake_allowed: allowRetake,
      retake_granted_at: allowRetake ? nowIso : null,
    };
  },

  getExamAnalytics: async (examId: string): Promise<ExamAnalytics> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const [{data: examRow, error: exErr}, {data: attRows}, {data: qRows}, {data: kRows}] =
      await Promise.all([
        sb.from('exams').select('*').eq('id', examId).maybeSingle(),
        sb.from('attempts').select('*').eq('exam_id', examId),
        sb.from('exam_questions').select('*').eq('exam_id', examId),
        sb.from('exam_answer_keys').select('*').eq('exam_id', examId),
      ]);

    if (exErr) throwSupabaseError(exErr, 'Failed to load exam analytics.', 500);
    if (!examRow) throw new ApiError(404, 'Exam not found.');
    if (currentUser.role === 'teacher' && String(examRow.created_by || '') !== currentUser.id) {
      throw new ApiError(403, 'Teachers may only view analytics for exams they created.');
    }

    const exam = mapExamDoc(examRow as Record<string, unknown>);
    const qMap = new Map(
      (qRows || []).map((q) => [String(q.id), q as Record<string, unknown>]),
    );
    const kMap = new Map(
      (kRows || []).map((k) => [String(k.question_id), k as Record<string, unknown>]),
    );

    const allAttempts = attRows || [];
    const completedDocs = allAttempts.filter((a) => a.status !== 'in_progress');
    const pcts: number[] = [];
    let flaggedCount = 0;
    let totalDurationMs = 0;
    let durationCount = 0;

    const qStats = new Map<string, {responses: number; correct: number; unanswered: number}>();
    for (const qId of qMap.keys()) {
      qStats.set(qId, {responses: 0, correct: 0, unanswered: 0});
    }

    for (const a of completedDocs) {
      if (a.flagged_suspicious) flaggedCount += 1;
      const startMs = Date.parse(String(a.start_time || ''));
      const endMs = Date.parse(String(a.submit_time || ''));
      if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs) {
        totalDurationMs += endMs - startMs;
        durationCount += 1;
      }

      const computed = computeGradedAttempt({
        questionIds: Array.isArray(a.question_ids) ? (a.question_ids as string[]) : [],
        questionsMap: qMap,
        keysMap: kMap,
        optionOrders: (a.option_orders as Record<string, number[]>) || {},
        answers: (a.answers as Record<string, number>) || {},
        textAnswers: (a.text_answers as Record<string, string>) || {},
        questionGrades: (a.question_grades as Record<string, number>) || {},
      });

      const pct =
        computed.totalMarks > 0 ? Math.round((computed.score / computed.totalMarks) * 100) : 0;
      pcts.push(pct);

      for (const item of computed.items) {
        const s = qStats.get(item.question_id);
        if (!s) continue;
        const answered =
          item.question_type === 'short_answer'
            ? item.chosen_text.trim().length > 0
            : item.chosen_option !== null;
        if (answered) {
          s.responses += 1;
          if (item.is_correct) s.correct += 1;
        } else {
          s.unanswered += 1;
        }
      }
    }

    const avgPct = pcts.length > 0 ? Math.round(pcts.reduce((s, p) => s + p, 0) / pcts.length) : 0;
    const highPct = pcts.length > 0 ? Math.max(...pcts) : 0;
    const lowPct = pcts.length > 0 ? Math.min(...pcts) : 0;
    const passCount = pcts.filter((p) => p >= exam.passing_percentage).length;
    const passRatePct = pcts.length > 0 ? Math.round((passCount / pcts.length) * 100) : 0;
    const avgDurationMins =
      durationCount > 0 ? Math.round((totalDurationMs / durationCount / 60000) * 10) / 10 : 0;

    const questions: QuestionAnalyticsItem[] = sortAnalyticsQuestionsHardestFirst(
      (qRows || []).map((q) => {
        const qId = String(q.id);
        const s = qStats.get(qId) ?? {responses: 0, correct: 0, unanswered: 0};
        const totalSeen = s.responses + s.unanswered;
        return {
          question_id: qId,
          question_type: (q.question_type as QuestionType) || 'mcq',
          subject: String(q.subject || exam.subject || 'General'),
          topic: String(q.topic || ''),
          difficulty: (q.difficulty as DifficultyLevel) || 'medium',
          marks: Number(q.marks ?? 1),
          text: String(q.text || ''),
          responses: s.responses,
          correct_count: s.correct,
          unanswered_count: s.unanswered,
          accuracy_pct: totalSeen > 0 ? Math.round((s.correct / totalSeen) * 100) : 0,
        };
      }),
    );

    return {
      exam,
      summary: {
        total_attempts: allAttempts.length,
        completed_attempts: completedDocs.length,
        average_pct: avgPct,
        highest_pct: highPct,
        lowest_pct: lowPct,
        pass_rate_pct: passRatePct,
        flagged_count: flaggedCount,
        avg_duration_minutes: avgDurationMins,
      },
      score_buckets: buildScoreBuckets(pcts),
      questions,
    };
  },

  downloadExamCsv: async (examId: string): Promise<Blob> => {
    const {attempts} = await api.listExamAttempts(examId);
    const rows = [
      [
        'Student Name',
        'Student Email',
        'Status',
        'Score',
        'Total Marks',
        'Violations',
        'Risk Score',
        'Risk Level',
        'Review Decision',
        'Submitted',
      ],
      ...attempts.map((a) => [
        csvEscapeCell(a.student_name),
        csvEscapeCell(a.student_email),
        csvEscapeCell(a.status),
        csvEscapeCell(a.score),
        csvEscapeCell(a.total_marks),
        csvEscapeCell(a.violation_count),
        csvEscapeCell(a.risk_score),
        csvEscapeCell(a.risk_level),
        csvEscapeCell(a.review_decision),
        csvEscapeCell(a.submit_time || a.start_time),
      ]),
    ];
    return new Blob([rows.map((r) => r.join(',')).join('\n')], {
      type: 'text/csv;charset=utf-8',
    });
  },

  getMailStatus: async (): Promise<MailStatusResponse> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin' && currentUser.role !== 'teacher') {
      throw new ApiError(403, 'Instructor access required.');
    }
    const token = await resolveAccessTokenForApi(sb);
    if (!token) {
      throw new ApiError(401, 'Authentication token unavailable. Please sign in again.');
    }
    const res = await fetch('/api/mail/status', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    const data = (await res.json().catch(() => ({}))) as Partial<MailStatusResponse> & {
      error?: string;
    };
    if (!res.ok) {
      throw new ApiError(res.status, data.error || 'Failed to check mail server status.');
    }
    return {
      configured: Boolean(data.configured),
      provider: String(data.provider || 'smtp'),
      sender_masked: data.sender_masked ?? null,
      from_name: String(data.from_name || 'Dynamic by subject'),
    };
  },

  listAdminMailLogs: async (options?: {
    status?: 'all' | EmailDispatchStatus;
    search?: string;
    limit?: number;
  }): Promise<{
    logs: EmailDispatchRecord[];
    summary: EmailDispatchSummary;
    total: number;
  }> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }
    const token = await resolveAccessTokenForApi(sb);
    if (!token) {
      throw new ApiError(401, 'Authentication token unavailable. Please sign in again.');
    }
    const params = new URLSearchParams();
    if (options?.status && options.status !== 'all') {
      params.set('status', options.status);
    }
    if (options?.search?.trim()) {
      params.set('q', options.search.trim());
    }
    if (typeof options?.limit === 'number') {
      params.set('limit', String(options.limit));
    }
    const qs = params.toString();
    const res = await fetch(`/api/admin/mail/logs${qs ? `?${qs}` : ''}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      logs?: EmailDispatchRecord[];
      summary?: EmailDispatchSummary;
      total?: number;
    };
    if (!res.ok) {
      throw new ApiError(res.status, data.error || 'Failed to load email dispatch logs.');
    }
    return {
      logs: Array.isArray(data.logs) ? data.logs : [],
      summary: data.summary ?? {
        total_dispatches: 0,
        sent_dispatches: 0,
        partial_dispatches: 0,
        failed_dispatches: 0,
        blocked_dispatches: 0,
        total_recipients_sent: 0,
        total_recipients_failed: 0,
      },
      total: Number(data.total ?? 0),
    };
  },

  listMailDirectory: async (): Promise<{
    recipients: MailRecipientCandidate[];
    classes: ClassSummary[];
    exams: Exam[];
  }> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin' && currentUser.role !== 'teacher') {
      throw new ApiError(403, 'Instructor access required.');
    }

    const [{classes}, {exams}] = await Promise.all([api.listClasses(), api.listExams()]);
    const byKey = new Map<string, MailRecipientCandidate>();

    if (currentUser.role === 'admin') {
      const {users} = await api.listUsers();
      for (const u of users) {
        if (!isValidEmailAddress(u.email)) continue;
        byKey.set(u.id, {
          id: u.id,
          name: u.name,
          email: normalizeEmailAddress(u.email),
          role: u.role,
          department: u.department,
          email_notifications: u.preferences?.email_notifications !== false,
        });
      }
    } else {
      const [{data: profRows}, {data: attRows}, rpcRecRes] = await Promise.all([
        sb.from('profiles').select('id, name, role, department, preferences'),
        sb.from('attempts').select('user_id, student_name, student_email'),
        sb.rpc('list_owned_recipient_emails'),
      ]);

      const profMap = new Map<string, Record<string, unknown>>();
      for (const p of profRows || []) {
        profMap.set(String(p.id), p as Record<string, unknown>);
      }

      if (isValidEmailAddress(currentUser.email)) {
        byKey.set(currentUser.id, {
          id: currentUser.id,
          name: currentUser.name,
          email: normalizeEmailAddress(currentUser.email),
          role: currentUser.role,
          department: currentUser.department,
          email_notifications: currentUser.preferences?.email_notifications !== false,
        });
      }

      if (!rpcRecRes.error && Array.isArray(rpcRecRes.data)) {
        for (const r of rpcRecRes.data as Array<{email?: unknown; user_id?: unknown}>) {
          const email = normalizeEmailAddress(String(r.email || ''));
          if (!isValidEmailAddress(email)) continue;
          const uid = String(r.user_id || email);
          if (byKey.has(uid)) continue;
          const prof = profMap.get(uid);
          const prefs = (prof?.preferences as Partial<UserPreferences> | undefined) || undefined;
          byKey.set(uid, {
            id: uid,
            name: String(prof?.name || email),
            email,
            role: (prof?.role as UserRole) || 'student',
            department: String(prof?.department || ''),
            email_notifications: prefs?.email_notifications !== false,
          });
        }
      }

      for (const a of attRows || []) {
        const email = normalizeEmailAddress(String(a.student_email || ''));
        if (!isValidEmailAddress(email)) continue;
        const uid = String(a.user_id || email);
        if (byKey.has(uid)) continue;
        const prof = profMap.get(uid);
        const prefs = (prof?.preferences as Partial<UserPreferences> | undefined) || undefined;
        byKey.set(uid, {
          id: uid,
          name: String(prof?.name || a.student_name || email),
          email,
          role: (prof?.role as UserRole) || 'student',
          department: String(prof?.department || ''),
          email_notifications: prefs?.email_notifications !== false,
        });
      }
    }

    const recipients = Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name));
    return {recipients, classes, exams};
  },

  sendCustomMail: async (payload: SendCustomMailPayload): Promise<SendCustomMailResponse> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin' && currentUser.role !== 'teacher') {
      throw new ApiError(403, 'Instructor access required.');
    }
    const token = await resolveAccessTokenForApi(sb);
    if (!token) {
      throw new ApiError(401, 'Authentication token unavailable. Please sign in again.');
    }

    const res = await fetch('/api/mail/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });

    const data = (await res.json().catch(() => ({}))) as Partial<SendCustomMailResponse> & {
      error?: string;
      code?: string;
    };
    if (!res.ok) {
      throw new ApiError(
        res.status,
        data.error || 'Failed to send custom email.',
        data.code ? {code: data.code} : {},
      );
    }

    const sentCount = Number(data.sent_count ?? payload.to.length);
    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'custom_mail_sent',
      targetType: 'mail',
      targetId: payload.category,
      detail: `Sent "${payload.subject.slice(0, 80)}" (${payload.category}) to ${sentCount} recipient(s)`,
    });

    return {
      ok: true,
      sent_count: sentCount,
      failed_count: Number(data.failed_count ?? 0),
      recipients_count: Number(data.recipients_count ?? payload.to.length),
      sender_name: typeof data.sender_name === 'string' ? data.sender_name : undefined,
      failures: data.failures,
      message_id: data.message_id,
    };
  },

  // ---------------------------------------------------------------------------
  // Server Management & Governance Controls (Admin Only + Public Status)
  // ---------------------------------------------------------------------------
  getPublicServerPolicy: async (): Promise<PublicServerPolicy> => {
    if (typeof window !== 'undefined') {
      try {
        const res = await fetch('/api/server/public-status', {
          method: 'GET',
          headers: {Accept: 'application/json'},
        });
        if (res.ok) {
          const data = (await res.json()) as Record<string, unknown>;
          const merged = clampServerSettingsPatch(data, DEFAULT_SERVER_SETTINGS);
          if (merged.ok) {
            return toPublicServerPolicy(merged.next);
          }
        }
      } catch {
        // Fall through to Supabase RPC fallback
      }
    }

    const sb = getSupabaseClient();
    if (sb && isSupabaseConfigured) {
      try {
        const {data, error} = await sb.rpc('get_public_server_policy');
        if (!error && data && typeof data === 'object') {
          const row = data as Record<string, unknown>;
          const merged = clampServerSettingsPatch(row, DEFAULT_SERVER_SETTINGS);
          if (merged.ok) {
            return toPublicServerPolicy(merged.next);
          }
        }
      } catch {
        // Fall back to safe defaults
      }
    }

    return toPublicServerPolicy(DEFAULT_SERVER_SETTINGS);
  },

  getAdminServerOverview: async (): Promise<{
    overview: AdminServerOverview;
    dbStats: AdminServerDbStats | null;
  }> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }
    const token = await resolveAccessTokenForApi(sb);
    if (!token) {
      throw new ApiError(401, 'Authentication token unavailable. Please sign in again.');
    }

    const [overviewRes, dbStatsRes] = await Promise.all([
      fetch('/api/admin/server/overview', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      }),
      sb.rpc('admin_get_server_db_stats'),
    ]);

    const overviewJson = (await overviewRes.json().catch(() => ({}))) as {
      overview?: AdminServerOverview;
      error?: string;
    };
    if (!overviewRes.ok || !overviewJson.overview) {
      throw new ApiError(
        overviewRes.status,
        overviewJson.error || 'Failed to load server management overview.',
      );
    }

    let dbStats: AdminServerDbStats | null = null;
    if (!dbStatsRes.error && dbStatsRes.data && typeof dbStatsRes.data === 'object') {
      const d = dbStatsRes.data as Record<string, unknown>;
      dbStats = {
        total_users: Number(d.total_users ?? 0),
        admin_count: Number(d.admin_count ?? 0),
        teacher_count: Number(d.teacher_count ?? 0),
        student_count: Number(d.student_count ?? 0),
        pending_teacher_requests: Number(d.pending_teacher_requests ?? 0),
        active_student_sessions: Number(d.active_student_sessions ?? 0),
        total_classes: Number(d.total_classes ?? 0),
        total_exams: Number(d.total_exams ?? 0),
        total_attempts: Number(d.total_attempts ?? 0),
        in_progress_attempts: Number(d.in_progress_attempts ?? 0),
        total_violations: Number(d.total_violations ?? 0),
        total_snapshots: Number(d.total_snapshots ?? 0),
        expired_evidence_count: Number(d.expired_evidence_count ?? 0),
      };
    } else {
      try {
        const nowIso = new Date().toISOString();
        const [
          profilesRes,
          classesRes,
          examsRes,
          attemptsRes,
          inProgressRes,
          violationsRes,
          snapshotsRes,
          expiredViolRes,
          expiredSnapRes,
        ] = await Promise.all([
          sb.from('profiles').select('role, teacher_approval_status, active_session_id'),
          sb.from('classes').select('id', {count: 'exact', head: true}),
          sb.from('exams').select('id', {count: 'exact', head: true}),
          sb.from('attempts').select('id', {count: 'exact', head: true}),
          sb
            .from('attempts')
            .select('id', {count: 'exact', head: true})
            .eq('status', 'in_progress'),
          sb.from('attempt_violations').select('id', {count: 'exact', head: true}),
          sb.from('attempt_snapshots').select('id', {count: 'exact', head: true}),
          sb
            .from('attempt_violations')
            .select('id', {count: 'exact', head: true})
            .not('retention_expires_at', 'is', null)
            .lte('retention_expires_at', nowIso),
          sb
            .from('attempt_snapshots')
            .select('id', {count: 'exact', head: true})
            .not('retention_expires_at', 'is', null)
            .lte('retention_expires_at', nowIso),
        ]);

        let profileRows: Array<{
          role?: string;
          teacher_approval_status?: string;
          active_session_id?: string;
        }> | null = null;
        if (!profilesRes.error && Array.isArray(profilesRes.data)) {
          profileRows = profilesRes.data as Array<{
            role?: string;
            teacher_approval_status?: string;
            active_session_id?: string;
          }>;
        } else {
          const legacyProfilesRes = await sb
            .from('profiles')
            .select('role, active_session_id');
          if (!legacyProfilesRes.error && Array.isArray(legacyProfilesRes.data)) {
            profileRows = legacyProfilesRes.data as Array<{
              role?: string;
              active_session_id?: string;
            }>;
          }
        }

        if (profileRows) {
          const rows = profileRows;
          let adminCount = 0;
          let teacherCount = 0;
          let studentCount = 0;
          let pendingTeacherCount = 0;
          let activeStudentSessions = 0;

          for (const row of rows) {
            if (row.role === 'admin') adminCount += 1;
            else if (row.role === 'teacher') teacherCount += 1;
            else studentCount += 1;
            if (row.teacher_approval_status === 'pending') pendingTeacherCount += 1;
            if (row.role === 'student' && String(row.active_session_id || '').trim() !== '') {
              activeStudentSessions += 1;
            }
          }

          dbStats = {
            total_users: rows.length,
            admin_count: adminCount,
            teacher_count: teacherCount,
            student_count: studentCount,
            pending_teacher_requests: pendingTeacherCount,
            active_student_sessions: activeStudentSessions,
            total_classes: classesRes.count ?? 0,
            total_exams: examsRes.count ?? 0,
            total_attempts: attemptsRes.count ?? 0,
            in_progress_attempts: inProgressRes.count ?? 0,
            total_violations: violationsRes.count ?? 0,
            total_snapshots: snapshotsRes.count ?? 0,
            expired_evidence_count: (expiredViolRes.count ?? 0) + (expiredSnapRes.count ?? 0),
          };
        }
      } catch {
        // Keep null if direct admin telemetry query fails
      }
    }

    return {
      overview: overviewJson.overview,
      dbStats,
    };
  },

  getAdminServerMigrationSql: async (): Promise<{sql: string; files: string[]}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }
    const token = await resolveAccessTokenForApi(sb);
    if (!token) {
      throw new ApiError(401, 'Authentication token unavailable. Please sign in again.');
    }
    const res = await fetch('/api/admin/server/migration-sql', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    const data = (await res.json().catch(() => ({}))) as {
      sql?: string;
      files?: string[];
      error?: string;
    };
    if (!res.ok || !data.sql) {
      throw new ApiError(res.status, data.error || 'Failed to load migration SQL.');
    }
    return {
      sql: data.sql,
      files: Array.isArray(data.files) ? data.files : [],
    };
  },

  updateAdminServerSettings: async (
    patch: Partial<ServerSettings>,
  ): Promise<{settings: ServerSettings; persisted_to_db: boolean; persisted_to_file?: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }
    const token = await resolveAccessTokenForApi(sb);
    if (!token) {
      throw new ApiError(401, 'Authentication token unavailable. Please sign in again.');
    }

    const res = await fetch('/api/admin/server/settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(patch),
    });

    const data = (await res.json().catch(() => ({}))) as {
      settings?: ServerSettings;
      persisted_to_db?: boolean;
      persisted_to_file?: boolean;
      error?: string;
    };
    if (!res.ok || !data.settings) {
      throw new ApiError(res.status, data.error || 'Failed to update server settings.');
    }

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'server_settings_updated',
      targetType: 'server',
      targetId: 'global',
      detail: `Updated server policy (maintenance=${String(data.settings.maintenance_mode)}, public_reg=${String(data.settings.allow_public_registration)}, retention=${data.settings.evidence_retention_days}d)`,
    });

    return {
      settings: data.settings,
      persisted_to_db: Boolean(data.persisted_to_db),
      persisted_to_file: Boolean(data.persisted_to_file),
    };
  },

  verifyServerSmtp: async (): Promise<{
    verified: boolean;
    sender_masked: string | null;
    latency_ms: number;
  }> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }
    const token = await resolveAccessTokenForApi(sb);
    if (!token) {
      throw new ApiError(401, 'Authentication token unavailable. Please sign in again.');
    }

    const res = await fetch('/api/admin/server/mail/verify', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    const data = (await res.json().catch(() => ({}))) as {
      verified?: boolean;
      sender_masked?: string | null;
      latency_ms?: number;
      error?: string;
    };
    if (!res.ok) {
      throw new ApiError(res.status, data.error || 'SMTP connection verification failed.');
    }

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'server_smtp_verified',
      targetType: 'server',
      targetId: 'mail',
      detail: `Verified SMTP transport in ${Number(data.latency_ms ?? 0)}ms`,
    });

    return {
      verified: Boolean(data.verified),
      sender_masked: data.sender_masked ?? null,
      latency_ms: Number(data.latency_ms ?? 0),
    };
  },

  resetServerMailLimits: async (): Promise<{ok: boolean}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }
    const token = await resolveAccessTokenForApi(sb);
    if (!token) {
      throw new ApiError(401, 'Authentication token unavailable. Please sign in again.');
    }

    const res = await fetch('/api/admin/server/mail/reset-limits', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    const data = (await res.json().catch(() => ({}))) as {ok?: boolean; error?: string};
    if (!res.ok) {
      throw new ApiError(res.status, data.error || 'Failed to reset mail rate limiters.');
    }

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'server_mail_limits_reset',
      targetType: 'server',
      targetId: 'mail',
      detail: 'Administrator cleared runtime mail rate-limit and 24h quota counters',
    });

    return {ok: true};
  },

  revokeAllStudentSessions: async (): Promise<{revoked_count: number}> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }

    const {data, error} = await sb.rpc('admin_revoke_all_student_sessions');
    if (error) {
      if (isSupabaseSchemaMissingError(error.code, error.message)) {
        throw new ApiError(
          400,
          'Run supabase/migrations/0004_rbac_and_server_controls.sql (or updated supabase/schema.sql) in your Supabase SQL Editor to release all student sessions via RPC.',
        );
      }
      throwSupabaseError(error, 'Failed to release active student sessions.', 500);
    }

    const payload = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const revokedCount = Number(payload.revoked_count ?? 0);

    await appendAuditLog(sb, {
      actor: currentUser,
      action: 'all_student_sessions_revoked',
      targetType: 'server',
      targetId: 'sessions',
      detail: `Released active session locks for ${revokedCount} student account(s)`,
    });

    return {revoked_count: revokedCount};
  },

  downloadAuditLogCsv: async (): Promise<Blob> => {
    const {sb, user: currentUser} = await requireSignedInUser();
    if (currentUser.role !== 'admin') {
      throw new ApiError(403, 'Administrator access required.');
    }

    const {data, error} = await sb
      .from('audit_logs')
      .select('created_at, actor_name, actor_role, action, target_type, target_id, detail')
      .order('created_at', {ascending: false})
      .limit(1000);
    if (error) throwSupabaseError(error, 'Failed to export audit logs.', 500);

    const rows = [
      ['Timestamp', 'Actor Name', 'Actor Role', 'Action', 'Target Type', 'Target ID', 'Detail'],
      ...(data || []).map((row) => [
        csvEscapeCell(tsToIso(row.created_at)),
        csvEscapeCell(String(row.actor_name || '')),
        csvEscapeCell(String(row.actor_role || '')),
        csvEscapeCell(String(row.action || '')),
        csvEscapeCell(String(row.target_type || '')),
        csvEscapeCell(String(row.target_id || '')),
        csvEscapeCell(String(row.detail || '')),
      ]),
    ];

    return new Blob([rows.map((r) => r.join(',')).join('\n')], {
      type: 'text/csv;charset=utf-8',
    });
  },
};
