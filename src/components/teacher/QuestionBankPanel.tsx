import {BookMarked, FolderOpen, Plus, Search, Trash2} from 'lucide-react';
import {useCallback, useEffect, useMemo, useState, type FormEvent} from 'react';
import {api} from '../../api/client';
import type {
  DifficultyLevel,
  Exam,
  QuestionBankItem,
  QuestionType,
  SubjectSummary,
} from '../../types/index';
import {
  formatDifficultyLabel,
  formatQuestionType,
  parseAcceptedAnswersInput,
  parseFiniteIntInRange,
} from '../../utils/examLogic';
import {ConfirmActionDialog} from '../common/ConfirmActionDialog';

const SUGGESTED_SUBJECTS = [
  'Operating Systems',
  'Database Systems',
  'Web Security',
  'Data Structures & Algorithms',
  'AI & Ethics',
  'Computer Networks',
  'Software Engineering',
  'General',
];

export function QuestionBankPanel({
  exams,
  isAdmin = false,
  currentUserId,
  onSeedDemoData,
}: {
  exams: Exam[];
  isAdmin?: boolean;
  currentUserId?: string;
  onSeedDemoData?: () => Promise<void>;
}) {
  const [seedingDemo, setSeedingDemo] = useState(false);
  const [items, setItems] = useState<QuestionBankItem[]>([]);
  const [subjects, setSubjects] = useState<SubjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [activeSubject, setActiveSubject] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | QuestionType>('all');
  const [diffFilter, setDiffFilter] = useState<'all' | DifficultyLevel>('all');

  // Create / Edit form
  const [showForm, setShowForm] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [qType, setQType] = useState<QuestionType>('mcq');
  const [qText, setQText] = useState('');
  const [qOptions, setQOptions] = useState(['', '', '', '']);
  const [qCorrect, setQCorrect] = useState(0);
  const [qAcceptedRaw, setQAcceptedRaw] = useState('');
  const [qMarks, setQMarks] = useState(1);
  const [qSubject, setQSubject] = useState('General');
  const [qTopic, setQTopic] = useState('');
  const [qDifficulty, setQDifficulty] = useState<DifficultyLevel>('medium');
  const [saving, setSaving] = useState(false);

  // Import selection
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [targetExamId, setTargetExamId] = useState<string>(exams[0]?.id ?? '');
  const [importing, setImporting] = useState(false);

  // Delete confirmation
  const [pendingDeleteItem, setPendingDeleteItem] = useState<QuestionBankItem | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);
  const [deleteDialogError, setDeleteDialogError] = useState<string | null>(null);

  const loadBank = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listQuestionBank();
      setItems(res.items);
      setSubjects(res.subjects ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load question bank');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBank();
  }, [loadBank]);

  useEffect(() => {
    if (targetExamId === '' && exams.length > 0) {
      setTargetExamId(exams[0].id);
    }
  }, [exams, targetExamId]);

  useEffect(() => {
    if (
      activeSubject !== 'all' &&
      subjects.length > 0 &&
      !subjects.some((s) => s.subject.toLowerCase() === activeSubject.toLowerCase())
    ) {
      setActiveSubject('all');
    }
  }, [activeSubject, subjects]);

  const subjectSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const combined: string[] = [];
    for (const s of [...subjects.map((x) => x.subject), ...SUGGESTED_SUBJECTS]) {
      const trimmed = s.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(trimmed);
      }
    }
    return combined;
  }, [subjects]);

  function openNewForm(defaultSubject?: string) {
    setEditingItemId(null);
    setQType('mcq');
    setQText('');
    setQOptions(['', '', '', '']);
    setQCorrect(0);
    setQAcceptedRaw('');
    setQMarks(1);
    setQSubject(
      defaultSubject && defaultSubject !== 'all'
        ? defaultSubject
        : activeSubject !== 'all'
          ? activeSubject
          : subjects[0]?.subject || 'General',
    );
    setQTopic('');
    setQDifficulty('medium');
    setShowForm(true);
    setNotice(null);
  }

  function openEditForm(item: QuestionBankItem) {
    setEditingItemId(item.id);
    setQType(item.question_type);
    setQText(item.text);
    setQOptions(
      item.question_type === 'mcq' && item.options.length === 4
        ? [...item.options]
        : ['', '', '', ''],
    );
    setQCorrect(item.correct_option);
    setQAcceptedRaw((item.accepted_answers || []).join(', '));
    setQMarks(item.marks);
    setQSubject(item.subject || 'General');
    setQTopic(item.topic || '');
    setQDifficulty(item.difficulty || 'medium');
    setShowForm(true);
    setNotice(null);
  }

  async function handleSaveItem(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    const normalizedSubject = qSubject.trim() || 'General';
    try {
      const payload = {
        question_type: qType,
        text: qText,
        options: qType === 'mcq' ? qOptions : qType === 'true_false' ? ['True', 'False'] : [],
        correct_option: qType === 'short_answer' ? 0 : qCorrect,
        accepted_answers: qType === 'short_answer' ? parseAcceptedAnswersInput(qAcceptedRaw) : [],
        marks: parseFiniteIntInRange(qMarks, 1, 1, 20),
        subject: normalizedSubject,
        topic: qTopic,
        difficulty: qDifficulty,
      };
      if (editingItemId !== null) {
        await api.updateQuestionBankItem(editingItemId, payload);
        setNotice(`Updated question under "${normalizedSubject}".`);
      } else {
        await api.createQuestionBankItem(payload);
        setNotice(`Question saved under subject "${normalizedSubject}".`);
      }
      setEditingItemId(null);
      setQText('');
      setQOptions(['', '', '', '']);
      setQCorrect(0);
      setQAcceptedRaw('');
      setQMarks(1);
      setQTopic('');
      setShowForm(false);
      await loadBank();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save question');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(itemId: string) {
    setDeletingItem(true);
    setDeleteDialogError(null);
    setError(null);
    try {
      await api.deleteQuestionBankItem(itemId);
      setSelectedIds((prev) => prev.filter((id) => id !== itemId));
      setPendingDeleteItem(null);
      await loadBank();
    } catch (err) {
      setDeleteDialogError(err instanceof Error ? err.message : 'Failed to delete bank item');
    } finally {
      setDeletingItem(false);
    }
  }

  async function handleImportSelected() {
    if (targetExamId === '' || selectedIds.length === 0) return;
    setImporting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.importBankQuestions(targetExamId, selectedIds);
      const examTitle = exams.find((ex) => ex.id === targetExamId)?.title ?? 'selected exam';
      setNotice(`Imported ${res.imported.length} question(s) into "${examTitle}".`);
      setSelectedIds([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import questions');
    } finally {
      setImporting(false);
    }
  }

  const normSearch = search.trim().toLowerCase();
  const filtered = items.filter((item) => {
    const itemSubject = item.subject || 'General';
    const matchesSubject =
      activeSubject === 'all' || itemSubject.toLowerCase() === activeSubject.toLowerCase();
    const matchesText =
      !normSearch ||
      item.text.toLowerCase().includes(normSearch) ||
      itemSubject.toLowerCase().includes(normSearch) ||
      item.topic.toLowerCase().includes(normSearch);
    const matchesType = typeFilter === 'all' || item.question_type === typeFilter;
    const matchesDiff = diffFilter === 'all' || item.difficulty === diffFilter;
    return matchesSubject && matchesText && matchesType && matchesDiff;
  });

  const groupedBySubject = useMemo(() => {
    const groups = new Map<string, QuestionBankItem[]>();
    for (const item of filtered) {
      const key = (item.subject || 'General').trim() || 'General';
      const bucket = groups.get(key);
      if (bucket) {
        bucket.push(item);
      } else {
        groups.set(key, [item]);
      }
    }
    return Array.from(groups.entries()).sort(([a], [b]) =>
      a.localeCompare(b, undefined, {sensitivity: 'base'}),
    );
  }, [filtered]);

  function toggleSelect(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function toggleSelectGroup(groupItems: QuestionBankItem[]) {
    const groupIds = groupItems.map((i) => i.id);
    const allSelected = groupIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !groupIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...groupIds])));
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Subject-Wise Question Bank
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Organize reusable MCQ, True/False, and Short-Answer questions by subject for fast
            exam assembly.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {onSeedDemoData && (
            <button
              type="button"
              disabled={seedingDemo}
              onClick={async () => {
                setSeedingDemo(true);
                setError(null);
                setNotice(null);
                try {
                  await onSeedDemoData();
                  await loadBank();
                  setNotice('Loaded demo question bank items across subjects.');
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Failed to load demo data');
                } finally {
                  setSeedingDemo(false);
                }
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              <span>{seedingDemo ? 'Loading Demo...' : 'Load Demo Data'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (showForm && editingItemId === null) {
                setShowForm(false);
              } else {
                openNewForm();
              }
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>
              {activeSubject !== 'all' ? `Add to ${activeSubject}` : 'Add Bank Question'}
            </span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
          {error}
        </div>
      )}

      {notice && (
        <div role="status" className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      {showForm && (
        <form
          onSubmit={handleSaveItem}
          className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {editingItemId !== null ? 'Edit Question Bank Item' : 'New Question Bank Item'}
            </h2>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingItemId(null);
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              Cancel
            </button>
          </div>

          <datalist id="qb-subject-list">
            {subjectSuggestions.map((subj) => (
              <option key={subj} value={subj} />
            ))}
          </datalist>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label htmlFor="qb-subject" className="block text-xs font-medium text-slate-700 mb-1">
                Subject
              </label>
              <input
                id="qb-subject"
                type="text"
                required
                list="qb-subject-list"
                maxLength={80}
                value={qSubject}
                onChange={(e) => setQSubject(e.target.value)}
                placeholder="Operating Systems"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="qb-topic" className="block text-xs font-medium text-slate-700 mb-1">
                Topic / Module (optional)
              </label>
              <input
                id="qb-topic"
                type="text"
                maxLength={80}
                value={qTopic}
                onChange={(e) => setQTopic(e.target.value)}
                placeholder="Virtual Memory"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="qb-type" className="block text-xs font-medium text-slate-700 mb-1">
                Question Type
              </label>
              <select
                id="qb-type"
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
              <label htmlFor="qb-diff" className="block text-xs font-medium text-slate-700 mb-1">
                Difficulty
              </label>
              <select
                id="qb-diff"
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
              <label htmlFor="qb-marks" className="block text-xs font-medium text-slate-700 mb-1">
                Marks
              </label>
              <input
                id="qb-marks"
                type="number"
                min={1}
                max={20}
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
            <label htmlFor="qb-text" className="block text-xs font-medium text-slate-700 mb-1">
              Question Prompt
            </label>
            <textarea
              id="qb-text"
              required
              minLength={3}
              rows={2}
              value={qText}
              onChange={(e) => setQText(e.target.value)}
              placeholder="Enter question text..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
            />
          </div>

          {qType === 'mcq' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {qOptions.map((opt, idx) => (
                  <div key={idx}>
                    <label htmlFor={`qb-opt-${idx}`} className="block text-xs font-medium text-slate-700 mb-1">
                      Option {String.fromCharCode(65 + idx)}
                    </label>
                    <input
                      id={`qb-opt-${idx}`}
                      type="text"
                      required
                      value={opt}
                      onChange={(e) => {
                        const next = [...qOptions];
                        next[idx] = e.target.value;
                        setQOptions(next);
                      }}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-3">
                <label htmlFor="qb-correct-mcq" className="text-xs font-medium text-slate-700">
                  Correct Option:
                </label>
                <select
                  id="qb-correct-mcq"
                  value={qCorrect}
                  onChange={(e) => setQCorrect(Number(e.target.value))}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                >
                  <option value={0}>Option A</option>
                  <option value={1}>Option B</option>
                  <option value={2}>Option C</option>
                  <option value={3}>Option D</option>
                </select>
              </div>
            </>
          )}

          {qType === 'true_false' && (
            <div className="flex items-center gap-3">
              <label htmlFor="qb-correct-tf" className="text-xs font-medium text-slate-700">
                Correct Statement:
              </label>
              <select
                id="qb-correct-tf"
                value={qCorrect}
                onChange={(e) => setQCorrect(Number(e.target.value))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
              >
                <option value={0}>True</option>
                <option value={1}>False</option>
              </select>
            </div>
          )}

          {qType === 'short_answer' && (
            <div>
              <label htmlFor="qb-accepted" className="block text-xs font-medium text-slate-700 mb-1">
                Accepted Answers for Auto-Grading (comma or newline separated; optional for manual grading)
              </label>
              <input
                id="qb-accepted"
                type="text"
                value={qAcceptedRaw}
                onChange={(e) => setQAcceptedRaw(e.target.value)}
                placeholder="TLB, Translation Lookaside Buffer"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingItemId(null);
              }}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60"
            >
              {saving
                ? 'Saving...'
                : editingItemId !== null
                  ? 'Save Changes'
                  : 'Save to Question Bank'}
            </button>
          </div>
        </form>
      )}

      {!loading && items.length > 0 && (
        <section aria-label="Subject directory" className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-slate-500 flex items-center gap-1.5 mr-1">
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Subject</span>
          </span>
          <button
            type="button"
            onClick={() => setActiveSubject('all')}
            className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
              activeSubject === 'all'
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <span>All</span>
            <span
              className={`font-mono tabular-nums ${
                activeSubject === 'all' ? 'text-slate-300' : 'text-slate-400'
              }`}
            >
              {items.length}
            </span>
          </button>
          {subjects.map((entry) => {
            const isActive = activeSubject.toLowerCase() === entry.subject.toLowerCase();
            return (
              <button
                key={entry.subject}
                type="button"
                onClick={() => setActiveSubject(entry.subject)}
                className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  isActive
                    ? 'bg-blue-700 text-white border-blue-700'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <span>{entry.subject}</span>
                <span
                  className={`font-mono tabular-nums ${
                    isActive ? 'text-blue-100' : 'text-slate-400'
                  }`}
                >
                  {entry.count}
                </span>
              </button>
            );
          })}
        </section>
      )}

      {exams.length > 0 && selectedIds.length > 0 && (
        <div className="bg-blue-50/60 border border-blue-200 rounded-xl px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <p className="text-xs font-medium text-blue-950 tabular-nums">
            {selectedIds.length} question{selectedIds.length === 1 ? '' : 's'} selected to import
          </p>
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            <select
              aria-label="Target exam for import"
              value={targetExamId}
              onChange={(e) => setTargetExamId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 w-full sm:max-w-xs"
            >
              {exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.title} ({ex.subject || 'General'})
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={importing || targetExamId === ''}
              onClick={handleImportSelected}
              className="px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              {importing ? 'Importing...' : `Import (${selectedIds.length})`}
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
          Loading question bank...
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
          <BookMarked className="h-7 w-7 text-slate-300 mx-auto" aria-hidden="true" />
          <h2 className="font-display text-base font-semibold text-slate-900">
            Question bank is empty
          </h2>
          <p className="text-sm text-slate-500">
            Add reusable questions organized by subject to import them into multiple exams.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative w-full sm:w-64">
                <Search
                  className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  aria-label="Search question bank"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search prompt, subject, or topic..."
                  className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900"
                />
              </div>
              <select
                aria-label="Filter bank by type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as 'all' | QuestionType)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800"
              >
                <option value="all">All Types</option>
                <option value="mcq">Multiple Choice</option>
                <option value="true_false">True / False</option>
                <option value="short_answer">Short Answer</option>
              </select>
              <select
                aria-label="Filter bank by difficulty"
                value={diffFilter}
                onChange={(e) => setDiffFilter(e.target.value as 'all' | DifficultyLevel)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800"
              >
                <option value="all">All Difficulties</option>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {filtered.length} of {items.length} questions
            </span>
          </div>

          {groupedBySubject.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
              No questions match the current subject and filter selection.
            </div>
          ) : (
            <div className="space-y-4">
              {groupedBySubject.map(([subjectName, groupItems]) => {
                const allGroupSelected = groupItems.every((i) => selectedIds.includes(i.id));
                return (
                  <section
                    key={subjectName}
                    aria-label={`${subjectName} questions`}
                    className="bg-white border border-slate-200 rounded-xl overflow-hidden"
                  >
                    <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <h2 className="font-display text-sm font-semibold text-slate-900 truncate">
                          {subjectName}
                        </h2>
                        <span className="text-xs font-mono text-slate-500 tabular-nums shrink-0">
                          {groupItems.length} {groupItems.length === 1 ? 'question' : 'questions'}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        {exams.length > 0 && (
                          <button
                            type="button"
                            onClick={() => toggleSelectGroup(groupItems)}
                            className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
                          >
                            {allGroupSelected ? 'Clear selection' : 'Select all'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openNewForm(subjectName)}
                          className="text-xs font-medium text-slate-700 hover:text-slate-900 whitespace-nowrap"
                        >
                          + Add
                        </button>
                      </div>
                    </div>

                    <div className="divide-y divide-slate-200">
                      {groupItems.map((item) => {
                        const checked = selectedIds.includes(item.id);
                        const canModify =
                          isAdmin || !item.created_by || item.created_by === currentUserId;
                        return (
                          <div
                            key={item.id}
                            className="p-4 flex items-start justify-between gap-4 hover:bg-slate-50"
                          >
                            <div className="flex items-start gap-3">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleSelect(item.id)}
                                aria-label={`Select bank question ${item.id}`}
                                className="mt-1 rounded border-slate-300 text-blue-700"
                              />
                              <div className="space-y-1">
                                <p className="text-xs text-slate-500 font-mono tabular-nums">
                                  {formatQuestionType(item.question_type)} · {item.marks}{' '}
                                  {item.marks === 1 ? 'mark' : 'marks'} ·{' '}
                                  {formatDifficultyLabel(item.difficulty)}
                                  {item.topic ? ` · ${item.topic}` : ''}
                                  {isAdmin && item.creator_name ? ` · by ${item.creator_name}` : ''}
                                </p>
                                {canModify ? (
                                  <button
                                    type="button"
                                    onClick={() => openEditForm(item)}
                                    aria-label={`Edit bank question ${item.id}: ${item.text}`}
                                    className="text-left text-sm font-medium text-slate-900 underline decoration-slate-300 underline-offset-4 hover:text-blue-700 hover:decoration-blue-700 transition-colors py-0.5 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                                  >
                                    {item.text}
                                  </button>
                                ) : (
                                  <p className="text-sm font-medium text-slate-900">{item.text}</p>
                                )}
                                {item.question_type === 'short_answer' ? (
                                  <p className="text-xs text-slate-500">
                                    Accepted answers:{' '}
                                    {item.accepted_answers.length > 0
                                      ? item.accepted_answers.join(', ')
                                      : 'Manual teacher grading'}
                                  </p>
                                ) : (
                                  <p className="text-xs text-slate-500">
                                    {item.options.map((o, i) => (
                                      <span
                                        key={i}
                                        className={
                                          i === item.correct_option
                                            ? 'text-emerald-700 font-semibold mr-3'
                                            : 'mr-3'
                                        }
                                      >
                                        {item.question_type === 'mcq'
                                          ? `${String.fromCharCode(65 + i)}) `
                                          : ''}
                                        {o}
                                      </span>
                                    ))}
                                  </p>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {canModify ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDeleteDialogError(null);
                                    setPendingDeleteItem(item);
                                  }}
                                  aria-label={`Delete bank question ${item.id}`}
                                  className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center p-1.5 text-slate-400 hover:text-red-700 rounded hover:bg-red-50"
                                >
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                </button>
                              ) : (
                                <span className="text-[11px] font-medium text-slate-400 px-2">
                                  Shared
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}

      <ConfirmActionDialog
        open={Boolean(pendingDeleteItem)}
        title="Delete Bank Question"
        itemLabel={
          pendingDeleteItem
            ? pendingDeleteItem.text.length > 140
              ? `${pendingDeleteItem.text.slice(0, 140)}…`
              : pendingDeleteItem.text
            : ''
        }
        itemMeta={
          pendingDeleteItem
            ? `${pendingDeleteItem.subject} · ${formatQuestionType(pendingDeleteItem.question_type)} · ${pendingDeleteItem.marks} mark(s)`
            : undefined
        }
        description="Permanently deletes this reusable question from the Question Bank. Exams that already imported it keep their own copies."
        ackLabel="I confirm deleting this question from the Question Bank"
        confirmLabel="Delete Question"
        busy={deletingItem}
        error={deleteDialogError}
        onCancel={() => {
          setPendingDeleteItem(null);
          setDeleteDialogError(null);
        }}
        onConfirm={async () => {
          if (pendingDeleteItem) {
            await handleDelete(pendingDeleteItem.id);
          }
        }}
      />
    </div>
  );
}
