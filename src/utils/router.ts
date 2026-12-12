import {useCallback, useEffect, useState} from 'react';
import {LOGIN_LABEL, REGISTER_LABEL} from '../config/labels';
import type {UserRole} from '../types/index';

export type AppRoute =
  | {kind: 'home'}
  | {kind: 'login'}
  | {kind: 'register'}
  | {kind: 'admin_setup'}
  | {kind: 'student_exams'}
  | {kind: 'student_classes'}
  | {kind: 'student_exam_run'; examId: string}
  | {kind: 'student_history'}
  | {kind: 'student_attempt'; attemptId: string}
  | {kind: 'student_profile'}
  | {kind: 'teacher_exams'}
  | {kind: 'teacher_classes'}
  | {kind: 'teacher_exam_questions'; examId: string}
  | {kind: 'teacher_bank'}
  | {kind: 'teacher_results'; examId: string | null; subView: 'submissions' | 'analytics'}
  | {kind: 'teacher_attempt'; attemptId: string}
  | {kind: 'teacher_mail'}
  | {kind: 'teacher_mouse_model'}
  | {kind: 'teacher_profile'}
  | {kind: 'admin_users'}
  | {kind: 'admin_user_profile'; userId: string}
  | {kind: 'admin_classes'}
  | {kind: 'admin_exams'}
  | {kind: 'admin_exam_questions'; examId: string}
  | {kind: 'admin_bank'}
  | {kind: 'admin_results'; examId: string | null; subView: 'submissions' | 'analytics'}
  | {kind: 'admin_attempt'; attemptId: string}
  | {kind: 'admin_mail'}
  | {kind: 'admin_mouse_model'}
  | {kind: 'admin_audit'}
  | {kind: 'admin_server'}
  | {kind: 'admin_profile'}
  | {kind: 'not_found'; pathname: string};

const NAV_EVENT = 'fairtest:navigate';

export function normalizePathname(pathname: string): string {
  const clean = pathname.split('?')[0].split('#')[0].trim();
  if (!clean || clean === '/') return '/';
  return clean.replace(/\/+$/, '') || '/';
}

function parseResourceId(segment: string, maxLength = 128): string | null {
  if (!segment || segment.length > maxLength) return null;
  if (!/^[a-zA-Z0-9_-]+$/.test(segment)) return null;
  return segment;
}

export type PageGroup = 'home' | 'auth' | 'student' | 'teacher' | 'admin' | 'info' | 'not_found';

export function getPageGroupForPath(pathname: string): PageGroup {
  const path = normalizePathname(pathname);
  if (path === '/' || path === '/index.html') return 'home';
  if (
    path === '/login' ||
    path === '/login.html' ||
    path === '/register' ||
    path === '/register.html' ||
    path === '/admin-setup' ||
    path === '/admin-setup.html'
  ) {
    return 'auth';
  }
  if (
    path === '/overview' ||
    path === '/overview.html' ||
    path === '/comparison' ||
    path === '/comparison.html' ||
    path === '/privacy' ||
    path === '/privacy.html' ||
    path === '/proctoring-rules' ||
    path === '/proctoring-rules.html' ||
    path === '/architecture' ||
    path === '/architecture.html' ||
    path === '/system-status' ||
    path === '/system-status.html' ||
    path === '/help' ||
    path === '/help.html' ||
    path === '/offline' ||
    path === '/offline.html'
  ) {
    return 'info';
  }
  if (path === '/student' || path === '/student.html' || path.startsWith('/student/')) {
    return 'student';
  }
  if (path === '/teacher' || path === '/teacher.html' || path.startsWith('/teacher/')) {
    return 'teacher';
  }
  if (path === '/admin' || path === '/admin.html' || path.startsWith('/admin/')) {
    return 'admin';
  }
  return 'not_found';
}

