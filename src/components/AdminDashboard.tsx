import {
  AlertTriangle,
  BarChart3,
  BookMarked,
  BookOpen,
  ClipboardList,
  GraduationCap,
  Search,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserCog,
  Users,
} from 'lucide-react';
import {useCallback, useEffect, useState} from 'react';
import {api} from '../api/client';
import type {AuditLogEntry, Exam, User, UserRole} from '../types';
import {formatDateTime} from '../utils/examLogic';
import type {AppRoute} from '../utils/router';
import {AppLink} from './AppLink';
import {BrandLogo} from './BrandLogo';
import {ConfirmActionDialog} from './ConfirmActionDialog';
import {ProfileSettingsPanel} from './ProfileSettingsPanel';
import {TeacherWorkspacePanels, type TeacherTab} from './TeacherDashboard';

type AdminTab = 'users' | 'classes' | 'exams' | 'bank' | 'results' | 'audit' | 'profile';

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
    route.kind === 'admin_classes'
      ? 'classes'
      : route.kind === 'admin_exams' || route.kind === 'admin_exam_questions'
        ? 'exams'
        : route.kind === 'admin_bank'
          ? 'bank'
          : route.kind === 'admin_results' || route.kind === 'admin_attempt'
            ? 'results'
            : route.kind === 'admin_audit'
              ? 'audit'
              : route.kind === 'admin_profile'
                ? 'profile'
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
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [chainValid, setChainValid] = useState<boolean | null>(null);
  const [verifiedCount, setVerifiedCount] = useState<number>(0);
  const [purgingSnapshots, setPurgingSnapshots] = useState(false);
  const [purgeNotice, setPurgeNotice] = useState<string | null>(null);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [logSearch, setLogSearch] = useState('');
  const [confirmAction, setConfirmAction] = useState<
    | {kind: 'delete_user'; user: User}
    | {kind: 'revoke_session'; user: User}
    | {kind: 'purge_snapshots'}
    | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);


  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    setError(null);
    try {
      const [userRes, examRes] = await Promise.all([api.listUsers(), api.listExams()]);
      setUsers(userRes.users);
      setExams(examRes.exams);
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

  async function handlePurgeExpiredSnapshots() {
    setPurgingSnapshots(true);
    setConfirmBusy(true);
    setConfirmError(null);
    setError(null);
    setPurgeNotice(null);
    try {
      const res = await api.purgeExpiredSnapshots();
      setPurgeNotice(
        `Purged ${res.purged_count} expired flagged moment record(s) (${res.purged_snapshots ?? 0} frames, ${res.purged_violations ?? 0} violation events).`,
      );
      setConfirmAction(null);
      await loadAuditLogs();
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : 'Failed to purge expired flagged moments');
    } finally {
      setPurgingSnapshots(false);
      setConfirmBusy(false);
    }
  }

  useEffect(() => {
    if (tab === 'users') {
      loadUsers();
    } else if (tab === 'audit') {
      loadAuditLogs();
    }
  }, [tab, loadUsers, loadAuditLogs]);

  async function handleRoleChange(targetId: string, role: UserRole) {
    setError(null);
    try {
      await api.updateUserRole(targetId, role);
      setUsers((prev) => prev.map((u) => (u.id === targetId ? {...u, role} : u)));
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
      setConfirmAction(null);
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : 'Failed to delete user');
    } finally {
      setConfirmBusy(false);
    }
  }

  const totalActiveSessions = users.reduce(
    (sum, u) => sum + (u.role === 'student' ? (u.active_sessions ?? 0) : 0),
    0,
  );
  const totalAttempts = exams.reduce((sum, ex) => sum + (ex.attempt_count ?? 0), 0);

  const normalizedUserSearch = userSearch.trim().toLowerCase();
  const filteredUsers = users.filter((u) => {
    const matchesSearch =
      !normalizedUserSearch ||
      u.name.toLowerCase().includes(normalizedUserSearch) ||
      u.email.toLowerCase().includes(normalizedUserSearch);
    const matchesRole = roleFilter === 'all' || u.role === roleFilter;
    return matchesSearch && matchesRole;
  });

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
      : tab === 'classes'
        ? 'All Classes'
        : tab === 'exams'
          ? 'All Exams'
          : tab === 'bank'
            ? 'Question Bank'
            : tab === 'results'
              ? 'Results & Analytics'
              : tab === 'audit'
                ? 'Audit Log'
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
              Sign Out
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
            Sign Out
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
                    <div className="bg-white px-4 sm:px-5 py-4">
                      <p className="text-xs text-slate-500">Total Accounts</p>
                      <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                        {users.length}
                      </p>
                    </div>
                    <div className="bg-white px-4 sm:px-5 py-4">
                      <p className="text-xs text-slate-500">Active Student Sessions</p>
                      <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                        {totalActiveSessions}
                      </p>
                    </div>
                    <div className="bg-white px-4 sm:px-5 py-4">
                      <p className="text-xs text-slate-500">Scheduled Exams</p>
                      <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                        {exams.length}
                      </p>
                    </div>
                    <div className="bg-white px-4 sm:px-5 py-4">
                      <p className="text-xs text-slate-500">Total Exam Attempts</p>
                      <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                        {totalAttempts}
                      </p>
                    </div>
                  </section>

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
                          placeholder="Search name or email..."
                          className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                        />
                      </div>
                      <select
                        aria-label="Filter users by role"
                        value={roleFilter}
                        onChange={(e) => setRoleFilter(e.target.value as 'all' | UserRole)}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
                      >
                        <option value="all">All Roles</option>
                        <option value="student">Students</option>
                        <option value="teacher">Teachers</option>
                        <option value="admin">Admins</option>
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
                              <td className="py-3 px-4 text-slate-600">{u.email}</td>
                              <td className="py-3 px-4">
                                <select
                                  aria-label={`Role for ${u.name}`}
                                  value={u.role}
                                  disabled={u.id === user.id}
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
                                  {u.id !== user.id && (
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
                    disabled={purgingSnapshots}
                    onClick={() => {
                      setConfirmError(null);
                      setConfirmAction({kind: 'purge_snapshots'});
                    }}
                    className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
                  >
                    {purgingSnapshots ? 'Purging...' : 'Purge Expired Flagged Moments (30d+)'}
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

              {purgeNotice && (
                <div
                  role="status"
                  className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900"
                >
                  {purgeNotice}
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
                  {filteredLogs.length} events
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
                            {log.action}
                          </td>
                          <td className="py-3 px-4 text-xs font-mono text-slate-600 whitespace-nowrap">
                            {log.target_type}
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
          ) : tab === 'profile' ? (
            <ProfileSettingsPanel user={user} onUserUpdated={onUserUpdated} />
          ) : (
            <TeacherWorkspacePanels
              activeTab={tab as TeacherTab}
              onSelectTab={(next) => onNavigate(`/admin/${next}`)}
              routePrefix="/admin"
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
            : confirmAction?.kind === 'revoke_session'
              ? 'Revoke Active Session'
              : 'Purge Expired Proctoring Snapshots'
        }
        itemLabel={
          confirmAction?.kind === 'purge_snapshots'
            ? 'Flagged proctoring snapshots older than 30 days'
            : confirmAction?.user.name ?? ''
        }
        itemMeta={
          confirmAction?.kind === 'delete_user' || confirmAction?.kind === 'revoke_session'
            ? `${confirmAction.user.email} · ${confirmAction.user.role}`
            : undefined
        }
        description={
          confirmAction?.kind === 'delete_user'
            ? 'Permanently removes this user profile, class enrollments, and associated records. This cannot be undone.'
            : confirmAction?.kind === 'revoke_session'
              ? 'Immediately signs this user out of their active session. Any ongoing exam session will be disconnected.'
              : 'Permanently deletes expired proctoring frames and violation snapshots older than 30 days. Attempt summaries and audit logs stay intact.'
        }
        ackLabel={
          confirmAction?.kind === 'delete_user'
            ? 'I understand this user account and associated data will be deleted'
            : confirmAction?.kind === 'revoke_session'
              ? "I confirm revoking this user's active session"
              : 'I confirm purging all expired 30d+ proctoring snapshots'
        }
        requiredPhrase={confirmAction?.kind === 'delete_user' ? 'DELETE' : undefined}
        confirmLabel={
          confirmAction?.kind === 'delete_user'
            ? 'Delete Account'
            : confirmAction?.kind === 'revoke_session'
              ? 'Revoke Session'
              : 'Purge Snapshots'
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
          } else if (confirmAction.kind === 'revoke_session') {
            await handleRevokeSession(confirmAction.user.id);
          } else {
            await handlePurgeExpiredSnapshots();
          }
        }}
      />
    </div>
  );
}

