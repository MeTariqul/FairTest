import {AlertCircle, CheckCircle2, Info, KeyRound, LogIn, Mail, UserPlus} from 'lucide-react';
import {useEffect, useRef, useState, type FormEvent} from 'react';
import {ApiError, api} from '../../api/client';
import {LOGIN_LABEL, REGISTER_LABEL} from '../../config/labels';
import {isSupabaseConfigured, supabaseProjectHost} from '../../config/supabase';
import type {PublicServerPolicy, User} from '../../types/index';
import {
  canSubmitProfileOnboarding,
  canSubmitRegistration,
  normalizeRegistrationRole,
  type RegistrationRole,
} from '../../utils/examLogic';
import {AppLink} from '../common/AppLink';
import {BrandLogo} from '../common/BrandLogo';
import {FaceCaptureCard} from './FaceCaptureCard';
import {TeacherPhotoCard} from './TeacherPhotoCard';

export type AuthTab = 'login' | 'register';

export function AuthPortal({
  initialTab = 'login',
  initialOnboarding = null,
  initialSessionConflict = false,
  initialSessionRevoked = false,
  initialAdminSetup = false,
  initialPasswordRecovery = false,
  onPasswordRecoveryComplete,
  onBackHome,
  onNavigate,
  onAuthenticated,
}: {
  initialTab?: AuthTab;
  initialOnboarding?: {name: string; email: string; requested_role?: RegistrationRole} | null;
  initialSessionConflict?: boolean;
  initialSessionRevoked?: boolean;
  initialAdminSetup?: boolean;
  initialPasswordRecovery?: boolean;
  onPasswordRecoveryComplete?: () => Promise<void> | void;
  onBackHome?: () => void;
  onNavigate?: (path: string) => void;
  onAuthenticated: (token: string, user: User, redirectTo?: string | null) => void;
}) {
  const [tab, setTab] = useState<AuthTab>(initialOnboarding ? 'register' : initialTab);
  const [onboardingUser, setOnboardingUser] = useState<{
    name: string;
    email: string;
    requested_role?: RegistrationRole;
  } | null>(initialOnboarding);

  const [accountRole, setAccountRole] = useState<RegistrationRole>(
    normalizeRegistrationRole(initialOnboarding?.requested_role),
  );
  const [name, setName] = useState(initialOnboarding?.name || '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [faceBlob, setFaceBlob] = useState<Blob | null>(null);
  const [faceDescriptor, setFaceDescriptor] = useState<number[] | null>(null);
  const [faceDescriptors, setFaceDescriptors] = useState<number[][] | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [auxSubmitting, setAuxSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(
    initialSessionRevoked
      ? 'Your active student session was revoked by an administrator. Please sign in again to continue.'
      : initialSessionConflict
        ? 'Active session already exists for this student account. Second login is blocked while another session is open.'
        : null,
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [canTakeover, setCanTakeover] = useState(initialSessionConflict);
  const [existingSessionConflict, setExistingSessionConflict] = useState(initialSessionConflict);
  const [showResendConfirmation, setShowResendConfirmation] = useState(false);
  const [showPasswordResetOption, setShowPasswordResetOption] = useState(false);
  const [resetPasswordMode, setResetPasswordMode] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [schemaPending, setSchemaPending] = useState(false);
  const [serverPolicy, setServerPolicy] = useState<PublicServerPolicy | null>(null);
  const preserveNextBannerRef = useRef(false);

  useEffect(() => {
    let active = true;
    api
      .getPublicServerPolicy()
      .then((policy) => {
        if (!active) return;
        setServerPolicy(policy);
        if (!policy.allow_teacher_requests) {
          setAccountRole((prev) => (prev === 'teacher' ? 'student' : prev));
        }
      })
      .catch(() => {
        // Ignore transient status fetch failure
      });

    if (isSupabaseConfigured) {
      fetch('/api/health')
        .then((res) => (res.ok ? res.json() : null))
        .then((data: {supabase_configured?: boolean; supabase_schema_ready?: boolean} | null) => {
          if (!active || !data) return;
          if (data.supabase_configured && data.supabase_schema_ready === false) {
            setSchemaPending(true);
          } else {
            setSchemaPending(false);
          }
        })
        .catch(() => {
          // Ignore transient health probe errors
        });
    }
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (initialOnboarding) {
      setOnboardingUser(initialOnboarding);
      setName((prev) => prev || initialOnboarding.name);
      if (initialOnboarding.requested_role) {
        setAccountRole(normalizeRegistrationRole(initialOnboarding.requested_role));
      }
      setTab('register');
    } else {
      setTab(initialTab);
    }

    if (preserveNextBannerRef.current) {
      preserveNextBannerRef.current = false;
      return;
    }

    if (initialSessionRevoked) {
      setErrorMsg(
        'Your active student session was revoked by an administrator. Please sign in again to continue.',
      );
      setCanTakeover(false);
      setExistingSessionConflict(false);
    } else if (initialSessionConflict) {
      setErrorMsg(
        'Active session already exists for this student account. Second login is blocked while another session is open.',
      );
      setCanTakeover(true);
      setExistingSessionConflict(true);
    } else {
      setErrorMsg(null);
      setCanTakeover(false);
      setExistingSessionConflict(false);
    }
    setStatusMsg(null);
    setShowResendConfirmation(false);
    setShowPasswordResetOption(false);
    setResetPasswordMode(false);
  }, [initialTab, initialOnboarding, initialSessionConflict, initialSessionRevoked]);

  function selectAuthTab(next: AuthTab) {
    setTab(next);
    setErrorMsg(null);
    setStatusMsg(null);
    setCanTakeover(false);
    setExistingSessionConflict(false);
    setShowResendConfirmation(false);
    setShowPasswordResetOption(false);
    setResetPasswordMode(false);
    if (next !== 'register') {
      setFaceBlob(null);
      setFaceDescriptor(null);
      setFaceDescriptors(null);
    }
    if (onNavigate) {
      onNavigate(next === 'register' ? '/register' : '/login');
    }
  }

  async function handlePasswordLogin(e?: FormEvent, forceTakeover = false) {
    if (e) e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    setCanTakeover(false);
    setShowResendConfirmation(false);
    setShowPasswordResetOption(false);
    setSubmitting(true);
    try {
      const res =
        forceTakeover && existingSessionConflict
          ? await api.takeoverSession()
          : await api.login({email, password, forceTakeover});
      onAuthenticated(res.token, res.user);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 404 && err.data?.needs_onboarding === true) {
          const defaultName = String(err.data.default_name || '');
          const userEmail = String(err.data.email || email);
          const reqRole = normalizeRegistrationRole(err.data.requested_role as string | undefined);
          setOnboardingUser({name: defaultName, email: userEmail, requested_role: reqRole});
          setAccountRole(reqRole);
          setName((prev) => prev || defaultName);
          setTab('register');
          onNavigate?.('/register');
          setErrorMsg(null);
        } else {
          setErrorMsg(err.message);
          setCanTakeover(err.status === 409 && err.data?.can_takeover === true);
          setShowResendConfirmation(err.data?.show_resend_confirmation === true);
          setShowPasswordResetOption(err.data?.show_password_reset === true);
        }
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to sign in.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleSelectAccountRole(nextRole: RegistrationRole) {
    if (nextRole === 'teacher' && serverPolicy && !serverPolicy.allow_teacher_requests) {
      return;
    }
    if (nextRole === accountRole) return;
    setAccountRole(nextRole);
    setFaceBlob(null);
    setFaceDescriptor(null);
    setFaceDescriptors(null);
    setErrorMsg(null);
  }

  async function handlePasswordRegister(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    setShowResendConfirmation(false);
    setShowPasswordResetOption(false);
    setSubmitting(true);
    try {
      const res = await api.register({
        name,
        email,
        password,
        role: accountRole,
        faceBlob: accountRole === 'teacher' ? faceBlob : null,
        faceDescriptor: accountRole === 'student' ? faceDescriptor : null,
        faceDescriptors: accountRole === 'student' ? faceDescriptors : null,
      });
      if (res.needsEmailConfirmation) {
        preserveNextBannerRef.current = true;
        setStatusMsg(
          res.message ||
            'Account created. Confirm your email address, then sign in to finish setup.',
        );
        setShowResendConfirmation(true);
        setShowPasswordResetOption(false);
        setFaceBlob(null);
        setFaceDescriptor(null);
        setFaceDescriptors(null);
        setPassword('');
        setTab('login');
        onNavigate?.('/login');
        return;
      }
      if (res.token && res.user) {
        setFaceBlob(null);
        setFaceDescriptor(null);
        setFaceDescriptors(null);
        onAuthenticated(res.token, res.user);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.data?.already_exists === true) {
        preserveNextBannerRef.current = true;
        setErrorMsg(err.message);
        setShowResendConfirmation(true);
        setShowPasswordResetOption(true);
        setFaceBlob(null);
        setFaceDescriptor(null);
        setFaceDescriptors(null);
        setPassword('');
        setTab('login');
        onNavigate?.('/login');
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to register account.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResendConfirmation() {
    setErrorMsg(null);
    setStatusMsg(null);
    setAuxSubmitting(true);
    try {
      const res = await api.resendConfirmationEmail(email);
      setStatusMsg(res.message);
      setShowResendConfirmation(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to resend confirmation email.');
    } finally {
      setAuxSubmitting(false);
    }
  }

  async function handleRequestPasswordReset(e?: FormEvent) {
    if (e) e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    setAuxSubmitting(true);
    try {
      const res = await fetch('/api/auth/password-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to send reset email');
      setStatusMsg(data.message || 'If account exists, reset email sent');
      setResetPasswordMode(false);
      setShowPasswordResetOption(false);
      setShowResendConfirmation(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to send password reset email.');
    } finally {
      setAuxSubmitting(false);
    }
  }

  async function handleUpdateRecoveredPassword(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    if (newPassword.length < 6) {
      setErrorMsg('New password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      await api.updateRecoveredPassword(newPassword);
      setNewPassword('');
      setConfirmNewPassword('');
      if (onPasswordRecoveryComplete) {
        await onPasswordRecoveryComplete();
      } else {
        setStatusMsg('Password updated. You can now sign in with your new password.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCompleteOnboarding(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await api.completeOnboarding({
        name: name.trim(),
        role: accountRole,
        faceBlob: accountRole === 'teacher' ? faceBlob : null,
        faceDescriptor: accountRole === 'student' ? faceDescriptor : null,
        faceDescriptors: accountRole === 'student' ? faceDescriptors : null,
      });
      setFaceBlob(null);
      setFaceDescriptor(null);
      setFaceDescriptors(null);
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save registration.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelOnboarding() {
    setSubmitting(true);
    try {
      await api.logout();
    } catch {
      // ignore
    } finally {
      setOnboardingUser(null);
      setFaceBlob(null);
      setFaceDescriptor(null);
      setFaceDescriptors(null);
      setErrorMsg(null);
      setCanTakeover(false);
      setExistingSessionConflict(false);
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between gap-3 sm:gap-6">
          <AppLink
            to="/"
            onClick={() => onBackHome?.()}
            aria-label="FairTest Home"
            className="whitespace-nowrap shrink-0 hover:opacity-85 transition-opacity"
          >
            <BrandLogo />
          </AppLink>
          <div className="flex items-center gap-3 sm:gap-5 text-xs font-medium">
            <AppLink
              to="/"
              onClick={() => onBackHome?.()}
              className="min-h-[40px] inline-flex items-center text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              <span className="hidden sm:inline">Back to Overview</span>
              <span className="sm:hidden">Overview</span>
            </AppLink>
            <button
              type="button"
              onClick={() => selectAuthTab(tab === 'register' ? 'login' : 'register')}
              className="min-h-[40px] inline-flex items-center px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              {tab === 'register' ? LOGIN_LABEL : REGISTER_LABEL}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-8 lg:py-14 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
        <section className="lg:col-span-6 space-y-7 pt-2">
          <div className="space-y-3">
            <p className="text-xs font-medium text-slate-500">
              Departmental Assessment Portal
            </p>
            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 [text-wrap:balance]">
              Timed online exams with verifiable integrity reporting
            </h1>
            <p className="text-sm sm:text-base leading-relaxed text-slate-600 max-w-lg">
              Class-scoped assessments with server-anchored timers, per-student question shuffling,
              and adaptive vector-only biometric verification.
            </p>
          </div>

          <dl
            id="capabilities"
            className="border-t border-slate-200 pt-6 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5"
          >
            <div>
              <dt className="text-xs font-semibold text-slate-900">Server-Anchored Timer</dt>
              <dd className="mt-1 text-xs leading-relaxed text-slate-600">
                Remaining duration stays synced to PostgreSQL across browser refreshes.
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold text-slate-900">Adaptive Face Verification</dt>
              <dd className="mt-1 text-xs leading-relaxed text-slate-600">
                Compact 128-D biometric vectors refine accuracy over time without storing photos.
              </dd>
            </div>
            <div id="integrity">
              <dt className="text-xs font-semibold text-slate-900">Single Active Session</dt>
              <dd className="mt-1 text-xs leading-relaxed text-slate-600">
                Concurrent second logins are blocked while a student session is open.
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold text-slate-900">Guided Cheat Reports</dt>
              <dd className="mt-1 text-xs leading-relaxed text-slate-600">
                Tab switches, fullscreen exits, and webcam alerts build a timestamped timeline.
              </dd>
            </div>
          </dl>
        </section>

        <section className="lg:col-span-6 order-first lg:order-last">
          <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-7 max-w-lg w-full mx-auto">
            {!isSupabaseConfigured ? (
              <div
                role="status"
                data-testid="supabase-config-notice"
                className="mb-5 p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1.5"
              >
                <div className="flex items-center gap-2 font-semibold">
                  <Info className="h-4 w-4 text-amber-700 shrink-0" aria-hidden="true" />
                  <span>Supabase connection pending configuration</span>
                </div>
                <p className="leading-relaxed text-amber-900">
                  Set <span className="font-mono font-semibold">VITE_SUPABASE_URL</span> and{' '}
                  <span className="font-mono font-semibold">VITE_SUPABASE_PUBLISHABLE_KEY</span> in
                  your environment, and execute <span className="font-mono">supabase/schema.sql</span>{' '}
                  in the Supabase SQL Editor to enable sign-in and exam storage.
                </p>
              </div>
            ) : schemaPending ? (
              <div
                role="status"
                data-testid="supabase-schema-notice"
                className="mb-5 p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1.5"
              >
                <div className="flex items-center gap-2 font-semibold">
                  <Info className="h-4 w-4 text-amber-700 shrink-0" aria-hidden="true" />
                  <span>Supabase connected · database schema pending</span>
                </div>
                <p className="leading-relaxed text-amber-900">
                  Connected to{' '}
                  <span className="font-mono font-semibold">
                    {supabaseProjectHost || 'Supabase'}
                  </span>
                  . Run <span className="font-mono font-semibold">supabase/schema.sql</span> once in
                  your Supabase Dashboard SQL Editor to create tables and Row-Level Security policies
                  before signing in or registering.
                </p>
              </div>
            ) : null}

            {serverPolicy?.maintenance_mode && (
              <div
                role="status"
                data-testid="auth-maintenance-banner"
                className="mb-5 p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1"
              >
                <p className="font-semibold">Server Maintenance Active</p>
                <p className="text-amber-900 leading-relaxed">{serverPolicy.maintenance_message}</p>
                {serverPolicy.support_email && (
                  <p className="text-[11px] text-amber-900 pt-0.5">
                    Support:{' '}
                    <a
                      href={`mailto:${serverPolicy.support_email}`}
                      className="font-mono underline"
                    >
                      {serverPolicy.support_email}
                    </a>
                  </p>
                )}
              </div>
            )}

            {serverPolicy?.announcement_banner && (
              <div
                role="status"
                data-testid="auth-announcement-banner"
                className="mb-5 p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs text-slate-800 space-y-1"
              >
                <p className="font-semibold text-blue-800">Institution Notice</p>
                <p className="leading-relaxed">{serverPolicy.announcement_banner}</p>
              </div>
            )}

            {initialAdminSetup && !onboardingUser && !initialPasswordRecovery && (
              <div
                role="status"
                data-testid="admin-setup-notice"
                className="mb-5 p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-950 space-y-1"
              >
                <p className="font-semibold">Initial Administrator Setup</p>
                <p className="text-blue-900 leading-relaxed">
                  The very first account created on a fresh FairTest database is automatically
                  granted Administrator access. Subsequent accounts register as Students or request
                  Teacher approval.
                </p>
              </div>
            )}

            {!onboardingUser && !initialPasswordRecovery && (
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg mb-6" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'login'}
                  onClick={() => selectAuthTab('login')}
                  className={`min-w-0 min-h-[40px] inline-flex items-center justify-center px-2 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                    tab === 'login'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {LOGIN_LABEL}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'register'}
                  onClick={() => selectAuthTab('register')}
                  className={`min-w-0 min-h-[40px] inline-flex items-center justify-center px-2 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                    tab === 'register'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {REGISTER_LABEL}
                </button>
              </div>
            )}

            {statusMsg && (
              <div
                role="status"
                className="mb-5 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 space-y-2.5"
              >
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{statusMsg}</span>
                </div>
                {showResendConfirmation && email.trim() && (
                  <div className="pl-6 space-y-2">
                    <button
                      type="button"
                      disabled={auxSubmitting || submitting}
                      onClick={() => void handleResendConfirmation()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-900 bg-white border border-emerald-300 rounded-lg hover:bg-emerald-100 disabled:opacity-60 transition-colors"
                    >
                      <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{auxSubmitting ? 'Sending...' : 'Resend confirmation email'}</span>
                    </button>
                    <p className="text-xs leading-relaxed text-emerald-800/90">
                      Signup links are dispatched by Supabase Auth, not the FairTest Mail Center. If no email arrives, Supabase&apos;s built-in mailer may be rate-limited—configure Custom SMTP or disable Confirm email in Supabase Dashboard, or ask an admin to verify your account.
                    </p>
                  </div>
                )}
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="mb-5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800 space-y-2.5"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="h-4 w-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{errorMsg}</span>
                </div>
                {(canTakeover || showResendConfirmation || showPasswordResetOption) && (
                  <div className="pl-6 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {canTakeover && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handlePasswordLogin(undefined, true)}
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60 transition-colors"
                        >
                          {submitting ? 'Switching Session...' : 'End Previous Session & Log In'}
                        </button>
                      )}
                      {showResendConfirmation && (
                        <button
                          type="button"
                          disabled={auxSubmitting || submitting || !email.trim()}
                          onClick={() => void handleResendConfirmation()}
                          className="px-3 py-1.5 text-xs font-semibold text-red-900 bg-white border border-red-300 rounded-lg hover:bg-red-100 disabled:opacity-60 transition-colors"
                        >
                          {auxSubmitting ? 'Sending...' : 'Resend confirmation'}
                        </button>
                      )}
                      {showPasswordResetOption && (
                        <button
                          type="button"
                          disabled={auxSubmitting || submitting}
                          onClick={() => {
                            setErrorMsg(null);
                            setResetPasswordMode(true);
                          }}
                          className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors"
                        >
                          Reset password
                        </button>
                      )}
                    </div>
                    {showResendConfirmation && (
                      <p className="text-xs leading-relaxed text-red-800/90">
                        Verification links are sent by Supabase Auth. If confirmation emails do not arrive, configure Custom SMTP or turn off Confirm email in Supabase Authentication settings, or ask an admin to verify the account.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {initialPasswordRecovery ? (
              <form onSubmit={handleUpdateRecoveredPassword} className="space-y-4">
                <div className="border-b border-slate-200 pb-4 space-y-1">
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    Set a New Password
                  </h2>
                  <p className="text-xs text-slate-600">
                    Choose a new password for your FairTest account to finish recovery.
                  </p>
                </div>

                <div>
                  <label htmlFor="recovery-password" className="block text-xs font-medium text-slate-700 mb-1.5">
                    New Password
                  </label>
                  <input
                    id="recovery-password"
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 6 characters"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                </div>

                <div>
                  <label htmlFor="recovery-confirm" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Confirm New Password
                  </label>
                  <input
                    id="recovery-confirm"
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="Re-enter your new password"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
                >
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                  <span>{submitting ? 'Updating Password...' : 'Save New Password'}</span>
                </button>
              </form>
            ) : onboardingUser ? (
              <form onSubmit={handleCompleteOnboarding} className="space-y-4">
                <div className="border-b border-slate-200 pb-4 space-y-1">
                  <div className="flex items-center gap-2 text-emerald-700 text-xs font-semibold">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Account Verified: {onboardingUser.email}</span>
                  </div>
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    Complete Profile Registration
                  </h2>
                  <p className="text-xs text-slate-600">
                    Choose your role. Face registration is optional now and required when starting
                    camera-enabled exams.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-slate-700">Account Type</span>
                  <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Account role">
                    <button
                      type="button"
                      data-testid="onboard-role-student"
                      aria-pressed={accountRole === 'student'}
                      onClick={() => handleSelectAccountRole('student')}
                      className={`min-h-[52px] rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                        accountRole === 'student'
                          ? 'border-blue-700 bg-blue-50 text-blue-950 font-semibold'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="block font-semibold">Student</span>
                      <span className="text-[11px] font-normal text-slate-500">
                        Takes class exams
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="onboard-role-teacher"
                      aria-pressed={accountRole === 'teacher'}
                      onClick={() => handleSelectAccountRole('teacher')}
                      className={`min-h-[52px] rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                        accountRole === 'teacher'
                          ? 'border-blue-700 bg-blue-50 text-blue-950 font-semibold'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="block font-semibold">Teacher</span>
                      <span className="text-[11px] font-normal text-slate-500">
                        Creates classes &amp; exams
                      </span>
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="onboard-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Full Name
                  </label>
                  <input
                    id="onboard-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={100}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Enter your full name"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                </div>

                {accountRole === 'teacher' ? (
                  <TeacherPhotoCard
                    capturedBlob={faceBlob}
                    onCaptured={(blob) => {
                      setFaceBlob(blob);
                      setFaceDescriptor(null);
                      setFaceDescriptors(null);
                      setErrorMsg(null);
                    }}
                    onClear={() => {
                      setFaceBlob(null);
                      setFaceDescriptor(null);
                      setFaceDescriptors(null);
                    }}
                    required={false}
                  />
                ) : (
                  <FaceCaptureCard
                    capturedBlob={faceBlob}
                    capturedDescriptor={faceDescriptor}
                    onCaptured={(blob, descriptor, allDescriptors) => {
                      setFaceBlob(blob);
                      setFaceDescriptor(descriptor);
                      setFaceDescriptors(allDescriptors ?? (descriptor ? [descriptor] : null));
                      setErrorMsg(null);
                    }}
                    onClear={() => {
                      setFaceBlob(null);
                      setFaceDescriptor(null);
                      setFaceDescriptors(null);
                    }}
                    required={false}
                  />
                )}

                <button
                  type="submit"
                  disabled={
                    !canSubmitProfileOnboarding({
                      name,
                      hasFacePhoto:
                        accountRole === 'teacher'
                          ? Boolean(faceBlob)
                          : Array.isArray(faceDescriptor) && faceDescriptor.length === 128,
                      requireFacePhoto: false,
                      submitting,
                    })
                  }
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
                >
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {submitting
                      ? 'Saving Account...'
                      : accountRole === 'teacher'
                        ? 'Finish Teacher Registration'
                        : 'Finish Student Registration'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleCancelOnboarding()}
                  className="w-full px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
                >
                  Use a different account
                </button>
              </form>
            ) : tab === 'login' ? (
              resetPasswordMode ? (
                <div className="space-y-5">
                  <div className="space-y-1">
                    <h2 className="font-display text-lg font-bold text-slate-900">
                      Reset Your Password
                    </h2>
                    <p className="text-xs text-slate-500">
                      Enter your account email and we will send a password reset link.
                    </p>
                  </div>

                  <form onSubmit={(e) => void handleRequestPasswordReset(e)} className="space-y-4">
                    <div>
                      <label htmlFor="reset-email" className="block text-xs font-medium text-slate-700 mb-1.5">
                        Email Address
                      </label>
                      <input
                        id="reset-email"
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="student@university.edu"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={auxSubmitting || !isSupabaseConfigured}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
                    >
                      <Mail className="h-4 w-4" aria-hidden="true" />
                      <span>{auxSubmitting ? 'Sending Reset Link...' : 'Send Reset Link'}</span>
                    </button>
                  </form>

                  <button
                    type="button"
                    onClick={() => {
                      setResetPasswordMode(false);
                      setErrorMsg(null);
                    }}
                    className="w-full px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
                  >
                    Back to Log In
                  </button>
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="space-y-1">
                    <h2 className="font-display text-lg font-bold text-slate-900">
                      Log In to FairTest
                    </h2>
                    <p className="text-xs text-slate-500">
                      Students enforce one active browser session at a time.
                    </p>
                  </div>

                  <form onSubmit={(e) => void handlePasswordLogin(e, false)} className="space-y-4">
                    <div>
                      <label htmlFor="login-email" className="block text-xs font-medium text-slate-700 mb-1.5">
                        Email Address
                      </label>
                      <input
                        id="login-email"
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="student@university.edu"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <label htmlFor="login-password" className="block text-xs font-medium text-slate-700">
                          Password
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setErrorMsg(null);
                            setStatusMsg(null);
                            setResetPasswordMode(true);
                          }}
                          className="text-xs font-medium text-blue-700 hover:underline"
                        >
                          Forgot password?
                        </button>
                      </div>
                      <input
                        id="login-password"
                        type="password"
                        required
                        minLength={6}
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Enter your password"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                      />
                    </div>

                    <button
                      type="submit"
                      data-testid="login-submit-btn"
                      disabled={submitting || !isSupabaseConfigured}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
                    >
                      <LogIn className="h-4 w-4" aria-hidden="true" />
                      <span>{submitting ? 'Logging In...' : LOGIN_LABEL}</span>
                    </button>
                  </form>
                </div>
              )
            ) : (
              <form onSubmit={handlePasswordRegister} className="space-y-4">
                <div className="space-y-1">
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    {accountRole === 'teacher'
                      ? 'Create Teacher Account'
                      : 'Create Student Account'}
                  </h2>
                  <p className="text-sm text-slate-600">
                    {accountRole === 'teacher'
                      ? 'Submit a teacher account request (profile picture optional). New accounts start in student mode until an administrator approves instructor access.'
                      : 'Create your student account now. Face registration is optional during sign-up and mandatory before starting any camera-enabled exam.'}
                  </p>
                </div>

                {serverPolicy && !serverPolicy.allow_public_registration && (
                  <div
                    role="status"
                    data-testid="registration-closed-banner"
                    className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950"
                  >
                    New public account registration is currently disabled by an administrator. Log in
                    with an existing account instead.
                  </div>
                )}

                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-slate-700">Register As</span>
                  <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Account role">
                    <button
                      type="button"
                      data-testid="register-role-student"
                      aria-pressed={accountRole === 'student'}
                      onClick={() => handleSelectAccountRole('student')}
                      className={`min-h-[52px] rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                        accountRole === 'student'
                          ? 'border-blue-700 bg-blue-50 text-blue-950 font-semibold'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="block font-semibold">Student</span>
                      <span className="text-[11px] font-normal text-slate-500">
                        Join classes &amp; take exams
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="register-role-teacher"
                      aria-pressed={accountRole === 'teacher'}
                      disabled={Boolean(serverPolicy && !serverPolicy.allow_teacher_requests)}
                      onClick={() => handleSelectAccountRole('teacher')}
                      className={`min-h-[52px] rounded-lg border px-3 py-2 text-left text-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                        accountRole === 'teacher'
                          ? 'border-blue-700 bg-blue-50 text-blue-950 font-semibold'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="block font-semibold">Teacher</span>
                      <span className="text-[11px] font-normal text-slate-500">
                        {serverPolicy && !serverPolicy.allow_teacher_requests
                          ? 'Paused by administrator'
                          : 'Manage classes & publish exams'}
                      </span>
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="reg-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Full Name
                  </label>
                  <input
                    id="reg-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={100}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={accountRole === 'teacher' ? 'Dr. Maya Patel' : 'Maya Patel'}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                </div>

                <div>
                  <label htmlFor="reg-email" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Email Address
                  </label>
                  <input
                    id="reg-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={accountRole === 'teacher' ? 'faculty@university.edu' : 'maya@university.edu'}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                </div>

                <div>
                  <label htmlFor="reg-password" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Password
                  </label>
                  <input
                    id="reg-password"
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 6 characters"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                </div>

                {accountRole === 'teacher' ? (
                  <TeacherPhotoCard
                    capturedBlob={faceBlob}
                    onCaptured={(blob) => {
                      setFaceBlob(blob);
                      setFaceDescriptor(null);
                      setFaceDescriptors(null);
                      setErrorMsg(null);
                    }}
                    onClear={() => {
                      setFaceBlob(null);
                      setFaceDescriptor(null);
                      setFaceDescriptors(null);
                    }}
                    required={false}
                  />
                ) : (
                  <FaceCaptureCard
                    capturedBlob={faceBlob}
                    capturedDescriptor={faceDescriptor}
                    onCaptured={(blob, descriptor, allDescriptors) => {
                      setFaceBlob(blob);
                      setFaceDescriptor(descriptor);
                      setFaceDescriptors(allDescriptors ?? (descriptor ? [descriptor] : null));
                      setErrorMsg(null);
                    }}
                    onClear={() => {
                      setFaceBlob(null);
                      setFaceDescriptor(null);
                      setFaceDescriptors(null);
                    }}
                    required={false}
                  />
                )}

                <button
                  type="submit"
                  data-testid="register-submit-btn"
                  disabled={
                    !isSupabaseConfigured ||
                    Boolean(serverPolicy && !serverPolicy.allow_public_registration) ||
                    !canSubmitRegistration({
                      name,
                      email,
                      password,
                      hasFacePhoto:
                        accountRole === 'teacher'
                          ? Boolean(faceBlob)
                          : Array.isArray(faceDescriptor) && faceDescriptor.length === 128,
                      requireFacePhoto: false,
                      submitting,
                    })
                  }
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
                >
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {submitting
                      ? 'Creating Account...'
                      : accountRole === 'teacher'
                        ? 'Create Teacher Account'
                        : 'Create Student Account'}
                  </span>
                </button>
              </form>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
