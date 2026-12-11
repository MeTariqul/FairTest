import {lazy, Suspense, useEffect, useRef, useState} from 'react';
import {api, setAuthToken} from './api/client';
import {AppLink} from './components/common/AppLink';
import {BrandLogo, setPortalBrandingTitle} from './components/common/BrandLogo';

const AdminDashboard = lazy(() =>
  import('./components/admin/AdminDashboard').then((m) => ({default: m.AdminDashboard})),
);
const AuthPortal = lazy(() =>
  import('./components/auth/AuthPortal').then((m) => ({default: m.AuthPortal})),
);
const StudentDashboard = lazy(() =>
  import('./components/student/StudentDashboard').then((m) => ({default: m.StudentDashboard})),
);
const TeacherDashboard = lazy(() =>
  import('./components/teacher/TeacherDashboard').then((m) => ({default: m.TeacherDashboard})),
);
import {getSupabaseClient} from './config/supabase';
import type {PublicServerPolicy, User} from './types/index';
import {
  setDisplayTimeFormat,
  setDisplayTimezone,
  type RegistrationRole,
} from './utils/examLogic';
import {
  resolveAccentTheme,
  resolvePreferredLandingPath,
} from './utils/preferences';
import {clampServerSettingsPatch, DEFAULT_SERVER_SETTINGS, toPublicServerPolicy} from './utils/rbac';
import {
  defaultPathForRole,
  isPublicRoute,
  isRouteAllowedForRole,
  parseRoute,
  resolvePageTitle,
  useAppNavigation,
} from './utils/router';

function detectRecoveryUrl(): boolean {
  if (typeof window === 'undefined') return false;
  const hash = window.location.hash || '';
  const search = window.location.search || '';
  return hash.includes('type=recovery') || search.includes('type=recovery');
}

function readInitialSearchParams(): {
  reason: 'conflict' | 'revoked' | null;
  next: string | null;
} {
  if (typeof window === 'undefined') return {reason: null, next: null};
  try {
    const params = new URLSearchParams(window.location.search || '');
    const reasonRaw = params.get('reason');
    const reason = reasonRaw === 'conflict' || reasonRaw === 'revoked' ? reasonRaw : null;
    const nextRaw = params.get('next');
    const next = nextRaw && nextRaw.startsWith('/') ? nextRaw : null;
    return {reason, next};
  } catch {
    return {reason: null, next: null};
  }
}