export function resolveHtmlEntryForPath(pathname: string): {
  file: string;
  status: number;
} {
  const path = normalizePathname(pathname);
  if (path === '/' || path === '/index.html') return {file: 'index.html', status: 200};
  if (path === '/login' || path === '/login.html') return {file: 'pages/auth/login.html', status: 200};
  if (path === '/register' || path === '/register.html') {
    return {file: 'pages/auth/register.html', status: 200};
  }
  if (path === '/admin-setup' || path === '/admin-setup.html') {
    return {file: 'pages/auth/admin-setup.html', status: 200};
  }
  if (path === '/overview' || path === '/overview.html') {
    return {file: 'pages/info/overview.html', status: 200};
  }
  if (path === '/comparison' || path === '/comparison.html') {
    return {file: 'pages/info/comparison.html', status: 200};
  }
  if (path === '/privacy' || path === '/privacy.html') {
    return {file: 'pages/info/privacy.html', status: 200};
  }
  if (path === '/proctoring-rules' || path === '/proctoring-rules.html') {
    return {file: 'pages/info/proctoring-rules.html', status: 200};
  }
  if (path === '/architecture' || path === '/architecture.html') {
    return {file: 'pages/info/architecture.html', status: 200};
  }
  if (path === '/system-status' || path === '/system-status.html') {
    return {file: 'pages/info/system-status.html', status: 200};
  }
  if (path === '/help' || path === '/help.html') return {file: 'pages/info/help.html', status: 200};
  if (path === '/offline' || path === '/offline.html') {
    return {file: 'pages/system/offline.html', status: 200};
  }
  if (path === '/student' || path === '/student.html' || path.startsWith('/student/')) {
    return {file: 'pages/portals/student.html', status: 200};
  }
  if (path === '/teacher' || path === '/teacher.html' || path.startsWith('/teacher/')) {
    return {file: 'pages/portals/teacher.html', status: 200};
  }
  if (path === '/admin' || path === '/admin.html' || path.startsWith('/admin/')) {
    return {file: 'pages/portals/admin.html', status: 200};
  }
  return {file: 'pages/system/404.html', status: 404};
}

