import type {UserRole} from '../types/index';

// Canonical user-facing terms. Use these everywhere instead of
// "Sign In"/"Sign Out"/"Create Account" variants.
export const LOGIN_LABEL = 'Log In';
export const LOGOUT_LABEL = 'Logout';
export const REGISTER_LABEL = 'Register';
export const EXAM_LABEL = 'Exam';

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Administrator',
  teacher: 'Teacher',
  student: 'Student',
};

export function dashboardLabelForRole(role?: UserRole | string | null): string {
  if (role === 'admin') return 'Admin Dashboard';
  if (role === 'teacher') return 'Teacher Dashboard';
  if (role === 'student') return 'Student Dashboard';
  return 'Dashboard';
}

export function roleLabelFor(role?: UserRole | string | null): string {
  if (role === 'admin' || role === 'teacher' || role === 'student') {
    return ROLE_LABELS[role];
  }
  return 'Student';
}

// Turns machine tokens such as "user.role_updated" or "tab_switch" into
// readable text ("User role updated" / "Tab switch") for display.
export function formatAuditToken(raw: string | null | undefined): string {
  const clean = String(raw ?? '')
    .trim()
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ');
  if (!clean) return '—';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return count === 1 ? singular : plural ?? `${singular}s`;
}
