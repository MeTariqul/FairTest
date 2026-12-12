import {Bell, Download, FileText, GraduationCap, KeyRound, RotateCcw, Search} from 'lucide-react';
import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {api} from '../../api/client';
import {LOGOUT_LABEL} from '../../config/labels';
import type {
  AppNotification,
  ClassSummary,
  Exam,
  PublicServerPolicy,
  StudentHistoryItem,
  User,
} from '../../types/index';
import {
  buildStudyGuideStats,
  canStudentRetakeExam,
  filterExamsByClass,
  formatDateTime,
  formatExamAudienceLabel,
  isValidClassIdFormat,
  isValidJoinCodeFormat,
  normalizeClassId,
  normalizeJoinCode,
} from '../../utils/examLogic';
import {
  computeStudentOverview,
  filterStudentExams,
  type StudentExamStatusFilter,
} from '../../utils/rbac';
import type {AppRoute} from '../../utils/router';
import {AppLink} from '../common/AppLink';
import {AttemptResultView} from './AttemptResultView';
import {BrandLogo} from '../common/BrandLogo';
import {ExamRunner} from './ExamRunner';
import {ProfileSettingsPanel} from '../panels/ProfileSettingsPanel';
import {AttemptStatusLabel} from '../common/StatusText';
import {StudentClassesPanel} from './StudentClassesPanel';
import {StudyGuideStatsPanel} from './StudyGuideStatsPanel';

type StudentTab = 'exams' | 'classes' | 'history' | 'profile';

