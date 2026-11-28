import {useEffect, useRef, useState} from 'react';
import {api, setAuthToken} from './api/client';
import {AdminDashboard} from './components/AdminDashboard';
import {AppLink} from './components/AppLink';
import {AuthPortal} from './components/AuthPortal';
import {BrandLogo} from './components/BrandLogo';
import {HomePage} from './components/HomePage';
import {StudentDashboard} from './components/StudentDashboard';
import {TeacherDashboard} from './components/TeacherDashboard';
import type {User} from './types';
import {setDisplayTimezone, type RegistrationRole} from './utils/examLogic';
import {
  defaultPathForRole,
  isPublicRoute,
  isRouteAllowedForRole,
  parseRoute,
  resolvePageTitle,
  useAppNavigation,
} from './utils/router';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [onboardingProfile, setOnboardingProfile] = useState<{
    name: string;
    email: string;
    requested_role?: RegistrationRole;
  } | null>(null);
  const [sessionConflict, setSessionConflict] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const {pathname, route, navigate} = useAppNavigation();
  const pendingRedirectRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .session()
      .then((res) => {
        if (!active) return;
        setUser(res.user);
        setSessionConflict(Boolean(res.sessionConflict));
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
    };
  }, []);

  useEffect(() => {
    setDisplayTimezone(user?.preferences?.timezone || null);
  }, [user?.preferences?.timezone]);

  useEffect(() => {
    document.title = resolvePageTitle(route);
  }, [route]);

  useEffect(() => {
    if (checkingSession) return;
    if (!user) {
      if (onboardingProfile && route.kind !== 'register') {
        navigate('/register', true);
        return;
      }
      if (!isPublicRoute(route) && route.kind !== 'not_found') {
        pendingRedirectRef.current = pathname;
        navigate('/login', true);
      }
      return;
    }

    if (isPublicRoute(route)) {
      navigate(defaultPathForRole(user.role), true);
      return;
    }

    if (route.kind !== 'not_found' && !isRouteAllowedForRole(route, user.role)) {
      navigate(defaultPathForRole(user.role), true);
    }
  }, [checkingSession, user, onboardingProfile, route, pathname, navigate]);

  function handleAuthenticated(
    token: string,
    authenticatedUser: User,
    redirectTo?: string | null,
  ) {
    setAuthToken(token);
    setOnboardingProfile(null);
    setSessionConflict(false);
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
    navigate(defaultPathForRole(authenticatedUser.role));
  }

  async function handleLogout() {
    try {
      await api.logout();
    } catch {
      // Ignore network errors on sign out
    } finally {
      pendingRedirectRef.current = null;
      setAuthToken(null);
      setOnboardingProfile(null);
      setSessionConflict(false);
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
    const fallbackHref = user ? defaultPathForRole(user.role) : '/';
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
              {user ? 'Return to Workspace' : 'Back to Home'}
            </AppLink>
          </div>
        </main>
      </div>
    );
  }

  if (!user) {
    if (
      route.kind === 'login' ||
      route.kind === 'join' ||
      route.kind === 'register' ||
      route.kind === 'admin_setup'
    ) {
      const initialTab =
        route.kind === 'register' ? 'register' : route.kind === 'join' ? 'class_login' : 'login';
      return (
        <AuthPortal
          initialTab={initialTab}
          initialOnboarding={onboardingProfile}
          initialSessionConflict={sessionConflict}
          onBackHome={() => navigate('/')}
          onNavigate={(path) => navigate(path)}
          onAuthenticated={handleAuthenticated}
        />
      );
    }

    return (
      <HomePage
        onOpenPortal={(preferredTab = 'login') => {
          navigate(
            preferredTab === 'register'
              ? '/register'
              : preferredTab === 'class_login'
                ? '/join'
                : '/login',
          );
        }}
      />
    );
  }

  const isCompact = Boolean(user.preferences?.compact_tables);

  return (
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
  );
}
