import {
  Camera,
  CheckCircle2,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  User as UserIcon,
} from 'lucide-react';
import {useEffect, useState, type FormEvent} from 'react';
import {api} from '../../api/client';
import type {
  ExamFontSize,
  ExamVisibilityMode,
  FontScale,
  ProctoringConfig,
  PublicServerPolicy,
  TeacherResultsFilterPreference,
  TimeFormatPreference,
  User,
  UserAccentPreference,
  UserPreferences,
} from '../../types/index';
import {
  DEFAULT_PROCTORING_CONFIG,
  DEFAULT_THRESHOLDS,
  DEFAULT_WEIGHTS,
  formatDateTime,
  normalizeRiskThresholds,
  parseFiniteIntInRange,
  resetLearnedBiometricTemplates,
} from '../../utils/examLogic';
import {
  DEFAULT_USER_PREFERENCES,
  getLandingSectionOptionsForRole,
  normalizeUserPreferences,
  TIMEZONE_OPTIONS,
} from '../../utils/preferences';
import {AuthenticatedImage} from '../common/AuthenticatedImage';
import {FaceCaptureCard} from '../auth/FaceCaptureCard';
import {TeacherPhotoCard} from '../auth/TeacherPhotoCard';

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'FT';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatRoleTitle(role: User['role']): string {
  if (role === 'admin') return 'Administrator';
  if (role === 'teacher') return 'Teacher / Instructor';
  return 'Student';
}