export function StudentDashboard({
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
  const [exams, setExams] = useState<Exam[]>([]);
  const [enrolledClasses, setEnrolledClasses] = useState<ClassSummary[]>([]);
  const [classFilter, setClassFilter] = useState<'all' | 'classes' | 'class_code' | string>('all');
  const [statusFilter, setStatusFilter] = useState<StudentExamStatusFilter>('all');
  const [examSearch, setExamSearch] = useState('');
  const [history, setHistory] = useState<StudentHistoryItem[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unlockNotice, setUnlockNotice] = useState<string | null>(null);
  const [unlockClassId, setUnlockClassId] = useState('');
  const [unlockJoinCode, setUnlockJoinCode] = useState('');
  const [unlockingExam, setUnlockingExam] = useState(false);
  const [showQuickJoin, setShowQuickJoin] = useState(false);
  const [historySubView, setHistorySubView] = useState<'attempts' | 'study_guide'>('attempts');
  const [seedingStudentDemo, setSeedingStudentDemo] = useState(false);
  const [demoNotice, setDemoNotice] = useState<string | null>(null);
  const [serverPolicy, setServerPolicy] = useState<PublicServerPolicy | null>(null);

  const tab: StudentTab =
    route.kind === 'student_classes'
      ? 'classes'
      : route.kind === 'student_history'
        ? 'history'
        : route.kind === 'student_profile'
          ? 'profile'
          : 'exams';
  const activeExamId = route.kind === 'student_exam_run' ? route.examId : null;
  const viewingAttemptId = route.kind === 'student_attempt' ? route.attemptId : null;

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [examRes, clsRes, histRes, notifRes] = await Promise.all([
        api.listExams(),
        api.listClasses(),
        api.getStudentHistory(),
        api.listNotifications(),
      ]);
      setExams(examRes.exams);
      setEnrolledClasses(clsRes.classes);
      setHistory(histRes.history);
      setNotifications(notifRes.notifications);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load exams');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    let active = true;
    api
      .getPublicServerPolicy()
      .then((policy) => {
        if (active) setServerPolicy(policy);
      })
      .catch(() => {
        // Ignore transient status fetch failure
      });
    return () => {
      active = false;
    };
  }, [loadData]);

  async function handleExportHistoryCsv() {
    try {
      const blob = await api.downloadStudentHistoryCsv();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'my_exam_history.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV export failed');
    }
  }

  async function handleMarkNotificationsRead() {
    try {
      await api.markNotificationRead();
      setNotifications((prev) => prev.map((n) => ({...n, is_read: true})));
    } catch {
      // Ignore
    }
  }

  async function handleUnlockClassExam(e: FormEvent) {
    e.preventDefault();
    const cleanId = unlockClassId.trim();
    const cleanCode = normalizeJoinCode(unlockJoinCode);
    if (!isValidClassIdFormat(cleanId)) {
      setError('Enter a valid Class ID (for example: CLS-SEC410).');
      return;
    }
    if (!isValidJoinCodeFormat(cleanCode)) {
      setError('Enter a valid 4–12 character Join Code.');
      return;
    }
    setUnlockingExam(true);
    setError(null);
    setUnlockNotice(null);
    try {
      const res = await api.joinClassExamByCredentials(cleanId, cleanCode);
      setUnlockClassId('');
      setUnlockJoinCode('');
      await loadData();
      if (res.target_exam_id) {
        onNavigate(`/student/exams/${res.target_exam_id}`);
        return;
      }
      if (res.target_attempt_id) {
        onNavigate(`/student/attempts/${res.target_attempt_id}`);
        return;
      }
      setUnlockNotice(
        `Unlocked "${res.class.name}" (Class ID: ${res.class.id}). Matching exams now appear below.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to unlock class exam.');
    } finally {
      setUnlockingExam(false);
    }
  }

  async function handleSeedStudentDemoData() {
    setSeedingStudentDemo(true);
    setError(null);
    setDemoNotice(null);
    try {
      const res = await api.seedStudentDemoData();
      if (res.missing_instructor_demo) {
        setError(
          'No demo classes exist in this database yet. Sign in as a teacher or admin and click Load Demo Data first.',
        );
        return;
      }
      await loadData();
      if (res.joined_classes > 0 || res.created_attempts > 0) {
        setDemoNotice(
          res.created_attempts > 0
            ? `Loaded student demo data: joined ${res.joined_classes} class(es), added ${res.created_attempts} exam attempt(s) and ${res.created_violations} proctoring event(s).`
            : `Joined ${res.joined_classes} demo class(es). Available assessments now appear below.`,
        );
      } else {
        setDemoNotice('Your demo class enrollments are already loaded.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load student demo data');
    } finally {
      setSeedingStudentDemo(false);
    }
  }

  if (activeExamId !== null) {
    const activeExam = exams.find((ex) => ex.id === activeExamId) ?? null;
    if (loading && !activeExam) {
      return (
        <div className="min-h-dvh bg-slate-50 flex items-center justify-center px-6">
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-600">
            Loading exam session...
          </div>
        </div>
      );
    }
    if (!activeExam) {
      return (
        <div className="min-h-dvh bg-slate-50 flex items-center justify-center px-6">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-8 text-center space-y-4">
            <h1 className="font-display text-lg font-bold text-slate-900">Exam Not Found</h1>
            <p className="text-sm text-slate-600">
              This assessment could not be loaded or is not available for your account.
            </p>
            <AppLink
              to="/student/exams"
              className="inline-flex items-center justify-center px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800"
            >
              Back to Available Exams
            </AppLink>
          </div>
        </div>
      );
    }
    return (
      <ExamRunner
        exam={activeExam}
        highContrastTimer={Boolean(user.preferences?.high_contrast_timer)}
        examFontSize={user.preferences?.exam_font_size ?? 'standard'}
        confirmBeforeSubmit={user.preferences?.confirm_before_submit !== false}
        showQuestionPalette={user.preferences?.show_question_palette !== false}
        enforceIoLockdown={serverPolicy?.enforce_exam_io_lockdown !== false}
        registeredFaceDescriptors={
          user.face_descriptors && user.face_descriptors.length > 0
            ? user.face_descriptors
            : user.face_descriptor
              ? [user.face_descriptor]
              : null
        }
        registeredBiometricProfile={user.face_biometric_profile ?? null}
        onBiometricUpdated={onUserUpdated}
        onOpenProfile={() => onNavigate('/student/profile')}
        onCancel={() => {
          onNavigate('/student/exams');
          void loadData();
        }}
        onCompleted={(attemptId) => {
          onNavigate(`/student/attempts/${attemptId}`, true);
          void loadData();
        }}
      />
    );
  }

  if (viewingAttemptId !== null) {
    return (
      <div className="min-h-dvh bg-slate-50">
        <header className="no-print bg-white border-b border-slate-200">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4 sm:gap-8">
            <AppLink to="/student/exams" aria-label="Student Portal Home">
              <BrandLogo />
            </AppLink>
            <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600" aria-label="Student navigation">
              <AppLink to="/student/exams" className="hover:text-slate-900 whitespace-nowrap shrink-0">
                Available Exams
              </AppLink>
              <AppLink to="/student/classes" className="hover:text-slate-900 whitespace-nowrap shrink-0">
                My Classes
              </AppLink>
              <AppLink
                to="/student/history"
                className="text-blue-700 font-semibold whitespace-nowrap shrink-0"
              >
                Exam History
              </AppLink>
              <AppLink to="/student/profile" className="hover:text-slate-900 whitespace-nowrap shrink-0">
                Profile &amp; Settings
              </AppLink>
            </nav>
            <button
              type="button"
              onClick={onLogout}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              {LOGOUT_LABEL}
            </button>
          </div>
          <nav
            className="md:hidden border-t border-slate-200 px-4 py-1.5 flex items-center gap-5 overflow-x-auto text-xs font-medium text-slate-600"
            aria-label="Student mobile navigation"
          >
            <AppLink to="/student/exams" className="py-2 min-h-[40px] inline-flex items-center hover:text-slate-900 whitespace-nowrap shrink-0">
              Available Exams
            </AppLink>
            <AppLink to="/student/classes" className="py-2 min-h-[40px] inline-flex items-center hover:text-slate-900 whitespace-nowrap shrink-0">
              My Classes
            </AppLink>
            <AppLink to="/student/history" className="py-2 min-h-[40px] inline-flex items-center text-blue-700 font-semibold whitespace-nowrap shrink-0">
              Exam History
            </AppLink>
            <AppLink to="/student/profile" className="py-2 min-h-[40px] inline-flex items-center hover:text-slate-900 whitespace-nowrap shrink-0">
              Profile &amp; Settings
            </AppLink>
          </nav>
        </header>
        <AttemptResultView
          attemptId={viewingAttemptId}
          onRetake={(examId) => onNavigate(`/student/exams/${examId}`)}
          onBack={() => {
            onNavigate('/student/history');
            void loadData();
          }}
        />
      </div>
    );
  }

  const unreadNotifications = notifications.filter((n) => !n.is_read);

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4 sm:gap-8">
          <AppLink to="/student/exams" aria-label="Student Portal Home">
            <BrandLogo />
          </AppLink>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium" aria-label="Student navigation">
            <AppLink
              to="/student/exams"
              aria-current={tab === 'exams' ? 'page' : undefined}
              className={`whitespace-nowrap shrink-0 transition-colors ${
                tab === 'exams'
                  ? 'text-blue-700 font-semibold underline underline-offset-8 decoration-2'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Available Exams
            </AppLink>
            <AppLink
              to="/student/classes"
              aria-current={tab === 'classes' ? 'page' : undefined}
              className={`whitespace-nowrap shrink-0 transition-colors ${
                tab === 'classes'
                  ? 'text-blue-700 font-semibold underline underline-offset-8 decoration-2'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              My Classes
            </AppLink>
            <AppLink
              to="/student/history"
              aria-current={tab === 'history' ? 'page' : undefined}
              className={`whitespace-nowrap shrink-0 transition-colors ${
                tab === 'history'
                  ? 'text-blue-700 font-semibold underline underline-offset-8 decoration-2'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Exam History
            </AppLink>
            <AppLink
              to="/student/profile"
              aria-current={tab === 'profile' ? 'page' : undefined}
              className={`whitespace-nowrap shrink-0 transition-colors ${
                tab === 'profile'
                  ? 'text-blue-700 font-semibold underline underline-offset-8 decoration-2'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Profile &amp; Settings
            </AppLink>
          </nav>
          <button
            type="button"
            onClick={onLogout}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            {LOGOUT_LABEL}
          </button>
        </div>
        <nav
          className="md:hidden border-t border-slate-200 px-4 py-1.5 flex items-center gap-5 overflow-x-auto text-xs font-medium"
          aria-label="Student mobile navigation"
        >
          <AppLink
            to="/student/exams"
            aria-current={tab === 'exams' ? 'page' : undefined}
            className={`py-2 min-h-[40px] inline-flex items-center whitespace-nowrap shrink-0 transition-colors ${
              tab === 'exams' ? 'text-blue-700 font-semibold' : 'text-slate-600'
            }`}
          >
            Available Exams
          </AppLink>
          <AppLink
            to="/student/classes"
            aria-current={tab === 'classes' ? 'page' : undefined}
            className={`py-2 min-h-[40px] inline-flex items-center whitespace-nowrap shrink-0 transition-colors ${
              tab === 'classes' ? 'text-blue-700 font-semibold' : 'text-slate-600'
            }`}
          >
            My Classes
          </AppLink>
          <AppLink
            to="/student/history"
            aria-current={tab === 'history' ? 'page' : undefined}
            className={`py-2 min-h-[40px] inline-flex items-center whitespace-nowrap shrink-0 transition-colors ${
              tab === 'history' ? 'text-blue-700 font-semibold' : 'text-slate-600'
            }`}
          >
            Exam History
          </AppLink>
          <AppLink
            to="/student/profile"
            aria-current={tab === 'profile' ? 'page' : undefined}
            className={`py-2 min-h-[40px] inline-flex items-center whitespace-nowrap shrink-0 transition-colors ${
              tab === 'profile' ? 'text-blue-700 font-semibold' : 'text-slate-600'
            }`}
          >
            Profile &amp; Settings
          </AppLink>
        </nav>
      </header>

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {tab !== 'profile' && (
          <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 border-b border-slate-200 pb-5">
            <div>
              <p className="text-xs text-slate-500">
                {user.name} · {user.email}
                {user.student_id ? ` · ${user.student_id}` : ''}
              </p>
              <h1 className="font-display text-2xl font-bold text-slate-900 mt-1">
                {tab === 'exams'
                  ? 'Scheduled Assessments'
                  : tab === 'classes'
                    ? 'My Classes & Cohorts'
                    : 'Your Exam History'}
              </h1>
            </div>
            {tab === 'exams' && exams.length > 0 && (
              <button
                type="button"
                onClick={() => setShowQuickJoin((prev) => !prev)}
                aria-expanded={showQuickJoin}
                className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  showQuickJoin
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{showQuickJoin ? 'Close ID + Code' : 'Join with ID + Code'}</span>
              </button>
            )}
            {tab === 'history' && history.length > 0 && (
              <button
                type="button"
                onClick={handleExportHistoryCsv}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Export CSV</span>
              </button>
            )}
          </div>
        )}

        {serverPolicy?.maintenance_mode && (
          <div
            role="status"
            data-testid="student-maintenance-banner"
            className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-950"
          >
            <span className="font-semibold">Maintenance Active: </span>
            {serverPolicy.maintenance_message}
          </div>
        )}

        {serverPolicy?.announcement_banner && (
          <div
            role="status"
            data-testid="student-announcement-banner"
            className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs text-slate-800"
          >
            <span className="font-semibold text-blue-800">Institution Notice: </span>
            {serverPolicy.announcement_banner}
          </div>
        )}

        {user.role === 'student' && user.teacher_approval_status === 'pending' && (
          <div
            role="status"
            data-testid="teacher-approval-pending-banner"
            className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-950"
          >
            Your teacher access request is pending administrator approval. Until approved, your
            account has standard student access.
          </div>
        )}

        {user.role === 'student' && user.teacher_approval_status === 'rejected' && (
          <div
            role="status"
            className="p-4 rounded-lg bg-slate-100 border border-slate-200 text-sm text-slate-700"
          >
            Your teacher access request was not approved. Contact an administrator if you need
            instructor permissions.
          </div>
        )}

        {error && (
          <div role="alert" className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
            {error}
          </div>
        )}

        {demoNotice && (
          <div role="status" className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
            {demoNotice}
          </div>
        )}

        {tab !== 'profile' && unreadNotifications.length > 0 && (
          <section
            aria-label="Published result notifications"
            className="bg-blue-50 border border-blue-200 rounded-xl px-5 py-4 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-blue-900">
                <Bell className="h-4 w-4 text-blue-700 shrink-0" aria-hidden="true" />
                <span className="tabular-nums">
                  {unreadNotifications.length} New Update{unreadNotifications.length === 1 ? '' : 's'}
                </span>
              </div>
              <button
                type="button"
                onClick={handleMarkNotificationsRead}
                className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap"
              >
                Mark all read
              </button>
            </div>
            <ul className="space-y-1.5 text-xs text-slate-700">
              {unreadNotifications.slice(0, 3).map((notif) => (
                <li key={notif.id}>
                  <AppLink
                    to={notif.exam_id ? `/student/exams/${notif.exam_id}` : '/student/history'}
                    className="hover:underline"
                  >
                    <span className="font-semibold text-slate-900">{notif.title}:</span>{' '}
                    {notif.message}{' '}
                    <span className="font-mono text-slate-500">
                      ({formatDateTime(notif.created_at)})
                    </span>
                  </AppLink>
                </li>
              ))}
            </ul>
          </section>
        )}

        {tab === 'profile' ? (
          <ProfileSettingsPanel
            user={user}
            onUserUpdated={onUserUpdated}
            serverPolicy={serverPolicy}
          />
        ) : tab === 'classes' ? (
          <StudentClassesPanel
            classes={enrolledClasses}
            loading={loading}
            onClassesChanged={loadData}
            onOpenClassExams={(classId) => {
              setClassFilter(classId);
              onNavigate('/student/exams');
            }}
          />
        ) : loading ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
            Loading assessments...
          </div>
        ) : tab === 'exams' ? (
          (() => {
            const studentOverview = computeStudentOverview(exams, enrolledClasses, history);
            const classFiltered = filterExamsByClass(exams, classFilter);
            const visibleExams = filterStudentExams(
              classFiltered,
              'all',
              statusFilter,
              examSearch,
            );
            const inProgressExam = exams.find((ex) => ex.my_attempt?.status === 'in_progress');
            return (
              <div className="space-y-6">
                <section
                  aria-label="Student overview"
                  data-testid="student-overview-strip"
                  className="border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 overflow-hidden"
                >
                  <div className="bg-white px-4 sm:px-5 py-3.5">
                    <p className="text-xs text-slate-500">Open Assessments</p>
                    <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                      {studentOverview.openExamCount}
                    </p>
                  </div>
                  <div className="bg-white px-4 sm:px-5 py-3.5">
                    <p className="text-xs text-slate-500">In Progress / Retakes</p>
                    <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                      {studentOverview.inProgressCount} / {studentOverview.retakeReadyCount}
                    </p>
                  </div>
                  <AppLink
                    to="/student/classes"
                    className="group bg-white px-4 sm:px-5 py-3.5 block hover:bg-slate-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700"
                  >
                    <p className="text-xs text-slate-500 underline decoration-slate-300 underline-offset-4 group-hover:text-blue-700 group-hover:decoration-blue-700 transition-colors">
                      My Classes
                    </p>
                    <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                      {studentOverview.enrolledClassCount}
                    </p>
                  </AppLink>
                  <AppLink
                    to="/student/history"
                    className="group bg-white px-4 sm:px-5 py-3.5 block hover:bg-slate-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700"
                  >
                    <p className="text-xs text-slate-500 underline decoration-slate-300 underline-offset-4 group-hover:text-blue-700 group-hover:decoration-blue-700 transition-colors">
                      Completed / Avg
                    </p>
                    <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                      {studentOverview.completedCount}
                      {studentOverview.publishedAvgPct !== null
                        ? ` (${studentOverview.publishedAvgPct}%)`
                        : ''}
                    </p>
                  </AppLink>
                </section>
                {(showQuickJoin || exams.length === 0) && (
                  <section
                    aria-label="Enter exam with Class ID and Join Code"
                    className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="space-y-0.5">
                        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                          <KeyRound className="h-4 w-4 text-blue-700" aria-hidden="true" />
                          <span>Join Exam by Class ID &amp; Code</span>
                        </h2>
                        <p className="text-xs text-slate-500">
                          Enter the Class ID and Join Code shared by your instructor to unlock and
                          launch the exam.
                        </p>
                      </div>
                      <form
                        onSubmit={handleUnlockClassExam}
                        className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
                      >
                        <input
                          type="text"
                          aria-label="Class ID"
                          value={unlockClassId}
                          onChange={(e) => setUnlockClassId(normalizeClassId(e.target.value))}
                          placeholder="Class ID (CLS-SEC410)"
                          maxLength={48}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono uppercase text-slate-900 focus:border-blue-700 focus:outline-none sm:w-48"
                        />
                        <input
                          type="text"
                          aria-label="Join Code"
                          value={unlockJoinCode}
                          onChange={(e) => setUnlockJoinCode(normalizeJoinCode(e.target.value))}
                          placeholder="Join Code (SEC410C)"
                          maxLength={12}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono uppercase text-slate-900 focus:border-blue-700 focus:outline-none sm:w-40"
                        />
                        <button
                          type="submit"
                          disabled={unlockingExam}
                          className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                        >
                          {unlockingExam ? 'Joining...' : 'Join Exam'}
                        </button>
                      </form>
                    </div>
                    {unlockNotice && (
                      <div
                        role="status"
                        className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900"
                      >
                        {unlockNotice}
                      </div>
                    )}
                  </section>
                )}

                {inProgressExam && (
                  <section
                    role="status"
                    className="bg-amber-50 border border-amber-200 rounded-xl px-5 py-3.5"
                  >
                    <p className="text-xs font-semibold text-amber-800">
                      Active Exam In Progress
                    </p>
                    <p className="text-sm text-slate-900 mt-0.5">
                      <AppLink
                        to={`/student/exams/${inProgressExam.id}`}
                        className="inline-flex items-center gap-1.5 font-semibold text-blue-800 underline decoration-blue-400 underline-offset-4 hover:text-blue-900 hover:decoration-blue-800 py-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                      >
                        <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{inProgressExam.title}</span>
                      </AppLink>{' '}
                      <span className="text-slate-700">
                        — click title to resume; server countdown and saved answers are preserved.
                      </span>
                    </p>
                  </section>
                )}

                {exams.length === 0 ? (
                  <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
                    <FileText className="h-7 w-7 text-slate-300 mx-auto" aria-hidden="true" />
                    <h2 className="font-display text-base font-semibold text-slate-900">
                      No exams available for your account yet
                    </h2>
                    <p className="text-sm text-slate-500 max-w-md mx-auto">
                      Exams are scoped to enrolled classes or Class ID &amp; Join Code invites.
                      Join a class or enter your credentials above.
                    </p>
                    <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
                      <AppLink
                        to="/student/classes"
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800"
                      >
                        <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Join a Class</span>
                      </AppLink>
                      {serverPolicy?.allow_demo_seeding !== false && (
                        <button
                          type="button"
                          data-testid="student-load-demo-btn"
                          disabled={seedingStudentDemo}
                          onClick={() => void handleSeedStudentDemoData()}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60"
                        >
                          <span>
                            {seedingStudentDemo ? 'Loading Demo Data...' : 'Load Demo Data'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <div className="relative w-full sm:w-56">
                          <Search
                            className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                            aria-hidden="true"
                          />
                          <input
                            type="search"
                            aria-label="Search available exams"
                            value={examSearch}
                            onChange={(e) => setExamSearch(e.target.value)}
                            placeholder="Search title or subject..."
                            className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                          />
                        </div>
                        <select
                          id="student-class-filter"
                          aria-label="Filter available exams by class"
                          value={classFilter}
                          onChange={(e) => setClassFilter(e.target.value)}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
                        >
                          <option value="all">All Classes ({exams.length})</option>
                          <option value="classes">Class-Based Only</option>
                          <option value="class_code">Zoom-Style Join (ID + Code)</option>
                          {enrolledClasses.map((cls) => (
                            <option key={cls.id} value={cls.id}>
                              {cls.name}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label="Filter available exams by status"
                          value={statusFilter}
                          onChange={(e) => setStatusFilter(e.target.value as StudentExamStatusFilter)}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
                        >
                          <option value="all">All Statuses</option>
                          <option value="open">Open Now</option>
                          <option value="in_progress">In Progress</option>
                          <option value="retake_ready">Retake Ready</option>
                          <option value="upcoming">Upcoming</option>
                          <option value="closed">Closed</option>
                        </select>
                      </div>
                      <span className="text-xs font-mono text-slate-500 tabular-nums">
                        {visibleExams.length} of {exams.length}
                      </span>
                    </div>

                    {visibleExams.length === 0 ? (
                      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                        No exams match the current filters.
                      </div>
                    ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                    {visibleExams.map((exam) => {
                      const attempt = exam.my_attempt;
                      const canStart = exam.schedule_state === 'open' && exam.question_count > 0 && !attempt;
                      const canResume = attempt?.status === 'in_progress';
                      const completed = attempt && attempt.status !== 'in_progress';
                      const canRetake = canStudentRetakeExam(exam);
                      const qCount = exam.effective_question_count ?? exam.question_count;
                      const titleHref =
                        canStart || canResume
                          ? `/student/exams/${exam.id}`
                          : completed
                            ? `/student/attempts/${attempt.id}`
                            : null;

                      return (
                        <article
                          key={exam.id}
                          className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-5"
                        >
                          <div className="space-y-3">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span className="font-medium text-slate-500">
                                  {exam.subject || 'General'}
                                </span>
                                <span className="font-medium text-blue-700">
                                  {formatExamAudienceLabel(exam)}
                                </span>
                              </div>
                              <h2 className="font-display text-lg font-semibold text-slate-900">
                                {titleHref ? (
                                  <AppLink
                                    to={titleHref}
                                    className="inline-block py-0.5 text-slate-900 underline decoration-slate-300 underline-offset-4 hover:text-blue-700 hover:decoration-blue-700 transition-colors rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                                  >
                                    {exam.title}
                                  </AppLink>
                                ) : (
                                  exam.title
                                )}
                              </h2>
                              {exam.description && (
                                <p className="text-xs text-slate-600 leading-relaxed">
                                  {exam.description}
                                </p>
                              )}
                            </div>

                            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-xs">
                              <div>
                                <dt className="text-slate-400">Duration</dt>
                                <dd className="font-mono font-medium text-slate-900 tabular-nums mt-0.5">
                                  {exam.duration_minutes} min
                                </dd>
                              </div>
                              <div>
                                <dt className="text-slate-400">Questions</dt>
                                <dd className="font-mono font-medium text-slate-900 tabular-nums mt-0.5">
                                  {qCount}
                                </dd>
                              </div>
                              <div>
                                <dt className="text-slate-400">Warnings</dt>
                                <dd className="font-mono font-medium text-slate-900 tabular-nums mt-0.5">
                                  Max {exam.max_violations}
                                </dd>
                              </div>
                              <div>
                                <dt className="text-slate-400">Camera</dt>
                                <dd className="font-medium text-slate-900 mt-0.5">
                                  {exam.require_webcam ? 'Mandatory' : 'Optional'}
                                  {exam.has_access_code ? ' · Code' : ''}
                                </dd>
                              </div>
                            </dl>

                            <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                              {formatDateTime(exam.start_time)} – {formatDateTime(exam.end_time)}
                            </p>
                          </div>

                        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                          <div className="text-xs">
                            {completed ? (
                              <div className="space-y-0.5">
                                <AttemptStatusLabel status={attempt.status} />
                                {attempt.results_published && attempt.score !== null ? (
                                  <p className="font-mono text-slate-700 tabular-nums">
                                    Score: {attempt.score} / {attempt.total_marks}
                                  </p>
                                ) : (
                                  <p className="text-slate-500">Results pending teacher review</p>
                                )}
                                {canRetake && (
                                  <p className="font-medium text-emerald-700">
                                    Retake enabled by instructor
                                  </p>
                                )}
                              </div>
                            ) : canResume ? (
                              <AttemptStatusLabel status="in_progress" />
                            ) : exam.schedule_state === 'upcoming' ? (
                              <span className="text-slate-500 font-medium">Opens soon</span>
                            ) : exam.schedule_state === 'closed' ? (
                              <span className="text-slate-500 font-medium">Schedule closed</span>
                            ) : exam.question_count === 0 ? (
                              <span className="text-slate-500 font-medium">Awaiting questions</span>
                            ) : (
                              <span className="text-emerald-700 font-medium">Open for attempt</span>
                            )}
                          </div>

                          {completed && canRetake && (
                            <AppLink
                              to={`/student/exams/${exam.id}`}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Retake Exam</span>
                            </AppLink>
                          )}
                        </div>
                      </article>
                    );
                  })}
                  </div>
                    )}
                  </>
                )}
              </div>
            );
          })()
        ) : history.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
            <FileText className="h-7 w-7 text-slate-300 mx-auto" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              No completed attempts yet
            </h2>
            <p className="text-sm text-slate-500 max-w-md mx-auto">
              Your graded exam results, answer reviews, and Study Guide statistics will appear here
              after submission.
            </p>
            {serverPolicy?.allow_demo_seeding !== false && (
              <div className="pt-1">
                <button
                  type="button"
                  data-testid="student-history-load-demo-btn"
                  disabled={seedingStudentDemo}
                  onClick={() => void handleSeedStudentDemoData()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60"
                >
                  <span>
                    {seedingStudentDemo ? 'Loading Demo Data...' : 'Load Demo Exam & Study Data'}
                  </span>
                </button>
              </div>
            )}
          </div>
        ) : (
          (() => {
            const publishedItems = history.filter(
              (h) => h.results_published && h.score !== null && h.total_marks > 0,
            );
            const avgPct =
              publishedItems.length > 0
                ? Math.round(
                    publishedItems.reduce(
                      (sum, h) => sum + ((h.score ?? 0) / h.total_marks) * 100,
                      0,
                    ) / publishedItems.length,
                  )
                : null;
            const cleanCount = history.filter((h) => h.violation_count === 0).length;
            const studyStats = buildStudyGuideStats(
              history.map((h) => ({
                attemptId: h.id,
                examTitle: h.exam_title,
                subject: h.subject,
                passingPercentage: h.passing_percentage,
                score: h.score,
                totalMarks: h.total_marks,
                resultsPublished: h.results_published,
                submittedAt: h.submit_time || h.start_time,
                review: h.review,
              })),
            );

            return (
              <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200">
                  <div className="flex items-center gap-6 overflow-x-auto">
                    <button
                      type="button"
                      onClick={() => setHistorySubView('attempts')}
                      className={`min-h-[44px] pb-3 text-sm font-medium border-b-2 -mb-px transition-colors whitespace-nowrap ${
                        historySubView === 'attempts'
                          ? 'border-blue-700 text-blue-700 font-semibold'
                          : 'border-transparent text-slate-500 hover:text-slate-900'
                      }`}
                    >
                      Attempt History ({history.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setHistorySubView('study_guide')}
                      data-testid="student-study-guide-tab"
                      className={`min-h-[44px] pb-3 text-sm font-medium border-b-2 -mb-px transition-colors whitespace-nowrap ${
                        historySubView === 'study_guide'
                          ? 'border-blue-700 text-blue-700 font-semibold'
                          : 'border-transparent text-slate-500 hover:text-slate-900'
                      }`}
                    >
                      Study Guide Statistics
                      {studyStats.focusTopicCount > 0
                        ? ` (${studyStats.focusTopicCount} focus)`
                        : ''}
                    </button>
                  </div>
                </div>

                {historySubView === 'study_guide' ? (
                  <StudyGuideStatsPanel
                    stats={studyStats}
                    mode="cumulative"
                    targetAccuracyPct={user.preferences?.study_goal_percentage}
                  />
                ) : (
                  <div className="space-y-4">
                    <section
                      aria-label="Exam history summary"
                      className="bg-slate-200 border border-slate-200 rounded-xl grid grid-cols-1 sm:grid-cols-3 gap-px overflow-hidden"
                    >
                      <div className="bg-white px-5 py-3.5">
                        <p className="text-xs text-slate-500">Completed Attempts</p>
                        <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                          {history.length}
                        </p>
                      </div>
                      <div className="bg-white px-5 py-3.5">
                        <p className="text-xs text-slate-500">Published Average</p>
                        <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                          {avgPct !== null ? `${avgPct}%` : 'Pending'}
                        </p>
                      </div>
                      {studyStats.publishedExamCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => setHistorySubView('study_guide')}
                          className="group bg-white px-5 py-3.5 text-left block w-full hover:bg-slate-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700"
                        >
                          <p className="text-xs text-slate-500 underline decoration-slate-300 underline-offset-4 group-hover:text-blue-700 group-hover:decoration-blue-700 transition-colors">
                            Zero-Warning Attempts
                          </p>
                          <p className="font-mono text-xl font-bold text-emerald-700 tabular-nums mt-0.5">
                            {cleanCount} / {history.length}
                          </p>
                        </button>
                      ) : (
                        <div className="bg-white px-5 py-3.5">
                          <p className="text-xs text-slate-500">Zero-Warning Attempts</p>
                          <p className="font-mono text-xl font-bold text-emerald-700 tabular-nums mt-0.5">
                            {cleanCount} / {history.length}
                          </p>
                        </div>
                      )}
                    </section>

                {(() => {
                  const hasAnyRetake = history.some(
                    (item) => item.status !== 'in_progress' && item.retake_allowed,
                  );
                  return (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full min-w-[600px] text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500 bg-slate-50">
                        <th className="py-3 px-4">Exam</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4 text-right">Score</th>
                        <th className="py-3 px-4 text-right">Warnings</th>
                        <th className="py-3 px-4">Submitted</th>
                        {hasAnyRetake && <th className="py-3 px-4 text-right">Retake</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-sm">
                      {history.map((item) => {
                        const showScore = item.results_published && item.score !== null;
                        const pct =
                          showScore && item.total_marks > 0 && item.score !== null
                            ? Math.round((item.score / item.total_marks) * 100)
                            : 0;
                        const itemHref =
                          item.status === 'in_progress'
                            ? `/student/exams/${item.exam_id}`
                            : `/student/attempts/${item.id}`;
                        return (
                          <tr key={item.id} className="hover:bg-slate-50">
                            <td className="py-3 px-4 font-medium text-slate-900">
                              <AppLink
                                to={itemHref}
                                className="inline-block py-1 font-semibold text-slate-900 underline decoration-slate-300 underline-offset-4 hover:text-blue-700 hover:decoration-blue-700 transition-colors rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                              >
                                {item.exam_title}
                              </AppLink>
                            </td>
                            <td className="py-3 px-4">
                              <AttemptStatusLabel status={item.status} />
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                              {showScore ? `${item.score}/${item.total_marks} (${pct}%)` : 'Pending review'}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                              {item.violation_count}
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-500 font-mono tabular-nums">
                              {formatDateTime(item.submit_time || item.start_time)}
                            </td>
                            {hasAnyRetake && (
                              <td className="py-3 px-4 text-right">
                                {item.status !== 'in_progress' && item.retake_allowed ? (
                                  <AppLink
                                    to={`/student/exams/${item.exam_id}`}
                                    className="text-xs font-semibold text-emerald-700 hover:underline whitespace-nowrap"
                                  >
                                    Retake
                                  </AppLink>
                                ) : (
                                  <span className="text-xs text-slate-400">—</span>
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                  );
                })()}
                  </div>
                )}
              </div>
            );
          })()
        )}
      </main>
    </div>
  );
}
