import {BarChart3} from 'lucide-react';
import {useEffect, useState} from 'react';
import {api} from '../../api/client';
import type {ExamAnalytics} from '../../types/index';
import {formatDifficultyLabel, formatQuestionType} from '../../utils/examLogic';

export function ExamAnalyticsPanel({examId}: {examId: string}) {
  const [data, setData] = useState<ExamAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getExamAnalytics(examId)
      .then((res) => {
        if (active) setData(res);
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
  }, [examId]);

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
        Computing exam difficulty and score analytics...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div role="alert" className="bg-red-50 border border-red-200 rounded-xl p-6 text-sm text-red-800">
        {error || 'Unable to load analytics.'}
      </div>
    );
  }

  const {summary, score_buckets, questions, exam} = data;
  const maxBucket = Math.max(1, ...score_buckets.map((b) => b.count));

  return (
    <div className="space-y-6">
      <section
        aria-label="Exam performance summary"
        className="border border-slate-200 rounded-xl grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px bg-slate-200 overflow-hidden"
      >
        <div className="bg-white px-4 sm:px-5 py-4">
          <p className="text-xs text-slate-500">Completed</p>
          <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
            {summary.completed_attempts}
          </p>
        </div>
        <div className="bg-white px-4 sm:px-5 py-4">
          <p className="text-xs text-slate-500">Average Score</p>
          <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
            {summary.average_pct}%
          </p>
        </div>
        <div className="bg-white px-4 sm:px-5 py-4">
          <p className="text-xs text-slate-500">Pass Rate (&ge;{exam.passing_percentage}%)</p>
          <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
            {summary.pass_rate_pct}%
          </p>
        </div>
        <div className="bg-white px-4 sm:px-5 py-4">
          <p className="text-xs text-slate-500">High / Low</p>
          <p className="font-mono text-lg font-semibold text-slate-900 tabular-nums mt-1">
            {summary.highest_pct}% / {summary.lowest_pct}%
          </p>
        </div>
        <div className="bg-white px-4 sm:px-5 py-4">
          <p className="text-xs text-slate-500">Avg Duration</p>
          <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
            {summary.avg_duration_minutes}m
          </p>
        </div>
        <div className="bg-white px-4 sm:px-5 py-4">
          <p className="text-xs text-slate-500">Flagged</p>
          <p className="font-mono text-xl font-bold text-red-700 tabular-nums mt-0.5">
            {summary.flagged_count}
          </p>
        </div>
      </section>

      {summary.completed_attempts === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
          <BarChart3 className="h-7 w-7 text-slate-300 mx-auto" aria-hidden="true" />
          <h2 className="font-display text-base font-semibold text-slate-900">
            No completed submissions yet
          </h2>
          <p className="text-sm text-slate-500">
            Score distribution and item-difficulty statistics appear once students submit this exam.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Score Distribution
            </h2>
            <div className="space-y-3">
              {score_buckets.map((bucket) => {
                const widthPct = Math.round((bucket.count / maxBucket) * 100);
                return (
                  <div key={bucket.label} className="space-y-1">
                    <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                      <span className="text-slate-700">{bucket.label}</span>
                      <span className="font-semibold text-slate-900">
                        {bucket.count} {bucket.count === 1 ? 'student' : 'students'}
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded bg-slate-100 overflow-hidden">
                      <div
                        className="h-full bg-blue-700 rounded"
                        style={{width: `${bucket.count === 0 ? 0 : Math.max(6, widthPct)}%`}}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-x-auto">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Question Difficulty Analysis
                </h2>
                <p className="text-xs text-slate-500">
                  Sorted hardest-first by student accuracy across completed attempts.
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {questions.length} items
              </span>
            </div>
            <table className="w-full min-w-[540px] text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                  <th className="py-3 px-4">Question</th>
                  <th className="py-3 px-4">Type</th>
                  <th className="py-3 px-4 text-right">Correct</th>
                  <th className="py-3 px-4 text-right">Accuracy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {questions.map((q) => (
                  <tr key={q.question_id} className="hover:bg-slate-50">
                    <td className="py-3 px-4">
                      <p className="font-medium text-slate-900 line-clamp-2">{q.text}</p>
                      <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                        {q.subject || 'General'} · {q.marks} {q.marks === 1 ? 'mark' : 'marks'} ·{' '}
                        {formatDifficultyLabel(q.difficulty)}
                        {q.topic ? ` · ${q.topic}` : ''}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                      {formatQuestionType(q.question_type)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                      {q.correct_count}/{summary.completed_attempts}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <span
                        className={`font-mono text-xs font-semibold tabular-nums ${
                          q.accuracy_pct < 50
                            ? 'text-red-700'
                            : q.accuracy_pct < 75
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {q.accuracy_pct}%
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}
    </div>
  );
}