export function ProfileSettingsPanel({
  user,
  onUserUpdated,
  serverPolicy: externalPolicy = null,
}: {
  user: User;
  onUserUpdated: (updated: User) => void;
  serverPolicy?: PublicServerPolicy | null;
}) {
  const [policy, setPolicy] = useState<PublicServerPolicy | null>(externalPolicy);
  const [name, setName] = useState(user.name);
  const [department, setDepartment] = useState(user.department ?? '');
  const [studentId, setStudentId] = useState(user.student_id ?? '');
  const [bio, setBio] = useState(user.bio ?? '');
  const [prefs, setPrefs] = useState<UserPreferences>(() =>
    normalizeUserPreferences(user.preferences, externalPolicy),
  );

  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [securityMessage, setSecurityMessage] = useState<string | null>(null);
  const [securityError, setSecurityError] = useState<string | null>(null);
  const [revokingSessions, setRevokingSessions] = useState(false);

  const [showFaceCapture, setShowFaceCapture] = useState(false);
  const [newFaceBlob, setNewFaceBlob] = useState<Blob | null>(null);
  const [newFaceDescriptor, setNewFaceDescriptor] = useState<number[] | null>(null);
  const [newFaceDescriptors, setNewFaceDescriptors] = useState<number[][] | null>(null);
  const [savingFace, setSavingFace] = useState(false);
  const [resettingLearned, setResettingLearned] = useState(false);
  const [faceMessage, setFaceMessage] = useState<string | null>(null);
  const [faceError, setFaceError] = useState<string | null>(null);

  useEffect(() => {
    if (externalPolicy) {
      setPolicy(externalPolicy);
      return;
    }
    let active = true;
    api
      .getPublicServerPolicy()
      .then((res) => {
        if (active) setPolicy(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [externalPolicy]);

  useEffect(() => {
    setName(user.name);
    setDepartment(user.department ?? '');
    setStudentId(user.student_id ?? '');
    setBio(user.bio ?? '');
    setPrefs(normalizeUserPreferences(user.preferences, policy));
  }, [user, policy]);

  const maxExamCap = policy?.max_exam_duration_minutes ?? 360;
  const landingOptions = getLandingSectionOptionsForRole(user.role);
  const proctoringDefaults = prefs.default_proctoring_config ?? DEFAULT_PROCTORING_CONFIG;
  const weightsDefaults = prefs.default_weights ?? DEFAULT_WEIGHTS;
  const thresholdDefaults = prefs.default_risk_thresholds ?? DEFAULT_THRESHOLDS;

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setProfileMessage(null);
    setProfileError(null);
    try {
      const safePrefs: UserPreferences = {
        ...prefs,
        study_goal_percentage: parseFiniteIntInRange(prefs.study_goal_percentage, 75, 40, 100),
        default_exam_duration: parseFiniteIntInRange(prefs.default_exam_duration, 60, 5, maxExamCap),
        default_max_violations: parseFiniteIntInRange(prefs.default_max_violations, 3, 1, 20),
        default_passing_percentage: parseFiniteIntInRange(
          prefs.default_passing_percentage,
          policy?.default_passing_percentage ?? 50,
          0,
          100,
        ),
        default_weights: {
          ...weightsDefaults,
          tab_switch: parseFiniteIntInRange(weightsDefaults.tab_switch, DEFAULT_WEIGHTS.tab_switch, 0, 20),
          face_mismatch: parseFiniteIntInRange(
            weightsDefaults.face_mismatch,
            DEFAULT_WEIGHTS.face_mismatch,
            0,
            20,
          ),
        },
        default_risk_thresholds: normalizeRiskThresholds(
          thresholdDefaults.low_max,
          thresholdDefaults.medium_max,
          DEFAULT_THRESHOLDS,
        ),
      };
      const normalized = normalizeUserPreferences(safePrefs, policy);
      const res = await api.updateProfile({
        name: name.trim(),
        department: department.trim(),
        student_id: user.role === 'student' ? studentId.trim() : '',
        bio: bio.trim(),
        preferences: normalized,
      });
      onUserUpdated(res.user);
      setProfileMessage('Profile details and role workspace customizations saved.');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Failed to update profile');
    } finally {
      setSavingProfile(false);
    }
  }

  function handleResetTeacherPreset() {
    setPrefs((prev) => ({
      ...prev,
      default_exam_duration: Math.min(DEFAULT_USER_PREFERENCES.default_exam_duration, maxExamCap),
      default_max_violations: DEFAULT_USER_PREFERENCES.default_max_violations,
      default_passing_percentage: policy?.default_passing_percentage ?? 50,
      default_require_webcam: policy?.require_student_face_verification ?? true,
      default_results_published: true,
      default_visibility_mode: 'classes',
      default_proctoring_config: {...DEFAULT_PROCTORING_CONFIG},
      default_weights: {...DEFAULT_WEIGHTS},
      default_risk_thresholds: {...DEFAULT_THRESHOLDS},
      default_results_filter: 'all',
    }));
  }

  async function handleLogoutOtherSessions() {
    setRevokingSessions(true);
    setSecurityMessage(null);
    setSecurityError(null);
    try {
      const res = await api.logoutOtherSessions();
      setSecurityMessage(
        res.revoked_count > 0
          ? `Signed out ${res.revoked_count} other active session(s).`
          : 'No other active sessions were open for your account.',
      );
    } catch (err) {
      setSecurityError(err instanceof Error ? err.message : 'Failed to revoke other sessions');
    } finally {
      setRevokingSessions(false);
    }
  }

  async function handleSaveFacePhoto() {
    if (user.role === 'student') {
      if (!newFaceDescriptor || newFaceDescriptor.length !== 128) {
        setFaceError('Complete a biometric face scan before saving.');
        return;
      }
    } else if (!newFaceBlob) {
      return;
    }

    setSavingFace(true);
    setFaceMessage(null);
    setFaceError(null);
    try {
      const res = await api.registerFace(
        user.role === 'student' ? null : newFaceBlob,
        newFaceDescriptor,
        newFaceDescriptors,
      );
      onUserUpdated(res.user);
      setNewFaceBlob(null);
      setNewFaceDescriptor(null);
      setNewFaceDescriptors(null);
      setShowFaceCapture(false);
      setFaceMessage(
        user.role === 'student'
          ? 'Compact biometric signature saved (no photos or videos stored).'
          : 'Registered profile picture updated.',
      );
    } catch (err) {
      setFaceError(err instanceof Error ? err.message : 'Failed to save biometric data');
    } finally {
      setSavingFace(false);
    }
  }

  async function handleResetLearnedBiometrics() {
    if (!user.face_biometric_profile) return;
    setResettingLearned(true);
    setFaceMessage(null);
    setFaceError(null);
    try {
      const resetProfile = resetLearnedBiometricTemplates(user.face_biometric_profile);
      const res = await api.updateBiometricProfile(resetProfile);
      onUserUpdated(res.user);
      setFaceMessage('Reset self-learned variations back to your original enrollment anchor.');
    } catch (err) {
      setFaceError(err instanceof Error ? err.message : 'Failed to reset learned face data');
    } finally {
      setResettingLearned(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Profile &amp; Settings</h1>
        <p className="text-sm text-slate-600 mt-0.5">
          Manage your {policy?.portal_title || 'FairTest'} identity, workspace appearance,
          role-specific defaults, and account security.
        </p>
      </div>

      {/* Account Overview Card */}
      <section
        aria-label="Account summary"
        className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 sm:gap-6"
      >
        <div className="flex items-center gap-4 min-w-0">
          {user.face_image_url ? (
            <AuthenticatedImage
              src={user.face_image_url}
              alt={`${user.name} profile picture`}
              className="h-12 w-12 rounded-xl object-cover border border-slate-200 shrink-0"
            />
          ) : (
            <div
              aria-hidden="true"
              className="h-12 w-12 rounded-xl bg-slate-900 text-white font-display font-bold text-base flex items-center justify-center shrink-0"
            >
              {getInitials(user.name)}
            </div>
          )}
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-slate-900 truncate">{user.name}</h2>
            <p className="text-sm text-slate-600 truncate">
              {formatRoleTitle(user.role)} · {user.email}
            </p>
            <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
              {user.department ? `${user.department} · ` : ''}
              {user.role === 'student' && user.student_id ? `ID ${user.student_id} · ` : ''}
              Member since {formatDateTime(user.created_at)}
            </p>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Profile & Workspace Preferences Form */}
        <form
          onSubmit={handleSaveProfile}
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-6"
        >
          <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
            <UserIcon className="h-4 w-4 text-slate-500 shrink-0" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Identity &amp; Workspace Customizations
            </h2>
          </div>

          {profileError && (
            <div role="alert" className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
              {profileError}
            </div>
          )}

          {profileMessage && (
            <div
              role="status"
              data-testid="profile-save-notice"
              className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 flex items-center gap-2"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{profileMessage}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="prof-name" className="block text-xs font-medium text-slate-700 mb-1">
                Full Name
              </label>
              <input
                id="prof-name"
                type="text"
                required
                minLength={2}
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="prof-email" className="block text-xs font-medium text-slate-700 mb-1">
                Institutional Email
              </label>
              <input
                id="prof-email"
                type="email"
                disabled
                value={user.email}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500 cursor-not-allowed"
              />
            </div>

            <div>
              <label htmlFor="prof-dept" className="block text-xs font-medium text-slate-700 mb-1">
                Department / Faculty
              </label>
              <input
                id="prof-dept"
                type="text"
                maxLength={80}
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                placeholder="Computer Science & Engineering"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>

            {user.role === 'student' ? (
              <div>
                <label htmlFor="prof-sid" className="block text-xs font-medium text-slate-700 mb-1">
                  Student Registration ID
                </label>
                <input
                  id="prof-sid"
                  type="text"
                  maxLength={40}
                  value={studentId}
                  onChange={(e) => setStudentId(e.target.value)}
                  placeholder="CSE-2024-014"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>
            ) : (
              <div>
                <label htmlFor="prof-landing" className="block text-xs font-medium text-slate-700 mb-1">
                  Default Start Page
                </label>
                <select
                  id="prof-landing"
                  data-testid="pref-landing-select"
                  value={prefs.default_landing_section ?? 'auto'}
                  onChange={(e) =>
                    setPrefs({...prefs, default_landing_section: e.target.value})
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                >
                  {landingOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {user.role === 'student' && (
              <div className="sm:col-span-2">
                <label htmlFor="prof-landing-stu" className="block text-xs font-medium text-slate-700 mb-1">
                  Default Start Page
                </label>
                <select
                  id="prof-landing-stu"
                  data-testid="pref-landing-select"
                  value={prefs.default_landing_section ?? 'auto'}
                  onChange={(e) =>
                    setPrefs({...prefs, default_landing_section: e.target.value})
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                >
                  {landingOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="sm:col-span-2">
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="prof-bio" className="block text-xs font-medium text-slate-700">
                  Academic Bio / Notes
                </label>
                <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                  {bio.length}/300
                </span>
              </div>
              <textarea
                id="prof-bio"
                rows={2}
                maxLength={300}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Course focus, office hours, or research interests..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>
          </div>

          {/* Shared Appearance & Formatting */}
          <div className="border-t border-slate-200 pt-5 space-y-4">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-slate-500 shrink-0" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-slate-900">
                Workspace Appearance &amp; Time Formatting
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="pref-accent" className="block text-xs font-medium text-slate-700 mb-1">
                  Accent Theme
                </label>
                <select
                  id="pref-accent"
                  data-testid="pref-accent-select"
                  value={prefs.accent_color ?? 'default'}
                  onChange={(e) =>
                    setPrefs({...prefs, accent_color: e.target.value as UserAccentPreference})
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                >
                  <option value="default">
                    Institution Default ({policy?.accent_theme || 'blue'})
                  </option>
                  <option value="blue">Academic Blue</option>
                  <option value="indigo">Deep Indigo</option>
                  <option value="emerald">Forest Emerald</option>
                  <option value="slate">Graphite Slate</option>
                </select>
              </div>

              <div>
                <label htmlFor="pref-font-scale" className="block text-xs font-medium text-slate-700 mb-1">
                  Workspace Text Size
                </label>
                <select
                  id="pref-font-scale"
                  data-testid="pref-font-scale-select"
                  value={prefs.font_scale ?? 'standard'}
                  onChange={(e) =>
                    setPrefs({...prefs, font_scale: e.target.value as FontScale})
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                >
                  <option value="standard">Standard (16px)</option>
                  <option value="comfortable">Comfortable (16.75px)</option>
                  <option value="large">Large (17.75px)</option>
                </select>
              </div>

              <div>
                <label htmlFor="prof-tz" className="block text-xs font-medium text-slate-700 mb-1">
                  Display Timezone
                </label>
                <select
                  id="prof-tz"
                  value={prefs.timezone}
                  onChange={(e) => setPrefs({...prefs, timezone: e.target.value})}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                >
                  {TIMEZONE_OPTIONS.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="pref-time-fmt" className="block text-xs font-medium text-slate-700 mb-1">
                  Clock Format
                </label>
                <select
                  id="pref-time-fmt"
                  data-testid="pref-time-format-select"
                  value={prefs.time_format ?? '12h'}
                  onChange={(e) =>
                    setPrefs({...prefs, time_format: e.target.value as TimeFormatPreference})
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                >
                  <option value="12h">12-Hour (AM/PM)</option>
                  <option value="24h">24-Hour (Military)</option>
                </select>
              </div>
            </div>

            <div className="space-y-3 pt-1">
              <label className="flex items-start gap-3 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={prefs.email_notifications}
                  onChange={(e) => setPrefs({...prefs, email_notifications: e.target.checked})}
                  className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span>
                  <span className="font-medium text-slate-900 block">Assessment &amp; Review Alerts</span>
                  <span className="text-xs text-slate-500">
                    Receive notifications when exam grades publish or integrity reviews update.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-3 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={prefs.compact_tables}
                  onChange={(e) => setPrefs({...prefs, compact_tables: e.target.checked})}
                  className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span>
                  <span className="font-medium text-slate-900 block">Compact Table Density</span>
                  <span className="text-xs text-slate-500">
                    Use tighter vertical row padding when reviewing exam logs and history tables.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-3 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(prefs.reduced_motion)}
                  onChange={(e) => setPrefs({...prefs, reduced_motion: e.target.checked})}
                  className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span>
                  <span className="font-medium text-slate-900 block">Reduce Motion &amp; Transitions</span>
                  <span className="text-xs text-slate-500">
                    Minimize interface animations and focus transitions across dashboards and exams.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-3 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={prefs.high_contrast_timer}
                  onChange={(e) => setPrefs({...prefs, high_contrast_timer: e.target.checked})}
                  className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span>
                  <span className="font-medium text-slate-900 block">High-Contrast Exam Timer</span>
                  <span className="text-xs text-slate-500">
                    Emphasize countdown numerals and warning counters during timed assessments.
                  </span>
                </span>
              </label>
            </div>
          </div>

          {/* Student Exam-Taking & Study Target Customizations */}
          {user.role === 'student' && (
            <div
              data-testid="student-customizations-section"
              className="border-t border-slate-200 pt-5 space-y-4"
            >
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Exam Taking &amp; Study Target Preferences
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Personalize reading size, submission safety, and your Study Guide benchmark.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="pref-exam-font" className="block text-xs font-medium text-slate-700 mb-1">
                    Exam Question Text Size
                  </label>
                  <select
                    id="pref-exam-font"
                    data-testid="pref-exam-font-select"
                    value={prefs.exam_font_size ?? 'standard'}
                    onChange={(e) =>
                      setPrefs({...prefs, exam_font_size: e.target.value as ExamFontSize})
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                  >
                    <option value="standard">Standard</option>
                    <option value="large">Large</option>
                    <option value="xlarge">Extra Large</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="pref-study-goal" className="block text-xs font-medium text-slate-700 mb-1">
                    Study Guide Target Accuracy (% 40–100)
                  </label>
                  <input
                    id="pref-study-goal"
                    data-testid="pref-study-goal-input"
                    type="number"
                    min={40}
                    max={100}
                    value={
                      prefs.study_goal_percentage === undefined
                        ? 75
                        : Number.isFinite(prefs.study_goal_percentage)
                          ? prefs.study_goal_percentage
                          : ''
                    }
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        study_goal_percentage:
                          e.target.value === '' ? Number.NaN : Number(e.target.value),
                      })
                    }
                    onBlur={() =>
                      setPrefs((prev) => ({
                        ...prev,
                        study_goal_percentage: parseFiniteIntInRange(
                          prev.study_goal_percentage,
                          75,
                          40,
                          100,
                        ),
                      }))
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </div>

              <div className="space-y-3">
                <label className="flex items-start gap-3 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.confirm_before_submit !== false}
                    onChange={(e) =>
                      setPrefs({...prefs, confirm_before_submit: e.target.checked})
                    }
                    className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                  />
                  <span>
                    <span className="font-medium text-slate-900 block">
                      Confirm Before Submitting Exam
                    </span>
                    <span className="text-xs text-slate-500">
                      Show a final confirmation dialog when all questions are answered (unanswered
                      items always prompt for safety).
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-3 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.show_question_palette !== false}
                    onChange={(e) =>
                      setPrefs({...prefs, show_question_palette: e.target.checked})
                    }
                    className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                  />
                  <span>
                    <span className="font-medium text-slate-900 block">
                      Show Question Palette by Default
                    </span>
                    <span className="text-xs text-slate-500">
                      Uncheck for a quieter single-question view while keeping an expand button in the
                      sidebar.
                    </span>
                  </span>
                </label>
              </div>
            </div>
          )}

          {/* Teacher & Admin Exam Authoring Preset */}
          {(user.role === 'teacher' || user.role === 'admin') && (
            <div
              data-testid="authoring-presets-section"
              className="border-t border-slate-200 pt-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Default Exam Authoring &amp; Review Presets
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Pre-fills Create Exam settings and initializes your Results filter.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleResetTeacherPreset}
                  className="text-xs font-semibold text-slate-600 hover:text-slate-900 underline"
                >
                  Reset Presets
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="pref-dur" className="block text-xs font-medium text-slate-700 mb-1">
                    Default Duration (min, max {maxExamCap})
                  </label>
                  <input
                    id="pref-dur"
                    type="number"
                    min={5}
                    max={maxExamCap}
                    value={Number.isFinite(prefs.default_exam_duration) ? prefs.default_exam_duration : ''}
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        default_exam_duration:
                          e.target.value === '' ? Number.NaN : Number(e.target.value),
                      })
                    }
                    onBlur={() =>
                      setPrefs((prev) => ({
                        ...prev,
                        default_exam_duration: parseFiniteIntInRange(
                          prev.default_exam_duration,
                          60,
                          5,
                          maxExamCap,
                        ),
                      }))
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="pref-viol" className="block text-xs font-medium text-slate-700 mb-1">
                    Default Warning Limit
                  </label>
                  <input
                    id="pref-viol"
                    type="number"
                    min={1}
                    max={20}
                    value={Number.isFinite(prefs.default_max_violations) ? prefs.default_max_violations : ''}
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        default_max_violations:
                          e.target.value === '' ? Number.NaN : Number(e.target.value),
                      })
                    }
                    onBlur={() =>
                      setPrefs((prev) => ({
                        ...prev,
                        default_max_violations: parseFiniteIntInRange(
                          prev.default_max_violations,
                          3,
                          1,
                          20,
                        ),
                      }))
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="pref-pass" className="block text-xs font-medium text-slate-700 mb-1">
                    Default Passing %
                  </label>
                  <input
                    id="pref-pass"
                    data-testid="pref-default-pass-input"
                    type="number"
                    min={0}
                    max={100}
                    value={
                      prefs.default_passing_percentage === undefined
                        ? 50
                        : Number.isFinite(prefs.default_passing_percentage)
                          ? prefs.default_passing_percentage
                          : ''
                    }
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        default_passing_percentage:
                          e.target.value === '' ? Number.NaN : Number(e.target.value),
                      })
                    }
                    onBlur={() =>
                      setPrefs((prev) => ({
                        ...prev,
                        default_passing_percentage: parseFiniteIntInRange(
                          prev.default_passing_percentage,
                          policy?.default_passing_percentage ?? 50,
                          0,
                          100,
                        ),
                      }))
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="pref-vis-mode" className="block text-xs font-medium text-slate-700 mb-1">
                    Default Access Mode
                  </label>
                  <select
                    id="pref-vis-mode"
                    value={prefs.default_visibility_mode ?? 'classes'}
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        default_visibility_mode: e.target.value as ExamVisibilityMode,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                  >
                    <option value="classes">Class-Based Enrollment Only</option>
                    <option value="class_code">Zoom-Style Class ID + Join Code</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="pref-res-filter" className="block text-xs font-medium text-slate-700 mb-1">
                    Default Results Risk Filter
                  </label>
                  <select
                    id="pref-res-filter"
                    data-testid="pref-results-filter-select"
                    value={prefs.default_results_filter ?? 'all'}
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        default_results_filter: e.target.value as TeacherResultsFilterPreference,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                  >
                    <option value="all">All Risk Levels</option>
                    <option value="flagged">Flagged Only</option>
                    <option value="high">High Risk Only</option>
                    <option value="medium">Medium Risk Only</option>
                    <option value="retake_on">Retake Enabled</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-6 text-xs text-slate-700">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.default_require_webcam !== false}
                    onChange={(e) =>
                      setPrefs({...prefs, default_require_webcam: e.target.checked})
                    }
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                  />
                  <span className="font-medium text-slate-900">Require Camera by Default</span>
                </label>

                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.default_results_published !== false}
                    onChange={(e) =>
                      setPrefs({...prefs, default_results_published: e.target.checked})
                    }
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                  />
                  <span className="font-medium text-slate-900">
                    Publish Scores Immediately by Default
                  </span>
                </label>
              </div>

              <div className="space-y-2 pt-1">
                <span className="block text-xs font-medium text-slate-700">
                  Default Proctoring Detectors
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {(
                    [
                      {key: 'detect_tab_switch', label: 'Tab Switch & Focus Loss'},
                      {key: 'detect_fullscreen_exit', label: 'Fullscreen Guard'},
                      {key: 'detect_copy_paste', label: 'Copy / Paste & Shortcuts'},
                      {key: 'detect_mouse_behavior', label: 'Silent Mouse Behavior AI'},
                      {key: 'detect_face_match', label: 'Registered Face Verification'},
                      {key: 'detect_no_face', label: 'No Face Warning'},
                      {key: 'detect_multiple_faces', label: 'Multiple Faces Warning'},
                    ] as Array<{key: keyof ProctoringConfig; label: string}>
                  ).map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 cursor-pointer hover:bg-slate-50"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(proctoringDefaults[item.key])}
                        onChange={(e) =>
                          setPrefs({
                            ...prefs,
                            default_proctoring_config: {
                              ...proctoringDefaults,
                              [item.key]: e.target.checked,
                            },
                          })
                        }
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                      />
                      <span className="text-slate-800">{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                <div>
                  <label htmlFor="pref-w-tab" className="block text-[11px] text-slate-600 mb-1">
                    Tab Weight
                  </label>
                  <input
                    id="pref-w-tab"
                    type="number"
                    min={0}
                    max={20}
                    value={Number.isFinite(weightsDefaults.tab_switch) ? weightsDefaults.tab_switch : ''}
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        default_weights: {
                          ...weightsDefaults,
                          tab_switch: e.target.value === '' ? Number.NaN : Number(e.target.value),
                        },
                      })
                    }
                    onBlur={() =>
                      setPrefs((prev) => {
                        const w = prev.default_weights ?? DEFAULT_WEIGHTS;
                        return {
                          ...prev,
                          default_weights: {
                            ...w,
                            tab_switch: parseFiniteIntInRange(w.tab_switch, DEFAULT_WEIGHTS.tab_switch, 0, 20),
                          },
                        };
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="pref-w-mm" className="block text-[11px] text-slate-600 mb-1">
                    Face Mismatch Wt
                  </label>
                  <input
                    id="pref-w-mm"
                    type="number"
                    min={0}
                    max={20}
                    value={Number.isFinite(weightsDefaults.face_mismatch) ? weightsDefaults.face_mismatch : ''}
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        default_weights: {
                          ...weightsDefaults,
                          face_mismatch: e.target.value === '' ? Number.NaN : Number(e.target.value),
                        },
                      })
                    }
                    onBlur={() =>
                      setPrefs((prev) => {
                        const w = prev.default_weights ?? DEFAULT_WEIGHTS;
                        return {
                          ...prev,
                          default_weights: {
                            ...w,
                            face_mismatch: parseFiniteIntInRange(
                              w.face_mismatch,
                              DEFAULT_WEIGHTS.face_mismatch,
                              0,
                              20,
                            ),
                          },
                        };
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="pref-t-low" className="block text-[11px] text-slate-600 mb-1">
                    Low Risk Max
                  </label>
                  <input
                    id="pref-t-low"
                    type="number"
                    min={0}
                    max={199}
                    value={Number.isFinite(thresholdDefaults.low_max) ? thresholdDefaults.low_max : ''}
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        default_risk_thresholds: {
                          ...thresholdDefaults,
                          low_max: e.target.value === '' ? Number.NaN : Number(e.target.value),
                        },
                      })
                    }
                    onBlur={() =>
                      setPrefs((prev) => {
                        const t = prev.default_risk_thresholds ?? DEFAULT_THRESHOLDS;
                        return {
                          ...prev,
                          default_risk_thresholds: normalizeRiskThresholds(
                            t.low_max,
                            t.medium_max,
                            DEFAULT_THRESHOLDS,
                          ),
                        };
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="pref-t-med" className="block text-[11px] text-slate-600 mb-1">
                    Med Risk Max
                  </label>
                  <input
                    id="pref-t-med"
                    type="number"
                    min={Number.isFinite(thresholdDefaults.low_max) ? Math.max(1, Math.round(thresholdDefaults.low_max) + 1) : 1}
                    max={200}
                    value={Number.isFinite(thresholdDefaults.medium_max) ? thresholdDefaults.medium_max : ''}
                    onChange={(e) =>
                      setPrefs({
                        ...prefs,
                        default_risk_thresholds: {
                          ...thresholdDefaults,
                          medium_max: e.target.value === '' ? Number.NaN : Number(e.target.value),
                        },
                      })
                    }
                    onBlur={() =>
                      setPrefs((prev) => {
                        const t = prev.default_risk_thresholds ?? DEFAULT_THRESHOLDS;
                        return {
                          ...prev,
                          default_risk_thresholds: normalizeRiskThresholds(
                            t.low_max,
                            t.medium_max,
                            DEFAULT_THRESHOLDS,
                          ),
                        };
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              data-testid="save-profile-settings-btn"
              disabled={savingProfile}
              className="w-full sm:w-auto min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60 transition-colors whitespace-nowrap"
            >
              {savingProfile ? 'Saving...' : 'Save Profile & Settings'}
            </button>
          </div>
        </form>

        {/* Face Photo, Security & Sessions Column */}
        <div className="lg:col-span-5 space-y-6">
          <section
            data-testid="profile-face-section"
            className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                {user.role === 'student' ? (
                  <ShieldCheck className="h-4 w-4 text-slate-500 shrink-0" aria-hidden="true" />
                ) : (
                  <Camera className="h-4 w-4 text-slate-500 shrink-0" aria-hidden="true" />
                )}
                <h2 className="font-display text-base font-semibold text-slate-900">
                  {user.role === 'student' ? 'Biometric Face Signature' : 'Profile Picture'}
                </h2>
              </div>
              <span
                className={`text-xs font-medium ${
                  user.role === 'student'
                    ? user.face_descriptor_ready
                      ? 'text-emerald-700'
                      : 'text-amber-700'
                    : user.face_registered
                      ? 'text-emerald-700'
                      : 'text-slate-500'
                }`}
              >
                {user.role === 'student'
                  ? user.face_descriptor_ready
                    ? 'Active'
                    : user.face_registered
                      ? 'Needs scan'
                      : 'Not set'
                  : user.face_registered
                    ? 'Saved'
                    : 'Not set'}
              </span>
            </div>

            {faceError && (
              <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                {faceError}
              </div>
            )}

            {faceMessage && (
              <div
                role="status"
                className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{faceMessage}</span>
              </div>
            )}

            {user.role === 'student' ? (
              user.face_descriptor_ready && user.face_biometric_profile ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-0.5 text-xs">
                      <p className="font-semibold text-slate-900">
                        Compact Vector Signature Active
                      </p>
                      <p className="text-slate-600">
                        {user.face_image_url
                          ? 'Legacy photo present; rescan to switch to zero-image storage.'
                          : 'Vector-only biometric template — no photo or video stored.'}
                      </p>
                    </div>
                  </div>
                  <dl className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-200 text-[11px]">
                    <div>
                      <dt className="text-slate-500">Anchors</dt>
                      <dd className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                        {user.face_biometric_profile.anchors.length}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Adapted</dt>
                      <dd className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                        {user.face_biometric_profile.adapted.length}/3
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Self-Learned</dt>
                      <dd className="font-mono font-semibold text-emerald-700 tabular-nums mt-0.5">
                        {user.face_biometric_profile.learned_count}x
                      </dd>
                    </div>
                  </dl>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
                    <span>
                      {user.face_biometric_profile.last_learned_at
                        ? `Last adapted ${formatDateTime(user.face_biometric_profile.last_learned_at)}`
                        : user.face_registered_at
                          ? `Registered ${formatDateTime(user.face_registered_at)}`
                          : 'Enrollment anchor active'}
                    </span>
                    {(user.face_biometric_profile.learned_count > 0 ||
                      user.face_biometric_profile.adapted.length > 0) && (
                      <button
                        type="button"
                        data-testid="reset-learned-biometrics-btn"
                        disabled={resettingLearned}
                        onClick={() => void handleResetLearnedBiometrics()}
                        className="inline-flex items-center gap-1 font-sans font-semibold text-slate-700 hover:text-slate-900 underline disabled:opacity-50"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        <span>{resettingLearned ? 'Resetting...' : 'Reset Learned Data'}</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-600">
                  No biometric face signature is registered yet. Run a quick camera scan to store an
                  anchored 128-D signature (zero images stored).
                </p>
              )
            ) : user.face_registered && user.face_image_url ? (
              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <AuthenticatedImage
                  src={user.face_image_url}
                  alt={`Profile photo for ${user.name}`}
                  className="w-28 aspect-4/3 object-cover rounded-lg border border-slate-200 shrink-0"
                />
                <div className="text-xs space-y-1">
                  <p className="font-semibold text-slate-900">Instructor Profile Photo</p>
                  <p className="text-slate-500">Stored on your instructor profile.</p>
                  {user.face_registered_at && (
                    <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                      Updated {formatDateTime(user.face_registered_at)}
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-600">
                No profile picture is saved yet. Upload an image or take a quick camera snapshot.
              </p>
            )}

            {showFaceCapture ? (
              <div className="space-y-3">
                {user.role === 'student' ? (
                  <FaceCaptureCard
                    capturedBlob={newFaceBlob}
                    capturedDescriptor={newFaceDescriptor}
                    onCaptured={(blob, descriptor, allDescriptors) => {
                      setNewFaceBlob(blob);
                      setNewFaceDescriptor(descriptor);
                      setNewFaceDescriptors(allDescriptors ?? (descriptor ? [descriptor] : null));
                      setFaceError(null);
                    }}
                    onClear={() => {
                      setNewFaceBlob(null);
                      setNewFaceDescriptor(null);
                      setNewFaceDescriptors(null);
                    }}
                    required={false}
                    compact
                  />
                ) : (
                  <TeacherPhotoCard
                    capturedBlob={newFaceBlob}
                    onCaptured={(blob) => {
                      setNewFaceBlob(blob);
                      setNewFaceDescriptor(null);
                      setNewFaceDescriptors(null);
                      setFaceError(null);
                    }}
                    onClear={() => {
                      setNewFaceBlob(null);
                      setNewFaceDescriptor(null);
                      setNewFaceDescriptors(null);
                    }}
                    required={false}
                    compact
                  />
                )}
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowFaceCapture(false);
                      setNewFaceBlob(null);
                      setNewFaceDescriptor(null);
                      setNewFaceDescriptors(null);
                      setFaceError(null);
                    }}
                    className="min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    data-testid="save-profile-face-btn"
                    disabled={
                      savingFace ||
                      (user.role === 'student'
                        ? !newFaceDescriptor || newFaceDescriptor.length !== 128
                        : !newFaceBlob)
                    }
                    onClick={() => void handleSaveFacePhoto()}
                    className="min-h-[40px] px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50"
                  >
                    {savingFace
                      ? 'Saving...'
                      : user.role === 'student'
                        ? 'Save Biometric Signature'
                        : 'Save Photo'}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                data-testid="toggle-update-face-btn"
                onClick={() => {
                  setShowFaceCapture(true);
                  setFaceMessage(null);
                  setFaceError(null);
                }}
                className="w-full min-h-[40px] px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
              >
                {user.role === 'student'
                  ? user.face_descriptor_ready
                    ? 'Update Biometric Scan'
                    : 'Scan Biometric Face'
                  : user.face_registered
                    ? 'Update Profile Photo'
                    : 'Add Profile Photo'}
              </button>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
              <ShieldCheck className="h-4 w-4 text-slate-500 shrink-0" aria-hidden="true" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                Session Controls
              </h2>
            </div>

            {securityError && (
              <div role="alert" className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                {securityError}
              </div>
            )}

            {securityMessage && (
              <div
                role="status"
                className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 flex items-center gap-2"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{securityMessage}</span>
              </div>
            )}

            <dl className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-500">Sign-In Method</dt>
                <dd className="font-mono text-slate-900">Supabase Auth</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-500">Idle Session Timeout</dt>
                <dd className="font-mono text-slate-900 tabular-nums">
                  {policy?.idle_timeout_minutes ?? 30} minutes
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-500">Evidence Retention</dt>
                <dd className="font-mono text-slate-900 tabular-nums">
                  {policy?.evidence_retention_days ?? 30} days
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-500">Exam I/O Lockdown</dt>
                <dd className="font-mono text-slate-900">
                  {policy?.enforce_exam_io_lockdown !== false ? 'Enforced' : 'Standard'}
                </dd>
              </div>
            </dl>

            <button
              type="button"
              disabled={revokingSessions}
              onClick={handleLogoutOtherSessions}
              className="w-full min-h-[40px] px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors"
            >
              {revokingSessions ? 'Signing Out Others...' : 'Sign Out Other Active Sessions'}
            </button>
          </section>

          <section
            data-testid="profile-role-scope"
            className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-3"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Role &amp; Access Scope
              </h2>
              <span className="text-xs font-semibold text-blue-700">
                {formatRoleTitle(user.role)}
              </span>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              {user.role === 'admin'
                ? 'Full system governance: manage user roles, approve teacher requests, configure institution branding and server policies, inspect tamper-evident audit logs, and oversee all classes and exams.'
                : user.role === 'teacher'
                  ? 'Instructor workspace access: create and manage classes, author exams with custom default presets, review cheat reports, publish results, and authorize retakes for owned assessments.'
                  : 'Student portal access: join assigned or code-protected classes, launch customized proctored assessments, review published results, and track cumulative Study Guide goals.'}
            </p>
            {user.role === 'student' && user.teacher_approval_status === 'pending' && (
              <p className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                Teacher access request is pending administrator approval.
              </p>
            )}
            {user.role === 'student' && user.teacher_approval_status === 'rejected' && (
              <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                Previous teacher access request was declined by an administrator.
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
