import {useCallback, useEffect, useState} from 'react';
import type {UserRole} from '../types';

export type AppRoute =
  | {kind: 'home'}
  | {kind: 'login'}
  | {kind: 'join'}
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
  | {kind: 'teacher_profile'}
  | {kind: 'admin_users'}
  | {kind: 'admin_classes'}
  | {kind: 'admin_exams'}
  | {kind: 'admin_exam_questions'; examId: string}
  | {kind: 'admin_bank'}
  | {kind: 'admin_results'; examId: string | null; subView: 'submissions' | 'analytics'}
  | {kind: 'admin_attempt'; attemptId: string}
  | {kind: 'admin_audit'}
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

export function parseRoute(pathname: string): AppRoute {
  const path = normalizePathname(pathname);
  if (path === '/') return {kind: 'home'};
  if (path === '/login') return {kind: 'login'};
  if (path === '/join') return {kind: 'join'};
  if (path === '/register') return {kind: 'register'};
  if (path === '/admin-setup') return {kind: 'admin_setup'};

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
    if (parts.length === 2 && second === 'profile') return {kind: 'teacher_profile'};
    return {kind: 'not_found', pathname: path};
  }

  if (root === 'admin') {
    if (!second || (parts.length === 2 && second === 'users')) {
      return {kind: 'admin_users'};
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
    if (parts.length === 2 && second === 'audit') return {kind: 'admin_audit'};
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
    case 'join':
      return '/join';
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
    case 'teacher_profile':
      return '/teacher/profile';
    case 'admin_users':
      return '/admin/users';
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
    case 'admin_audit':
      return '/admin/audit';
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
    route.kind === 'join' ||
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
    route.kind === 'admin_audit' ||
    route.kind === 'admin_profile'
  );
}

export function resolvePageTitle(route: AppRoute): string {
  switch (route.kind) {
    case 'home':
      return 'FairTest — Virtual Exam & Integrity System';
    case 'login':
      return 'Sign In — FairTest';
    case 'join':
      return 'Join Exam with ID & Code — FairTest';
    case 'register':
      return 'Create Account — FairTest';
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
    case 'admin_audit':
      return 'Audit Log — FairTest Admin Console';
    case 'admin_profile':
      return 'Profile & Settings — FairTest Admin Console';
    case 'not_found':
      return 'Page Not Found — FairTest';
  }
}

export function navigateTo(path: string, replace: boolean = false): void {
  if (typeof window === 'undefined') return;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (current === path) return;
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