export function parseRoute(pathname: string): AppRoute {
  const path = normalizePathname(pathname);
  if (path === '/' || path === '/index.html') return {kind: 'home'};
  if (path === '/login' || path === '/login.html') return {kind: 'login'};
  if (path === '/register' || path === '/register.html') return {kind: 'register'};
  if (path === '/admin-setup' || path === '/admin-setup.html') return {kind: 'admin_setup'};
  if (path === '/student.html') return {kind: 'student_exams'};
  if (path === '/teacher.html') return {kind: 'teacher_exams'};
  if (path === '/admin.html') return {kind: 'admin_users'};

  const parts = path.slice(1).split('/');
  const [root, second, third, fourth] = parts;

  if (root === 'student') {
    if (!second || second === 'exams') {
      if (parts.length === 1 || (parts.length === 2 && second === 'exams')) {
        return {kind: 'student_exams'};
      }
      if (parts.length === 3 && second === 'exams') {
        const examId = parseResourceId(third);
        if (examId !== null) return {kind: 'student_exam_run', examId};
      }
    }
    if (parts.length === 2 && second === 'classes') return {kind: 'student_classes'};
    if (parts.length === 2 && second === 'history') return {kind: 'student_history'};
    if (parts.length === 3 && second === 'attempts') {
      const attemptId = parseResourceId(third, 260);
      if (attemptId !== null) return {kind: 'student_attempt', attemptId};
    }
    if (parts.length === 2 && second === 'profile') return {kind: 'student_profile'};
    return {kind: 'not_found', pathname: path};
  }

  if (root === 'teacher') {
    if (!second || (parts.length === 2 && second === 'exams')) {
      return {kind: 'teacher_exams'};
    }
    if (parts.length === 2 && second === 'classes') return {kind: 'teacher_classes'};
    if (parts.length === 4 && second === 'exams' && fourth === 'questions') {
      const examId = parseResourceId(third);
      if (examId !== null) return {kind: 'teacher_exam_questions', examId};
    }
    if (parts.length === 2 && second === 'bank') return {kind: 'teacher_bank'};
    if (second === 'results') {
      if (parts.length === 2) {
        return {kind: 'teacher_results', examId: null, subView: 'submissions'};
      }
      if (parts.length === 3) {
        const examId = parseResourceId(third);
        if (examId !== null) {
          return {kind: 'teacher_results', examId, subView: 'submissions'};
        }
      }
      if (parts.length === 4 && fourth === 'analytics') {
        const examId = parseResourceId(third);
        if (examId !== null) {
          return {kind: 'teacher_results', examId, subView: 'analytics'};
        }
      }
    }
    if (parts.length === 3 && second === 'attempts') {
      const attemptId = parseResourceId(third, 260);
      if (attemptId !== null) return {kind: 'teacher_attempt', attemptId};
    }
    if (parts.length === 2 && second === 'mail') return {kind: 'teacher_mail'};
    if (parts.length === 2 && second === 'mouse-model') return {kind: 'teacher_mouse_model'};
    if (parts.length === 2 && second === 'profile') return {kind: 'teacher_profile'};
    return {kind: 'not_found', pathname: path};
  }

  if (root === 'admin') {
    if (!second || (parts.length === 2 && second === 'users')) {
      return {kind: 'admin_users'};
    }
    if (parts.length === 3 && second === 'users') {
      const userId = parseResourceId(third);
      if (userId !== null) return {kind: 'admin_user_profile', userId};
    }
    if (parts.length === 2 && second === 'classes') return {kind: 'admin_classes'};
    if (parts.length === 2 && second === 'exams') return {kind: 'admin_exams'};
    if (parts.length === 4 && second === 'exams' && fourth === 'questions') {
      const examId = parseResourceId(third);
      if (examId !== null) return {kind: 'admin_exam_questions', examId};
    }
    if (parts.length === 2 && second === 'bank') return {kind: 'admin_bank'};
    if (second === 'results') {
      if (parts.length === 2) {
        return {kind: 'admin_results', examId: null, subView: 'submissions'};
      }
      if (parts.length === 3) {
        const examId = parseResourceId(third);
        if (examId !== null) {
          return {kind: 'admin_results', examId, subView: 'submissions'};
        }
      }
      if (parts.length === 4 && fourth === 'analytics') {
        const examId = parseResourceId(third);
        if (examId !== null) {
          return {kind: 'admin_results', examId, subView: 'analytics'};
        }
      }
    }
    if (parts.length === 3 && second === 'attempts') {
      const attemptId = parseResourceId(third, 260);
      if (attemptId !== null) return {kind: 'admin_attempt', attemptId};
    }
    if (parts.length === 2 && second === 'mail') return {kind: 'admin_mail'};
    if (parts.length === 2 && second === 'mouse-model') return {kind: 'admin_mouse_model'};
    if (parts.length === 2 && second === 'audit') return {kind: 'admin_audit'};
    if (parts.length === 2 && second === 'server') return {kind: 'admin_server'};
    if (parts.length === 2 && second === 'profile') return {kind: 'admin_profile'};
    return {kind: 'not_found', pathname: path};
  }

  return {kind: 'not_found', pathname: path};
}

