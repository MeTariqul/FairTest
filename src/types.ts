export type UserRole = 'admin' | 'teacher' | 'student';

export type RiskLevel = 'low' | 'medium' | 'high';

export type AttemptStatus = 'in_progress' | 'submitted' | 'auto_submitted' | 'time_expired';

export type QuestionType = 'mcq' | 'true_false' | 'short_answer';

export type DifficultyLevel = 'easy' | 'medium' | 'hard';

export type ReviewDecision = 'pending' | 'cleared' | 'confirmed_violation';

export type ViolationType =
  | 'tab_switch'
  | 'window_blur'
  | 'exit_fullscreen'
  | 'copy_paste'
  | 'no_face'
  | 'multiple_faces'
  | 'face_mismatch';

export interface ProctoringConfig {
  detect_tab_switch: boolean;
  detect_fullscreen_exit: boolean;
  detect_copy_paste: boolean;
  detect_no_face: boolean;
  detect_multiple_faces: boolean;
  detect_face_match: boolean;
}

export interface UserPreferences {
  email_notifications: boolean;
  compact_tables: boolean;
  high_contrast_timer: boolean;
  timezone: string;
  default_exam_duration: number;
  default_max_violations: number;
}

export interface BiometricProfile {
  version: 3;
  anchors: number[][];
  adapted: number[][];
  centroid: number[] | null;
  learned_count: number;
  last_learned_at: string | null;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  department?: string;
  student_id?: string;
  bio?: string;
  preferences?: UserPreferences;
  face_registered?: boolean;
  face_descriptor_ready?: boolean;
  face_descriptor?: number[] | null;
  face_descriptors?: number[][] | null;
  face_biometric_profile?: BiometricProfile | null;
  face_angle_count?: number;
  face_registered_at?: string | null;
  face_image_url?: string | null;
  created_at: string;
  active_sessions?: number;
}

export interface ViolationWeights {
  tab_switch: number;
  exit_fullscreen: number;
  no_face: number;
  multiple_faces: number;
  copy_paste: number;
  face_mismatch: number;
}

export interface RiskThresholds {
  low_max: number;
  medium_max: number;
}

export interface StudentAttemptSummary {
  id: string;
  status: AttemptStatus;
  score: number | null;
  total_marks: number;
  violation_count: number;
  risk_score: number;
  risk_level: RiskLevel;
  results_published: boolean;
  review_decision?: ReviewDecision;
  retake_allowed?: boolean;
  retake_count?: number;
  retake_granted_at?: string | null;
}

export type ExamVisibilityMode = 'classes' | 'class_code';

export interface ExamClassRef {
  id: string;
  name: string;
  subject: string;
  section: string;
  join_code?: string;
}

export interface ClassStudentMember {
  id: string;
  name: string;
  email: string;
  student_id: string;
  department: string;
  enrolled_at?: string;
}

export interface ClassSummary {
  id: string;
  name: string;
  subject: string;
  section: string;
  description: string;
  join_code: string;
  teacher_id: string | null;
  teacher_name: string;
  student_count: number;
  exam_count: number;
  created_at: string;
  enrolled_at?: string;
  students?: ClassStudentMember[];
}

export interface Exam {
  id: string;
  title: string;
  subject: string;
  description: string;
  duration_minutes: number;
  start_time: string;
  end_time: string;
  schedule_state: 'upcoming' | 'open' | 'closed';
  max_violations: number;
  require_webcam: boolean;
  proctoring_config?: ProctoringConfig;
  visibility_mode?: ExamVisibilityMode;
  assigned_class_ids?: string[];
  assigned_classes?: ExamClassRef[];
  results_published: boolean;
  passing_percentage: number;
  weights: ViolationWeights;
  risk_thresholds: RiskThresholds;
  question_count: number;
  pool_count?: number;
  effective_question_count?: number;
  has_access_code?: boolean;
  access_code?: string;
  total_marks?: number;
  created_by: string | null;
  creator_name: string;
  created_at: string;
  my_attempt?: StudentAttemptSummary | null;
  attempt_count?: number;
  flagged_count?: number;
}

export interface TeacherQuestion {
  id: string;
  exam_id: string;
  question_type: QuestionType;
  text: string;
  options: string[];
  correct_option: number;
  accepted_answers: string[];
  marks: number;
  subject: string;
  topic: string;
  difficulty: DifficultyLevel;
}

export interface QuestionBankItem {
  id: string;
  question_type: QuestionType;
  text: string;
  options: string[];
  correct_option: number;
  accepted_answers: string[];
  marks: number;
  subject: string;
  topic: string;
  difficulty: DifficultyLevel;
  created_by: string | null;
  creator_name: string;
  created_at: string;
}

export interface SubjectSummary {
  subject: string;
  count: number;
}

export interface StudentQuestion {
  id: string;
  question_type: QuestionType;
  text: string;
  options: string[];
  marks: number;
}