export default function App() {
  const initialQueryRef = useRef(readInitialSearchParams());
  const [user, setUser] = useState<User | null>(null);
  const [onboardingProfile, setOnboardingProfile] = useState<{
    name: string;
    email: string;
    requested_role?: RegistrationRole;
  } | null>(null);
  const [sessionConflict, setSessionConflict] = useState(
    () => initialQueryRef.current.reason === 'conflict',
  );
  const [sessionRevoked, setSessionRevoked] = useState(
    () => initialQueryRef.current.reason === 'revoked',
  );
  const [passwordRecoveryMode, setPasswordRecoveryMode] = useState<boolean>(() => detectRecoveryUrl());
  const [checkingSession, setCheckingSession] = useState(true);
  const [serverPolicy, setServerPolicy] = useState<PublicServerPolicy | null>(null);
  const {pathname, route, navigate} = useAppNavigation();
  const pendingRedirectRef = useRef<string | null>(initialQueryRef.current.next);
  const revalidatingRef = useRef(false);

  useEffect(() => {
    let active = true;
    api
      .getPublicServerPolicy()
      .then((policy) => {
        if (active) setServerPolicy(policy);
      })
      .catch(() => {
        // Keep fallback branding defaults
      });

    const onPolicyUpdated = (evt: Event) => {
      const custom = evt as CustomEvent<Record<string, unknown> | undefined>;
      if (custom.detail && typeof custom.detail === 'object') {
        const clamped = clampServerSettingsPatch(custom.detail, DEFAULT_SERVER_SETTINGS);
        if (clamped.ok) {
          setServerPolicy(toPublicServerPolicy(clamped.next));
          return;
        }
      }
      api
        .getPublicServerPolicy()
        .then((policy) => {
          if (active) setServerPolicy(policy);
        })
        .catch(() => {});
    };

    window.addEventListener('fairtest:policy-updated', onPolicyUpdated);
    return () => {
      active = false;
      window.removeEventListener('fairtest:policy-updated', onPolicyUpdated);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const sb = getSupabaseClient();
    const {data: authSub} = sb
      ? sb.auth.onAuthStateChange((event) => {
          if (!active) return;
          if (event === 'PASSWORD_RECOVERY') {
            setPasswordRecoveryMode(true);
            setUser(null);
            navigate('/login', true);
          } else if (event === 'SIGNED_OUT') {
            pendingRedirectRef.current = null;
            setAuthToken(null);
            setPasswordRecoveryMode(false);
            setOnboardingProfile(null);
            setSessionConflict(false);
            setUser(null);
          }
        })
      : {data: {subscription: null}};

    if (detectRecoveryUrl()) {
      setCheckingSession(false);
      return () => {
        active = false;
        authSub.subscription?.unsubscribe();
      };
    }

    api
      .session()
      .then((res) => {
        if (!active) return;
        setUser(res.user);
        setSessionConflict(Boolean(res.sessionConflict));
        setSessionRevoked(Boolean(res.sessionRevoked));
        if (res.needsOnboarding && res.onboardingProfile) {
          setOnboardingProfile(res.onboardingProfile);
        } else {
          setOnboardingProfile(null);
        }
      })
      .catch(() => {
        // Not signed in yet
      })
      .finally(() => {
        if (active) setCheckingSession(false);
      });
    return () => {
      active = false;
      authSub.subscription?.unsubscribe();
    };
  }, [navigate]);

  useEffect(() => {
    if (!user || passwordRecoveryMode) return;
    let active = true;

    async function revalidateSessionAndRole() {
      if (!active || revalidatingRef.current) return;
      revalidatingRef.current = true;
      try {
        const res = await api.session({revalidating: true});
        if (!active) return;
        if (res.sessionRevoked || res.sessionConflict) {
          pendingRedirectRef.current = null;
          setUser(null);
          setSessionConflict(Boolean(res.sessionConflict));
          setSessionRevoked(Boolean(res.sessionRevoked));
          navigate(res.sessionRevoked ? '/login?reason=revoked' : '/login?reason=conflict', true);
          return;
        }
        if (res.needsOnboarding && res.onboardingProfile) {
          setUser(null);
          setOnboardingProfile(res.onboardingProfile);
          navigate('/register', true);
          return;
        }
        if (res.user) {
          const nextUser = res.user;
          setUser((prev) => {
            if (!prev) return nextUser;
            if (
              prev.role !== nextUser.role ||
              prev.teacher_approval_status !== nextUser.teacher_approval_status ||
              prev.face_registered !== nextUser.face_registered ||
              prev.name !== nextUser.name ||
              JSON.stringify(prev.preferences) !== JSON.stringify(nextUser.preferences)
            ) {
              return nextUser;
            }
            return prev;
          });
        }
      } catch {
        // Ignore transient network failures during background revalidation
      } finally {
        revalidatingRef.current = false;
      }
    }

    const onFocus = () => {
      void revalidateSessionAndRole();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void revalidateSessionAndRole();
      }
    };
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void revalidateSessionAndRole();
      }
    }, 25_000);

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [user?.id, passwordRecoveryMode, navigate]);

  useEffect(() => {
    setDisplayTimezone(user?.preferences?.timezone || null);
    setDisplayTimeFormat(user?.preferences?.time_format || '12h');
  }, [user?.preferences?.timezone, user?.preferences?.time_format]);

  useEffect(() => {
    const portalName = (serverPolicy?.portal_title || '').trim() || 'FairTest';
    setPortalBrandingTitle(portalName);

    const root = document.documentElement;
    const accent = resolveAccentTheme(user?.preferences, serverPolicy);
    root.dataset.accent = accent;
    root.dataset.fontScale = user?.preferences?.font_scale || 'standard';
    root.dataset.reducedMotion = user?.preferences?.reduced_motion ? 'true' : 'false';
    root.dataset.compact = user?.preferences?.compact_tables ? 'true' : 'false';
  }, [
    serverPolicy,
    user?.preferences?.accent_color,
    user?.preferences?.font_scale,
    user?.preferences?.reduced_motion,
    user?.preferences?.compact_tables,
  ]);

  useEffect(() => {
    const baseTitle = resolvePageTitle(route);
    const portalName = (serverPolicy?.portal_title || '').trim();
    document.title =
      portalName && portalName !== 'FairTest'
        ? baseTitle.replace(/FairTest/g, portalName)
        : baseTitle;
  }, [route, serverPolicy?.portal_title]);

  useEffect(() => {
    if (checkingSession) return;
    if (route.kind === 'home' && !passwordRecoveryMode) {
      navigate('/', true);
      return;
    }
    if (passwordRecoveryMode) {
      if (route.kind !== 'login') {
        navigate('/login', true);
      }
      return;
    }
    if (!user) {
      if (onboardingProfile && route.kind !== 'register') {
        navigate('/register', true);
        return;
      }
      if (!isPublicRoute(route) && route.kind !== 'not_found') {
        pendingRedirectRef.current = pathname;
        const reasonQuery = sessionRevoked
          ? 'reason=revoked&'
          : sessionConflict
            ? 'reason=conflict&'
            : '';
        navigate(`/login?${reasonQuery}next=${encodeURIComponent(pathname)}`, true);
      }
      return;
    }

    if (isPublicRoute(route) && route.kind !== 'home') {
      navigate(resolvePreferredLandingPath(user.role, user.preferences), true);
      return;
    }

    if (route.kind !== 'not_found' && !isRouteAllowedForRole(route, user.role)) {
      navigate(defaultPathForRole(user.role), true);
    }
  }, [checkingSession, passwordRecoveryMode, user, onboardingProfile, route, pathname, navigate]);

  function handleAuthenticated(
    token: string,
    authenticatedUser: User,
    redirectTo?: string | null,
  ) {
    setAuthToken(token);
    setPasswordRecoveryMode(false);
    setOnboardingProfile(null);
    setSessionConflict(false);
    setSessionRevoked(false);
    setUser(authenticatedUser);
    const intended = redirectTo || pendingRedirectRef.current;
    pendingRedirectRef.current = null;
    if (intended) {
      const parsedIntended = parseRoute(intended);
      if (isRouteAllowedForRole(parsedIntended, authenticatedUser.role)) {
        navigate(intended, true);
        return;
      }
    }
    navigate(resolvePreferredLandingPath(authenticatedUser.role, authenticatedUser.preferences));
  }

  async function handlePasswordRecoveryComplete() {
    setPasswordRecoveryMode(false);
    try {
      const res = await api.session();
      setUser(res.user);
      setSessionConflict(Boolean(res.sessionConflict));
      setSessionRevoked(Boolean(res.sessionRevoked));
      if (res.needsOnboarding && res.onboardingProfile) {
        setOnboardingProfile(res.onboardingProfile);
        navigate('/register', true);
        return;
      }
      if (res.user) {
        navigate(defaultPathForRole(res.user.role), true);
      }
    } catch {
      // Fall back to login form
    }
  }

  async function handleLogout() {
    try {
      await api.logout();
    } catch {
      // Ignore network errors on sign out
    } finally {
      pendingRedirectRef.current = null;
      setAuthToken(null);
      setPasswordRecoveryMode(false);
      setOnboardingProfile(null);
      setSessionConflict(false);
      setSessionRevoked(false);
      setUser(null);
      navigate('/', true);
    }
  }

  if (checkingSession) {
    return (
      <div className="min-h-dvh bg-slate-50 flex items-center justify-center px-6">
        <p className="text-sm text-slate-500">Loading FairTest workspace...</p>
      </div>
    );
  }

  if (route.kind === 'not_found') {
    const fallbackHref = user
      ? resolvePreferredLandingPath(user.role, user.preferences)
      : '/';
    return (
      <div className="min-h-dvh bg-slate-50 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5">
          <div className="mx-auto max-w-6xl flex items-center justify-between">
            <AppLink to={fallbackHref} aria-label="FairTest Home">
              <BrandLogo />
            </AppLink>
          </div>
        </header>
        <main className="flex-1 flex items-center justify-center px-6 py-12">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-8 text-center space-y-4">
            <p className="text-xs font-mono text-slate-500 tabular-nums">404 · Page Not Found</p>
            <h1 className="font-display text-xl font-bold text-slate-900">
              This page does not exist
            </h1>
            <p className="text-sm text-slate-600">
              No route matched <span className="font-mono text-slate-800">{route.pathname}</span>.
            </p>
            <AppLink
              to={fallbackHref}
              className="inline-flex items-center justify-center px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800"
            >
              {user ? 'Dashboard' : 'Back to Home'}
            </AppLink>
          </div>
        </main>
      </div>
    );
  }

  if (!user || passwordRecoveryMode) {
    if (
      passwordRecoveryMode ||
      route.kind === 'login' ||
      route.kind === 'register' ||
      route.kind === 'admin_setup'
    ) {
      const initialTab =
        route.kind === 'register' || route.kind === 'admin_setup' ? 'register' : 'login';
      return (
        <Suspense
          fallback={
            <div className="min-h-dvh bg-slate-50 flex items-center justify-center px-6">
              <p className="text-sm text-slate-500">Loading FairTest workspace...</p>
            </div>
          }
        >
          <AuthPortal
            initialTab={initialTab}
            initialOnboarding={onboardingProfile}
            initialSessionConflict={sessionConflict}
            initialSessionRevoked={sessionRevoked}
            initialAdminSetup={route.kind === 'admin_setup'}
            initialPasswordRecovery={passwordRecoveryMode}
            onPasswordRecoveryComplete={handlePasswordRecoveryComplete}
            onBackHome={() => navigate('/')}
            onNavigate={(path) => navigate(path)}
            onAuthenticated={handleAuthenticated}
          />
        </Suspense>
      );
    }

    return (
      <div className="min-h-dvh bg-slate-50 flex items-center justify-center px-6">
        <p className="text-sm text-slate-500">Redirecting to FairTest Home...</p>
      </div>
    );
  }

  if (route.kind === 'home') {
    return (
      <div className="min-h-dvh bg-slate-50 flex items-center justify-center px-6">
        <p className="text-sm text-slate-500">Redirecting to FairTest Home...</p>
      </div>
    );
  }

  const isCompact = Boolean(user.preferences?.compact_tables);

  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-slate-50 flex items-center justify-center px-6">
          <p className="text-sm text-slate-500">Loading FairTest workspace...</p>
        </div>
      }
    >
      <div data-compact={isCompact ? 'true' : 'false'}>
        {user.role === 'admin' ? (
          <AdminDashboard
            user={user}
            route={route}
            onNavigate={navigate}
            onLogout={handleLogout}
            onUserUpdated={setUser}
          />
        ) : user.role === 'teacher' ? (
          <TeacherDashboard
            user={user}
            route={route}
            onNavigate={navigate}
            onLogout={handleLogout}
            onUserUpdated={setUser}
          />
        ) : (
          <StudentDashboard
            user={user}
            route={route}
            onNavigate={navigate}
            onLogout={handleLogout}
            onUserUpdated={setUser}
          />
        )}
      </div>
    </Suspense>
  );
}
