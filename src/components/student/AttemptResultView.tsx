import {ArrowLeft, CheckCircle2, Clock, Printer, RotateCcw, XCircle} from 'lucide-react';
import {useEffect, useMemo, useState} from 'react';
import {api} from '../../api/client';
import type {AttemptResult, QuestionReviewItem} from '../../types/index';
import {
  buildStudyGuideStats,
  formatDateTime,
  formatDifficultyLabel,
  formatQuestionType,
  formatReviewDecision,
} from '../../utils/examLogic';
import {AttemptStatusLabel} from '../common/StatusText';
import {StudyGuideStatsPanel} from './StudyGuideStatsPanel';

export function AttemptResultView({
  attemptId,
  onBack,
  onRetake,
}: {
  attemptId: string;
  onBack: () => void;
  onRetake?: (examId: string) => void;
}) {
  const [result, setResult] = useState<AttemptResult | null>(null);
  const [review, setReview] = useState<QuestionReviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'missed'>('all');
  const [selectedTopicKey, setSelectedTopicKey] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getAttemptResult(attemptId)
      .then((res) => {
        if (!active) return;
        setResult(res.result);
        setReview(res.review);
      })
      .catch((err: Error) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [attemptId]);

  const published = Boolean(result && result.results_published && result.score !== null);
  const pct =
    published && result && result.total_marks > 0 && result.score !== null
      ? Math.round((result.score / result.total_marks) * 100)
      : 0;
  const passed = Boolean(result && pct >= result.passing_percentage);

  const studyStats = useMemo(() => {
    if (!result || !published) return null;
    return buildStudyGuideStats([
      {
        attemptId: result.id,
        examTitle: result.exam_title,
        passingPercentage: result.passing_percentage,
        score: result.score,
        totalMarks: result.total_marks,
        resultsPublished: result.results_published,
        submittedAt: result.submit_time || result.start_time,
        review,
      },
    ]);
  }, [result, published, review]);

  const filteredReview = useMemo(() => {
    let list = review.map((item, index) => ({item, index}));
    if (selectedTopicKey) {
      list = list.filter(({item}) => {
        const subj = (item.subject || 'General').trim() || 'General';
        const topic = (item.topic || '').trim() || subj;
        return `${subj}::${topic}` === selectedTopicKey;
      });
    }
    if (reviewFilter === 'missed') {
      list = list.filter(({item}) => !item.is_correct);
    }
    return list;
  }, [review, reviewFilter, selectedTopicKey]);

  const missedCount = useMemo(
    () => review.filter((item) => !item.is_correct).length,
    [review],
  );

  const selectedTopicLabel = useMemo(() => {
    if (!selectedTopicKey || !studyStats) return null;
    return studyStats.topics.find((t) => t.key === selectedTopicKey)?.topic ?? null;
  }, [selectedTopicKey, studyStats]);

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl px-6 py-12">
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-600">
          Calculating verified score and loading answer review...
        </div>
      </div>
    );
  }

  if (error || !result) {
    return (
      <div className="mx-auto max-w-4xl px-6 py-12 space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-700 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Dashboard</span>
        </button>
        <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-sm text-red-800">
          {error || 'Unable to load attempt result.'}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 sm:px-6 py-6 sm:py-8 space-y-6 sm:space-y-8">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Student Portal</span>
        </button>

        <div className="flex flex-wrap items-center gap-2.5">
          {result.retake_allowed && onRetake && (
            <button
              type="button"
              onClick={() => onRetake(result.exam_id)}
              className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retake Exam</span>
            </button>
          )}
          {published && (
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Print / Save PDF</span>
            </button>
          )}
        </div>
      </div>

      <section className="print-only-clean bg-white border border-slate-200 rounded-xl p-4 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 border-b border-slate-200 pb-6">
          <div>
            <p className="text-xs font-medium text-slate-500">
              {published ? 'Verified Exam Result Sheet' : 'Exam Submission Receipt'}
              {result.student_name ? ` · ${result.student_name}` : ''}
            </p>
            <h1 className="font-display text-2xl font-bold text-slate-900 mt-1">{result.exam_title}</h1>
            <p className="text-xs text-slate-500 mt-2">
              Started {formatDateTime(result.start_time)} · Submitted {formatDateTime(result.submit_time)}
            </p>
          </div>
          <div className="shrink-0 sm:text-right space-y-1">
            <AttemptStatusLabel status={result.status} />
            {result.review_decision && result.review_decision !== 'pending' && (
              <p className="text-xs font-medium text-slate-600">
                Instructor review: {formatReviewDecision(result.review_decision)}
              </p>
            )}
          </div>
        </div>

        {published ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
            <div className="py-3 sm:py-1 sm:pr-6">
              <p className="text-xs text-slate-500">Marks Awarded</p>
              <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums mt-1">
                {result.score} / {result.total_marks}
              </p>
            </div>
            <div className="py-3 sm:py-1 sm:px-6">
              <p className="text-xs text-slate-500">Percentage (Pass &ge;{result.passing_percentage}%)</p>
              <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums mt-1">
                {pct}%{' '}
                <span className={`text-xs font-sans font-semibold ml-1 ${passed ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {passed ? 'Passed' : 'Below Threshold'}
                </span>
              </p>
            </div>
            <div className="py-3 sm:py-1 sm:pl-6">
              <p className="text-xs text-slate-500">Proctoring Warnings</p>
              <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums mt-1">
                {result.violation_count} / {result.max_violations}
              </p>
            </div>
          </div>
        ) : (
          <div className="flex items-start gap-3 p-4 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-700">
            <Clock className="h-5 w-5 text-blue-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-semibold text-slate-900">Results Held for Instructor Review</p>
              <p className="text-xs text-slate-600 mt-1">
                Your submission has been recorded safely. Your score and question-by-question review
                will appear here once your teacher publishes results for this exam.
              </p>
            </div>
          </div>
        )}

        {published && result.reviewer_note && (
          <div className="border-t border-slate-200 pt-4 text-sm">
            <p className="text-xs font-semibold text-slate-500">Instructor Feedback Note</p>
            <p className="text-slate-800 mt-1">{result.reviewer_note}</p>
          </div>
        )}
      </section>

      {published && studyStats && review.length > 0 && (
        <section className="space-y-4" aria-label="Exam study guide analytics">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900">
              Study Guide &amp; Performance Breakdown
            </h2>
            <p className="text-xs text-slate-500">
              Topic mastery, difficulty accuracy, and priority revision areas derived from this exam.
            </p>
          </div>
          <StudyGuideStatsPanel
            stats={studyStats}
            mode="single_exam"
            selectedTopicKey={selectedTopicKey}
            onSelectTopicKey={(nextKey) => {
              setSelectedTopicKey(nextKey);
              if (nextKey) setReviewFilter('missed');
            }}
          />
        </section>
      )}

      {published && review.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-semibold text-slate-900">
                Question Review
              </h2>
              {selectedTopicLabel && (
                <p className="text-xs text-slate-500">
                  Filtered by topic: <span className="font-medium text-slate-700">{selectedTopicLabel}</span>{' '}
                  ·{' '}
                  <button
                    type="button"
                    onClick={() => setSelectedTopicKey(null)}
                    className="text-blue-700 font-semibold hover:underline"
                  >
                    Clear topic filter
                  </button>
                </p>
              )}
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setReviewFilter('all');
                  setSelectedTopicKey(null);
                }}
                className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  reviewFilter === 'all' && !selectedTopicKey
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                All ({review.length})
              </button>
              <button
                type="button"
                onClick={() => setReviewFilter('missed')}
                className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  reviewFilter === 'missed'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Missed ({missedCount})
              </button>
            </div>
          </div>

          {filteredReview.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
              No missed questions match the selected filter.
            </div>
          ) : (
            <div className="space-y-4">
              {filteredReview.map(({item, index: idx}) => (
                <div key={item.question_id} className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-[11px] font-mono text-slate-500 tabular-nums mb-1">
                        Q{idx + 1} · {formatQuestionType(item.question_type)}
                        {item.topic ? ` · ${item.topic}` : item.subject ? ` · ${item.subject}` : ''}
                        {item.difficulty ? ` · ${formatDifficultyLabel(item.difficulty)}` : ''} ·{' '}
                        {item.awarded_marks}/{item.marks} {item.marks === 1 ? 'mark' : 'marks'}
                        {item.manually_graded ? ' · Instructor graded' : ''}
                      </p>
                      <p className="text-sm font-medium text-slate-900">{item.text}</p>
                    </div>
                  {item.is_correct ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 shrink-0">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      <span>Correct</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 shrink-0">
                      <XCircle className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {item.question_type === 'short_answer'
                          ? item.chosen_text.trim()
                            ? 'Needs Review / Unmatched'
                            : 'Unanswered'
                          : item.chosen_option === null
                            ? 'Unanswered'
                            : 'Incorrect'}
                      </span>
                    </span>
                  )}
                </div>

                {item.question_type === 'short_answer' ? (
                  <div className="space-y-2 text-xs pt-1">
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-800">
                      <span className="font-semibold text-slate-500 mr-1.5">Your Response:</span>
                      {item.chosen_text.trim() ? item.chosen_text : '(No answer entered)'}
                    </div>
                    {item.accepted_answers.length > 0 && (
                      <p className="text-slate-500">
                        Accepted Reference Answers: {item.accepted_answers.join(', ')}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                    {item.options.map((opt, oIdx) => {
                      const isCorrect = oIdx === item.correct_option;
                      const isChosen = oIdx === item.chosen_option;
                      let style = 'border-slate-200 bg-slate-50 text-slate-700';
                      if (isCorrect) {
                        style = 'border-emerald-300 bg-emerald-50 text-emerald-900 font-medium';
                      } else if (isChosen && !isCorrect) {
                        style = 'border-red-300 bg-red-50 text-red-900';
                      }
                      return (
                        <div key={oIdx} className={`rounded-lg border px-3 py-2 text-xs ${style}`}>
                          <span className="font-mono mr-1.5">
                            {item.question_type === 'true_false'
                              ? ''
                              : `${String.fromCharCode(65 + oIdx)}. `}
                          </span>
                          {opt}
                          {isCorrect && <span className="ml-2 text-[11px] text-emerald-700">(Answer)</span>}
                          {isChosen && !isCorrect && (
                            <span className="ml-2 text-[11px] text-red-700">(Your choice)</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
          )}
        </section>
      )}
    </div>
  );
}
