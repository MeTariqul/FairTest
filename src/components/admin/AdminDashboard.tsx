import {
  AlertTriangle,
  BarChart3,
  BookMarked,
  BookOpen,
  CheckCircle2,
  ClipboardList,
  Download,
  GraduationCap,
  Mail,
  MousePointer2,
  Search,
  Server,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserCog,
  Users,
} from 'lucide-react';
import {useCallback, useEffect, useState} from 'react';
import {api} from '../../api/client';
import {LOGOUT_LABEL, formatAuditToken, pluralize} from '../../config/labels';
import type {AuditLogEntry, Exam, PublicServerPolicy, User, UserRole} from '../../types/index';
import {formatDateTime} from '../../utils/examLogic';
import {
  computeAdminUserSummary,
  filterAdminUsers,
  type AdminUserFilter,
} from '../../utils/rbac';
import type {AppRoute} from '../../utils/router';
import {AdminServerPanel} from './AdminServerPanel';
import {AppLink} from '../common/AppLink';
import {BrandLogo} from '../common/BrandLogo';
import {ConfirmActionDialog} from '../common/ConfirmActionDialog';
import {MailCenterPanel} from '../panels/MailCenterPanel';
import {MouseBehaviorModelPanel} from '../panels/MouseBehaviorModelPanel';
import {ProfileSettingsPanel} from '../panels/ProfileSettingsPanel';
import {TeacherWorkspacePanels, type TeacherTab} from '../teacher/TeacherDashboard';

type AdminTab =
  | 'users'
  | 'server'
  | 'classes'
  | 'exams'
  | 'bank'
  | 'results'
  | 'mail'
  | 'mouse_model'
  | 'audit'
  | 'profile'
  | 'user_profile';

