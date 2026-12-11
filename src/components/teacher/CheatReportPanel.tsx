import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  Clock,
  Printer,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {api} from '../../api/client';
import type {CheatReport, ReviewDecision, ViolationType} from '../../types/index';
import {
  canInstructorToggleRetake,
  DEFAULT_THRESHOLDS,
  formatDateTime,
  formatQuestionType,
  formatReviewDecision,
  formatViolationLabel,
  parseFiniteIntInRange,
} from '../../utils/examLogic';
import {AuthenticatedImage} from '../common/AuthenticatedImage';
import {AttemptStatusLabel, RiskIndicator} from '../common/StatusText';

export function CheatReportPanel({
  attemptId,
  onBack,
  onUpdated,
}: {
  attemptId: string;
  onBack: () => void;
  onUpdated?: () => void;
}) {
  const [report, setReport] = useState<CheatReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [decision, setDecision] = useState<ReviewDecision>('pending');
  const [reviewerNote, setReviewerNote] = useState('');
  const [voidScore, setVoidScore] = useState(false);
  const [gradeMap, setGradeMap] = useState<Record<string, number>>({});
  const [savingReview, setSavingReview] = useState(false);
  const [togglingRetake, setTogglingRetake] = useState(false);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getCheatReport(attemptId);
      setReport(res);
      setDecision(res.attempt.review_decision || 'pending');
      setReviewerNote(res.attempt.reviewer_note || '');
      const nextGrades: Record<string, number> = {};
      for (const ans of res.answers || []) {
        nextGrades[ans.question_id] = ans.awarded_marks;
      }
      setGradeMap(nextGrades);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load cheat report.');
    } finally {
      setLoading(false);
    }
  }, [attemptId]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  async function handleSaveReview(e: FormEvent) {
    e.preventDefault();
    if (!report) return;
    setSavingReview(true);
    setError(null);
    setNotice(null);
    try {
      const questionGrades = Object.entries(gradeMap).map(([qId, marks]) => {
        const answerItem = report.answers.find((a) => a.question_id === qId);
        const maxMarks = answerItem?.marks ?? 100;
        const fallbackMarks = answerItem?.awarded_marks ?? 0;
        return {
          question_id: qId,
          awarded_marks: parseFiniteIntInRange(marks, fallbackMarks, 0, maxMarks),
        };
      });
      await api.reviewAttempt(report.attempt.id, {
        review_decision: decision,
        reviewer_note: reviewerNote,
        question_grades: voidScore ? undefined : questionGrades,
        void_score: voidScore,
      });
      await loadReport();
      setVoidScore(false);
      setNotice('Instructor review decision and marks saved.');
      onUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save review decision');
    } finally {
      setSavingReview(false);
    }
  }

  async function handleToggleRetake() {
    if (!report?.attempt.user_id) return;
    const nextAllow = !report.attempt.retake_allowed;
    setTogglingRetake(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.setExamStudentRetake(
        report.attempt.exam_id,
        report.attempt.user_id,
        nextAllow,
      );
      setReport((prev) =>
        prev
          ? {
              ...prev,
              attempt: {
                ...prev.attempt,
                retake_allowed: res.retake_allowed,
                retake_granted_at: res.retake_granted_at,
              },
            }
          : prev,
      );
      setNotice(
        res.retake_allowed
          ? `Turned on exam retake for ${report.attempt.student_name}.`
          : `Turned off exam retake for ${report.attempt.student_name}.`,
      );
      onUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update retake setting');
    } finally {
      setTogglingRetake(false);
    }
  }

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-600">
        Loading attempt integrity report...
      </div>
    );
  }
  if (error && !report) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-700 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Results</span>
        </button>
        <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-sm text-red-800">
          {error || 'Cheat report not found.'}
        </div>
      </div>
    );
  }

  if (!report) return null;

  const {attempt, violations, snapshots, answers} = report;
  const retentionDays = report.evidence_retention_days ?? 30;
  const pct = attempt.total_marks > 0 ? Math.round((attempt.score / attempt.total_marks) * 100) : 0;
  const lowMax = attempt.risk_thresholds?.low_max ?? DEFAULT_THRESHOLDS.low_max;
  const medMax = attempt.risk_thresholds?.medium_max ?? DEFAULT_THRESHOLDS.medium_max;

  const breakdownMap = new Map<ViolationType, {count: number; points: number}>();
  for (const v of violations) {
    const existing = breakdownMap.get(v.type) ?? {count: 0, points: 0};
    breakdownMap.set(v.type, {
      count: existing.count + 1,
      points: existing.points + (Number(v.weight) || 0),
    });
  }
  const riskBreakdown = Array.from(breakdownMap.entries());

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Results Table</span>
        </button>

        <div className="flex flex-wrap items-center gap-2.5">
          {attempt.user_id && canInstructorToggleRetake(attempt.status) && (
            <button
              type="button"
              disabled={togglingRetake}
              aria-pressed={Boolean(attempt.retake_allowed)}
              onClick={() => void handleToggleRetake()}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold border rounded-lg transition-colors disabled:opacity-60 ${
                attempt.retake_allowed
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {togglingRetake
                  ? 'Updating Retake...'
                  : attempt.retake_allowed
                    ? 'Retake ON (Click to Disable)'
                    : 'Allow Retake'}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span>Print / Save PDF</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="no-print p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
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

      <section className="print-only-clean bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-6">
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4 border-b border-slate-200 pb-5">
          <div>
            <p className="text-xs font-medium text-slate-500">{attempt.exam_title}</p>
            <h2 className="font-display text-xl font-bold text-slate-900 mt-1">
              Integrity Report: {attempt.student_name}
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              {attempt.student_email} · Started {formatDateTime(attempt.start_time)} · Submitted{' '}
              {formatDateTime(attempt.submit_time)}
              {(attempt.retake_count ?? 0) > 0 ? ` · Retaken ${attempt.retake_count}×` : ''}
            </p>
          </div>
          <div className="flex flex-col sm:items-end gap-1.5 shrink-0">
            <RiskIndicator level={attempt.risk_level} score={attempt.risk_score} />
            <AttemptStatusLabel status={attempt.status} />
            <span
              className={`text-xs font-semibold ${
                attempt.review_decision === 'cleared'
                  ? 'text-emerald-700'
                  : attempt.review_decision === 'confirmed_violation'
                    ? 'text-red-700'
                    : 'text-slate-600'
              }`}
            >
              Decision: {formatReviewDecision(attempt.review_decision)}
            </span>
            {attempt.retake_allowed && (
              <span className="text-xs font-semibold text-emerald-700">
                Retake Enabled
              </span>
            )}
          </div>
        </div>

        <div className="border border-slate-200 rounded-lg grid grid-cols-2 sm:grid-cols-4 gap-px bg-slate-200 overflow-hidden">
          <div className="bg-white p-3.5 sm:p-4">
            <p className="text-xs text-slate-500">Exam Score</p>
            <p className="font-mono text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
              {attempt.score}/{attempt.total_marks} ({pct}%)
            </p>
          </div>
          <div className="bg-white p-3.5 sm:p-4">
            <p className="text-xs text-slate-500">Violations Logged</p>
            <p className="font-mono text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
              {attempt.violation_count} / {attempt.max_violations}
            </p>
          </div>
          <div className="bg-white p-3.5 sm:p-4">
            <p className="text-xs text-slate-500">Weighted Risk Score</p>
            <p className="font-mono text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
              {attempt.risk_score} pts
            </p>
          </div>
          <div className="bg-white p-3.5 sm:p-4">
            <p className="text-xs text-slate-500">Webcam Snapshots</p>
            <p className="font-mono text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
              {snapshots.length}
            </p>
          </div>
        </div>

        {riskBreakdown.length > 0 && (
          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
            <span className="font-semibold text-slate-900">Risk Score Breakdown:</span>
            {riskBreakdown.map(([vType, info]) => (
              <span key={vType} className="font-mono text-slate-700 tabular-nums">
                {formatViolationLabel(vType)} ({info.count}): +{info.points} pts
              </span>
            ))}
          </div>
        )}

        <p className="text-xs text-slate-500 tabular-nums">
          Risk Score Guide: 0–{lowMax} Low · {lowMax + 1}–{medMax} Medium · {medMax + 1}+ High. The
          risk score is an advisory indicator to assist teacher review, not an automated
          disciplinary verdict.
        </p>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="print-only-clean lg:col-span-6 bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">
                Violation Timeline
              </h3>
              <p className="text-[11px] text-slate-500">
                Flagged moments are saved on the server for {retentionDays} days.
              </p>
            </div>
            <span className="text-xs font-mono text-slate-500 tabular-nums shrink-0">
              {violations.length} events
            </span>
          </div>

          {violations.length === 0 ? (
            <p className="text-sm text-slate-500 py-6">
              No suspicious browser or webcam events were recorded during this attempt.
            </p>
          ) : (
            <ul className="divide-y divide-slate-200">
              {violations.map((v) => (
                <li key={v.id} className="py-3 flex items-start justify-between gap-4">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-700 shrink-0" aria-hidden="true" />
                      <span className="text-sm font-medium text-slate-900">
                        {formatViolationLabel(v.type)}
                      </span>
                    </div>
                    {v.detail && <p className="text-xs text-slate-500 pl-5">{v.detail}</p>}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-xs font-mono font-semibold text-slate-900 tabular-nums">
                      +{v.weight} risk
                    </p>
                    <p className="text-[11px] font-mono text-slate-500 tabular-nums flex items-center gap-1 justify-end mt-0.5">
                      <Clock className="h-3 w-3" aria-hidden="true" />
                      {formatDateTime(v.created_at)}
                    </p>
                    {v.retention_expires_at && (
                      <p className="text-[10px] text-slate-400 tabular-nums mt-0.5">
                        Saved until {formatDateTime(v.retention_expires_at)}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="print-only-clean lg:col-span-6 bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">
                Flagged Moment Evidence Frames
              </h3>
              <p className="text-[11px] text-slate-500">
                Camera warnings &amp; flagged event frames stored on server ({retentionDays}-day
                retention).
              </p>
            </div>
            <span className="text-xs font-mono text-slate-500 tabular-nums shrink-0">
              {snapshots.length} captured ·{' '}
              {
                violations.filter(
                  (v) =>
                    v.type === 'no_face' ||
                    v.type === 'multiple_faces' ||
                    v.type === 'face_mismatch',
                ).length
              }{' '}
              camera warnings
            </span>
          </div>

          {attempt.student_face_registered &&
            (attempt.student_face_url ? (
              <div className="flex items-center gap-4 p-3 rounded-lg border border-slate-200 bg-slate-50">
                <AuthenticatedImage
                  src={attempt.student_face_url}
                  alt={`Registered reference face for ${attempt.student_name}`}
                  className="w-20 aspect-4/3 object-cover rounded-md border border-slate-200 shrink-0"
                />
                <div className="text-xs space-y-0.5">
                  <p className="font-semibold text-slate-900">Registered Reference Face</p>
                  <p className="text-slate-600">
                    Captured during account registration for side-by-side identity verification
                    against flagged frames.
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 p-3 rounded-lg border border-slate-200 bg-slate-50 text-xs">
                <div>
                  <p className="font-semibold text-slate-900">
                    Biometric Vector Identity Verified
                  </p>
                  <p className="text-slate-600">
                    Student identity is matched using compact 128-D vectors (no reference photo
                    stored).
                  </p>
                </div>
                <span className="font-mono text-[11px] font-medium text-emerald-700 shrink-0">
                  Vector-only
                </span>
              </div>
            ))}

          {snapshots.length === 0 ? (
            <div className="py-8 text-center space-y-1.5">
              <Camera className="h-6 w-6 text-slate-300 mx-auto" aria-hidden="true" />
              <p className="text-sm text-slate-500">
                No flagged moment frames were captured during this attempt.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {snapshots.map((snap) => {
                const vType = (snap.violation_type || snap.status) as ViolationType | 'ok';
                const label =
                  vType === 'ok'
                    ? '1 Face OK'
                    : vType === 'no_face'
                      ? 'No Face (0)'
                      : vType === 'multiple_faces'
                        ? `${snap.face_count} Faces`
                        : formatViolationLabel(vType);
                return (
                  <figure
                    key={snap.id}
                    className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50"
                  >
                    <AuthenticatedImage
                      src={snap.image_url}
                      alt={`Proctor flagged moment frame at ${formatDateTime(snap.created_at)}`}
                      className="w-full aspect-4/3 object-cover"
                    />
                    <figcaption className="p-2 text-[11px] space-y-0.5">
                      <div className="font-medium flex items-center gap-1">
                        {vType === 'ok' ? (
                          <span className="text-emerald-700">{label}</span>
                        ) : (
                          <span className="text-red-700 inline-flex items-center gap-1">
                            <ShieldAlert className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>{label}</span>
                          </span>
                        )}
                      </div>
                      <p className="font-mono text-slate-500 tabular-nums">
                        {formatDateTime(snap.created_at)}
                      </p>
                      {snap.retention_expires_at && (
                        <p className="text-[10px] text-slate-400 tabular-nums">
                          Saved until {formatDateTime(snap.retention_expires_at)}
                        </p>
                      )}
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Response Review, Manual Short-Answer Grading & Final Instructor Decision */}
      <form
        onSubmit={handleSaveReview}
        className="print-only-clean bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-6"
      >
        <div className="border-b border-slate-200 pb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              Response Review, Manual Grading &amp; Final Decision
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Adjust short-answer or overridden marks and record an official integrity ruling.
            </p>
          </div>
          {attempt.reviewed_at && (
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              Last reviewed {formatDateTime(attempt.reviewed_at)}
            </span>
          )}
        </div>

        {answers.length > 0 && (
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg">
            {answers.map((item, idx) => (
              <div
                key={item.question_id}
                className="p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
              >
                <div className="space-y-1.5 flex-1">
                  <p className="text-xs font-mono text-slate-500 tabular-nums">
                    Q{idx + 1} · {formatQuestionType(item.question_type)} · Max {item.marks}{' '}
                    {item.marks === 1 ? 'mark' : 'marks'}
                    {item.manually_graded ? ' · Manually graded' : ''}
                  </p>
                  <p className="text-sm font-medium text-slate-900">{item.text}</p>

                  {item.question_type === 'short_answer' ? (
                    <div className="text-xs space-y-1">
                      <p className="text-slate-700">
                        Student answer:{' '}
                        <span className="font-mono text-slate-900">
                          {item.chosen_text || 'Unanswered'}
                        </span>
                      </p>
                      {item.accepted_answers.length > 0 && (
                        <p className="text-slate-500">
                          Accepted keys: {item.accepted_answers.join(', ')}
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="text-xs space-y-1">
                      <p className="text-slate-700">
                        Student choice:{' '}
                        <span
                          className={
                            item.chosen_option === item.correct_option
                              ? 'font-semibold text-emerald-700'
                              : 'font-semibold text-red-700'
                          }
                        >
                          {item.chosen_option !== null && item.options[item.chosen_option] !== undefined
                            ? item.options[item.chosen_option]
                            : 'Unanswered'}
                        </span>
                      </p>
                      <p className="text-slate-500">
                        Correct answer: {item.options[item.correct_option]}
                      </p>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <label
                    htmlFor={`grade-q-${item.question_id}`}
                    className="text-xs text-slate-600 whitespace-nowrap"
                  >
                    Awarded:
                  </label>
                  <input
                    id={`grade-q-${item.question_id}`}
                    type="number"
                    min={0}
                    max={item.marks}
                    disabled={voidScore}
                    value={
                      gradeMap[item.question_id] === undefined
                        ? item.awarded_marks
                        : Number.isFinite(gradeMap[item.question_id])
                          ? gradeMap[item.question_id]
                          : ''
                    }
                    onChange={(e) => {
                      const nextVal = e.target.value === '' ? Number.NaN : Number(e.target.value);
                      setGradeMap((prev) => ({...prev, [item.question_id]: nextVal}));
                    }}
                    onBlur={() =>
                      setGradeMap((prev) => ({
                        ...prev,
                        [item.question_id]: parseFiniteIntInRange(
                          prev[item.question_id],
                          item.awarded_marks,
                          0,
                          item.marks,
                        ),
                      }))
                    }
                    className="w-16 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums disabled:opacity-50"
                  />
                  <span className="text-xs font-mono text-slate-500 tabular-nums">
                    / {item.marks}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start pt-2">
          <div className="md:col-span-4 space-y-3">
            <div>
              <label
                htmlFor="review-decision"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Instructor Final Decision
              </label>
              <select
                id="review-decision"
                value={decision}
                onChange={(e) => setDecision(e.target.value as ReviewDecision)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="pending">Pending Review</option>
                <option value="cleared">Cleared — Valid Attempt</option>
                <option value="confirmed_violation">Confirmed Violation</option>
              </select>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-red-700 font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={voidScore}
                onChange={(e) => setVoidScore(e.target.checked)}
                className="rounded border-slate-300 text-red-700 focus:ring-red-700"
              />
              <span>Void attempt score (reset to 0)</span>
            </label>
          </div>

          <div className="md:col-span-8 space-y-3">
            <div>
              <label
                htmlFor="reviewer-note"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Instructor Note (visible to student when results are published)
              </label>
              <textarea
                id="reviewer-note"
                rows={2}
                value={reviewerNote}
                onChange={(e) => setReviewerNote(e.target.value)}
                placeholder="Document grading rationale or integrity ruling (e.g., focus loss matched OS battery alert)..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div className="no-print flex justify-end">
              <button
                type="submit"
                disabled={savingReview}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60"
              >
                {savingReview ? 'Saving...' : 'Save Review Decision'}
              </button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
