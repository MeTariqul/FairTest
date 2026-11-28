import {Camera, CheckCircle2, RotateCcw, ShieldCheck, SlidersHorizontal, User as UserIcon} from 'lucide-react';
import {useEffect, useState, type FormEvent} from 'react';
import {api} from '../api/client';
import type {User, UserPreferences} from '../types';
import {formatDateTime, resetLearnedBiometricTemplates} from '../utils/examLogic';
import {AuthenticatedImage} from './AuthenticatedImage';
import {FaceCaptureCard} from './FaceCaptureCard';
import {TeacherPhotoCard} from './TeacherPhotoCard';

const DEFAULT_PREFERENCES: UserPreferences = {
  email_notifications: true,
  compact_tables: false,
  high_contrast_timer: false,
  timezone: 'UTC',
  default_exam_duration: 30,
  default_max_violations: 3,
};

const TIMEZONE_OPTIONS = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Dhaka',
  'Asia/Kolkata',
  'Asia/Singapore',
];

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
}: {
  user: User;
  onUserUpdated: (updated: User) => void;
}) {
  const [name, setName] = useState(user.name);
  const [department, setDepartment] = useState(user.department ?? '');
  const [studentId, setStudentId] = useState(user.student_id ?? '');
  const [bio, setBio] = useState(user.bio ?? '');
  const [prefs, setPrefs] = useState<UserPreferences>({
    ...DEFAULT_PREFERENCES,
    ...(user.preferences ?? {}),
  });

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
    setName(user.name);
    setDepartment(user.department ?? '');
    setStudentId(user.student_id ?? '');
    setBio(user.bio ?? '');
    setPrefs({
      ...DEFAULT_PREFERENCES,
      ...(user.preferences ?? {}),
    });
  }, [user]);

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setProfileMessage(null);
    setProfileError(null);
    try {
      const res = await api.updateProfile({
        name: name.trim(),
        department: department.trim(),
        student_id: user.role === 'student' ? studentId.trim() : '',
        bio: bio.trim(),
        preferences: prefs,
      });
      onUserUpdated(res.user);
      setProfileMessage('Profile details and workspace settings saved.');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Failed to update profile');
    } finally {
      setSavingProfile(false);
    }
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
          Manage your FairTest identity, role-specific workspace preferences, and account security.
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
              Identity &amp; Workspace Settings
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
            )}

            {user.role === 'student' && (
              <div className="sm:col-span-2">
                <label htmlFor="prof-tz-stu" className="block text-xs font-medium text-slate-700 mb-1">
                  Display Timezone
                </label>
                <select
                  id="prof-tz-stu"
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
                rows={3}
                maxLength={300}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Course focus, office hours, or research interests..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>
          </div>

          <div className="border-t border-slate-200 pt-5 space-y-4">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-slate-500 shrink-0" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-slate-900">Preferences</h3>
            </div>

            <div className="space-y-3">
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

            {(user.role === 'teacher' || user.role === 'admin') && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                <div>
                  <label htmlFor="pref-dur" className="block text-xs font-medium text-slate-700 mb-1">
                    Default Exam Duration (min)
                  </label>
                  <input
                    id="pref-dur"
                    type="number"
                    min={5}
                    max={360}
                    value={prefs.default_exam_duration}
                    onChange={(e) =>
                      setPrefs({...prefs, default_exam_duration: Number(e.target.value)})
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
                    value={prefs.default_max_violations}
                    onChange={(e) =>
                      setPrefs({...prefs, default_max_violations: Number(e.target.value)})
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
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
                <dd className="font-mono text-slate-900 tabular-nums">30 minutes</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-500">Evidence Retention</dt>
                <dd className="font-mono text-slate-900 tabular-nums">30 days</dd>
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
        </div>
      </div>
    </div>
  );
}
