import type {
  AccentTheme,
  ExamFontSize,
  ExamVisibilityMode,
  FontScale,
  ProctoringConfig,
  PublicServerPolicy,
  RiskThresholds,
  TeacherResultsFilterPreference,
  TimeFormatPreference,
  UserAccentPreference,
  UserPreferences,
  UserRole,
  ViolationWeights,
} from '../types/index.ts';
import {
  DEFAULT_PROCTORING_CONFIG,
  DEFAULT_THRESHOLDS,
  DEFAULT_WEIGHTS,
  normalizeProctoringConfig,
} from './examLogic.ts';

export const TIMEZONE_OPTIONS = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Dhaka',
  'Asia/Kolkata',
  'Asia/Singapore',
] as const;

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  email_notifications: true,
  compact_tables: false,
  high_contrast_timer: false,
  timezone: 'UTC',
  time_format: '12h',
  accent_color: 'default',
  font_scale: 'standard',
  reduced_motion: false,
  default_landing_section: 'auto',
  exam_font_size: 'standard',
  confirm_before_submit: true,
  show_question_palette: true,
  study_goal_percentage: 75,
  default_exam_duration: 30,
  default_max_violations: 3,
  default_passing_percentage: 50,
  default_require_webcam: true,
  default_results_published: true,
  default_visibility_mode: 'classes',
  default_proctoring_config: {...DEFAULT_PROCTORING_CONFIG},
  default_weights: {...DEFAULT_WEIGHTS},
  default_risk_thresholds: {...DEFAULT_THRESHOLDS},
  default_results_filter: 'all',
};

const VALID_ACCENT_PREFS = new Set<UserAccentPreference>([
  'default',
  'blue',
  'indigo',
  'emerald',
  'slate',
]);
const VALID_FONT_SCALES = new Set<FontScale>(['standard', 'comfortable', 'large']);
const VALID_EXAM_FONT_SIZES = new Set<ExamFontSize>(['standard', 'large', 'xlarge']);
const VALID_TIME_FORMATS = new Set<TimeFormatPreference>(['12h', '24h']);
const VALID_VISIBILITY_MODES = new Set<ExamVisibilityMode>(['classes', 'class_code']);
const VALID_RESULTS_FILTERS = new Set<TeacherResultsFilterPreference>([
  'all',
  'low',
  'medium',
  'high',
  'flagged',
  'retake_on',
]);

export interface LandingSectionOption {
  value: string;
  label: string;
  path: string;
}

export function getLandingSectionOptionsForRole(role: UserRole): LandingSectionOption[] {
  if (role === 'admin') {
    return [
      {value: 'auto', label: 'Default (Users & Roles)', path: '/admin/users'},
      {value: '/admin/server', label: 'Server & Policy Management', path: '/admin/server'},
      {value: '/admin/exams', label: 'All Exams', path: '/admin/exams'},
      {value: '/admin/results', label: 'Results & Analytics', path: '/admin/results'},
      {value: '/admin/audit', label: 'Audit Log', path: '/admin/audit'},
    ];
  }
  if (role === 'teacher') {
    return [
      {value: 'auto', label: 'Default (Exams & Questions)', path: '/teacher/exams'},
      {value: '/teacher/classes', label: 'Classes & Cohorts', path: '/teacher/classes'},
      {value: '/teacher/bank', label: 'Question Bank', path: '/teacher/bank'},
      {value: '/teacher/results', label: 'Results & Analytics', path: '/teacher/results'},
    ];
  }
  return [
    {value: 'auto', label: 'Default (Available Exams)', path: '/student/exams'},
    {value: '/student/classes', label: 'My Classes', path: '/student/classes'},
    {value: '/student/history', label: 'History & Study Guide', path: '/student/history'},
  ];
}

