import {ArrowRight, GraduationCap, KeyRound, LogOut} from 'lucide-react';
import {useState, type FormEvent} from 'react';
import {api} from '../../api/client';
import type {ClassSummary} from '../../types/index';
import {
  formatDateTime,
  isValidClassIdFormat,
  isValidJoinCodeFormat,
  normalizeClassId,
  normalizeJoinCode,
} from '../../utils/examLogic';
import {AppLink} from '../common/AppLink';
import {ConfirmActionDialog} from '../common/ConfirmActionDialog';

export function StudentClassesPanel({
  classes,
  loading,
  onClassesChanged,
  onOpenClassExams,
}: {
  classes: ClassSummary[];
  loading: boolean;
  onClassesChanged: () => Promise<void> | void;
  onOpenClassExams?: (classId: string) => void;
}) {
  const [classId, setClassId] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [leavingId, setLeavingId] = useState<string | null>(null);
  const [confirmLeaveClass, setConfirmLeaveClass] = useState<ClassSummary | null>(null);
  const [confirmLeaveError, setConfirmLeaveError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unlockedExamId, setUnlockedExamId] = useState<string | null>(null);

  async function handleJoinClass(e: FormEvent) {
    e.preventDefault();
    const cleanedCode = normalizeJoinCode(joinCode);
    const cleanedClassId = classId.trim();
    if (!isValidJoinCodeFormat(cleanedCode)) {
      setError('Enter a valid 4–12 character class join code.');
      return;
    }
    if (cleanedClassId && !isValidClassIdFormat(cleanedClassId)) {
      setError('Enter a valid Class ID (for example: CLS-SEC410), or leave blank.');
      return;
    }
    setJoining(true);
    setError(null);
    setNotice(null);
    setUnlockedExamId(null);
    try {
      if (cleanedClassId) {
        const res = await api.joinClassExamByCredentials(cleanedClassId, cleanedCode);
        setClassId('');
        setJoinCode('');
        setUnlockedExamId(res.target_exam_id);
        setNotice(
          res.already_enrolled
            ? `Verified Class ID ${res.class.id} ("${res.class.name}").`
            : `Joined "${res.class.name}" (${res.class.id}). Matching exams are now unlocked.`,
        );
      } else {
        const res = await api.joinClassByCode(cleanedCode);
        setJoinCode('');
        setNotice(
          res.already_enrolled
            ? `You are already enrolled in "${res.class.name}".`
            : `Joined "${res.class.name}". Exams assigned to this class are now visible under Available Exams.`,
        );
      }
      await onClassesChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to join class');
    } finally {
      setJoining(false);
    }
  }

  async function handleLeaveClass(cls: ClassSummary) {
    setLeavingId(cls.id);
    setConfirmLeaveError(null);
    setError(null);
    setNotice(null);
    try {
      await api.leaveClass(cls.id);
      setConfirmLeaveClass(null);
      setNotice(`Left "${cls.name}".`);
      await onClassesChanged();
    } catch (err) {
      setConfirmLeaveError(err instanceof Error ? err.message : 'Failed to leave class');
    } finally {
      setLeavingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4">
        <div className="space-y-0.5">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Join a Class or Unlock Exam
          </h2>
          <p className="text-xs text-slate-500">
            Enter your instructor&apos;s Join Code, plus Class ID when unlocking a Class ID &amp;
            Join Code exam.
          </p>
        </div>

        <form onSubmit={handleJoinClass} className="flex flex-col sm:flex-row gap-3 max-w-2xl">
          <input
            type="text"
            aria-label="Class ID (optional)"
            value={classId}
            onChange={(e) => setClassId(normalizeClassId(e.target.value))}
            placeholder="Class ID (optional)"
            maxLength={48}
            className="sm:w-48 rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono uppercase tracking-wider text-slate-900 focus:border-blue-700 focus:outline-none"
          />
          <div className="relative flex-1">
            <KeyRound
              className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label="Class join code"
              value={joinCode}
              onChange={(e) => setJoinCode(normalizeJoinCode(e.target.value))}
              placeholder="Join Code (e.g. OS301A)"
              maxLength={12}
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-xs font-mono uppercase tracking-wider text-slate-900 focus:border-blue-700 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={joining || !isValidJoinCodeFormat(joinCode)}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            {joining ? 'Joining...' : 'Join Class'}
          </button>
        </form>

        {error && (
          <div role="alert" className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
            {error}
          </div>
        )}
        {notice && (
          <div
            role="status"
            className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex flex-wrap items-center justify-between gap-3"
          >
            <span>{notice}</span>
            <AppLink
              to={unlockedExamId ? `/student/exams/${unlockedExamId}` : '/student/exams'}
              className="inline-flex items-center gap-1 font-semibold text-emerald-900 underline"
            >
              <span>{unlockedExamId ? 'Open Unlocked Exam' : 'View Available Exams'}</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </AppLink>
          </div>
        )}
      </section>

      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-slate-900 tabular-nums">
            Enrolled Classes ({classes.length})
          </h2>
          <AppLink
            to="/student/exams"
            className="text-xs font-semibold text-blue-700 hover:underline"
          >
            View Scheduled Assessments
          </AppLink>
        </div>

        {loading ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
            Loading your classes...
          </div>
        ) : classes.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
            <GraduationCap className="h-7 w-7 text-slate-300 mx-auto" aria-hidden="true" />
            <h3 className="font-display text-base font-semibold text-slate-900">
              Not enrolled in any classes yet
            </h3>
            <p className="text-sm text-slate-500 max-w-md mx-auto">
              Enter your instructor&apos;s Join Code above to enroll in a class and view its
              scheduled assessments.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {classes.map((cls) => (
              <article
                key={cls.id}
                data-testid={`student-class-card-${cls.id}`}
                className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="font-medium text-slate-700">
                      {cls.subject}
                      {cls.section ? ` · ${cls.section}` : ''}
                    </span>
                    <span className="font-mono tabular-nums">
                      {cls.exam_count} {cls.exam_count === 1 ? 'exam' : 'exams'}
                    </span>
                  </div>
                  <h3 className="font-display text-lg font-semibold text-slate-900">
                    {onOpenClassExams ? (
                      <button
                        type="button"
                        onClick={() => onOpenClassExams(cls.id)}
                        className="text-left inline-block py-0.5 text-slate-900 underline decoration-slate-300 underline-offset-4 hover:text-blue-700 hover:decoration-blue-700 transition-colors rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                      >
                        {cls.name}
                      </button>
                    ) : (
                      <AppLink
                        to="/student/exams"
                        className="inline-block py-0.5 text-slate-900 underline decoration-slate-300 underline-offset-4 hover:text-blue-700 hover:decoration-blue-700 transition-colors rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                      >
                        {cls.name}
                      </AppLink>
                    )}
                  </h3>
                  {cls.description && (
                    <p className="text-xs text-slate-600 leading-relaxed">{cls.description}</p>
                  )}
                  <p className="text-xs text-slate-500">
                    Instructor: <span className="font-medium text-slate-700">{cls.teacher_name}</span>
                    {cls.enrolled_at ? ` · Enrolled ${formatDateTime(cls.enrolled_at)}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3.5">
                  <span className="text-[11px] font-mono text-slate-500">
                    {cls.id} · {cls.join_code}
                  </span>
                  <button
                    type="button"
                    disabled={leavingId === cls.id}
                    onClick={() => {
                      setConfirmLeaveError(null);
                      setConfirmLeaveClass(cls);
                    }}
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{leavingId === cls.id ? 'Leaving...' : 'Leave Class'}</span>
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <ConfirmActionDialog
        open={Boolean(confirmLeaveClass)}
        title="Leave Class"
        itemLabel={confirmLeaveClass?.name ?? ''}
        itemMeta={
          confirmLeaveClass
            ? `${confirmLeaveClass.id} · Join Code ${confirmLeaveClass.join_code} · ${confirmLeaveClass.exam_count} exam(s)`
            : undefined
        }
        description="Leaving this class removes it from your enrolled list and hides its scheduled exams until you rejoin with your instructor's join code."
        ackLabel="I understand I will lose access to this class's exams until I rejoin"
        requiredPhrase="LEAVE"
        confirmLabel="Leave Class"
        tone="warning"
        busy={Boolean(confirmLeaveClass && leavingId === confirmLeaveClass.id)}
        error={confirmLeaveError}
        onCancel={() => {
          setConfirmLeaveClass(null);
          setConfirmLeaveError(null);
        }}
        onConfirm={async () => {
          if (confirmLeaveClass) {
            await handleLeaveClass(confirmLeaveClass);
          }
        }}
      />
    </div>
  );
}