export function AdminDashboard({
  user,
  route,
  onNavigate,
  onLogout,
  onUserUpdated,
}: {
  user: User;
  route: AppRoute;
  onNavigate: (path: string, replace?: boolean) => void;
  onLogout: () => void;
  onUserUpdated: (updated: User) => void;
}) {
  const tab: AdminTab =
    route.kind === 'admin_server'
      ? 'server'
      : route.kind === 'admin_classes'
        ? 'classes'
        : route.kind === 'admin_exams' || route.kind === 'admin_exam_questions'
          ? 'exams'
          : route.kind === 'admin_bank'
            ? 'bank'
            : route.kind === 'admin_results' || route.kind === 'admin_attempt'
              ? 'results'
              : route.kind === 'admin_mail'
                ? 'mail'
                : route.kind === 'admin_mouse_model'
                  ? 'mouse_model'
                  : route.kind === 'admin_audit'
                    ? 'audit'
                    : route.kind === 'admin_profile'
                      ? 'profile'
                      : route.kind === 'admin_user_profile'
                        ? 'user_profile'
                        : 'users';

  const routeQuestionExamId =
    route.kind === 'admin_exam_questions' ? route.examId : null;
  const routeResultExamId = route.kind === 'admin_results' ? route.examId : null;
  const routeResultsSubView =
    route.kind === 'admin_results' ? route.subView : 'submissions';
  const routeInspectAttemptId =
    route.kind === 'admin_attempt' ? route.attemptId : null;

  const [users, setUsers] = useState<User[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [serverPolicy, setServerPolicy] = useState<PublicServerPolicy | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [chainValid, setChainValid] = useState<boolean | null>(null);
  const [verifiedCount, setVerifiedCount] = useState<number>(0);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<AdminUserFilter>('all');
  const [logSearch, setLogSearch] = useState('');
  const [confirmAction, setConfirmAction] = useState<
    | {kind: 'delete_user'; user: User}
    | {kind: 'revoke_session'; user: User}
    | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [verifyingUserId, setVerifyingUserId] = useState<string | null>(null);
  const [reviewingUserId, setReviewingUserId] = useState<string | null>(null);
  const [userActionNotice, setUserActionNotice] = useState<string | null>(null);
  const [selectedUserProfile, setSelectedUserProfile] = useState<User | null>(null);


  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    setError(null);
    try {
      const [userRes, examRes, policyRes] = await Promise.all([
        api.listUsers(),
        api.listExams(),
        api.getPublicServerPolicy().catch(() => null),
      ]);
      setUsers(userRes.users);
      setExams(examRes.exams);
      if (policyRes) setServerPolicy(policyRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load users');
    } finally {
      setLoadingUsers(false);
    }
  }, []);

  const loadAuditLogs = useCallback(async () => {
    setLoadingLogs(true);
    setError(null);
    try {
      const res = await api.listAuditLogs();
      setAuditLogs(res.logs);
      setChainValid(res.chain_valid);
      setVerifiedCount(res.verified_count);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load audit logs');
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'users') {
      loadUsers();
    } else if (tab === 'audit') {
      loadAuditLogs();
    } else if (tab === 'user_profile' && route.kind === 'admin_user_profile') {
      const userId = route.userId;
      const existing = users.find((u) => u.id === userId);
      if (existing) {
        setSelectedUserProfile(existing);
      } else {
        api.listUsers().then((res) => {
          const found = res.users.find((u) => u.id === userId);
          if (found) setSelectedUserProfile(found);
        }).catch(() => {});
      }
    }
  }, [tab, loadUsers, loadAuditLogs, route]);

  async function handleRoleChange(targetId: string, role: UserRole) {
    setError(null);
    setUserActionNotice(null);
    try {
      const res = await api.updateUserRole(targetId, role);
      setUsers((prev) => prev.map((u) => (u.id === targetId ? res.user : u)));
      if (selectedUserProfile?.id === targetId) {
        setSelectedUserProfile(res.user);
      }
      setUserActionNotice(`Updated ${res.user.name} role to ${res.user.role}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Role update failed');
    }
  }

  async function handleRevokeSession(targetId: string) {
    setConfirmBusy(true);
    setConfirmError(null);
    setError(null);
    try {
      await api.revokeUserSession(targetId);
      setUsers((prev) => prev.map((u) => (u.id === targetId ? {...u, active_sessions: 0} : u)));
      if (selectedUserProfile?.id === targetId) {
        setSelectedUserProfile((prev) => prev ? {...prev, active_sessions: 0} : null);
      }
      setConfirmAction(null);
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : 'Failed to revoke session');
    } finally {
      setConfirmBusy(false);
    }
  }

  async function handleDeleteUser(targetId: string) {
    setConfirmBusy(true);
    setConfirmError(null);
    setError(null);
    try {
      await api.deleteUser(targetId);
      setUsers((prev) => prev.filter((u) => u.id !== targetId));
      if (selectedUserProfile?.id === targetId) {
        setSelectedUserProfile(null);
      }
      setConfirmAction(null);
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : 'Failed to delete user');
    } finally {
      setConfirmBusy(false);
    }
  }

  async function handleVerifyUserEmail(targetUser: User) {
    setVerifyingUserId(targetUser.id);
    setError(null);
    setUserActionNotice(null);
    try {
      await api.confirmUserEmail(targetUser.id);
      setUsers((prev) =>
        prev.map((u) => (u.id === targetUser.id ? {...u, email_confirmed: true} : u)),
      );
      if (selectedUserProfile?.id === targetUser.id) {
        setSelectedUserProfile((prev) => prev ? {...prev, email_confirmed: true} : null);
      }
      setUserActionNotice(`Email verified for ${targetUser.name} (${targetUser.email}). They can now sign in.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to confirm user email');
    } finally {
      setVerifyingUserId(null);
    }
  }

  async function handleReviewTeacherRequest(targetUser: User, approve: boolean) {
    setReviewingUserId(targetUser.id);
    setError(null);
    setUserActionNotice(null);
    try {
      const res = await api.reviewTeacherRequest(targetUser.id, approve);
      setUsers((prev) => prev.map((u) => (u.id === targetUser.id ? res.user : u)));
      if (selectedUserProfile?.id === targetUser.id) {
        setSelectedUserProfile(res.user);
      }
      setUserActionNotice(
        approve
          ? `Approved teacher access for ${targetUser.name} (${targetUser.email}).`
          : `Rejected teacher access request for ${targetUser.name} (${targetUser.email}).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to review teacher request');
    } finally {
      setReviewingUserId(null);
    }
  }

  const adminCount = users.filter((u) => u.role === 'admin').length;

  async function handleExportAuditCsv() {
    setError(null);
    try {
      const blob = await api.downloadAuditLogCsv();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fairtest_audit_log_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export audit log CSV');
    }
  }

  const userSummary = computeAdminUserSummary(users);
  const totalActiveSessions = users.reduce(
    (sum, u) => sum + (u.role === 'student' ? (u.active_sessions ?? 0) : 0),
    0,
  );
  const totalAttempts = exams.reduce((sum, ex) => sum + (ex.attempt_count ?? 0), 0);

  const filteredUsers = filterAdminUsers(users, userSearch, roleFilter);

  const normalizedLogSearch = logSearch.trim().toLowerCase();
  const filteredLogs = normalizedLogSearch
    ? auditLogs.filter(
        (log) =>
          log.actor_name.toLowerCase().includes(normalizedLogSearch) ||
          log.action.toLowerCase().includes(normalizedLogSearch) ||
          log.detail.toLowerCase().includes(normalizedLogSearch) ||
          log.target_type.toLowerCase().includes(normalizedLogSearch),
      )
    : auditLogs;

  const breadcrumbLabel =
    tab === 'users'
      ? 'Users & Roles'
      : tab === 'server'
        ? 'Server Management'
        : tab === 'classes'
          ? 'All Classes'
          : tab === 'exams'
            ? 'All Exams'
            : tab === 'bank'
              ? 'Question Bank'
              : tab === 'results'
                ? 'Results & Analytics'
                : tab === 'mail'
                  ? 'Mail Center'
                  : tab === 'mouse_model'
                    ? 'Mouse Behavior AI'
                    : tab === 'audit'
                      ? 'Audit Log'
                      : tab === 'user_profile'
                        ? 'User Profile'
                        : 'Profile & Settings';

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      <aside className="no-print lg:sticky lg:top-0 lg:h-dvh lg:w-60 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col justify-between shrink-0">
        <div className="p-4 sm:p-5 space-y-4 lg:space-y-6">
          <div className="flex items-center justify-between lg:block">
            <AppLink to="/admin/users" aria-label="Admin Console Home">
              <BrandLogo />
            </AppLink>
            <button
              type="button"
              onClick={onLogout}
              className="lg:hidden min-h-[40px] px-3.5 py-1.5 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              {LOGOUT_LABEL}
            </button>
          </div>

          <nav className="flex lg:flex-col gap-1 overflow-x-auto pb-1 lg:pb-0" aria-label="Admin navigation">
            <span className="hidden lg:block px-3 pt-1 pb-1.5 text-[11px] font-medium text-slate-400">
              Governance
            </span>
            <AppLink
              to="/admin/users"
              aria-current={tab === 'users' ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-3 h-10 lg:h-9 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'users'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Users className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Users &amp; Roles</span>
            </AppLink>
            <AppLink
              to="/admin/audit"
              aria-current={tab === 'audit' ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-3 h-10 lg:h-9 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'audit'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <ClipboardList className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Audit Log</span>
            </AppLink>
            <AppLink
              to="/admin/server"
              aria-current={tab === 'server' ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-3 h-10 lg:h-9 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'server'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Server className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Server Management</span>
            </AppLink>

            <span className="hidden lg:block px-3 pt-4 pb-1.5 text-[11px] font-medium text-slate-400">
              Assessment
            </span>
            <AppLink
              to="/admin/classes"
              aria-current={tab === 'classes' ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-3 h-10 lg:h-9 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'classes'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <GraduationCap className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Classes</span>
            </AppLink>
            <AppLink
              to="/admin/exams"
              aria-current={tab === 'exams' ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-3 h-10 lg:h-9 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'exams'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>All Exams</span>
            </AppLink>
            <AppLink
              to="/admin/bank"
              aria-current={tab === 'bank' ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-3 h-10 lg:h-9 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'bank'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <BookMarked className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Question Bank</span>
            </AppLink>
            <AppLink
              to="/admin/results"
              aria-current={tab === 'results' ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-3 h-10 lg:h-9 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'results'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <BarChart3 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Results &amp; Analytics</span>
            </AppLink>
            <AppLink
              to="/admin/mail"
              aria-current={tab === 'mail' ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-3 h-10 lg:h-9 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'mail'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Mail Center</span>
            </AppLink>
            <AppLink
              to="/admin/mouse-model"
              aria-current={tab === 'mouse_model' ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-3 h-10 lg:h-9 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'mouse_model'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <MousePointer2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Mouse Behavior AI</span>
            </AppLink>

            <span className="hidden lg:block px-3 pt-4 pb-1.5 text-[11px] font-medium text-slate-400">
              Account
            </span>
            <AppLink
              to="/admin/profile"
              aria-current={tab === 'profile' ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-3 h-10 lg:h-9 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'profile'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <UserCog className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Profile &amp; Settings</span>
            </AppLink>
          </nav>
        </div>

        <div className="hidden lg:block p-5 border-t border-slate-200 space-y-3">
          <div className="text-xs">
            <p className="font-semibold text-slate-900 truncate">{user.name}</p>
            <p className="text-slate-500 truncate">Administrator · {user.email}</p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="w-full px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
          >
            {LOGOUT_LABEL}
          </button>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="no-print bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4">
          <p className="text-xs text-slate-500 truncate">
            Admin Console <span className="mx-1.5">/</span>{' '}
            <span className="text-slate-900 font-medium">
              {route.kind === 'admin_exam_questions'
                ? 'Question Editor'
                : route.kind === 'admin_attempt'
                  ? `Cheat Report #${route.attemptId}`
                  : route.kind === 'admin_user_profile'
                    ? `User Profile`
                    : breadcrumbLabel}
            </span>
          </p>
          <AppLink
            to="/admin/profile"
            className="text-xs text-slate-600 hover:text-blue-700 truncate shrink-0"
          >
            <span className="font-medium text-slate-900">{user.name}</span>
            {user.department ? <span className="hidden sm:inline text-slate-500"> · {user.department}</span> : null}
          </AppLink>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full space-y-6">
          {tab === 'users' ? (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">
                    User &amp; Session Management
                  </h1>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Assign roles, inspect face registration status, and release locked student
                    sessions.
                  </p>
                </div>
              </div>

              {userActionNotice && (
                <div
                  role="status"
                  className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900"
                >
                  {userActionNotice}
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
                >
                  {error}
                </div>
              )}

              {loadingUsers ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
                  Loading users...
                </div>
              ) : (
                <>
                  <section
                    aria-label="System summary"
                    className="border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setRoleFilter('all')}
                      className="group bg-white px-4 sm:px-5 py-4 text-left block w-full hover:bg-slate-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700"
                    >
                      <p className="text-xs text-slate-500 underline decoration-slate-300 underline-offset-4 group-hover:text-blue-700 group-hover:decoration-blue-700 transition-colors">
                        Total Accounts
                      </p>
                      <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                        {userSummary.totalUsers}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 tabular-nums mt-1">
                        {userSummary.adminCount}A · {userSummary.teacherCount}T · {userSummary.studentCount}S
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRoleFilter('locked_session')}
                      className="group bg-white px-4 sm:px-5 py-4 text-left block w-full hover:bg-slate-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700"
                    >
                      <p className="text-xs text-slate-500 underline decoration-slate-300 underline-offset-4 group-hover:text-blue-700 group-hover:decoration-blue-700 transition-colors">
                        Active Student Sessions
                      </p>
                      <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                        {totalActiveSessions}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1">
                        {serverPolicy?.enforce_single_student_session === false
                          ? 'Single-session lock OFF'
                          : 'Single-session lock ON'}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setRoleFilter(
                          userSummary.pendingTeacherCount > 0
                            ? 'pending_teacher'
                            : userSummary.unverifiedEmailCount > 0
                              ? 'unverified_email'
                              : 'all',
                        )
                      }
                      className="group bg-white px-4 sm:px-5 py-4 text-left block w-full hover:bg-slate-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700"
                    >
                      <p className="text-xs text-slate-500 underline decoration-slate-300 underline-offset-4 group-hover:text-blue-700 group-hover:decoration-blue-700 transition-colors">
                        Pending Governance
                      </p>
                      <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                        {userSummary.pendingTeacherCount + userSummary.unverifiedEmailCount}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 tabular-nums mt-1">
                        {userSummary.pendingTeacherCount} teacher req · {userSummary.unverifiedEmailCount} unverified
                      </p>
                    </button>
                    <AppLink
                      to="/admin/exams"
                      className="group bg-white px-4 sm:px-5 py-4 block hover:bg-slate-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700"
                    >
                      <p className="text-xs text-slate-500 underline decoration-slate-300 underline-offset-4 group-hover:text-blue-700 group-hover:decoration-blue-700 transition-colors">
                        Exams &amp; Attempts
                      </p>
                      <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                        {exams.length} / {totalAttempts}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1">
                        Scheduled exams / submissions
                      </p>
                    </AppLink>
                  </section>

                  {serverPolicy && (
                    <section
                      aria-label="Active server policy"
                      data-testid="admin-server-policy-strip"
                      className="bg-white border border-slate-200 rounded-xl px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-slate-600">
                        <span>
                          Maintenance:{' '}
                          <strong
                            className={
                              serverPolicy.maintenance_mode ? 'text-amber-700' : 'text-emerald-700'
                            }
                          >
                            {serverPolicy.maintenance_mode ? 'Active' : 'Normal'}
                          </strong>
                        </span>
                        <span>
                          Public Signups:{' '}
                          <strong className="text-slate-900">
                            {serverPolicy.allow_public_registration ? 'Open' : 'Paused'}
                          </strong>
                        </span>
                        <span>
                          Teacher Requests:{' '}
                          <strong className="text-slate-900">
                            {serverPolicy.allow_teacher_requests ? 'Open' : 'Paused'}
                          </strong>
                        </span>
                        <span>
                          Single-Session Lock:{' '}
                          <strong className="text-slate-900">
                            {serverPolicy.enforce_single_student_session ? 'Enforced' : 'Relaxed'}
                          </strong>
                        </span>
                        <span>
                          Portal / I/O Lockdown:{' '}
                          <strong className="text-slate-900">
                            {serverPolicy.portal_title || 'FairTest'} ·{' '}
                            {serverPolicy.enforce_exam_io_lockdown !== false ? 'Strict' : 'Off'}
                          </strong>
                        </span>
                      </div>
                      <AppLink
                        to="/admin/server"
                        className="font-semibold text-blue-700 hover:underline whitespace-nowrap shrink-0"
                      >
                        Configure Server &rarr;
                      </AppLink>
                    </section>
                  )}

                  {(userSummary.pendingTeacherCount > 0 || userSummary.unverifiedEmailCount > 0) && (
                    <section
                      aria-label="Pending governance actions"
                      className="bg-blue-50 border border-blue-200 rounded-xl px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <span className="font-semibold text-blue-950">
                        Action required: review pending account requests
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {userSummary.pendingTeacherCount > 0 && (
                          <button
                            type="button"
                            onClick={() => setRoleFilter('pending_teacher')}
                            className="px-3 py-1.5 rounded-lg bg-white border border-blue-300 font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
                          >
                            Pending Teacher Requests ({userSummary.pendingTeacherCount})
                          </button>
                        )}
                        {userSummary.unverifiedEmailCount > 0 && (
                          <button
                            type="button"
                            onClick={() => setRoleFilter('unverified_email')}
                            className="px-3 py-1.5 rounded-lg bg-white border border-blue-300 font-semibold text-amber-800 hover:bg-blue-100 whitespace-nowrap"
                          >
                            Unverified Emails ({userSummary.unverifiedEmailCount})
                          </button>
                        )}
                        {roleFilter !== 'all' && (
                          <button
                            type="button"
                            onClick={() => setRoleFilter('all')}
                            className="px-2.5 py-1.5 font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                          >
                            Show All
                          </button>
                        )}
                      </div>
                    </section>
                  )}

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="relative w-full sm:w-64">
                        <Search
                          className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          type="search"
                          aria-label="Search users"
                          value={userSearch}
                          onChange={(e) => setUserSearch(e.target.value)}
                          placeholder="Search name, email, or dept..."
                          className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                        />
                      </div>
                      <select
                        aria-label="Filter users by role"
                        value={roleFilter}
                        onChange={(e) => setRoleFilter(e.target.value as AdminUserFilter)}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
                      >
                        <option value="all">All Accounts</option>
                        <option value="student">Students</option>
                        <option value="teacher">Teachers</option>
                        <option value="admin">Admins</option>
                        <option value="pending_teacher">Pending Teacher Requests</option>
                        <option value="unverified_email">Unverified Emails</option>
                        <option value="locked_session">Active Session Locks</option>
                      </select>
                    </div>
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      {filteredUsers.length} of {users.length} users
                    </span>
                  </div>

                  {filteredUsers.length === 0 ? (
                    <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                      No user accounts match the current filters.
                    </div>
                  ) : (
                    <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                      <table className="w-full min-w-[720px] text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                            <th className="py-3 px-4">Name</th>
                            <th className="py-3 px-4">Email</th>
                            <th className="py-3 px-4">Role</th>
                            <th className="py-3 px-4">Face Photo</th>
                            <th className="py-3 px-4 text-right">Active Sessions</th>
                            <th className="py-3 px-4">Created</th>
                            <th className="py-3 px-4 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 text-sm">
                          {filteredUsers.map((u) => (
                            <tr key={u.id} className="hover:bg-slate-50">
                              <td className="py-3 px-4 font-medium text-slate-900">{u.name}</td>
                              <td className="py-3 px-4 text-slate-600">
                                <span>{u.email}</span>
                                {u.email_confirmed === false && (
                                  <span className="block text-[11px] font-medium text-amber-700 mt-0.5">
                                    Pending email verification
                                  </span>
                                )}
                                {u.teacher_approval_status === 'pending' && (
                                  <span className="block text-[11px] font-semibold text-blue-700 mt-0.5">
                                    Requested teacher access · Pending approval
                                  </span>
                                )}
                                {u.teacher_approval_status === 'rejected' && (
                                  <span className="block text-[11px] font-medium text-slate-500 mt-0.5">
                                    Teacher request rejected
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-4">
                                <select
                                  aria-label={`Role for ${u.name}`}
                                  value={u.role}
                                  disabled={
                                    u.id === user.id || (u.role === 'admin' && adminCount <= 1)
                                  }
                                  onChange={(e) => handleRoleChange(u.id, e.target.value as UserRole)}
                                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 disabled:opacity-60"
                                >
                                  <option value="student">Student</option>
                                  <option value="teacher">Teacher</option>
                                  <option value="admin">Admin</option>
                                </select>
                              </td>
                              <td className="py-3 px-4 text-xs whitespace-nowrap">
                                {u.face_registered ? (
                                  <span className="font-medium text-emerald-700">Registered</span>
                                ) : (
                                  <span className="text-slate-400">Not set</span>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                                {u.active_sessions ?? 0}
                              </td>
                              <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-500">
                                {formatDateTime(u.created_at)}
                              </td>
                              <td className="py-3 px-4 text-right">
                                <div className="inline-flex items-center gap-3">
                                  {u.teacher_approval_status === 'pending' && u.id !== user.id && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={reviewingUserId === u.id}
                                        onClick={() => void handleReviewTeacherRequest(u, true)}
                                        className="inline-flex items-center gap-1 py-1.5 text-xs font-semibold text-emerald-700 hover:underline disabled:opacity-60 whitespace-nowrap"
                                      >
                                        <span>
                                          {reviewingUserId === u.id ? 'Updating...' : 'Approve Teacher'}
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={reviewingUserId === u.id}
                                        onClick={() => void handleReviewTeacherRequest(u, false)}
                                        className="inline-flex items-center gap-1 py-1.5 text-xs font-semibold text-slate-600 hover:underline disabled:opacity-60 whitespace-nowrap"
                                      >
                                        <span>Reject</span>
                                      </button>
                                    </>
                                  )}
                                  {u.email_confirmed === false && u.id !== user.id && (
                                    <button
                                      type="button"
                                      disabled={verifyingUserId === u.id}
                                      onClick={() => void handleVerifyUserEmail(u)}
                                      className="inline-flex items-center gap-1 py-1.5 text-xs font-semibold text-blue-700 hover:underline disabled:opacity-60 whitespace-nowrap"
                                    >
                                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>{verifyingUserId === u.id ? 'Verifying...' : 'Verify Email'}</span>
                                    </button>
                                  )}
                                  {(u.active_sessions ?? 0) > 0 && u.id !== user.id && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setConfirmError(null);
                                        setConfirmAction({kind: 'revoke_session', user: u});
                                      }}
                                      className="inline-flex items-center gap-1 py-1.5 text-xs font-semibold text-amber-700 hover:underline whitespace-nowrap"
                                    >
                                      <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>Revoke Session</span>
                                    </button>
                                  )}
                                  {u.id !== user.id && !(u.role === 'admin' && adminCount <= 1) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setConfirmError(null);
                                        setConfirmAction({kind: 'delete_user', user: u});
                                      }}
                                      aria-label={`Delete user ${u.name}`}
                                      className="inline-flex items-center gap-1 py-1.5 text-xs font-semibold text-red-700 hover:underline whitespace-nowrap"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>Delete</span>
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </>
          ) : tab === 'user_profile' ? (
              selectedUserProfile ? (
                <div className="space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div>
                      <h1 className="font-display text-2xl font-bold text-slate-900">
                        User Profile
                      </h1>
                      <p className="text-sm text-slate-600 mt-0.5">
                        View and manage user account details.
                      </p>
                    </div>
                    <AppLink
                      to="/admin/users"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                    >
                      <span>Back to Users</span>
                    </AppLink>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-6">
                      <div className="flex items-center gap-4">
                        <div className="w-20 h-20 rounded-full bg-slate-100 flex items-center justify-center text-3xl font-bold text-slate-600">
                          {selectedUserProfile.name.charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <h2 className="font-display text-xl font-bold text-slate-900">{selectedUserProfile.name}</h2>
                          <p className="text-slate-600">{selectedUserProfile.email}</p>
                          <div className="flex items-center gap-3 mt-2">
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold ${
                                selectedUserProfile.role === 'admin'
                                  ? 'bg-purple-100 text-purple-800'
                                  : selectedUserProfile.role === 'teacher'
                                    ? 'bg-blue-100 text-blue-800'
                                    : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {selectedUserProfile.role}
                            </span>
                            {selectedUserProfile.teacher_approval_status === 'pending' && (
                              <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                                Pending Teacher Approval
                              </span>
                            )}
                            {selectedUserProfile.teacher_approval_status === 'rejected' && (
                              <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-600">
                                Teacher Request Rejected
                              </span>
                            )}
                            {selectedUserProfile.email_confirmed === false && (
                              <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                                Email Unverified
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <select
                          aria-label={`Role for ${selectedUserProfile.name}`}
                          value={selectedUserProfile.role}
                          disabled={selectedUserProfile.id === user.id || (selectedUserProfile.role === 'admin' && adminCount <= 1)}
                          onChange={(e) => handleRoleChange(selectedUserProfile.id, e.target.value as UserRole)}
                          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 disabled:opacity-60"
                        >
                          <option value="student">Student</option>
                          <option value="teacher">Teacher</option>
                          <option value="admin">Admin</option>
                        </select>
                        {selectedUserProfile.teacher_approval_status === 'pending' && selectedUserProfile.id !== user.id && (
                          <>
                            <button
                              type="button"
                              disabled={reviewingUserId === selectedUserProfile.id}
                              onClick={() => void handleReviewTeacherRequest(selectedUserProfile, true)}
                              className="inline-flex items-center gap-1 py-2 text-sm font-semibold text-emerald-700 hover:underline disabled:opacity-60 whitespace-nowrap"
                            >
                              <span>
                                {reviewingUserId === selectedUserProfile.id ? 'Updating...' : 'Approve Teacher'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={reviewingUserId === selectedUserProfile.id}
                              onClick={() => void handleReviewTeacherRequest(selectedUserProfile, false)}
                              className="inline-flex items-center gap-1 py-2 text-sm font-semibold text-slate-600 hover:underline disabled:opacity-60 whitespace-nowrap"
                            >
                              <span>Reject</span>
                            </button>
                          </>
                        )}
                        {selectedUserProfile.email_confirmed === false && selectedUserProfile.id !== user.id && (
                          <button
                            type="button"
                            disabled={verifyingUserId === selectedUserProfile.id}
                            onClick={() => void handleVerifyUserEmail(selectedUserProfile)}
                            className="inline-flex items-center gap-1 py-2 text-sm font-semibold text-blue-700 hover:underline disabled:opacity-60 whitespace-nowrap"
                          >
                            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                            <span>{verifyingUserId === selectedUserProfile.id ? 'Verifying...' : 'Verify Email'}</span>
                          </button>
                        )}
                        {(selectedUserProfile.active_sessions ?? 0) > 0 && selectedUserProfile.id !== user.id && (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmError(null);
                              setConfirmAction({kind: 'revoke_session', user: selectedUserProfile});
                            }}
                            className="inline-flex items-center gap-1 py-2 text-sm font-semibold text-amber-700 hover:underline whitespace-nowrap"
                          >
                            <ShieldOff className="h-4 w-4" aria-hidden="true" />
                            <span>Revoke Session</span>
                          </button>
                        )}
                        {selectedUserProfile.id !== user.id && !(selectedUserProfile.role === 'admin' && adminCount <= 1) && (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmError(null);
                              setConfirmAction({kind: 'delete_user', user: selectedUserProfile});
                            }}
                            aria-label={`Delete user ${selectedUserProfile.name}`}
                            className="inline-flex items-center gap-1 py-2 text-sm font-semibold text-red-700 hover:underline whitespace-nowrap"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                      <section className="bg-white border border-slate-200 rounded-xl p-6">
                        <h3 className="font-semibold text-slate-900 mb-4">Account Details</h3>
                        <dl className="space-y-4 text-sm">
                          <div>
                            <dt className="text-slate-500">User ID</dt>
                            <dd className="font-mono text-slate-900 break-all">{selectedUserProfile.id}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Department</dt>
                            <dd className="text-slate-900">{selectedUserProfile.department || '—'}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Face Registration</dt>
                            <dd className="text-slate-900">{selectedUserProfile.face_registered ? 'Registered' : 'Not registered'}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Active Sessions</dt>
                            <dd className="font-mono text-slate-900 tabular-nums">{selectedUserProfile.active_sessions ?? 0}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Created</dt>
                            <dd className="text-slate-900">{formatDateTime(selectedUserProfile.created_at)}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Last Updated</dt>
                            <dd className="text-slate-900">{formatDateTime(selectedUserProfile.updated_at)}</dd>
                          </div>
                        </dl>
                      </section>

                      <section className="bg-white border border-slate-200 rounded-xl p-6">
                        <h3 className="font-semibold text-slate-900 mb-4">Preferences</h3>
                        <dl className="space-y-4 text-sm">
                          <div>
                            <dt className="text-slate-500">Timezone</dt>
                            <dd className="text-slate-900">{selectedUserProfile.preferences?.timezone || 'UTC'}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Time Format</dt>
                            <dd className="text-slate-900">{selectedUserProfile.preferences?.time_format || '12h'}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Font Scale</dt>
                            <dd className="text-slate-900">{selectedUserProfile.preferences?.font_scale || 'standard'}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Reduced Motion</dt>
                            <dd className="text-slate-900">{selectedUserProfile.preferences?.reduced_motion ? 'Enabled' : 'Disabled'}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Compact Tables</dt>
                            <dd className="text-slate-900">{selectedUserProfile.preferences?.compact_tables ? 'Enabled' : 'Disabled'}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Accent Color</dt>
                            <dd className="text-slate-900">{selectedUserProfile.preferences?.accent_color || 'blue'}</dd>
                          </div>
                        </dl>
                      </section>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                  Loading user profile...
                </div>
              )
          ) : tab === 'audit' ? (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-3">
                    <h1 className="font-display text-2xl font-bold text-slate-900">
                      System Audit Log
                    </h1>
                    {chainValid !== null && (
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                          chainValid ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {chainValid ? (
                          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                        )}
                        <span>
                          {chainValid
                            ? `Hash Chain Verified (${verifiedCount} entries)`
                            : 'Hash Chain Mismatch Detected'}
                        </span>
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Tamper-evident chronological trail of account governance, exam changes,
                    evidence access, and integrity rulings.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleExportAuditCsv()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Export CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={loadAuditLogs}
                    className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                  >
                    Refresh Log
                  </button>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
                >
                  {error}
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="relative w-full sm:w-72">
                  <Search
                    className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    aria-label="Filter audit logs"
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    placeholder="Filter by actor, action, or detail..."
                    className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900"
                  />
                </div>
                <span className="text-xs font-mono text-slate-500 tabular-nums">
                  {filteredLogs.length} {pluralize(filteredLogs.length, 'event')}
                </span>
              </div>

              {loadingLogs ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
                  Loading audit log...
                </div>
              ) : filteredLogs.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
                  No matching audit log events recorded yet.
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full min-w-[720px] text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                        <th className="py-3 px-4">Timestamp</th>
                        <th className="py-3 px-4">Actor</th>
                        <th className="py-3 px-4">Action</th>
                        <th className="py-3 px-4">Target</th>
                        <th className="py-3 px-4">Detail</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-sm">
                      {filteredLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-50">
                          <td className="py-3 px-4 text-xs font-mono text-slate-500 tabular-nums whitespace-nowrap">
                            {formatDateTime(log.created_at)}
                          </td>
                          <td className="py-3 px-4 text-xs">
                            <p className="font-medium text-slate-900">{log.actor_name}</p>
                            <p className="text-slate-500 capitalize">{log.actor_role}</p>
                          </td>
                          <td className="py-3 px-4 text-xs font-mono font-semibold text-slate-900 whitespace-nowrap">
                            {formatAuditToken(log.action)}
                          </td>
                          <td className="py-3 px-4 text-xs font-mono text-slate-600 whitespace-nowrap">
                            {formatAuditToken(log.target_type)}
                            {log.target_id !== null ? ` #${log.target_id}` : ''}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-600">{log.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : tab === 'server' ? (
            <AdminServerPanel />
          ) : tab === 'mail' ? (
            <MailCenterPanel user={user} />
          ) : tab === 'mouse_model' ? (
            <MouseBehaviorModelPanel userRole={user.role} />
          ) : tab === 'profile' ? (
            <ProfileSettingsPanel
              user={user}
              onUserUpdated={onUserUpdated}
              serverPolicy={serverPolicy}
            />
          ) : (
            <TeacherWorkspacePanels
              activeTab={tab as TeacherTab}
              onSelectTab={(next) => onNavigate(`/admin/${next}`)}
              routePrefix="/admin"
              isAdmin
              currentUserId={user.id}
              currentUser={user}
              userPreferences={user.preferences}
              onUserUpdated={onUserUpdated}
              routeQuestionExamId={routeQuestionExamId}
              routeResultExamId={routeResultExamId}
              routeResultsSubView={routeResultsSubView}
              routeInspectAttemptId={routeInspectAttemptId}
              onNavigate={onNavigate}
              defaultDuration={user.preferences?.default_exam_duration}
              defaultMaxViolations={user.preferences?.default_max_violations}
            />
          )}
        </main>
      </div>

      <ConfirmActionDialog
        open={Boolean(confirmAction)}
        title={
          confirmAction?.kind === 'delete_user'
            ? 'Delete User Account'
            : 'Revoke Active Session'
        }
        itemLabel={confirmAction?.user.name ?? ''}
        itemMeta={
          confirmAction ? `${confirmAction.user.email} · ${confirmAction.user.role}` : undefined
        }
        description={
          confirmAction?.kind === 'delete_user'
            ? 'Permanently deletes this user profile, class enrollments, login credentials, and associated records. To log in again, they must register a new account.'
            : 'Immediately logs this user out of their active session. Any ongoing exam session will be disconnected.'
        }
        ackLabel={
          confirmAction?.kind === 'delete_user'
            ? 'I understand this user account and login access will be permanently deleted'
            : "I confirm revoking this user's active session"
        }
        requiredPhrase={confirmAction?.kind === 'delete_user' ? 'DELETE' : undefined}
        confirmLabel={
          confirmAction?.kind === 'delete_user' ? 'Delete Account' : 'Revoke Session'
        }
        tone={confirmAction?.kind === 'delete_user' ? 'danger' : 'warning'}
        busy={confirmBusy}
        error={confirmError}
        onCancel={() => {
          setConfirmAction(null);
          setConfirmError(null);
        }}
        onConfirm={async () => {
          if (!confirmAction) return;
          if (confirmAction.kind === 'delete_user') {
            await handleDeleteUser(confirmAction.user.id);
          } else {
            await handleRevokeSession(confirmAction.user.id);
          }
        }}
      />
    </div>
  );
}