export function resolvePreferredLandingPath(
  role: UserRole,
  preferences?: Partial<UserPreferences> | null,
): string {
  const options = getLandingSectionOptionsForRole(role);
  const requested = String(preferences?.default_landing_section ?? 'auto').trim();
  const matched = options.find((opt) => opt.value === requested);
  return matched ? matched.path : options[0].path;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeWeights(raw?: Partial<ViolationWeights> | null): ViolationWeights {
  return {
    tab_switch: clampInt(raw?.tab_switch, DEFAULT_WEIGHTS.tab_switch, 0, 20),
    exit_fullscreen: clampInt(raw?.exit_fullscreen, DEFAULT_WEIGHTS.exit_fullscreen, 0, 20),
    no_face: clampInt(raw?.no_face, DEFAULT_WEIGHTS.no_face, 0, 20),
    multiple_faces: clampInt(raw?.multiple_faces, DEFAULT_WEIGHTS.multiple_faces, 0, 20),
    copy_paste: clampInt(raw?.copy_paste, DEFAULT_WEIGHTS.copy_paste, 0, 20),
    face_mismatch: clampInt(raw?.face_mismatch, DEFAULT_WEIGHTS.face_mismatch, 0, 20),
    mouse_anomaly: clampInt(raw?.mouse_anomaly, DEFAULT_WEIGHTS.mouse_anomaly, 0, 20),
    network_io: clampInt(raw?.network_io, DEFAULT_WEIGHTS.network_io ?? 3, 0, 20),
  };
}

function normalizeThresholds(raw?: Partial<RiskThresholds> | null): RiskThresholds {
  const lowMax = clampInt(raw?.low_max, DEFAULT_THRESHOLDS.low_max, 0, 100);
  const medMaxRaw = clampInt(raw?.medium_max, DEFAULT_THRESHOLDS.medium_max, 1, 200);
  return {
    low_max: lowMax,
    medium_max: Math.max(lowMax + 1, medMaxRaw),
  };
}

export function normalizeUserPreferences(
  raw?: Partial<UserPreferences> | null,
  policy?: Partial<PublicServerPolicy> | null,
): UserPreferences {
  const maxDurationCap = clampInt(policy?.max_exam_duration_minutes, 360, 30, 360);
  const defaultPassFallback = clampInt(policy?.default_passing_percentage, 50, 0, 100);

  const tz = typeof raw?.timezone === 'string' && raw.timezone.trim() ? raw.timezone.trim() : 'UTC';
  const timeFmt: TimeFormatPreference =
    raw?.time_format && VALID_TIME_FORMATS.has(raw.time_format) ? raw.time_format : '12h';
  const accent: UserAccentPreference =
    raw?.accent_color && VALID_ACCENT_PREFS.has(raw.accent_color) ? raw.accent_color : 'default';
  const fontScale: FontScale =
    raw?.font_scale && VALID_FONT_SCALES.has(raw.font_scale) ? raw.font_scale : 'standard';
  const examFontSize: ExamFontSize =
    raw?.exam_font_size && VALID_EXAM_FONT_SIZES.has(raw.exam_font_size)
      ? raw.exam_font_size
      : 'standard';
  const visibilityMode: ExamVisibilityMode =
    raw?.default_visibility_mode && VALID_VISIBILITY_MODES.has(raw.default_visibility_mode)
      ? raw.default_visibility_mode
      : 'classes';
  const resultsFilter: TeacherResultsFilterPreference =
    raw?.default_results_filter && VALID_RESULTS_FILTERS.has(raw.default_results_filter)
      ? raw.default_results_filter
      : 'all';

  return {
    email_notifications: raw?.email_notifications ?? DEFAULT_USER_PREFERENCES.email_notifications,
    compact_tables: raw?.compact_tables ?? DEFAULT_USER_PREFERENCES.compact_tables,
    high_contrast_timer: raw?.high_contrast_timer ?? DEFAULT_USER_PREFERENCES.high_contrast_timer,
    timezone: tz,
    time_format: timeFmt,
    accent_color: accent,
    font_scale: fontScale,
    reduced_motion: Boolean(raw?.reduced_motion ?? DEFAULT_USER_PREFERENCES.reduced_motion),
    default_landing_section:
      typeof raw?.default_landing_section === 'string' && raw.default_landing_section.trim()
        ? raw.default_landing_section.trim()
        : 'auto',
    exam_font_size: examFontSize,
    confirm_before_submit: raw?.confirm_before_submit ?? true,
    show_question_palette: raw?.show_question_palette ?? true,
    study_goal_percentage: clampInt(raw?.study_goal_percentage, 75, 40, 100),
    default_exam_duration: clampInt(
      raw?.default_exam_duration,
      Math.min(DEFAULT_USER_PREFERENCES.default_exam_duration, maxDurationCap),
      5,
      maxDurationCap,
    ),
    default_max_violations: clampInt(
      raw?.default_max_violations,
      DEFAULT_USER_PREFERENCES.default_max_violations,
      1,
      20,
    ),
    default_passing_percentage: clampInt(
      raw?.default_passing_percentage,
      defaultPassFallback,
      0,
      100,
    ),
    default_require_webcam: raw?.default_require_webcam ?? true,
    default_results_published: raw?.default_results_published ?? true,
    default_visibility_mode: visibilityMode,
    default_proctoring_config: normalizeProctoringConfig(raw?.default_proctoring_config),
    default_weights: normalizeWeights(raw?.default_weights),
    default_risk_thresholds: normalizeThresholds(raw?.default_risk_thresholds),
    default_results_filter: resultsFilter,
  };
}

export function resolveAccentTheme(
  preferences?: Partial<UserPreferences> | null,
  policy?: Partial<PublicServerPolicy> | null,
): AccentTheme {
  const userAccent = preferences?.accent_color;
  if (userAccent && userAccent !== 'default' && VALID_ACCENT_PREFS.has(userAccent)) {
    return userAccent;
  }
  const serverAccent = policy?.accent_theme;
  if (serverAccent && serverAccent !== undefined && VALID_ACCENT_PREFS.has(serverAccent)) {
    return serverAccent;
  }
  return 'blue';
}

export interface TeacherExamAuthoringDefaults {
  duration_minutes: number;
  max_violations: number;
  passing_percentage: number;
  require_webcam: boolean;
  results_published: boolean;
  visibility_mode: ExamVisibilityMode;
  proctoring_config: ProctoringConfig;
  weights: ViolationWeights;
  risk_thresholds: RiskThresholds;
}

export function extractTeacherExamDefaults(
  preferences?: Partial<UserPreferences> | null,
  policy?: Partial<PublicServerPolicy> | null,
): TeacherExamAuthoringDefaults {
  const normalized = normalizeUserPreferences(preferences, policy);
  return {
    duration_minutes: normalized.default_exam_duration,
    max_violations: normalized.default_max_violations,
    passing_percentage: normalized.default_passing_percentage ?? 50,
    require_webcam: normalized.default_require_webcam ?? true,
    results_published: normalized.default_results_published ?? true,
    visibility_mode: normalized.default_visibility_mode ?? 'classes',
    proctoring_config: normalizeProctoringConfig(normalized.default_proctoring_config),
    weights: {...DEFAULT_WEIGHTS, ...(normalized.default_weights ?? {})},
    risk_thresholds: {...DEFAULT_THRESHOLDS, ...(normalized.default_risk_thresholds ?? {})},
  };
}
