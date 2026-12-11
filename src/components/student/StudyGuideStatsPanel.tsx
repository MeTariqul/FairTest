import {AlertCircle, BookOpen, CheckCircle2, Clock, TrendingUp} from 'lucide-react';
import {useMemo, useState} from 'react';
import type {StudyGuideStats, StudyPriority} from '../../utils/examLogic';
import {
  formatDateTime,
  formatDifficultyLabel,
  formatQuestionType,
  formatStudyPriorityLabel,
} from '../../utils/examLogic';
import {AppLink} from '../common/AppLink';

function PriorityIndicator({priority}: {priority: StudyPriority}) {
  if (priority === 'focus') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 whitespace-nowrap">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{formatStudyPriorityLabel(priority)}</span>
      </span>
    );
  }
  if (priority === 'review') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 whitespace-nowrap">
        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{formatStudyPriorityLabel(priority)}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 whitespace-nowrap">
      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{formatStudyPriorityLabel(priority)}</span>
    </span>
  );
}

function barColorForPct(pct: number): string {
  if (pct < 60) return 'bg-red-600';
  if (pct < 80) return 'bg-amber-600';
  return 'bg-blue-700';
}

export function StudyGuideStatsPanel({
  stats,
  mode = 'cumulative',
  selectedTopicKey = null,
  onSelectTopicKey,
  targetAccuracyPct,
}: {
  stats: StudyGuideStats;
  mode?: 'cumulative' | 'single_exam';
  selectedTopicKey?: string | null;
  onSelectTopicKey?: (topicKey: string | null) => void;
  targetAccuracyPct?: number;
}) {
  const [priorityFilter, setPriorityFilter] = useState<'all' | StudyPriority>('all');
  const [internalTopicKey, setInternalTopicKey] = useState<string | null>(null);

  const activeTopicKey = onSelectTopicKey ? selectedTopicKey : internalTopicKey;
  const setActiveTopicKey = onSelectTopicKey ?? setInternalTopicKey;

  const filteredTopics = useMemo(() => {
    if (priorityFilter === 'all') return stats.topics;
    return stats.topics.filter((t) => t.priority === priorityFilter);
  }, [stats.topics, priorityFilter]);

  const filteredMissed = useMemo(() => {
    if (!activeTopicKey) return stats.missedItems;
    return stats.missedItems.filter((m) => m.topicKey === activeTopicKey);
  }, [stats.missedItems, activeTopicKey]);

  const activeTopicLabel = useMemo(() => {
    if (!activeTopicKey) return null;
    return stats.topics.find((t) => t.key === activeTopicKey)?.topic ?? null;
  }, [stats.topics, activeTopicKey]);

  if (stats.publishedExamCount === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
        <BookOpen className="h-7 w-7 text-slate-300 mx-auto" aria-hidden="true" />
        <h2 className="font-display text-base font-semibold text-slate-900">
          No published exam results yet
        </h2>
        <p className="text-sm text-slate-500 max-w-md mx-auto">
          Your topic mastery, difficulty breakdown, and revision priorities appear here once an
          instructor publishes results for a completed exam.
        </p>
      </div>
    );
  }

  const goalPct =
    typeof targetAccuracyPct === 'number' && Number.isFinite(targetAccuracyPct)
      ? Math.max(40, Math.min(100, Math.round(targetAccuracyPct)))
      : null;
  const goalDiff = goalPct !== null ? stats.overallAccuracyPct - goalPct : null;

  return (
    <div className="space-y-6" data-testid="study-guide-panel">
      {/* KPI Summary Strip */}
      <section
        aria-label="Study guide readiness metrics"
        className="border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 overflow-hidden"
      >
        <div className="bg-white px-4 sm:px-5 py-4">
          <p className="text-xs text-slate-500">Overall Accuracy</p>
          <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
            {stats.overallAccuracyPct}%
          </p>
          <p className="text-[11px] font-mono text-slate-500 tabular-nums mt-0.5">
            {stats.totalMarksEarned} / {stats.totalMarksPossible} marks
            {goalPct !== null && goalDiff !== null
              ? goalDiff >= 0
                ? ` · Goal ${goalPct}% met`
                : ` · ${Math.abs(goalDiff)}% to ${goalPct}% goal`
              : ''}
          </p>
        </div>

        <div className="bg-white px-4 sm:px-5 py-4">
          <p className="text-xs text-slate-500">Questions Correct</p>
          <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
            {stats.correctQuestions} / {stats.totalQuestions}
          </p>
          <p className="text-[11px] font-mono text-slate-500 tabular-nums mt-0.5">
            {stats.publishedExamCount} published {stats.publishedExamCount === 1 ? 'exam' : 'exams'}
          </p>
        </div>

        <div className="bg-white px-4 sm:px-5 py-4">
          <p className="text-xs text-slate-500">Focus Topics (&lt;60%)</p>
          <p
            className={`font-mono text-xl font-bold tabular-nums mt-0.5 ${
              stats.focusTopicCount > 0 ? 'text-red-700' : 'text-emerald-700'
            }`}
          >
            {stats.focusTopicCount}
          </p>
          <p className="text-[11px] font-mono text-slate-500 tabular-nums mt-0.5">
            {stats.strongTopicCount} of {stats.topics.length} strong (&ge;80%)
          </p>
        </div>

        <div className="bg-white px-4 sm:px-5 py-4">
          <p className="text-xs text-slate-500">Questions to Review</p>
          <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
            {stats.missedQuestions}
          </p>
          <p className="text-[11px] font-mono text-slate-500 tabular-nums mt-0.5">
            {stats.unansweredQuestions > 0
              ? `${stats.unansweredQuestions} left unanswered`
              : 'All prompts attempted'}
          </p>
        </div>
      </section>

      {/* Data-Backed Study Recommendations */}
      {stats.recommendations.length > 0 && (
        <section
          aria-label="Recommended study focus"
          className="bg-white border border-slate-200 rounded-xl px-5 py-4 space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Study Priorities Based on Your Results
            </h2>
            <span className="text-[11px] font-mono text-slate-500 tabular-nums whitespace-nowrap shrink-0">
              {stats.recommendations.length}{' '}
              {stats.recommendations.length === 1 ? 'insight' : 'insights'}
            </span>
          </div>
          <ul className="space-y-1.5 text-xs text-slate-700 leading-relaxed">
            {stats.recommendations.map((rec, i) => (
              <li key={i} className="flex items-baseline gap-2">
                <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                  0{i + 1}.
                </span>
                <span>{rec}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Topic Mastery & Breakdown Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Topic Mastery */}
        <section
          aria-label="Topic mastery breakdown"
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Topic Mastery
              </h2>
              <p className="text-xs text-slate-500">
                Ranked weakest-first so urgent revision topics stay at the top.
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  {id: 'all', label: 'All'},
                  {id: 'focus', label: 'Needs Focus'},
                  {id: 'strong', label: 'Strong'},
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setPriorityFilter(tab.id)}
                  className={`min-h-[36px] px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    priorityFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filteredTopics.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No topics match this filter.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {filteredTopics.map((topic) => {
                const isSelected = activeTopicKey === topic.key;
                const canInspectTopic = topic.questionCount - topic.correctCount > 0;
                return (
                  <div
                    key={topic.key}
                    className={`px-5 py-3.5 space-y-2 transition-colors ${
                      isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 sm:gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {canInspectTopic ? (
                            <button
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => setActiveTopicKey(isSelected ? null : topic.key)}
                              className={`text-left text-sm font-semibold py-0.5 underline underline-offset-4 transition-colors rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                                isSelected
                                  ? 'text-blue-700 decoration-blue-700'
                                  : 'text-slate-900 decoration-slate-300 hover:text-blue-700 hover:decoration-blue-700'
                              }`}
                            >
                              {topic.topic}
                            </button>
                          ) : (
                            <p className="text-sm font-semibold text-slate-900">{topic.topic}</p>
                          )}
                          {topic.subject && topic.subject !== topic.topic && (
                            <span className="text-xs text-slate-500">· {topic.subject}</span>
                          )}
                        </div>
                        <p className="text-[11px] font-mono text-slate-500 tabular-nums mt-0.5">
                          {topic.correctCount}/{topic.questionCount} questions · {topic.marksEarned}/
                          {topic.marksPossible} marks
                          {topic.unansweredCount > 0
                            ? ` · ${topic.unansweredCount} skipped`
                            : ''}
                          {isSelected ? ' · Filtering missed' : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <PriorityIndicator priority={topic.priority} />
                        <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums w-11 text-right">
                          {topic.accuracyPct}%
                        </span>
                      </div>
                    </div>

                    <div className="h-2 w-full rounded bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded ${barColorForPct(topic.accuracyPct)}`}
                        style={{
                          width: `${topic.accuracyPct === 0 ? 0 : Math.max(4, topic.accuracyPct)}%`,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Difficulty, Question Type, and Score Progression */}
        <div className="lg:col-span-5 space-y-6">
          <section
            aria-label="Accuracy by difficulty and question format"
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-5"
          >
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Accuracy by Difficulty
              </h2>
              <div className="space-y-2.5">
                {stats.byDifficulty.map((d) => (
                  <div key={d.difficulty} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700">{d.label}</span>
                      <span className="font-mono text-slate-700 tabular-nums">
                        {d.correctCount}/{d.questionCount} ({d.accuracyPct}%)
                      </span>
                    </div>
                    <div className="h-2 w-full rounded bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded ${barColorForPct(d.accuracyPct)}`}
                        style={{
                          width: `${d.accuracyPct === 0 ? 0 : Math.max(4, d.accuracyPct)}%`,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4 space-y-3">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Accuracy by Question Format
              </h2>
              <div className="space-y-2.5">
                {stats.byQuestionType.map((q) => (
                  <div key={q.questionType} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700">{q.label}</span>
                      <span className="font-mono text-slate-700 tabular-nums">
                        {q.correctCount}/{q.questionCount} ({q.accuracyPct}%)
                      </span>
                    </div>
                    <div className="h-2 w-full rounded bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded ${barColorForPct(q.accuracyPct)}`}
                        style={{
                          width: `${q.accuracyPct === 0 ? 0 : Math.max(4, q.accuracyPct)}%`,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {mode === 'cumulative' && stats.examTrends.length > 0 && (
            <section
              aria-label="Published score progression"
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Score Progression
                </h2>
                <TrendingUp className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </div>
              <div className="space-y-3">
                {stats.examTrends.map((pt) => (
                  <div key={pt.attemptId} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-900 truncate">{pt.examTitle}</span>
                      <span className="font-mono text-slate-700 tabular-nums shrink-0">
                        {pt.pct}%{' '}
                        <span
                          className={`font-sans font-semibold ml-1 ${
                            pt.passed ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {pt.passed ? 'Pass' : 'Below'}
                        </span>
                      </span>
                    </div>
                    <div className="h-2 w-full rounded bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded ${
                          pt.passed ? 'bg-blue-700' : 'bg-amber-600'
                        }`}
                        style={{width: `${pt.pct === 0 ? 0 : Math.max(4, pt.pct)}%`}}
                      />
                    </div>
                    <p className="text-[11px] font-mono text-slate-400 tabular-nums">
                      {pt.score}/{pt.totalMarks} marks · Pass &ge;{pt.passingPercentage}% ·{' '}
                      {formatDateTime(pt.submittedAt)}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Cumulative Missed Question Review Deck */}
      {mode === 'cumulative' && stats.missedItems.length > 0 && (
        <section
          aria-label="Missed questions review deck"
          className="bg-white border border-slate-200 rounded-xl overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Missed Questions to Revise ({filteredMissed.length})
              </h2>
              <p className="text-xs text-slate-500">
                {activeTopicLabel
                  ? `Filtered to topic: ${activeTopicLabel}`
                  : 'Review your incorrect or skipped answers alongside the verified answer key.'}
              </p>
            </div>
            {activeTopicKey && (
              <button
                type="button"
                onClick={() => setActiveTopicKey(null)}
                className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap"
              >
                Show all topics
              </button>
            )}
          </div>

          <div className="divide-y divide-slate-200">
            {filteredMissed.map((entry) => {
              const q = entry.item;
              const yourAnswer =
                q.question_type === 'short_answer'
                  ? q.chosen_text.trim() || '(Unanswered)'
                  : q.chosen_option !== null && q.options[q.chosen_option] !== undefined
                    ? q.options[q.chosen_option]
                    : '(Unanswered)';
              const expectedAnswer =
                q.question_type === 'short_answer'
                  ? q.accepted_answers.length > 0
                    ? q.accepted_answers.join(', ')
                    : 'Instructor-graded prompt'
                  : q.options[q.correct_option] ?? '—';

              return (
                <div
                  key={`${entry.attemptId}-${q.question_id}`}
                  className="px-5 py-4 space-y-2"
                >
                  <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {entry.examTitle} · {entry.topicLabel} ·{' '}
                    {formatDifficultyLabel(entry.difficulty)} ·{' '}
                    {formatQuestionType(q.question_type)} · {q.awarded_marks}/{q.marks} marks
                  </p>
                  <AppLink
                    to={`/student/attempts/${entry.attemptId}`}
                    className="inline-block py-0.5 text-sm font-medium text-slate-900 underline decoration-slate-300 underline-offset-4 hover:text-blue-700 hover:decoration-blue-700 transition-colors rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                  >
                    {q.text}
                  </AppLink>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-1">
                    <div className="rounded-lg border border-red-200 bg-red-50/70 px-3 py-2 text-red-900">
                      <span className="font-semibold">Your response:</span> {yourAnswer}
                    </div>
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-emerald-900">
                      <span className="font-semibold">Correct reference:</span> {expectedAnswer}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