export interface ActiveAttemptSession {
  id: string;
  exam_id: string;
  exam_title: string;
  duration_minutes: number;
  remaining_seconds: number;
  max_violations: number;
  violation_count: number;
  require_webcam: boolean;
  proctoring_config?: ProctoringConfig;
  registered_face_descriptor?: number[] | null;
  registered_face_descriptors?: number[][] | null;
  registered_biometric_profile?: BiometricProfile | null;
  telemetry_key: string;
  next_event_seq: number;
}

export interface AttemptResult {
  id: string;
  exam_id: string;
  exam_title: string;
  student_name?: string;
  student_email?: string;
  status: AttemptStatus;
  results_published: boolean;
  passing_percentage: number;
  score: number | null;
  total_marks: number;
  violation_count: number;
  max_violations: number;
  review_decision: ReviewDecision;
  reviewer_note: string;
  start_time: string;
  submit_time: string | null;
  retake_allowed?: boolean;
  retake_count?: number;
}

export interface QuestionReviewItem {
  question_id: string;
  question_type: QuestionType;
  subject?: string;
  topic?: string;
  difficulty?: DifficultyLevel;
  text: string;
  options: string[];
  chosen_option: number | null;
  chosen_text: string;
  correct_option: number;
  accepted_answers: string[];
  marks: number;
  awarded_marks: number;
  is_correct: boolean;
  manually_graded: boolean;
}

export interface StudentHistoryItem {
  id: string;
  exam_id: string;
  exam_title: string;
  subject?: string;
  start_time: string;
  submit_time: string | null;
  status: AttemptStatus;
  results_published: boolean;
  passing_percentage: number;
  score: number | null;
  total_marks: number;
  violation_count: number;
  risk_score: number;
  risk_level: RiskLevel;
  review_decision: ReviewDecision;
  review?: QuestionReviewItem[];
  retake_allowed?: boolean;
  retake_count?: number;
}

export interface TeacherAttemptRow {
  id: string;
  user_id: string;
  student_name: string;
  student_email: string;
  exam_id: string;
  start_time: string;
  submit_time: string | null;
  status: AttemptStatus;
  score: number;
  total_marks: number;
  violation_count: number;
  risk_score: number;
  risk_level: RiskLevel;
  flagged_suspicious: boolean;
  review_decision: ReviewDecision;
  reviewer_note: string;
  retake_allowed?: boolean;
  retake_count?: number;
  retake_granted_at?: string | null;
}

export interface ViolationRecord {
  id: string;
  attempt_id: string;
  type: ViolationType;
  detail: string;
  weight: number;
  retention_expires_at?: string | null;
  created_at: string;
}

export interface SnapshotRecord {
  id: string;
  image_url: string;
  face_count: number;
  status: 'ok' | ViolationType;
  violation_type?: string;
  retention_expires_at?: string;
  created_at: string;
}

export interface CheatReportAnswerItem {
  question_id: string;
  question_type: QuestionType;
  text: string;
  options: string[];
  chosen_option: number | null;
  chosen_text: string;
  correct_option: number;
  accepted_answers: string[];
  marks: number;
  awarded_marks: number;
  is_correct: boolean;
  manually_graded: boolean;
}

export interface CheatReport {
  attempt: {
    id: string;
    user_id?: string;
    student_name: string;
    student_email: string;
    student_face_registered?: boolean;
    student_face_url?: string | null;
    exam_id: string;
    exam_title: string;
    duration_minutes: number;
    max_violations: number;
    start_time: string;
    submit_time: string | null;
    status: AttemptStatus;
    score: number;
    total_marks: number;
    violation_count: number;
    risk_score: number;
    risk_level: RiskLevel;
    risk_thresholds?: RiskThresholds;
    flagged_suspicious: boolean;
    review_decision: ReviewDecision;
    reviewer_note: string;
    reviewed_at: string | null;
    retake_allowed?: boolean;
    retake_count?: number;
    retake_granted_at?: string | null;
  };
  violations: ViolationRecord[];
  snapshots: SnapshotRecord[];
  answers: CheatReportAnswerItem[];
  evidence_retention_days?: number;
}

export interface QuestionAnalyticsItem {
  question_id: string;
  question_type: QuestionType;
  subject: string;
  topic: string;
  difficulty: DifficultyLevel;
  marks: number;
  text: string;
  responses: number;
  correct_count: number;
  unanswered_count: number;
  accuracy_pct: number;
}

export interface ExamAnalytics {
  exam: Exam;
  summary: {
    total_attempts: number;
    completed_attempts: number;
    average_pct: number;
    highest_pct: number;
    lowest_pct: number;
    pass_rate_pct: number;
    flagged_count: number;
    avg_duration_minutes: number;
  };
  score_buckets: Array<{label: string; count: number}>;
  questions: QuestionAnalyticsItem[];
}

export interface AppNotification {
  id: string;
  title: string;
  message: string;
  exam_id: string | null;
  is_read: boolean;
  created_at: string;
}

export interface AuditLogEntry {
  id: string;
  actor_id: string | null;
  actor_name: string;
  actor_role: string;
  action: string;
  target_type: string;
  target_id: string | null;
  detail: string;
  prev_hash?: string;
  entry_hash?: string;
  created_at: string;
}