export function buildRoutePath(route: AppRoute): string {
  switch (route.kind) {
    case 'home':
      return '/';
    case 'login':
      return '/login';
    case 'register':
      return '/register';
    case 'admin_setup':
      return '/admin-setup';
    case 'student_exams':
      return '/student/exams';
    case 'student_classes':
      return '/student/classes';
    case 'student_exam_run':
      return `/student/exams/${route.examId}`;
    case 'student_history':
      return '/student/history';
    case 'student_attempt':
      return `/student/attempts/${route.attemptId}`;
    case 'student_profile':
      return '/student/profile';
    case 'teacher_exams':
      return '/teacher/exams';
    case 'teacher_classes':
      return '/teacher/classes';
    case 'teacher_exam_questions':
      return `/teacher/exams/${route.examId}/questions`;
    case 'teacher_bank':
      return '/teacher/bank';
    case 'teacher_results':
      if (route.examId === null) return '/teacher/results';
      return route.subView === 'analytics'
        ? `/teacher/results/${route.examId}/analytics`
        : `/teacher/results/${route.examId}`;
    case 'teacher_attempt':
      return `/teacher/attempts/${route.attemptId}`;
    case 'teacher_mail':
      return '/teacher/mail';
    case 'teacher_mouse_model':
      return '/teacher/mouse-model';
    case 'teacher_profile':
      return '/teacher/profile';
    case 'admin_users':
      return '/admin/users';
    case 'admin_user_profile':
      return `/admin/users/${route.userId}`;
    case 'admin_classes':
      return '/admin/classes';
    case 'admin_exams':
      return '/admin/exams';
    case 'admin_exam_questions':
      return `/admin/exams/${route.examId}/questions`;
    case 'admin_bank':
      return '/admin/bank';
    case 'admin_results':
      if (route.examId === null) return '/admin/results';
      return route.subView === 'analytics'
        ? `/admin/results/${route.examId}/analytics`
        : `/admin/results/${route.examId}`;
    case 'admin_attempt':
      return `/admin/attempts/${route.attemptId}`;
    case 'admin_mail':
      return '/admin/mail';
    case 'admin_mouse_model':
      return '/admin/mouse-model';
    case 'admin_audit':
      return '/admin/audit';
    case 'admin_server':
      return '/admin/server';
    case 'admin_profile':
      return '/admin/profile';
    case 'not_found':
      return route.pathname;
  }
}

export function defaultPathForRole(role: UserRole): string {
  if (role === 'admin') return '/admin/users';
  if (role === 'teacher') return '/teacher/exams';
  return '/student/exams';
}

export function isPublicRoute(route: AppRoute): boolean {
  return (
    route.kind === 'home' ||
    route.kind === 'login' ||
    route.kind === 'register' ||
    route.kind === 'admin_setup'
  );
}

export function isRouteAllowedForRole(route: AppRoute, role: UserRole): boolean {
  if (role === 'student') {
    return (
      route.kind === 'student_exams' ||
      route.kind === 'student_classes' ||
      route.kind === 'student_exam_run' ||
      route.kind === 'student_history' ||
      route.kind === 'student_attempt' ||
      route.kind === 'student_profile'
    );
  }
  if (role === 'teacher') {
    return (
      route.kind === 'teacher_exams' ||
      route.kind === 'teacher_classes' ||
      route.kind === 'teacher_exam_questions' ||
      route.kind === 'teacher_bank' ||
      route.kind === 'teacher_results' ||
      route.kind === 'teacher_attempt' ||
      route.kind === 'teacher_mail' ||
      route.kind === 'teacher_mouse_model' ||
      route.kind === 'teacher_profile'
    );
  }
  return (
    route.kind === 'admin_users' ||
    route.kind === 'admin_classes' ||
    route.kind === 'admin_exams' ||
    route.kind === 'admin_exam_questions' ||
    route.kind === 'admin_bank' ||
    route.kind === 'admin_results' ||
    route.kind === 'admin_attempt' ||
    route.kind === 'admin_mail' ||
    route.kind === 'admin_mouse_model' ||
    route.kind === 'admin_audit' ||
    route.kind === 'admin_server' ||
    route.kind === 'admin_profile' ||
    route.kind === 'admin_user_profile'
  );
}

