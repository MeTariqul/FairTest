import {
  BarChart3,
  BookMarked,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  GraduationCap,
  Mail,
  MousePointer2,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Send,
  SlidersHorizontal,
  Trash2,
  UserCog,
} from 'lucide-react';
import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {api} from '../../api/client';
import {LOGOUT_LABEL} from '../../config/labels';
import type {
  ClassSummary,
  DifficultyLevel,
  Exam,
  ExamVisibilityMode,
  ProctoringConfig,
  PublicServerPolicy,
  QuestionBankItem,
  QuestionType,
  RiskThresholds,
  TeacherAttemptRow,
  TeacherQuestion,
  User,
  UserPreferences,
  ViolationWeights,
} from '../../types/index';
import {
  canInstructorToggleRetake,
  DEFAULT_PROCTORING_CONFIG,
  DEFAULT_THRESHOLDS,
  DEFAULT_WEIGHTS,
  filterExamsByClass,
  formatDateTime,
  formatDifficultyLabel,
  formatExamAudienceLabel,
  formatQuestionType,
  formatReviewDecision,
  normalizeProctoringConfig,
  normalizeRiskThresholds,
  normalizeVisibilityMode,
  parseAcceptedAnswersInput,
  parseFiniteIntInRange,
  validateExamScheduleWindow,
} from '../../utils/examLogic';
import {extractTeacherExamDefaults, normalizeUserPreferences} from '../../utils/preferences';
import {computeTeacherOverview} from '../../utils/rbac';
import type {AppRoute} from '../../utils/router';
import {AppLink} from '../common/AppLink';
import {CheatReportPanel} from './CheatReportPanel';
import {BrandLogo} from '../common/BrandLogo';
import {ConfirmActionDialog} from '../common/ConfirmActionDialog';
import {ExamAnalyticsPanel} from './ExamAnalyticsPanel';
import {MailCenterPanel} from '../panels/MailCenterPanel';
import {MouseBehaviorModelPanel} from '../panels/MouseBehaviorModelPanel';
import {ProfileSettingsPanel} from '../panels/ProfileSettingsPanel';
import {QuestionBankPanel} from './QuestionBankPanel';
import {AttemptStatusLabel, RiskIndicator} from '../common/StatusText';
import {TeacherClassesPanel} from './TeacherClassesPanel';

export type TeacherTab = 'exams' | 'classes' | 'bank' | 'results';
type TeacherDashboardTab = TeacherTab | 'mail' | 'mouse_model' | 'profile';

function toLocalInputValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function TeacherWorkspacePanels({
  activeTab,
  onSelectTab,
  routePrefix = '/teacher',
  isAdmin = routePrefix === '/admin',
  currentUserId,
  currentUser,
  userPreferences,
  onUserUpdated,
  routeQuestionExamId = null,
  routeResultExamId = null,
  routeResultsSubView = 'submissions',
  routeInspectAttemptId = null,
  onNavigate,
  defaultDuration = 20,
  defaultMaxViolations = 3,
}: {
  activeTab: TeacherTab;
  onSelectTab: (tab: TeacherTab) => void;
  routePrefix?: '/teacher' | '/admin';
  isAdmin?: boolean;
  currentUserId?: string;
  currentUser?: User;
  userPreferences?: UserPreferences;
  onUserUpdated?: (updated: User) => void;
  routeQuestionExamId?: string | null;
  routeResultExamId?: string | null;
  routeResultsSubView?: 'submissions' | 'analytics';
  routeInspectAttemptId?: string | null;
  onNavigate?: (path: string, replace?: boolean) => void;
  defaultDuration?: number;
  defaultMaxViolations?: number;
}) {
  const [exams, setExams] = useState<Exam[]>([]);
  const [classes, setClasses] = useState<ClassSummary[]>([]);
  const [serverPolicy, setServerPolicy] = useState<PublicServerPolicy | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create/Edit Exam form state
  const [showExamForm, setShowExamForm] = useState(false);
  const [editingExamId, setEditingExamId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [examSubject, setExamSubject] = useState('General');
  const [description, setDescription] = useState('');
  const [duration, setDuration] = useState(20);
  const [startTime, setStartTime] = useState(() =>
    toLocalInputValue(new Date(Date.now() - 600_000).toISOString()),
  );
  const [endTime, setEndTime] = useState(() =>
    toLocalInputValue(new Date(Date.now() + 7 * 86_400_000).toISOString()),
  );
  const [maxViolations, setMaxViolations] = useState(3);
  const [requireWebcam, setRequireWebcam] = useState(true);
  const [proctoringConfig, setProctoringConfig] = useState<ProctoringConfig>({
    ...DEFAULT_PROCTORING_CONFIG,
  });
  const [visibilityMode, setVisibilityMode] = useState<ExamVisibilityMode>('classes');
  const [selectedClassIds, setSelectedClassIds] = useState<string[]>([]);
  const [resultsPublished, setResultsPublished] = useState(true);
  const [passingPercentage, setPassingPercentage] = useState(50);
  const [accessCode, setAccessCode] = useState('');
  const [poolCount, setPoolCount] = useState(0);
  const [weights, setWeights] = useState<ViolationWeights>({...DEFAULT_WEIGHTS});
  const [riskThresholds, setRiskThresholds] = useState<RiskThresholds>({...DEFAULT_THRESHOLDS});
  const [savingExam, setSavingExam] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);
  const [seedingSample, setSeedingSample] = useState(false);
  const [demoSummary, setDemoSummary] = useState<Array<{
    id: string;
    name: string;
    join_code: string;
    exam_type: string;
  }> | null>(null);
  const [quickClassName, setQuickClassName] = useState('');
  const [quickClassSection, setQuickClassSection] = useState('');
  const [creatingQuickClass, setCreatingQuickClass] = useState(false);
  const [showAdvancedScoring, setShowAdvancedScoring] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<
    | {kind: 'exam'; exam: Exam}
    | {kind: 'question'; question: TeacherQuestion}
    | null
  >(null);
  const [confirmDeleteBusy, setConfirmDeleteBusy] = useState(false);
  const [confirmDeleteError, setConfirmDeleteError] = useState<string | null>(null);

  // Filters
  const [examSearch, setExamSearch] = useState('');
  const [examClassFilter, setExamClassFilter] = useState<'all' | 'classes' | 'class_code' | string>('all');
  const [examScheduleFilter, setExamScheduleFilter] = useState<'all' | 'open' | 'upcoming' | 'closed' | 'held'>('all');
  const [attemptSearch, setAttemptSearch] = useState('');
  const [riskFilter, setRiskFilter] = useState<'all' | 'low' | 'medium' | 'high' | 'flagged' | 'retake_on'>(
    () => userPreferences?.default_results_filter ?? 'all',
  );

  // Exam Question Editor
  const [managingExam, setManagingExam] = useState<Exam | null>(null);
  const [questions, setQuestions] = useState<TeacherQuestion[]>([]);
  const [qType, setQType] = useState<QuestionType>('mcq');
  const [qText, setQText] = useState('');
  const [qOptions, setQOptions] = useState(['', '', '', '']);
  const [qCorrect, setQCorrect] = useState(0);
  const [qAcceptedRaw, setQAcceptedRaw] = useState('');
  const [qMarks, setQMarks] = useState(1);
  const [qSubject, setQSubject] = useState('General');
  const [qTopic, setQTopic] = useState('');
  const [qDifficulty, setQDifficulty] = useState<DifficultyLevel>('medium');
  const [saveToBank, setSaveToBank] = useState(false);
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);
  const [savingQuestion, setSavingQuestion] = useState(false);
  const [questionSubjectFilter, setQuestionSubjectFilter] = useState<string>('all');

  // Inline Question Bank Import
  const [showBankPicker, setShowBankPicker] = useState(false);
  const [bankItems, setBankItems] = useState<QuestionBankItem[]>([]);
  const [bankPickIds, setBankPickIds] = useState<string[]>([]);
  const [bankSubjectFilter, setBankSubjectFilter] = useState<string>('all');
  const [importingBank, setImportingBank] = useState(false);

  // Results, Analytics & Cheat Report
  const [selectedResultExamId, setSelectedResultExamId] = useState<string | null>(null);
  const [resultsSubView, setResultsSubView] = useState<'submissions' | 'analytics'>('submissions');
  const [attempts, setAttempts] = useState<TeacherAttemptRow[]>([]);
  const [loadingAttempts, setLoadingAttempts] = useState(false);
  const [inspectAttemptId, setInspectAttemptId] = useState<string | null>(null);
  const [publishingResults, setPublishingResults] = useState(false);
  const [togglingRetakeId, setTogglingRetakeId] = useState<string | null>(null);

  const loadExams = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, clsRes] = await Promise.all([api.listExams(), api.listClasses()]);
      setExams(res.exams);
      setClasses(clsRes.classes);
      if (res.exams.length > 0 && selectedResultExamId === null) {
        setSelectedResultExamId(res.exams[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load exams');
    } finally {
      setLoading(false);
    }
  }, [selectedResultExamId]);

  useEffect(() => {
    loadExams();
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
  }, [loadExams]);

  useEffect(() => {
    if (activeTab === 'exams') {
      loadExams();
    }
  }, [activeTab, loadExams]);

  const loadAttempts = useCallback(async (examId: string) => {
    setLoadingAttempts(true);
    setError(null);
    try {
      const res = await api.listExamAttempts(examId);
      setAttempts(res.attempts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load attempts');
    } finally {
      setLoadingAttempts(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'results' && selectedResultExamId !== null) {
      loadAttempts(selectedResultExamId);
    }
  }, [activeTab, selectedResultExamId, loadAttempts]);

  const resetQuestionForm = useCallback(
    (defaultSubject?: string) => {
      setEditingQuestionId(null);
      setQType('mcq');
      setQText('');
      setQOptions(['', '', '', '']);
      setQCorrect(0);
      setQAcceptedRaw('');
      setQMarks(1);
      setQSubject(defaultSubject || managingExam?.subject || 'General');
      setQTopic('');
      setQDifficulty('medium');
      setSaveToBank(false);
    },
    [managingExam?.subject],
  );

  const loadExamQuestionsById = useCallback(
    async (examId: string) => {
      setShowExamForm(false);
      setError(null);
      setNotice(null);
      setShowBankPicker(false);
      setBankPickIds([]);
      setQuestionSubjectFilter('all');
      try {
        const detail = await api.getExamDetail(examId);
        setManagingExam(detail.exam);
        setQuestions(detail.questions);
        resetQuestionForm(detail.exam.subject || 'General');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load questions');
      }
    },
    [resetQuestionForm],
  );

  useEffect(() => {
    if (routeQuestionExamId !== null) {
      if (managingExam?.id !== routeQuestionExamId) {
        void loadExamQuestionsById(routeQuestionExamId);
      }
    } else if (onNavigate && managingExam !== null) {
      setManagingExam(null);
    }
  }, [routeQuestionExamId, managingExam, loadExamQuestionsById, onNavigate]);

  useEffect(() => {
    if (routeResultExamId !== null && routeResultExamId !== selectedResultExamId) {
      setSelectedResultExamId(routeResultExamId);
    }
  }, [routeResultExamId, selectedResultExamId]);

  useEffect(() => {
    if (onNavigate) {
      setResultsSubView(routeResultsSubView);
      setInspectAttemptId(routeInspectAttemptId);
    }
  }, [onNavigate, routeInspectAttemptId, routeResultsSubView]);

  function openNewExamForm(preselectedClassId?: string) {
    setEditingExamId(null);
    const targetClass =
      (preselectedClassId ? classes.find((c) => c.id === preselectedClassId) : classes[0]) ??
      undefined;
    const presetDefaults = extractTeacherExamDefaults(
      {
        ...(userPreferences ?? {}),
        default_exam_duration: userPreferences?.default_exam_duration ?? defaultDuration,
        default_max_violations: userPreferences?.default_max_violations ?? defaultMaxViolations,
      },
      serverPolicy,
    );
    const webcamDefault =
      userPreferences?.default_require_webcam !== undefined
        ? presetDefaults.require_webcam
        : serverPolicy?.require_student_face_verification !== false;
    setTitle('');
    setExamSubject(targetClass?.subject || 'General');
    setDescription('');
    setDuration(presetDefaults.duration_minutes);
    setStartTime(toLocalInputValue(new Date(Date.now() - 600_000).toISOString()));
    setEndTime(toLocalInputValue(new Date(Date.now() + 7 * 86_400_000).toISOString()));
    setMaxViolations(presetDefaults.max_violations);
    setRequireWebcam(webcamDefault);
    setProctoringConfig(presetDefaults.proctoring_config);
    setVisibilityMode(presetDefaults.visibility_mode);
    setSelectedClassIds(targetClass ? [targetClass.id] : []);
    setResultsPublished(presetDefaults.results_published);
    setPassingPercentage(presetDefaults.passing_percentage);
    setAccessCode('');
    setPoolCount(0);
    setWeights(presetDefaults.weights);
    setRiskThresholds(presetDefaults.risk_thresholds);
    setShowAdvancedScoring(false);
    setShowExamForm(true);
    setManagingExam(null);
    setNotice(null);
  }

  async function handleSaveAsPreset() {
    if (!currentUser || !onUserUpdated) return;
    setSavingPreset(true);
    setError(null);
    setNotice(null);
    try {
      const sanitizedWeights: ViolationWeights = {
        tab_switch: parseFiniteIntInRange(weights.tab_switch, DEFAULT_WEIGHTS.tab_switch, 0, 20),
        exit_fullscreen: parseFiniteIntInRange(weights.exit_fullscreen, DEFAULT_WEIGHTS.exit_fullscreen, 0, 20),
        copy_paste: parseFiniteIntInRange(weights.copy_paste, DEFAULT_WEIGHTS.copy_paste, 0, 20),
        no_face: parseFiniteIntInRange(weights.no_face, DEFAULT_WEIGHTS.no_face, 0, 20),
        multiple_faces: parseFiniteIntInRange(weights.multiple_faces, DEFAULT_WEIGHTS.multiple_faces, 0, 20),
        face_mismatch: parseFiniteIntInRange(weights.face_mismatch, DEFAULT_WEIGHTS.face_mismatch, 0, 20),
        mouse_anomaly: parseFiniteIntInRange(weights.mouse_anomaly, DEFAULT_WEIGHTS.mouse_anomaly, 0, 20),
        network_io: parseFiniteIntInRange(weights.network_io, DEFAULT_WEIGHTS.network_io ?? 3, 0, 20),
      };
      const sanitizedThresholds = normalizeRiskThresholds(
        riskThresholds.low_max,
        riskThresholds.medium_max,
        DEFAULT_THRESHOLDS,
      );
      const maxDurationCap = serverPolicy?.max_exam_duration_minutes ?? 360;
      const nextPrefs = normalizeUserPreferences(
        {
          ...(currentUser.preferences ?? {}),
          default_exam_duration: parseFiniteIntInRange(duration, defaultDuration, 5, maxDurationCap),
          default_max_violations: parseFiniteIntInRange(maxViolations, defaultMaxViolations, 1, 20),
          default_passing_percentage: parseFiniteIntInRange(
            passingPercentage,
            serverPolicy?.default_passing_percentage ?? 50,
            0,
            100,
          ),
          default_require_webcam: requireWebcam,
          default_results_published: resultsPublished,
          default_visibility_mode: visibilityMode,
          default_proctoring_config: proctoringConfig,
          default_weights: sanitizedWeights,
          default_risk_thresholds: sanitizedThresholds,
        },
        serverPolicy,
      );
      const res = await api.updateProfile({
        name: currentUser.name,
        department: currentUser.department ?? '',
        student_id: currentUser.student_id ?? '',
        bio: currentUser.bio ?? '',
        preferences: nextPrefs,
      });
      onUserUpdated(res.user);
      setNotice('Saved current exam settings as your personal authoring preset.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save exam preset.');
    } finally {
      setSavingPreset(false);
    }
  }

  function openEditExamForm(exam: Exam) {
    setEditingExamId(exam.id);
    setTitle(exam.title);
    setExamSubject(exam.subject || 'General');
    setDescription(exam.description);
    setDuration(exam.duration_minutes);
    setStartTime(toLocalInputValue(exam.start_time));
    setEndTime(toLocalInputValue(exam.end_time));
    setMaxViolations(exam.max_violations);
    setRequireWebcam(exam.require_webcam);
    setProctoringConfig(normalizeProctoringConfig(exam.proctoring_config));
    setVisibilityMode(normalizeVisibilityMode(exam.visibility_mode));
    setSelectedClassIds(
      exam.assigned_class_ids && exam.assigned_class_ids.length > 0
        ? exam.assigned_class_ids
        : (exam.assigned_classes ?? []).map((c) => c.id),
    );
    setResultsPublished(exam.results_published);
    setPassingPercentage(exam.passing_percentage ?? 50);
    setAccessCode(exam.access_code ?? '');
    setPoolCount(exam.pool_count ?? 0);
    setWeights({...DEFAULT_WEIGHTS, ...exam.weights});
    setRiskThresholds({...(exam.risk_thresholds ?? DEFAULT_THRESHOLDS)});
    setShowAdvancedScoring(false);
    setShowExamForm(true);
    setManagingExam(null);
    setNotice(null);
  }

  async function handleSaveExam(e: FormEvent) {
    e.preventDefault();
    if (selectedClassIds.length === 0) {
      setError(
        visibilityMode === 'class_code'
          ? 'Select at least one class for a Zoom-style Class ID & Join Code exam.'
          : 'Select at least one class for a class-based exam.',
      );
      return;
    }
    const schedule = validateExamScheduleWindow(startTime, endTime);
    if (!schedule.valid) {
      setError('error' in schedule ? schedule.error : 'Invalid exam schedule.');
      return;
    }
    setSavingExam(true);
    setError(null);
    setNotice(null);
    try {
      const maxDurationCap = serverPolicy?.max_exam_duration_minutes ?? 360;
      const sanitizedWeights: ViolationWeights = {
        tab_switch: parseFiniteIntInRange(weights.tab_switch, DEFAULT_WEIGHTS.tab_switch, 0, 20),
        exit_fullscreen: parseFiniteIntInRange(weights.exit_fullscreen, DEFAULT_WEIGHTS.exit_fullscreen, 0, 20),
        copy_paste: parseFiniteIntInRange(weights.copy_paste, DEFAULT_WEIGHTS.copy_paste, 0, 20),
        no_face: parseFiniteIntInRange(weights.no_face, DEFAULT_WEIGHTS.no_face, 0, 20),
        multiple_faces: parseFiniteIntInRange(weights.multiple_faces, DEFAULT_WEIGHTS.multiple_faces, 0, 20),
        face_mismatch: parseFiniteIntInRange(weights.face_mismatch, DEFAULT_WEIGHTS.face_mismatch, 0, 20),
        mouse_anomaly: parseFiniteIntInRange(weights.mouse_anomaly, DEFAULT_WEIGHTS.mouse_anomaly, 0, 20),
        network_io: parseFiniteIntInRange(weights.network_io, DEFAULT_WEIGHTS.network_io ?? 3, 0, 20),
      };
      const payload = {
        title,
        subject: examSubject.trim() || 'General',
        description,
        duration_minutes: parseFiniteIntInRange(duration, defaultDuration, 1, maxDurationCap),
        start_time: schedule.startIso,
        end_time: schedule.endIso,
        max_violations: parseFiniteIntInRange(maxViolations, defaultMaxViolations, 1, 20),
        require_webcam: requireWebcam,
        proctoring_config: proctoringConfig,
        visibility_mode: visibilityMode,
        class_ids: selectedClassIds,
        results_published: resultsPublished,
        passing_percentage: parseFiniteIntInRange(
          passingPercentage,
          serverPolicy?.default_passing_percentage ?? 50,
          0,
          100,
        ),
        access_code: accessCode.trim(),
        pool_count: parseFiniteIntInRange(poolCount, 0, 0, 500),
        weights: sanitizedWeights,
        risk_thresholds: normalizeRiskThresholds(
          riskThresholds.low_max,
          riskThresholds.medium_max,
          DEFAULT_THRESHOLDS,
        ),
      };
      if (editingExamId) {
        await api.updateExam(editingExamId, payload);
        setNotice('Exam settings updated.');
      } else {
        const res = await api.createExam(payload);
        setSelectedResultExamId(res.exam.id);
        setNotice(`Exam "${res.exam.title}" created.`);
      }
      setShowExamForm(false);
      await loadExams();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save exam');
    } finally {
      setSavingExam(false);
    }
  }

  async function handleCloneExam(exam: Exam) {
    setError(null);
    setNotice(null);
    try {
      const res = await api.cloneExam(exam.id);
      setNotice(`Cloned "${exam.title}" as "${res.exam.title}".`);
      await loadExams();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clone exam');
    }
  }

  async function handleDeleteExam(exam: Exam) {
    setConfirmDeleteBusy(true);
    setConfirmDeleteError(null);
    setError(null);
    setNotice(null);
    try {
      await api.deleteExam(exam.id);
      if (managingExam?.id === exam.id) setManagingExam(null);
      if (selectedResultExamId === exam.id) setSelectedResultExamId(null);
      setConfirmDelete(null);
      setNotice(`Deleted exam "${exam.title}".`);
      await loadExams();
    } catch (err) {
      setConfirmDeleteError(err instanceof Error ? err.message : 'Failed to delete exam');
    } finally {
      setConfirmDeleteBusy(false);
    }
  }

  async function openQuestionManager(exam: Exam) {
    if (onNavigate) {
      onNavigate(`${routePrefix}/exams/${exam.id}/questions`);
    }
    await loadExamQuestionsById(exam.id);
  }

  async function toggleBankPicker() {
    if (!showBankPicker) {
      setError(null);
      try {
        const res = await api.listQuestionBank();
        setBankItems(res.items);
        setBankPickIds([]);
        const examSubj = managingExam?.subject || 'General';
        const hasMatch = res.items.some(
          (item) => (item.subject || 'General').toLowerCase() === examSubj.toLowerCase(),
        );
        setBankSubjectFilter(hasMatch ? examSubj : 'all');
        setShowBankPicker(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load question bank');
      }
    } else {
      setShowBankPicker(false);
    }
  }

  async function handleImportFromBank() {
    if (!managingExam || bankPickIds.length === 0) return;
    setImportingBank(true);
    setError(null);
    try {
      const res = await api.importBankQuestions(managingExam.id, bankPickIds);
      setQuestions((prev) => [...prev, ...res.imported]);
      setBankPickIds([]);
      setShowBankPicker(false);
      setNotice(`Imported ${res.imported.length} question(s) from Question Bank.`);
      await loadExams();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import questions');
    } finally {
      setImportingBank(false);
    }
  }

  async function handleSaveQuestion(e: FormEvent) {
    e.preventDefault();
    if (!managingExam) return;
    setSavingQuestion(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        question_type: qType,
        text: qText,
        options: qType === 'mcq' ? qOptions : qType === 'true_false' ? ['True', 'False'] : [],
        correct_option: qType === 'short_answer' ? 0 : qCorrect,
        accepted_answers: qType === 'short_answer' ? parseAcceptedAnswersInput(qAcceptedRaw) : [],
        marks: parseFiniteIntInRange(qMarks, 1, 1, 20),
        subject: qSubject.trim() || managingExam.subject || 'General',
        topic: qTopic,
        difficulty: qDifficulty,
        save_to_bank: editingQuestionId ? false : saveToBank,
      };
      if (editingQuestionId) {
        const res = await api.updateQuestion(managingExam.id, editingQuestionId, payload);
        setQuestions((prev) => prev.map((q) => (q.id === editingQuestionId ? res.question : q)));
      } else {
        const res = await api.addQuestion(managingExam.id, payload);
        setQuestions((prev) => [...prev, res.question]);
      }
      resetQuestionForm(managingExam.subject || 'General');
      await loadExams();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save question');
    } finally {
      setSavingQuestion(false);
    }
  }

  async function handleDeleteQuestion(qId: string) {
    if (!managingExam) return;
    setConfirmDeleteBusy(true);
    setConfirmDeleteError(null);
    setError(null);
    try {
      await api.deleteQuestion(managingExam.id, qId);
      setQuestions((prev) => prev.filter((q) => q.id !== qId));
      setConfirmDelete(null);
      await loadExams();
    } catch (err) {
      setConfirmDeleteError(err instanceof Error ? err.message : 'Failed to delete question');
    } finally {
      setConfirmDeleteBusy(false);
    }
  }

  async function handlePublishResults(examId: string) {
    setPublishingResults(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.publishExamResults(examId);
      setNotice(
        `Results published. ${res.notified_count} student notification(s) sent.`,
      );
      await loadExams();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish results');
    } finally {
      setPublishingResults(false);
    }
  }

  async function handleToggleRetake(att: TeacherAttemptRow) {
    const nextAllow = !att.retake_allowed;
    setTogglingRetakeId(att.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.setExamStudentRetake(att.exam_id, att.user_id, nextAllow);
      setAttempts((prev) =>
        prev.map((row) =>
          row.id === att.id
            ? {
                ...row,
                status: row.status === 'in_progress' ? 'time_expired' : row.status,
                retake_allowed: res.retake_allowed,
                retake_granted_at: res.retake_granted_at,
              }
            : row,
        ),
      );
      setNotice(
        res.retake_allowed
          ? `Turned on exam retake for ${att.student_name}.`
          : `Turned off exam retake for ${att.student_name}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update retake setting');
    } finally {
      setTogglingRetakeId(null);
    }
  }

  async function handleExportExamCsv(examId: string) {
    try {
      const blob = await api.downloadExamCsv(examId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `exam_${examId}_results.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV export failed');
    }
  }

  async function handleSeedSampleData() {
    setSeedingSample(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.seedSampleData();
      setDemoSummary(res.demo_classes);
      if (
        res.created_classes > 0 ||
        res.created_exams > 0 ||
        res.created_bank_items > 0 ||
        res.created_attempts > 0
      ) {
        const parts = [
          `${res.created_classes} class(es)`,
          `${res.created_exams} exam(s)`,
          `${res.created_bank_items} question bank item(s)`,
        ];
        if (res.created_attempts > 0) {
          parts.push(
            `${res.created_attempts} student attempt(s) with ${res.created_violations} proctoring event(s)`,
          );
        }
        setNotice(`Loaded demo data: ${parts.join(', ')}.`);
      } else {
        setNotice(
          'All demo classes, exams, question bank items, and available student activity are already loaded.',
        );
      }
      await loadExams();
      if (selectedResultExamId !== null) {
        await loadAttempts(selectedResultExamId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load demo data');
    } finally {
      setSeedingSample(false);
    }
  }

  async function handleQuickCreateClass() {
    const cleanName = quickClassName.trim();
    if (cleanName.length < 2) {
      setError('Enter a class name of at least 2 characters.');
      return;
    }
    setCreatingQuickClass(true);
    setError(null);
    try {
      const res = await api.createClass({
        name: cleanName,
        subject: examSubject.trim() || 'General',
        section: quickClassSection.trim(),
      });
      setClasses((prev) => [res.class, ...prev]);
      setSelectedClassIds((prev) => [...prev, res.class.id]);
      setQuickClassName('');
      setQuickClassSection('');
      setNotice(
        `Created class "${res.class.name}" (Class ID: ${res.class.id} · Join Code: ${res.class.join_code}).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create class');
    } finally {
      setCreatingQuickClass(false);
    }
  }

  const effectiveInspectAttemptId =
    onNavigate && routeInspectAttemptId !== null ? routeInspectAttemptId : inspectAttemptId;

  if (activeTab === 'results' && effectiveInspectAttemptId !== null) {
    return (
      <CheatReportPanel
        attemptId={effectiveInspectAttemptId}
        onBack={() => {
          setInspectAttemptId(null);
          if (onNavigate) {
            onNavigate(
              selectedResultExamId !== null
                ? `${routePrefix}/results/${selectedResultExamId}`
                : `${routePrefix}/results`,
            );
          }
        }}
        onUpdated={() => {
          if (selectedResultExamId !== null) {
            void loadAttempts(selectedResultExamId);
          }
        }}
      />
    );
  }
  if (activeTab === 'classes') {
    return (
      <TeacherClassesPanel
        isAdmin={routePrefix === '/admin'}
        onCreateExamForClass={(classId) => {
          openNewExamForm(classId);
          if (onNavigate) {
            onNavigate(`${routePrefix}/exams`);
          } else {
            onSelectTab('exams');
          }
        }}
        onSeedDemoData={async () => {
          await handleSeedSampleData();
        }}
      />
    );
  }

  if (activeTab === 'bank') {
    return (
      <QuestionBankPanel
        exams={exams}
        isAdmin={isAdmin}
        currentUserId={currentUserId}
        onSeedDemoData={async () => {
          await handleSeedSampleData();
        }}
      />
    );
  }

  const teacherOverview = computeTeacherOverview(exams, classes);
  const normalizedExamSearch = examSearch.trim().toLowerCase();
  const classFilteredExams = filterExamsByClass(exams, examClassFilter);
  const scheduleFilteredExams = classFilteredExams.filter((ex) => {
    if (examScheduleFilter === 'all') return true;
    if (examScheduleFilter === 'held') return !ex.results_published;
    return ex.schedule_state === examScheduleFilter;
  });
  const filteredExams = normalizedExamSearch
    ? scheduleFilteredExams.filter(
        (ex) =>
          ex.title.toLowerCase().includes(normalizedExamSearch) ||
          (ex.subject || '').toLowerCase().includes(normalizedExamSearch) ||
          ex.description.toLowerCase().includes(normalizedExamSearch),
      )
    : scheduleFilteredExams;

  const normalizedAttemptSearch = attemptSearch.trim().toLowerCase();
  const filteredAttempts = attempts.filter((att) => {
    const matchesSearch =
      !normalizedAttemptSearch ||
      att.student_name.toLowerCase().includes(normalizedAttemptSearch) ||
      att.student_email.toLowerCase().includes(normalizedAttemptSearch);
    const matchesRisk =
      riskFilter === 'all'
        ? true
        : riskFilter === 'flagged'
          ? att.flagged_suspicious
          : riskFilter === 'retake_on'
            ? Boolean(att.retake_allowed)
            : att.risk_level === riskFilter;
    return matchesSearch && matchesRisk;
  });
  const retakeOnCount = attempts.filter((att) => Boolean(att.retake_allowed)).length;

  const selectedResultExam = exams.find((ex) => ex.id === selectedResultExamId) || null;

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="no-print p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="no-print p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 flex items-center gap-2"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {!isAdmin && serverPolicy?.maintenance_mode && (
        <div
          role="status"
          data-testid="teacher-maintenance-banner"
          className="no-print p-4 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-950"
        >
          <span className="font-semibold">Maintenance Active: </span>
          {serverPolicy.maintenance_message}
        </div>
      )}

      {serverPolicy?.announcement_banner && (
        <div
          role="status"
          data-testid="teacher-announcement-banner"
          className="no-print p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs text-slate-800"
        >
          <span className="font-semibold text-blue-800">Institution Notice: </span>
          {serverPolicy.announcement_banner}
        </div>
      )}

      {activeTab === 'exams' ? (
        <>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h1 className="font-display text-2xl font-bold text-slate-900">
                Exams &amp; Questions
              </h1>
              <p className="text-sm text-slate-600 mt-0.5">
                Publish class-based (default) or Zoom-style Class ID &amp; Join Code exams with
                scheduled windows and proctoring rules.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {serverPolicy?.allow_demo_seeding !== false && (
                <button
                  type="button"
                  data-testid="load-demo-data-btn"
                  disabled={seedingSample}
                  onClick={() => void handleSeedSampleData()}
                  className="inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                >
                  <span>{seedingSample ? 'Loading Demo Data...' : 'Load Demo Data'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => openNewExamForm()}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Create Exam</span>
              </button>
            </div>
          </div>

          {!loading && (
            <section
              aria-label="Workspace overview"
              data-testid="teacher-workspace-overview"
              className="border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 overflow-hidden"
            >
              <AppLink
                to={`${routePrefix}/classes`}
                className="group bg-white px-4 sm:px-5 py-3.5 block hover:bg-slate-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700"
              >
                <p className="text-xs text-slate-500 underline decoration-slate-300 underline-offset-4 group-hover:text-blue-700 group-hover:decoration-blue-700 transition-colors">
                  Classes
                </p>
                <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                  {teacherOverview.classCount}
                </p>
              </AppLink>
              <div className="bg-white px-4 sm:px-5 py-3.5">
                <p className="text-xs text-slate-500">Enrolled Students</p>
                <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                  {teacherOverview.totalEnrolledStudents}
                </p>
              </div>
              <div className="bg-white px-4 sm:px-5 py-3.5">
                <p className="text-xs text-slate-500">Scheduled Exams</p>
                <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                  {teacherOverview.examCount}
                  <span className="ml-1.5 text-xs font-normal text-emerald-700">
                    ({teacherOverview.openExamCount} open)
                  </span>
                </p>
              </div>
              <AppLink
                to={`${routePrefix}/results`}
                className="group bg-white px-4 sm:px-5 py-3.5 block hover:bg-slate-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700"
              >
                <p className="text-xs text-slate-500 underline decoration-slate-300 underline-offset-4 group-hover:text-blue-700 group-hover:decoration-blue-700 transition-colors">
                  Attempts / Flagged
                </p>
                <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                  {teacherOverview.totalAttempts}
                  {teacherOverview.flaggedAttempts > 0 && (
                    <span className="ml-1.5 text-xs font-semibold text-red-700">
                      ({teacherOverview.flaggedAttempts})
                    </span>
                  )}
                </p>
              </AppLink>
            </section>
          )}

          {demoSummary && demoSummary.length > 0 && (
            <section
              aria-label="Demo testing credentials"
              className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2.5 text-xs text-slate-800"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold text-blue-950">
                  Demo Testing Credentials (Classes, Join Codes &amp; Exam Access Code)
                </span>
                <button
                  type="button"
                  onClick={() => setDemoSummary(null)}
                  className="font-semibold text-blue-800 hover:underline"
                >
                  Dismiss
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {demoSummary.map((cls) => (
                  <div
                    key={cls.id}
                    className="bg-white border border-blue-100 rounded-lg px-3 py-2 space-y-0.5"
                  >
                    <p className="font-semibold text-slate-900 truncate">{cls.name}</p>
                    <p className="text-[11px] text-slate-600">{cls.exam_type}</p>
                    <p className="font-mono text-[11px] text-blue-900">
                      Class ID: <strong>{cls.id}</strong> · Join Code:{' '}
                      <strong>{cls.join_code}</strong>
                    </p>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-slate-600">
                Database Pool Exam Access Code: <code className="font-mono font-bold">DB2026</code> ·
                Includes open, camera-optional, Zoom-style ID+Code, random pool, multi-class custom
                weights, upcoming, closed archive, and Study Guide diagnostic exams.
              </p>
            </section>
          )}

          {showExamForm && (
            <form
              onSubmit={handleSaveExam}
              className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-6"
            >
              <div className="flex items-center justify-between border-b border-slate-200 pb-4">
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900">
                    {editingExamId ? 'Edit Exam Settings' : 'Create New Exam'}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Configure schedule, class access, and monitoring rules.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowExamForm(false)}
                  className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
                >
                  Cancel
                </button>
              </div>

              <datalist id="exam-subject-suggestions">
                <option value="Operating Systems" />
                <option value="Database Systems" />
                <option value="Web Security" />
                <option value="Data Structures & Algorithms" />
                <option value="AI & Ethics" />
                <option value="Computer Networks" />
                <option value="Software Engineering" />
                <option value="General" />
              </datalist>

              {/* Section 1: Basics & Schedule */}
              <fieldset className="space-y-4">
                <legend className="text-xs font-semibold text-slate-900">
                  1. Basics &amp; Schedule
                </legend>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="exam-title" className="block text-xs font-medium text-slate-700 mb-1">
                      Exam Title
                    </label>
                    <input
                      id="exam-title"
                      type="text"
                      required
                      minLength={3}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="CS-402: Distributed Systems Quiz"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label htmlFor="exam-subject" className="block text-xs font-medium text-slate-700 mb-1">
                      Subject
                    </label>
                    <input
                      id="exam-subject"
                      type="text"
                      required
                      list="exam-subject-suggestions"
                      maxLength={80}
                      value={examSubject}
                      onChange={(e) => setExamSubject(e.target.value)}
                      placeholder="Operating Systems"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label htmlFor="exam-desc" className="block text-xs font-medium text-slate-700 mb-1">
                      Instructions (optional)
                    </label>
                    <input
                      id="exam-desc"
                      type="text"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Covers consensus protocols, vector clocks, and replication."
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 md:col-span-2">
                    <div>
                      <label htmlFor="exam-duration" className="block text-xs font-medium text-slate-700 mb-1">
                        Duration (Min, max {serverPolicy?.max_exam_duration_minutes ?? 360})
                      </label>
                      <input
                        id="exam-duration"
                        type="number"
                        min={1}
                        max={serverPolicy?.max_exam_duration_minutes ?? 360}
                        required
                        value={Number.isFinite(duration) ? duration : ''}
                        onChange={(e) =>
                          setDuration(e.target.value === '' ? Number.NaN : Number(e.target.value))
                        }
                        onBlur={() =>
                          setDuration((prev) =>
                            parseFiniteIntInRange(
                              prev,
                              defaultDuration,
                              1,
                              serverPolicy?.max_exam_duration_minutes ?? 360,
                            ),
                          )
                        }
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="exam-start" className="block text-xs font-medium text-slate-700 mb-1">
                        Opens
                      </label>
                      <input
                        id="exam-start"
                        type="datetime-local"
                        required
                        value={startTime}
                        onChange={(e) => setStartTime(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="exam-end" className="block text-xs font-medium text-slate-700 mb-1">
                        Closes
                      </label>
                      <input
                        id="exam-end"
                        type="datetime-local"
                        required
                        value={endTime}
                        onChange={(e) => setEndTime(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              </fieldset>

              {/* Section 2: Class Assignment & Access Mode */}
              <fieldset className="border-t border-slate-200 pt-5 space-y-4">
                <legend className="text-xs font-semibold text-slate-900">
                  2. Class Assignment &amp; Access Mode
                </legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <label
                    className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-3 cursor-pointer transition-colors ${
                      visibilityMode === 'classes'
                        ? 'border-blue-700 bg-blue-50/40'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="exam-visibility-mode"
                      data-testid="visibility-classes-radio"
                      checked={visibilityMode === 'classes'}
                      onChange={() => setVisibilityMode('classes')}
                      className="mt-0.5 text-blue-700 focus:ring-blue-700"
                    />
                    <span>
                      <span className="font-semibold text-slate-900 block">
                        Class-Based Only (Default)
                      </span>
                      <span className="text-[11px] text-slate-500 block mt-0.5">
                        Only enrolled students in the selected classes can view and start.
                      </span>
                    </span>
                  </label>

                  <label
                    className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-3 cursor-pointer transition-colors ${
                      visibilityMode === 'class_code'
                        ? 'border-blue-700 bg-blue-50/40'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="exam-visibility-mode"
                      data-testid="visibility-class-code-radio"
                      checked={visibilityMode === 'class_code'}
                      onChange={() => setVisibilityMode('class_code')}
                      className="mt-0.5 text-blue-700 focus:ring-blue-700"
                    />
                    <span>
                      <span className="font-semibold text-slate-900 block">
                        Zoom-Style Join (Class ID + Join Code)
                      </span>
                      <span className="text-[11px] text-slate-500 block mt-0.5">
                        Students enter the Class ID and Join Code to unlock this exam directly.
                      </span>
                    </span>
                  </label>
                </div>

                {classes.length === 0 ? (
                  <div className="border-t border-slate-100 pt-3 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                      <span>
                        Every exam belongs to a class. Create a class below to assign this exam.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (onNavigate) onNavigate(`${routePrefix}/classes`);
                          else onSelectTab('classes');
                        }}
                        className="font-semibold text-blue-700 hover:underline"
                      >
                        Open Classes Manager
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <input
                        type="text"
                        aria-label="Quick class name"
                        value={quickClassName}
                        onChange={(e) => setQuickClassName(e.target.value)}
                        placeholder="Class name (e.g. CS-301 · OS)"
                        className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-blue-700 focus:outline-none"
                      />
                      <input
                        type="text"
                        aria-label="Quick class section"
                        value={quickClassSection}
                        onChange={(e) => setQuickClassSection(e.target.value)}
                        placeholder="Section (optional)"
                        className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-blue-700 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={creatingQuickClass || quickClassName.trim().length < 2}
                        onClick={() => void handleQuickCreateClass()}
                        className="px-3 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50"
                      >
                        {creatingQuickClass ? 'Creating...' : 'Create & Select Class'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <p className="text-xs text-slate-500">
                      {visibilityMode === 'class_code'
                        ? `Select classes whose ID + Join Code unlock this exam (${selectedClassIds.length} selected)`
                        : `Assigned classes (${selectedClassIds.length} selected)`}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {classes.map((cls) => {
                        const checked = selectedClassIds.includes(cls.id);
                        return (
                          <label
                            key={cls.id}
                            className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs cursor-pointer transition-colors ${
                              checked
                                ? 'border-blue-700 bg-blue-50/30'
                                : 'border-slate-200 bg-white hover:bg-slate-50'
                            }`}
                          >
                            <input
                              type="checkbox"
                              data-testid={`exam-class-checkbox-${cls.id}`}
                              checked={checked}
                              onChange={() =>
                                setSelectedClassIds((prev) =>
                                  prev.includes(cls.id)
                                    ? prev.filter((id) => id !== cls.id)
                                    : [...prev, cls.id],
                                )
                              }
                              className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                            />
                            <span className="min-w-0">
                              <span className="font-semibold text-slate-900 block truncate">
                                {cls.name}
                              </span>
                              <span className="text-[11px] text-slate-500 block truncate">
                                {cls.subject} · {cls.student_count}{' '}
                                {cls.student_count === 1 ? 'student' : 'students'}
                              </span>
                              <span className="text-[11px] font-mono text-slate-500 block truncate mt-0.5">
                                {cls.id} · {cls.join_code}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                    {visibilityMode === 'class_code' && selectedClassIds.length > 0 && (
                      <p className="text-[11px] font-mono text-blue-800 pt-1">
                        Share to join:{' '}
                        {classes
                          .filter((c) => selectedClassIds.includes(c.id))
                          .map((c) => `${c.id} / ${c.join_code}`)
                          .join(' · ')}
                      </p>
                    )}
                  </div>
                )}
              </fieldset>

              {/* Section 3: Integrity & Proctoring */}
              <fieldset className="border-t border-slate-200 pt-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <legend className="text-xs font-semibold text-slate-900">
                    3. Integrity &amp; Proctoring
                  </legend>
                  <div className="flex flex-wrap items-center gap-5">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        data-testid="toggle-require-webcam"
                        checked={requireWebcam}
                        onChange={(e) => setRequireWebcam(e.target.checked)}
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                      />
                      <span>Make Camera Mandatory</span>
                    </label>
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={resultsPublished}
                        onChange={(e) => setResultsPublished(e.target.checked)}
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                      />
                      <span>Publish scores immediately on submit</span>
                    </label>
                  </div>
                </div>

                <div data-testid="proctoring-features-grid" className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-slate-500">
                      Active anti-cheat detectors
                    </span>
                    <div className="flex items-center gap-3 text-[11px] font-semibold">
                      <button
                        type="button"
                        onClick={() => setProctoringConfig({...DEFAULT_PROCTORING_CONFIG})}
                        className="text-blue-700 hover:underline"
                      >
                        Enable All
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setProctoringConfig({
                            detect_tab_switch: false,
                            detect_fullscreen_exit: false,
                            detect_copy_paste: false,
                            detect_no_face: false,
                            detect_multiple_faces: false,
                            detect_face_match: false,
                            detect_mouse_behavior: false,
                          })
                        }
                        className="text-slate-600 hover:underline"
                      >
                        Turn All Off
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {(
                      [
                        {
                          key: 'detect_tab_switch',
                          label: 'Tab Switch & Focus Loss',
                          hint: 'Flags leaving the exam tab or window',
                          cameraOnly: false,
                        },
                        {
                          key: 'detect_fullscreen_exit',
                          label: 'Fullscreen Guard',
                          hint: 'Requires fullscreen and flags exits',
                          cameraOnly: false,
                        },
                        {
                          key: 'detect_copy_paste',
                          label: 'Copy / Paste & Shortcuts',
                          hint: 'Blocks clipboard, context menu & DevTools',
                          cameraOnly: false,
                        },
                        {
                          key: 'detect_mouse_behavior',
                          label: 'Silent Mouse Behavior AI',
                          hint: 'Covert neural detector logged for teachers only (hidden from students)',
                          cameraOnly: false,
                        },
                        {
                          key: 'detect_face_match',
                          label: 'Registered Face Verification',
                          hint: 'Matches live face against registered profile',
                          cameraOnly: true,
                        },
                        {
                          key: 'detect_no_face',
                          label: 'No Face Warning',
                          hint: 'Flags missing face or camera cover',
                          cameraOnly: true,
                        },
                        {
                          key: 'detect_multiple_faces',
                          label: 'Multiple Faces Warning',
                          hint: 'Flags 2+ faces in camera frame',
                          cameraOnly: true,
                        },
                      ] as Array<{
                        key: keyof ProctoringConfig;
                        label: string;
                        hint: string;
                        cameraOnly: boolean;
                      }>
                    ).map((feat) => {
                      const cameraInactive = feat.cameraOnly && !requireWebcam;
                      return (
                        <label
                          key={feat.key}
                          className={`flex items-start gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs cursor-pointer hover:bg-slate-50 ${
                            cameraInactive ? 'opacity-50' : ''
                          }`}
                        >
                          <input
                            type="checkbox"
                            data-testid={`toggle-${feat.key}`}
                            checked={proctoringConfig[feat.key]}
                            onChange={(e) =>
                              setProctoringConfig((prev) => ({
                                ...prev,
                                [feat.key]: e.target.checked,
                              }))
                            }
                            className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                          />
                          <span className="min-w-0">
                            <span className="font-semibold text-slate-900 block">{feat.label}</span>
                            <span className="text-[11px] text-slate-500 block">
                              {cameraInactive ? `${feat.hint} (requires camera)` : feat.hint}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </fieldset>

              {/* Section 4: Scoring, Access & Advanced Rules */}
              <fieldset className="border-t border-slate-200 pt-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <legend className="text-xs font-semibold text-slate-900">
                    4. Scoring, Access Code &amp; Pool Rules
                  </legend>
                  <button
                    type="button"
                    onClick={() => setShowAdvancedScoring((prev) => !prev)}
                    aria-expanded={showAdvancedScoring}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{showAdvancedScoring ? 'Hide Risk Weights' : 'Customize Risk Weights'}</span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform ${showAdvancedScoring ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label
                      htmlFor="exam-max-viol"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Auto-Submit Limit
                    </label>
                    <input
                      id="exam-max-viol"
                      type="number"
                      min={1}
                      max={20}
                      required
                      value={Number.isFinite(maxViolations) ? maxViolations : ''}
                      onChange={(e) =>
                        setMaxViolations(e.target.value === '' ? Number.NaN : Number(e.target.value))
                      }
                      onBlur={() =>
                        setMaxViolations((prev) =>
                          parseFiniteIntInRange(prev, defaultMaxViolations, 1, 20),
                        )
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="exam-pass-pct"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Passing %
                    </label>
                    <input
                      id="exam-pass-pct"
                      type="number"
                      min={0}
                      max={100}
                      required
                      value={Number.isFinite(passingPercentage) ? passingPercentage : ''}
                      onChange={(e) =>
                        setPassingPercentage(e.target.value === '' ? Number.NaN : Number(e.target.value))
                      }
                      onBlur={() =>
                        setPassingPercentage((prev) =>
                          parseFiniteIntInRange(
                            prev,
                            serverPolicy?.default_passing_percentage ?? 50,
                            0,
                            100,
                          ),
                        )
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="exam-access-code" className="block text-xs font-medium text-slate-700 mb-1">
                      Access Code (optional)
                    </label>
                    <input
                      id="exam-access-code"
                      type="text"
                      maxLength={40}
                      value={accessCode}
                      onChange={(e) => setAccessCode(e.target.value)}
                      placeholder="None"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="exam-pool-count" className="block text-xs font-medium text-slate-700 mb-1">
                      Pool Draw (0 = all)
                    </label>
                    <input
                      id="exam-pool-count"
                      type="number"
                      min={0}
                      max={500}
                      value={Number.isFinite(poolCount) ? poolCount : ''}
                      onChange={(e) =>
                        setPoolCount(e.target.value === '' ? Number.NaN : Number(e.target.value))
                      }
                      onBlur={() =>
                        setPoolCount((prev) => parseFiniteIntInRange(prev, 0, 0, 500))
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                </div>

                {showAdvancedScoring && (
                  <div className="border-t border-slate-100 pt-4 space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
                      <div>
                        <label htmlFor="w-tab" className="block text-[11px] text-slate-600 mb-1">
                          Tab Switch / Blur
                        </label>
                        <input
                          id="w-tab"
                          type="number"
                          min={0}
                          max={20}
                          value={Number.isFinite(weights.tab_switch) ? weights.tab_switch : ''}
                          onChange={(e) =>
                            setWeights({
                              ...weights,
                              tab_switch: e.target.value === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          onBlur={() =>
                            setWeights((prev) => ({
                              ...prev,
                              tab_switch: parseFiniteIntInRange(prev.tab_switch, DEFAULT_WEIGHTS.tab_switch, 0, 20),
                            }))
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label htmlFor="w-fs" className="block text-[11px] text-slate-600 mb-1">
                          Exit Fullscreen
                        </label>
                        <input
                          id="w-fs"
                          type="number"
                          min={0}
                          max={20}
                          value={Number.isFinite(weights.exit_fullscreen) ? weights.exit_fullscreen : ''}
                          onChange={(e) =>
                            setWeights({
                              ...weights,
                              exit_fullscreen: e.target.value === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          onBlur={() =>
                            setWeights((prev) => ({
                              ...prev,
                              exit_fullscreen: parseFiniteIntInRange(
                                prev.exit_fullscreen,
                                DEFAULT_WEIGHTS.exit_fullscreen,
                                0,
                                20,
                              ),
                            }))
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label htmlFor="w-nf" className="block text-[11px] text-slate-600 mb-1">
                          No Face
                        </label>
                        <input
                          id="w-nf"
                          type="number"
                          min={0}
                          max={20}
                          value={Number.isFinite(weights.no_face) ? weights.no_face : ''}
                          onChange={(e) =>
                            setWeights({
                              ...weights,
                              no_face: e.target.value === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          onBlur={() =>
                            setWeights((prev) => ({
                              ...prev,
                              no_face: parseFiniteIntInRange(prev.no_face, DEFAULT_WEIGHTS.no_face, 0, 20),
                            }))
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label htmlFor="w-mf" className="block text-[11px] text-slate-600 mb-1">
                          Multiple Faces
                        </label>
                        <input
                          id="w-mf"
                          type="number"
                          min={0}
                          max={20}
                          value={Number.isFinite(weights.multiple_faces) ? weights.multiple_faces : ''}
                          onChange={(e) =>
                            setWeights({
                              ...weights,
                              multiple_faces: e.target.value === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          onBlur={() =>
                            setWeights((prev) => ({
                              ...prev,
                              multiple_faces: parseFiniteIntInRange(
                                prev.multiple_faces,
                                DEFAULT_WEIGHTS.multiple_faces,
                                0,
                                20,
                              ),
                            }))
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label htmlFor="w-mm" className="block text-[11px] text-slate-600 mb-1">
                          Face Mismatch
                        </label>
                        <input
                          id="w-mm"
                          type="number"
                          min={0}
                          max={20}
                          value={Number.isFinite(weights.face_mismatch) ? weights.face_mismatch : ''}
                          onChange={(e) =>
                            setWeights({
                              ...weights,
                              face_mismatch: e.target.value === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          onBlur={() =>
                            setWeights((prev) => ({
                              ...prev,
                              face_mismatch: parseFiniteIntInRange(
                                prev.face_mismatch,
                                DEFAULT_WEIGHTS.face_mismatch,
                                0,
                                20,
                              ),
                            }))
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label htmlFor="w-cp" className="block text-[11px] text-slate-600 mb-1">
                          Copy / Paste
                        </label>
                        <input
                          id="w-cp"
                          type="number"
                          min={0}
                          max={20}
                          value={Number.isFinite(weights.copy_paste) ? weights.copy_paste : ''}
                          onChange={(e) =>
                            setWeights({
                              ...weights,
                              copy_paste: e.target.value === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          onBlur={() =>
                            setWeights((prev) => ({
                              ...prev,
                              copy_paste: parseFiniteIntInRange(prev.copy_paste, DEFAULT_WEIGHTS.copy_paste, 0, 20),
                            }))
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label htmlFor="w-mouse" className="block text-[11px] text-slate-600 mb-1">
                          Mouse Anomaly
                        </label>
                        <input
                          id="w-mouse"
                          type="number"
                          min={0}
                          max={20}
                          value={Number.isFinite(weights.mouse_anomaly) ? weights.mouse_anomaly : ''}
                          onChange={(e) =>
                            setWeights({
                              ...weights,
                              mouse_anomaly: e.target.value === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          onBlur={() =>
                            setWeights((prev) => ({
                              ...prev,
                              mouse_anomaly: parseFiniteIntInRange(
                                prev.mouse_anomaly,
                                DEFAULT_WEIGHTS.mouse_anomaly,
                                0,
                                20,
                              ),
                            }))
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label htmlFor="w-netio" className="block text-[11px] text-slate-600 mb-1">
                          Connection / I/O
                        </label>
                        <input
                          id="w-netio"
                          type="number"
                          min={0}
                          max={20}
                          value={
                            weights.network_io === undefined
                              ? 3
                              : Number.isFinite(weights.network_io)
                                ? weights.network_io
                                : ''
                          }
                          onChange={(e) =>
                            setWeights({
                              ...weights,
                              network_io: e.target.value === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          onBlur={() =>
                            setWeights((prev) => ({
                              ...prev,
                              network_io: parseFiniteIntInRange(prev.network_io, DEFAULT_WEIGHTS.network_io ?? 3, 0, 20),
                            }))
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                      <div>
                        <label htmlFor="t-low" className="block text-[11px] text-slate-600 mb-1">
                          Low Risk Max Score
                        </label>
                        <input
                          id="t-low"
                          type="number"
                          min={0}
                          max={199}
                          value={Number.isFinite(riskThresholds.low_max) ? riskThresholds.low_max : ''}
                          onChange={(e) =>
                            setRiskThresholds((prev) => ({
                              ...prev,
                              low_max: e.target.value === '' ? Number.NaN : Number(e.target.value),
                            }))
                          }
                          onBlur={() =>
                            setRiskThresholds((prev) =>
                              normalizeRiskThresholds(prev.low_max, prev.medium_max, DEFAULT_THRESHOLDS),
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label htmlFor="t-med" className="block text-[11px] text-slate-600 mb-1">
                          Medium Risk Max Score
                        </label>
                        <input
                          id="t-med"
                          type="number"
                          min={Number.isFinite(riskThresholds.low_max) ? Math.max(1, Math.round(riskThresholds.low_max) + 1) : 1}
                          max={200}
                          value={Number.isFinite(riskThresholds.medium_max) ? riskThresholds.medium_max : ''}
                          onChange={(e) =>
                            setRiskThresholds((prev) => ({
                              ...prev,
                              medium_max: e.target.value === '' ? Number.NaN : Number(e.target.value),
                            }))
                          }
                          onBlur={() =>
                            setRiskThresholds((prev) =>
                              normalizeRiskThresholds(prev.low_max, prev.medium_max, DEFAULT_THRESHOLDS),
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                      {(() => {
                        const preview = normalizeRiskThresholds(
                          riskThresholds.low_max,
                          riskThresholds.medium_max,
                          DEFAULT_THRESHOLDS,
                        );
                        return (
                          <p className="text-[11px] text-slate-500 font-mono tabular-nums pb-1.5">
                            0–{preview.low_max} Low · {preview.low_max + 1}–{preview.medium_max} Med ·{' '}
                            {preview.medium_max + 1}+ High
                          </p>
                        );
                      })()}
                    </div>
                  </div>
                )}
              </fieldset>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                <div>
                  {currentUser && onUserUpdated && (
                    <button
                      type="button"
                      data-testid="save-exam-preset-btn"
                      disabled={savingPreset}
                      onClick={() => void handleSaveAsPreset()}
                      className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-60"
                    >
                      {savingPreset ? 'Saving Preset...' : 'Save Current Setup as My Default Preset'}
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowExamForm(false)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingExam}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60"
                  >
                    {savingExam ? 'Saving...' : editingExamId ? 'Save Changes' : 'Create Exam'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {managingExam && (
            <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
                <div>
                  <p className="text-xs text-slate-500">
                    Exam Question Editor · {managingExam.subject || 'General'}
                  </p>
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    {managingExam.title}
                  </h2>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={toggleBankPicker}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100"
                  >
                    <BookMarked className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{showBankPicker ? 'Hide Bank Picker' : 'Import from Bank'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setManagingExam(null);
                      if (onNavigate) {
                        onNavigate(`${routePrefix}/exams`);
                      }
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    Close Editor
                  </button>
                </div>
              </div>

              {showBankPicker && (() => {
                const bankSubjects = Array.from(
                  new Set(bankItems.map((b) => (b.subject || 'General').trim() || 'General')),
                ).sort((a, b) => a.localeCompare(b, undefined, {sensitivity: 'base'}));
                const filteredBank =
                  bankSubjectFilter === 'all'
                    ? bankItems
                    : bankItems.filter(
                        (b) =>
                          ((b.subject || 'General').trim() || 'General').toLowerCase() ===
                          bankSubjectFilter.toLowerCase(),
                      );
                return (
                  <div className="border border-blue-200 bg-blue-50/40 rounded-xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs font-semibold text-slate-900">
                        Select reusable questions from Question Bank ({bankPickIds.length} selected)
                      </p>
                      <div className="flex items-center gap-2.5">
                        <select
                          aria-label="Filter bank picker by subject"
                          value={bankSubjectFilter}
                          onChange={(e) => setBankSubjectFilter(e.target.value)}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                        >
                          <option value="all">All Subjects ({bankItems.length})</option>
                          {bankSubjects.map((subj) => (
                            <option key={subj} value={subj}>
                              {subj}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={bankPickIds.length === 0 || importingBank}
                          onClick={handleImportFromBank}
                          className="px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-40 whitespace-nowrap"
                        >
                          {importingBank ? 'Importing...' : `Import (${bankPickIds.length})`}
                        </button>
                      </div>
                    </div>
                    {filteredBank.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        {bankItems.length === 0
                          ? 'No items available in Question Bank yet.'
                          : `No Question Bank items found under "${bankSubjectFilter}".`}
                      </p>
                    ) : (
                      <div className="max-h-60 overflow-y-auto bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
                        {filteredBank.map((item) => {
                          const checked = bankPickIds.includes(item.id);
                          return (
                            <label
                              key={item.id}
                              className="p-3 flex items-start gap-3 text-xs cursor-pointer hover:bg-slate-50"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setBankPickIds((prev) =>
                                    prev.includes(item.id)
                                      ? prev.filter((id) => id !== item.id)
                                      : [...prev, item.id],
                                  )
                                }
                                className="mt-0.5 rounded border-slate-300 text-blue-700"
                              />
                              <div className="space-y-0.5">
                                <p className="font-medium text-slate-900">{item.text}</p>
                                <p className="text-slate-500 font-mono tabular-nums">
                                  {item.subject || 'General'} ·{' '}
                                  {formatQuestionType(item.question_type)} · {item.marks}m ·{' '}
                                  {formatDifficultyLabel(item.difficulty)}
                                  {item.topic ? ` · ${item.topic}` : ''}
                                </p>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}

              <form onSubmit={handleSaveQuestion} className="space-y-4 border-b border-slate-200 pb-6">
                <h3 className="text-sm font-semibold text-slate-900">
                  {editingQuestionId ? 'Edit Question' : 'Add Question'}
                </h3>

                <datalist id="q-subject-suggestions">
                  <option value={managingExam.subject || 'General'} />
                  <option value="Operating Systems" />
                  <option value="Database Systems" />
                  <option value="Web Security" />
                  <option value="Data Structures & Algorithms" />
                  <option value="AI & Ethics" />
                  <option value="Computer Networks" />
                  <option value="General" />
                </datalist>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  <div>
                    <label htmlFor="q-subject" className="block text-xs font-medium text-slate-700 mb-1">
                      Subject
                    </label>
                    <input
                      id="q-subject"
                      type="text"
                      required
                      list="q-subject-suggestions"
                      maxLength={80}
                      value={qSubject}
                      onChange={(e) => setQSubject(e.target.value)}
                      placeholder={managingExam.subject || 'Operating Systems'}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>

                  <div>
                    <label htmlFor="q-topic" className="block text-xs font-medium text-slate-700 mb-1">
                      Topic / Module
                    </label>
                    <input
                      id="q-topic"
                      type="text"
                      value={qTopic}
                      onChange={(e) => setQTopic(e.target.value)}
                      placeholder="e.g., Memory Management"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>

                  <div>
                    <label htmlFor="q-type" className="block text-xs font-medium text-slate-700 mb-1">
                      Question Type
                    </label>
                    <select
                      id="q-type"
                      value={qType}
                      onChange={(e) => {
                        const next = e.target.value as QuestionType;
                        setQType(next);
                        setQCorrect(0);
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="mcq">Multiple Choice (4 Options)</option>
                      <option value="true_false">True / False</option>
                      <option value="short_answer">Short Answer</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="q-diff" className="block text-xs font-medium text-slate-700 mb-1">
                      Difficulty
                    </label>
                    <select
                      id="q-diff"
                      value={qDifficulty}
                      onChange={(e) => setQDifficulty(e.target.value as DifficultyLevel)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="easy">Easy</option>
                      <option value="medium">Medium</option>
                      <option value="hard">Hard</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="q-marks" className="block text-xs font-medium text-slate-700 mb-1">
                      Marks
                    </label>
                    <input
                      id="q-marks"
                      type="number"
                      min={1}
                      max={20}
                      required
                      value={Number.isFinite(qMarks) ? qMarks : ''}
                      onChange={(e) =>
                        setQMarks(e.target.value === '' ? Number.NaN : Number(e.target.value))
                      }
                      onBlur={() => setQMarks((prev) => parseFiniteIntInRange(prev, 1, 1, 20))}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="q-text" className="block text-xs font-medium text-slate-700 mb-1">
                    Question Prompt
                  </label>
                  <input
                    id="q-text"
                    type="text"
                    required
                    minLength={3}
                    value={qText}
                    onChange={(e) => setQText(e.target.value)}
                    placeholder="Enter question text..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                  />
                </div>

                {qType === 'mcq' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {qOptions.map((opt, idx) => (
                      <div key={idx}>
                        <label
                          htmlFor={`q-opt-${idx}`}
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          Option {String.fromCharCode(65 + idx)}
                        </label>
                        <input
                          id={`q-opt-${idx}`}
                          type="text"
                          required
                          value={opt}
                          onChange={(e) => {
                            const next = [...qOptions];
                            next[idx] = e.target.value;
                            setQOptions(next);
                          }}
                          placeholder={`Option ${String.fromCharCode(65 + idx)}`}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                        />
                      </div>
                    ))}
                  </div>
                )}

                {qType === 'short_answer' && (
                  <div>
                    <label
                      htmlFor="q-accepted"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Accepted Answers for Auto-Grading (comma or newline separated; leave blank for
                      manual instructor grading)
                    </label>
                    <input
                      id="q-accepted"
                      type="text"
                      value={qAcceptedRaw}
                      onChange={(e) => setQAcceptedRaw(e.target.value)}
                      placeholder="ACID, Atomicity Consistency Isolation Durability"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-4">
                    {qType === 'mcq' && (
                      <div className="flex items-center gap-2">
                        <label htmlFor="q-correct" className="text-xs font-medium text-slate-700">
                          Correct Option:
                        </label>
                        <select
                          id="q-correct"
                          value={qCorrect}
                          onChange={(e) => setQCorrect(Number(e.target.value))}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white"
                        >
                          <option value={0}>Option A</option>
                          <option value={1}>Option B</option>
                          <option value={2}>Option C</option>
                          <option value={3}>Option D</option>
                        </select>
                      </div>
                    )}

                    {qType === 'true_false' && (
                      <div className="flex items-center gap-2">
                        <label htmlFor="q-correct-tf" className="text-xs font-medium text-slate-700">
                          Correct Answer:
                        </label>
                        <select
                          id="q-correct-tf"
                          value={qCorrect}
                          onChange={(e) => setQCorrect(Number(e.target.value))}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white"
                        >
                          <option value={0}>True</option>
                          <option value={1}>False</option>
                        </select>
                      </div>
                    )}

                    {!editingQuestionId && (
                      <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={saveToBank}
                          onChange={(e) => setSaveToBank(e.target.checked)}
                          className="rounded border-slate-300 text-blue-700"
                        />
                        <span>Also save copy to Question Bank</span>
                      </label>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {editingQuestionId && (
                      <button
                        type="button"
                        onClick={() => resetQuestionForm()}
                        className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
                      >
                        Cancel Edit
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={savingQuestion}
                      className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60"
                    >
                      {savingQuestion
                        ? 'Saving...'
                        : editingQuestionId
                          ? 'Update Question'
                          : 'Add Question'}
                    </button>
                  </div>
                </div>
              </form>

              {(() => {
                const questionSubjects = Array.from(
                  new Set(questions.map((q) => (q.subject || 'General').trim() || 'General')),
                ).sort((a, b) => a.localeCompare(b, undefined, {sensitivity: 'base'}));
                const visibleQuestions =
                  questionSubjectFilter === 'all'
                    ? questions
                    : questions.filter(
                        (q) =>
                          ((q.subject || 'General').trim() || 'General').toLowerCase() ===
                          questionSubjectFilter.toLowerCase(),
                      );
                return (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h3 className="text-sm font-semibold text-slate-900 tabular-nums">
                        Questions ({visibleQuestions.length}
                        {questionSubjectFilter !== 'all' ? ` of ${questions.length}` : ''})
                      </h3>
                      {questionSubjects.length > 1 && (
                        <select
                          aria-label="Filter exam questions by subject"
                          value={questionSubjectFilter}
                          onChange={(e) => setQuestionSubjectFilter(e.target.value)}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800"
                        >
                          <option value="all">All Subjects</option>
                          {questionSubjects.map((subj) => (
                            <option key={subj} value={subj}>
                              {subj}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    {visibleQuestions.length === 0 ? (
                      <p className="text-sm text-slate-500 py-4">
                        No questions added yet. Add a question above or import items from the
                        Question Bank before students start.
                      </p>
                    ) : (
                      <ul className="divide-y divide-slate-200">
                        {visibleQuestions.map((q, idx) => (
                          <li key={q.id} className="py-3.5 flex items-start justify-between gap-4">
                            <div className="space-y-1">
                              <p className="text-xs font-mono text-slate-500 tabular-nums">
                                {q.subject || 'General'} · {formatQuestionType(q.question_type)} ·{' '}
                                {q.marks} {q.marks === 1 ? 'mark' : 'marks'} ·{' '}
                                {formatDifficultyLabel(q.difficulty)}
                                {q.topic ? ` · ${q.topic}` : ''}
                              </p>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingQuestionId(q.id);
                                  setQType(q.question_type);
                                  setQText(q.text);
                                  setQOptions(
                                    q.question_type === 'mcq' && q.options.length === 4
                                      ? [...q.options]
                                      : ['', '', '', ''],
                                  );
                                  setQCorrect(q.correct_option);
                                  setQAcceptedRaw((q.accepted_answers || []).join(', '));
                                  setQMarks(q.marks);
                                  setQSubject(q.subject || managingExam.subject || 'General');
                                  setQTopic(q.topic || '');
                                  setQDifficulty(q.difficulty || 'medium');
                                }}
                                aria-label={`Edit question ${idx + 1}: ${q.text}`}
                                className={`text-left text-sm font-medium py-0.5 underline underline-offset-4 transition-colors rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                                  editingQuestionId === q.id
                                    ? 'text-blue-700 decoration-blue-700'
                                    : 'text-slate-900 decoration-slate-300 hover:text-blue-700 hover:decoration-blue-700'
                                }`}
                              >
                                <span className="font-mono text-slate-500 mr-2 tabular-nums">
                                  {idx + 1}.
                                </span>
                                {q.text}
                              </button>
                              {q.question_type === 'short_answer' ? (
                                <p className="text-xs text-slate-500">
                                  Accepted:{' '}
                                  {q.accepted_answers.length > 0
                                    ? q.accepted_answers.join(', ')
                                    : 'Manual instructor grading'}
                                </p>
                              ) : (
                                <p className="text-xs text-slate-500">
                                  {q.options.map((o, i) => (
                                    <span
                                      key={i}
                                      className={
                                        i === q.correct_option
                                          ? 'text-emerald-700 font-semibold mr-3'
                                          : 'mr-3'
                                      }
                                    >
                                      {q.question_type === 'mcq'
                                        ? `${String.fromCharCode(65 + i)}) `
                                        : ''}
                                      {o}
                                    </span>
                                  ))}
                                </p>
                              )}
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteError(null);
                                  setConfirmDelete({kind: 'question', question: q});
                                }}
                                aria-label={`Delete question ${idx + 1}`}
                                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center p-1.5 text-slate-500 hover:text-red-700 rounded hover:bg-red-50"
                              >
                                <Trash2 className="h-4 w-4" aria-hidden="true" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })()}
            </section>
          )}

          {loading ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
              Loading exams...
            </div>
          ) : exams.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-4">
              <BookOpen className="h-7 w-7 text-slate-300 mx-auto" aria-hidden="true" />
              <div className="space-y-1">
                <h2 className="font-display text-base font-semibold text-slate-900">
                  No exams created yet
                </h2>
                <p className="text-sm text-slate-500">
                  Create your first timed exam or populate sample exams and a subject-wise question bank.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => openNewExamForm()}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors"
                >
                  Create Exam
                </button>
                <button
                  type="button"
                  disabled={seedingSample}
                  onClick={() => void handleSeedSampleData()}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors"
                >
                  {seedingSample ? 'Loading Sample Data...' : 'Load Sample Exams & Bank'}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="relative max-w-xs w-full sm:w-64">
                    <Search
                      className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      aria-label="Filter exams by title"
                      value={examSearch}
                      onChange={(e) => setExamSearch(e.target.value)}
                      placeholder="Filter exams by title..."
                      className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                  <select
                    aria-label="Filter exams by class audience"
                    value={examClassFilter}
                    onChange={(e) => setExamClassFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
                  >
                    <option value="all">All Class Exams</option>
                    <option value="classes">Class-Based Only</option>
                    <option value="class_code">Zoom-Style Join (ID + Code)</option>
                    {classes.map((cls) => (
                      <option key={cls.id} value={cls.id}>
                        {cls.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter exams by schedule"
                    value={examScheduleFilter}
                    onChange={(e) =>
                      setExamScheduleFilter(
                        e.target.value as 'all' | 'open' | 'upcoming' | 'closed' | 'held',
                      )
                    }
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
                  >
                    <option value="all">All Schedules</option>
                    <option value="open">Open Now</option>
                    <option value="upcoming">Upcoming</option>
                    <option value="closed">Closed</option>
                    <option value="held">Held Results</option>
                  </select>
                </div>
                <span className="text-xs font-mono text-slate-500 tabular-nums">
                  {filteredExams.length} of {exams.length} exams
                </span>
              </div>

              {filteredExams.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                  No exams match the current search or class filter.
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full min-w-[700px] text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                        <th className="py-3 px-4">Exam Title</th>
                        <th className="py-3 px-4 text-right">Duration</th>
                        <th className="py-3 px-4 text-right">Questions</th>
                        <th className="py-3 px-4 text-right">Attempts</th>
                        <th className="py-3 px-4">Schedule</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-sm">
                      {filteredExams.map((exam) => (
                        <tr key={exam.id} className="hover:bg-slate-50">
                          <td className="py-3.5 px-4">
                            <button
                              type="button"
                              onClick={() => openQuestionManager(exam)}
                              aria-label={`Manage questions for ${exam.title}`}
                              className="text-left inline-block py-0.5 font-semibold text-slate-900 underline decoration-slate-300 underline-offset-4 hover:text-blue-700 hover:decoration-blue-700 transition-colors rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                            >
                              {exam.title}
                            </button>
                            <p className="text-xs text-slate-600 mt-0.5">
                              {exam.subject || 'General'} ·{' '}
                              <span className="font-medium text-blue-700">
                                {formatExamAudienceLabel(exam, {includeCredentials: true})}
                              </span>
                              {isAdmin && exam.creator_name ? (
                                <span className="text-slate-500"> · by {exam.creator_name}</span>
                              ) : null}
                            </p>
                            <p className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
                              Max {exam.max_violations} warnings ·{' '}
                              {exam.require_webcam ? 'Camera required' : 'Camera optional'} ·{' '}
                              {(() => {
                                const cfg = normalizeProctoringConfig(exam.proctoring_config);
                                const activeCount = [
                                  cfg.detect_tab_switch,
                                  cfg.detect_fullscreen_exit,
                                  cfg.detect_copy_paste,
                                  cfg.detect_mouse_behavior,
                                  exam.require_webcam && cfg.detect_no_face,
                                  exam.require_webcam && cfg.detect_multiple_faces,
                                  exam.require_webcam && cfg.detect_face_match,
                                ].filter(Boolean).length;
                                return `${activeCount}/7 detectors`;
                              })()}{' '}
                              · Pass {exam.passing_percentage}%
                              {exam.has_access_code ? ' · Code' : ''} ·{' '}
                              <span
                                className={
                                  exam.results_published ? 'text-emerald-700' : 'text-amber-700'
                                }
                              >
                                {exam.results_published ? 'Auto-publish' : 'Held'}
                              </span>
                            </p>
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700">
                            {exam.duration_minutes}m
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700">
                            {(exam.pool_count ?? 0) > 0 && (exam.pool_count ?? 0) < exam.question_count
                              ? `${exam.pool_count}/${exam.question_count}`
                              : exam.question_count}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700">
                            {exam.attempt_count ?? 0}
                            {(exam.flagged_count ?? 0) > 0 && (
                              <span className="ml-1.5 text-xs text-red-700">
                                ({exam.flagged_count} flagged)
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-xs text-slate-500 font-mono tabular-nums">
                            {formatDateTime(exam.start_time)} – {formatDateTime(exam.end_time)}
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            <div className="inline-flex items-center gap-2 text-xs font-semibold">
                              <button
                                type="button"
                                onClick={() => openEditExamForm(exam)}
                                className="py-1.5 px-1 text-slate-700 hover:underline whitespace-nowrap"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCloneExam(exam)}
                                title={`Clone ${exam.title}`}
                                className="inline-flex items-center gap-1 py-1.5 px-1 text-slate-700 hover:underline whitespace-nowrap"
                              >
                                <Copy className="h-3 w-3" aria-hidden="true" />
                                <span>Clone</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedResultExamId(exam.id);
                                  setInspectAttemptId(null);
                                  if (onNavigate) {
                                    onNavigate(`${routePrefix}/results/${exam.id}`);
                                  } else {
                                    onSelectTab('results');
                                  }
                                }}
                                className="py-1.5 px-1 text-slate-700 hover:underline whitespace-nowrap"
                              >
                                Results
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteError(null);
                                  setConfirmDelete({kind: 'exam', exam});
                                }}
                                aria-label={`Delete exam ${exam.title}`}
                                className="py-1.5 px-1 text-red-700 hover:underline whitespace-nowrap"
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="no-print flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4 lg:gap-6">
            <div className="min-w-0">
              <h1 className="font-display text-2xl font-bold text-slate-900">
                Results, Analytics &amp; Integrity Reports
              </h1>
              <p className="text-sm text-slate-600 mt-0.5 max-w-xl">
                Inspect scores, item difficulty statistics, violation timelines, and publish final
                grades.
              </p>
            </div>

            <div className="flex flex-wrap lg:flex-nowrap items-center gap-2.5 shrink-0">
              <select
                aria-label="Select exam for results"
                value={selectedResultExamId ?? ''}
                onChange={(e) => {
                  const nextExamId = e.target.value;
                  setSelectedResultExamId(nextExamId);
                  if (onNavigate && nextExamId) {
                    onNavigate(
                      resultsSubView === 'analytics'
                        ? `${routePrefix}/results/${nextExamId}/analytics`
                        : `${routePrefix}/results/${nextExamId}`,
                    );
                  }
                }}
                className="w-full sm:w-56 truncate rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
              >
                {exams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.title}
                  </option>
                ))}
              </select>

              {selectedResultExam && !selectedResultExam.results_published && (
                <button
                  type="button"
                  disabled={publishingResults}
                  onClick={() => handlePublishResults(selectedResultExam.id)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{publishingResults ? 'Publishing...' : 'Publish Results'}</span>
                </button>
              )}

              {selectedResultExamId !== null && (
                <>
                  <button
                    type="button"
                    onClick={() => handleExportExamCsv(selectedResultExamId)}
                    className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Export CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Print / PDF</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {selectedResultExamId !== null && (
            <div className="no-print flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-slate-200">
              <button
                type="button"
                onClick={() => {
                  setResultsSubView('submissions');
                  if (onNavigate && selectedResultExamId !== null) {
                    onNavigate(`${routePrefix}/results/${selectedResultExamId}`);
                  }
                }}
                className={`min-h-[42px] py-2.5 text-xs font-semibold border-b-2 -mb-px transition-colors whitespace-nowrap ${
                  resultsSubView === 'submissions'
                    ? 'border-blue-700 text-blue-700'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                Submissions &amp; Cheat Reports
              </button>
              <button
                type="button"
                onClick={() => {
                  setResultsSubView('analytics');
                  if (onNavigate && selectedResultExamId !== null) {
                    onNavigate(`${routePrefix}/results/${selectedResultExamId}/analytics`);
                  }
                }}
                className={`min-h-[42px] py-2.5 text-xs font-semibold border-b-2 -mb-px transition-colors whitespace-nowrap ${
                  resultsSubView === 'analytics'
                    ? 'border-blue-700 text-blue-700'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                Question Analytics
              </button>
              {selectedResultExam && (
                <span className="sm:ml-auto text-xs font-mono text-slate-500 pb-2">
                  Status:{' '}
                  <strong
                    className={
                      selectedResultExam.results_published ? 'text-emerald-700' : 'text-amber-700'
                    }
                  >
                    {selectedResultExam.results_published ? 'Published' : 'Held for Review'}
                  </strong>
                </span>
              )}
            </div>
          )}

          {resultsSubView === 'analytics' && selectedResultExamId !== null ? (
            <ExamAnalyticsPanel examId={selectedResultExamId} />
          ) : loadingAttempts ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
              Loading attempt submissions...
            </div>
          ) : attempts.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
              <BarChart3 className="h-7 w-7 text-slate-300 mx-auto" aria-hidden="true" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                No student attempts yet
              </h2>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                Once students begin this exam, their scores and integrity reports will appear here.
                If student accounts exist, you can also populate sample attempts for testing.
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  disabled={seedingSample}
                  onClick={() => void handleSeedSampleData()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors"
                >
                  <span>{seedingSample ? 'Loading Demo Data...' : 'Load Demo Data'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="no-print flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="relative w-full sm:w-64">
                    <Search
                      className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      aria-label="Search student attempts"
                      value={attemptSearch}
                      onChange={(e) => setAttemptSearch(e.target.value)}
                      placeholder="Search student name or email..."
                      className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                  <select
                    aria-label="Filter attempts by risk or retake"
                    value={riskFilter}
                    onChange={(e) =>
                      setRiskFilter(
                        e.target.value as 'all' | 'low' | 'medium' | 'high' | 'flagged' | 'retake_on',
                      )
                    }
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
                  >
                    <option value="all">All Risk Levels</option>
                    <option value="flagged">Flagged Only</option>
                    <option value="retake_on">Retake Enabled</option>
                    <option value="high">High Risk</option>
                    <option value="medium">Medium Risk</option>
                    <option value="low">Low Risk</option>
                  </select>
                </div>
                <span className="text-xs font-mono text-slate-500 tabular-nums">
                  {filteredAttempts.length} of {attempts.length} attempts
                  {retakeOnCount > 0 ? ` · ${retakeOnCount} retake ON` : ''}
                </span>
              </div>

              {filteredAttempts.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                  No student attempts match the current filters.
                </div>
              ) : (
                <div className="print-only-clean bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full min-w-[780px] text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                        <th className="py-3 px-4">Student</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4 text-right">Score</th>
                        <th className="py-3 px-4 text-right">Violations</th>
                        <th className="py-3 px-4">Risk &amp; Review</th>
                        <th className="py-3 px-4">Submitted</th>
                        <th className="no-print py-3 px-4">Retake</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-sm">
                      {filteredAttempts.map((att) => {
                        const pct =
                          att.total_marks > 0 ? Math.round((att.score / att.total_marks) * 100) : 0;
                        const canToggleRetake = canInstructorToggleRetake(att.status);
                        const toggling = togglingRetakeId === att.id;
                        return (
                          <tr key={att.id} className="hover:bg-slate-50">
                            <td className="py-3.5 px-4">
                              <button
                                type="button"
                                onClick={() => {
                                  setInspectAttemptId(att.id);
                                  if (onNavigate) {
                                    onNavigate(`${routePrefix}/attempts/${att.id}`);
                                  }
                                }}
                                aria-label={`Open cheat report for ${att.student_name}`}
                                className="text-left inline-block py-0.5 font-semibold text-slate-900 underline decoration-slate-300 underline-offset-4 hover:text-blue-700 hover:decoration-blue-700 transition-colors rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                              >
                                {att.student_name}
                              </button>
                              <p className="text-xs text-slate-500">{att.student_email}</p>
                            </td>
                            <td className="py-3.5 px-4">
                              <AttemptStatusLabel status={att.status} />
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-900">
                              {att.score}/{att.total_marks} ({pct}%)
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700">
                              {att.violation_count}
                            </td>
                            <td className="py-3.5 px-4 space-y-0.5">
                              <RiskIndicator level={att.risk_level} score={att.risk_score} />
                              {att.review_decision !== 'pending' && (
                                <p
                                  className={`text-[11px] font-medium ${
                                    att.review_decision === 'cleared'
                                      ? 'text-emerald-700'
                                      : 'text-red-700'
                                  }`}
                                >
                                  {formatReviewDecision(att.review_decision)}
                                </p>
                              )}
                            </td>
                            <td className="py-3.5 px-4 text-xs text-slate-500 font-mono tabular-nums">
                              {formatDateTime(att.submit_time || att.start_time)}
                            </td>
                            <td className="no-print py-3.5 px-4">
                              <div className="space-y-0.5">
                                {canToggleRetake ? (
                                  <button
                                    type="button"
                                    disabled={toggling}
                                    aria-pressed={Boolean(att.retake_allowed)}
                                    aria-label={
                                      att.retake_allowed
                                        ? `Turn off retake for ${att.student_name}`
                                        : `Turn on retake for ${att.student_name}`
                                    }
                                    onClick={() => void handleToggleRetake(att)}
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors whitespace-nowrap disabled:opacity-60 ${
                                      att.retake_allowed
                                        ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                                    }`}
                                  >
                                    <RotateCcw className="h-3 w-3 shrink-0" aria-hidden="true" />
                                    <span>
                                      {toggling
                                        ? 'Saving...'
                                        : att.retake_allowed
                                          ? 'Retake ON'
                                          : 'Allow Retake'}
                                    </span>
                                  </button>
                                ) : (
                                  <span className="text-xs text-slate-400">Active session</span>
                                )}
                                {(att.retake_count ?? 0) > 0 && (
                                  <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                                    Retaken {att.retake_count}×
                                  </p>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}

      <ConfirmActionDialog
        open={Boolean(confirmDelete)}
        title={confirmDelete?.kind === 'exam' ? 'Delete Exam' : 'Delete Exam Question'}
        itemLabel={
          confirmDelete?.kind === 'exam'
            ? confirmDelete.exam.title
            : confirmDelete
              ? confirmDelete.question.text.length > 140
                ? `${confirmDelete.question.text.slice(0, 140)}…`
                : confirmDelete.question.text
              : ''
        }
        itemMeta={
          confirmDelete?.kind === 'exam'
            ? `${confirmDelete.exam.subject} · ${confirmDelete.exam.question_count} question(s) · ${confirmDelete.exam.attempt_count ?? 0} attempt(s)`
            : confirmDelete
              ? `${formatQuestionType(confirmDelete.question.question_type)} · ${confirmDelete.question.marks} mark(s)`
              : undefined
        }
        description={
          confirmDelete?.kind === 'exam'
            ? 'This permanently deletes the exam, its question pool, student attempts, and proctoring cheat reports. This action cannot be undone.'
            : 'Removes this question permanently from this exam.'
        }
        ackLabel={
          confirmDelete?.kind === 'exam'
            ? 'I understand all questions, attempts, and reports for this exam will be deleted'
            : 'I confirm deleting this question from the exam'
        }
        requiredPhrase={confirmDelete?.kind === 'exam' ? 'DELETE' : undefined}
        confirmLabel={confirmDelete?.kind === 'exam' ? 'Delete Exam' : 'Delete Question'}
        busy={confirmDeleteBusy}
        error={confirmDeleteError}
        onCancel={() => {
          setConfirmDelete(null);
          setConfirmDeleteError(null);
        }}
        onConfirm={async () => {
          if (!confirmDelete) return;
          if (confirmDelete.kind === 'exam') {
            await handleDeleteExam(confirmDelete.exam);
          } else {
            await handleDeleteQuestion(confirmDelete.question.id);
          }
        }}
      />
    </div>
  );
}

export function TeacherDashboard({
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
  const tab: TeacherDashboardTab =
    route.kind === 'teacher_classes'
      ? 'classes'
      : route.kind === 'teacher_bank'
        ? 'bank'
        : route.kind === 'teacher_results' || route.kind === 'teacher_attempt'
          ? 'results'
          : route.kind === 'teacher_mail'
            ? 'mail'
            : route.kind === 'teacher_mouse_model'
              ? 'mouse_model'
              : route.kind === 'teacher_profile'
                ? 'profile'
                : 'exams';

  const routeQuestionExamId =
    route.kind === 'teacher_exam_questions' ? route.examId : null;
  const routeResultExamId = route.kind === 'teacher_results' ? route.examId : null;
  const routeResultsSubView =
    route.kind === 'teacher_results' ? route.subView : 'submissions';
  const routeInspectAttemptId =
    route.kind === 'teacher_attempt' ? route.attemptId : null;

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      <aside className="no-print lg:sticky lg:top-0 lg:h-dvh lg:w-60 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col justify-between shrink-0">
        <div className="p-4 sm:p-5 space-y-4 lg:space-y-6">
          <div className="flex items-center justify-between lg:block">
            <AppLink to="/teacher/exams" aria-label="Teacher Workspace Home">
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

          <nav className="flex lg:flex-col gap-1 overflow-x-auto pb-1 lg:pb-0" aria-label="Teacher navigation">
            <span className="hidden lg:block px-3 pt-1 pb-1.5 text-[11px] font-medium text-slate-400">
              Workspace
            </span>
            <AppLink
              to="/teacher/exams"
              aria-current={tab === 'exams' ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-3 h-10 lg:h-9 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'exams'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Exams &amp; Questions</span>
            </AppLink>
            <AppLink
              to="/teacher/classes"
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
              to="/teacher/bank"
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
              to="/teacher/results"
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
              to="/teacher/mail"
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
              to="/teacher/mouse-model"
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
              to="/teacher/profile"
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
            <p className="text-slate-500 truncate">{user.email}</p>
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
            Teacher Workspace <span className="mx-1.5">/</span>{' '}
            <span className="text-slate-900 font-medium">
              {route.kind === 'teacher_exam_questions'
                ? 'Question Editor'
                : route.kind === 'teacher_attempt'
                  ? `Cheat Report #${route.attemptId}`
                  : tab === 'classes'
                    ? 'Classes & Cohorts'
                    : tab === 'exams'
                      ? 'Exams & Questions'
                      : tab === 'bank'
                        ? 'Question Bank'
                        : tab === 'results'
                          ? 'Results & Analytics'
                          : tab === 'mail'
                            ? 'Mail Center'
                            : tab === 'mouse_model'
                              ? 'Mouse Behavior AI'
                              : 'Profile & Settings'}
            </span>
          </p>
          <AppLink
            to="/teacher/profile"
            className="text-xs text-slate-600 hover:text-blue-700 truncate shrink-0"
          >
            <span className="font-medium text-slate-900">{user.name}</span>
            {user.department ? <span className="hidden sm:inline text-slate-500"> · {user.department}</span> : null}
          </AppLink>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full">
          {tab === 'mail' ? (
            <MailCenterPanel user={user} />
          ) : tab === 'mouse_model' ? (
            <MouseBehaviorModelPanel userRole={user.role} />
          ) : tab === 'profile' ? (
            <ProfileSettingsPanel user={user} onUserUpdated={onUserUpdated} />
          ) : (
            <TeacherWorkspacePanels
              activeTab={tab}
              onSelectTab={(next) => onNavigate(`/teacher/${next}`)}
              routePrefix="/teacher"
              isAdmin={false}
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
    </div>
  );
}