export function resolvePageTitle(route: AppRoute): string {
  switch (route.kind) {
    case 'home':
      return 'FairTest — Virtual Exam & Integrity System';
    case 'login':
      return `${LOGIN_LABEL} — FairTest`;
    case 'register':
      return `${REGISTER_LABEL} — FairTest`;
    case 'admin_setup':
      return 'Admin Setup — FairTest';
    case 'student_exams':
      return 'Available Exams — FairTest Student Portal';
    case 'student_classes':
      return 'My Classes — FairTest Student Portal';
    case 'student_exam_run':
      return `Exam Session #${route.examId} — FairTest`;
    case 'student_history':
      return 'Exam History — FairTest Student Portal';
    case 'student_attempt':
      return `Attempt Result #${route.attemptId} — FairTest`;
    case 'student_profile':
      return 'Profile & Settings — FairTest Student Portal';
    case 'teacher_exams':
      return 'Exams & Questions — FairTest Teacher Workspace';
    case 'teacher_classes':
      return 'Classes & Cohorts — FairTest Teacher Workspace';
    case 'teacher_exam_questions':
      return `Edit Exam #${route.examId} Questions — FairTest`;
    case 'teacher_bank':
      return 'Question Bank — FairTest Teacher Workspace';
    case 'teacher_results':
      return route.subView === 'analytics'
        ? 'Question Analytics — FairTest Teacher Workspace'
        : 'Results & Reports — FairTest Teacher Workspace';
    case 'teacher_attempt':
      return `Cheat Report #${route.attemptId} — FairTest`;
    case 'teacher_mail':
      return 'Mail Center — FairTest Teacher Workspace';
    case 'teacher_mouse_model':
      return 'Mouse Behavior AI Model — FairTest Teacher Workspace';
    case 'teacher_profile':
      return 'Profile & Settings — FairTest Teacher Workspace';
    case 'admin_users':
      return 'Users & Roles — FairTest Admin Console';
    case 'admin_classes':
      return 'All Classes — FairTest Admin Console';
    case 'admin_exams':
      return 'All Exams — FairTest Admin Console';
    case 'admin_exam_questions':
      return `Edit Exam #${route.examId} Questions — FairTest Admin`;
    case 'admin_bank':
      return 'Question Bank — FairTest Admin Console';
    case 'admin_results':
      return route.subView === 'analytics'
        ? 'Question Analytics — FairTest Admin Console'
        : 'Results & Reports — FairTest Admin Console';
    case 'admin_attempt':
      return `Cheat Report #${route.attemptId} — FairTest Admin`;
    case 'admin_mail':
      return 'Mail Center — FairTest Admin Console';
    case 'admin_mouse_model':
      return 'Mouse Behavior AI Model — FairTest Admin Console';
    case 'admin_audit':
      return 'Audit Log — FairTest Admin Console';
    case 'admin_server':
      return 'Server Management — FairTest Admin Console';
    case 'admin_profile':
      return 'Profile & Settings — FairTest Admin Console';
    case 'admin_user_profile':
      return 'User Profile — FairTest Admin Console';
    case 'not_found':
      return 'Page Not Found — FairTest';
  }
}

export function navigateTo(path: string, replace: boolean = false): void {
  if (typeof window === 'undefined') return;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (current === path) return;

  const activePageGroup = (
    window as unknown as {__FAIRTEST_PAGE_GROUP__?: PageGroup}
  ).__FAIRTEST_PAGE_GROUP__;
  const targetGroup = getPageGroupForPath(path);

  if (
    activePageGroup &&
    (targetGroup === 'home' ||
      targetGroup === 'info' ||
      targetGroup === 'not_found' ||
      targetGroup !== activePageGroup)
  ) {
    if (replace) {
      window.location.replace(path);
    } else {
      window.location.assign(path);
    }
    return;
  }

  if (replace) {
    window.history.replaceState(null, '', path);
  } else {
    window.history.pushState(null, '', path);
  }
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function useAppNavigation() {
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/',
  );

  useEffect(() => {
    const sync = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener('popstate', sync);
    window.addEventListener(NAV_EVENT, sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener(NAV_EVENT, sync);
    };
  }, []);

  const route = parseRoute(pathname);

  const navigate = useCallback((to: string, replace = false) => {
    navigateTo(to, replace);
  }, []);

  return {pathname, route, navigate};
}
