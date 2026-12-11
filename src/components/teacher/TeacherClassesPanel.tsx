import {
  Check,
  Copy,
  Edit3,
  GraduationCap,
  Plus,
  Search,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {api} from '../../api/client';
import type {ClassStudentMember, ClassSummary} from '../../types/index';
import {formatDateTime, normalizeClassId, normalizeJoinCode} from '../../utils/examLogic';
import {ConfirmActionDialog} from '../common/ConfirmActionDialog';

export function TeacherClassesPanel({
  isAdmin = false,
  onCreateExamForClass,
  onSeedDemoData,
}: {
  isAdmin?: boolean;
  onCreateExamForClass: (classId: string) => void;
  onSeedDemoData?: () => Promise<void>;
}) {
  const [classes, setClasses] = useState<ClassSummary[]>([]);
  const [studentDirectory, setStudentDirectory] = useState<ClassStudentMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [classSearch, setClassSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingClassId, setEditingClassId] = useState<string | null>(null);
  const [customClassId, setCustomClassId] = useState('');
  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [section, setSection] = useState('');
  const [description, setDescription] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [savingClass, setSavingClass] = useState(false);
  const [seedingDemo, setSeedingDemo] = useState(false);

  const [expandedRosterId, setExpandedRosterId] = useState<string | null>(null);
  const [rosterSearch, setRosterSearch] = useState('');
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [emailInput, setEmailInput] = useState('');
  const [enrolling, setEnrolling] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [confirmAction, setConfirmAction] = useState<
    | {kind: 'delete_class'; cls: ClassSummary}
    | {kind: 'remove_student'; classId: string; className: string; student: ClassStudentMember}
    | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [clsRes, stuRes] = await Promise.all([api.listClasses(), api.listClassStudents()]);
      setClasses(clsRes.classes);
      setStudentDirectory(stuRes.students);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load classes');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function openNewClassForm() {
    setEditingClassId(null);
    setCustomClassId('');
    setName('');
    setSubject('');
    setSection('');
    setDescription('');
    setJoinCode('');
    setShowForm(true);
    setError(null);
    setNotice(null);
  }

  function openEditClassForm(cls: ClassSummary) {
    setEditingClassId(cls.id);
    setCustomClassId(cls.id);
    setName(cls.name);
    setSubject(cls.subject);
    setSection(cls.section || '');
    setDescription(cls.description || '');
    setJoinCode(cls.join_code);
    setShowForm(true);
    setError(null);
    setNotice(null);
  }

  async function handleSaveClass(e: FormEvent) {
    e.preventDefault();
    setSavingClass(true);
    setError(null);
    setNotice(null);
    try {
      if (editingClassId !== null) {
        const res = await api.updateClass(editingClassId, {
          name: name.trim(),
          subject: subject.trim() || 'General',
          section: section.trim(),
          description: description.trim(),
          join_code: joinCode.trim() ? normalizeJoinCode(joinCode) : '',
        });
        setClasses((prev) => prev.map((c) => (c.id === editingClassId ? res.class : c)));
        setNotice(`Updated class "${res.class.name}" (Join Code: ${res.class.join_code}).`);
      } else {
        const res = await api.createClass({
          id: customClassId.trim() ? normalizeClassId(customClassId) : undefined,
          name: name.trim(),
          subject: subject.trim() || 'General',
          section: section.trim(),
          description: description.trim(),
          join_code: joinCode.trim() ? normalizeJoinCode(joinCode) : undefined,
        });
        setClasses((prev) => [res.class, ...prev]);
        setExpandedRosterId(res.class.id);
        setNotice(
          `Created class "${res.class.name}" (Class ID: ${res.class.id} · Join Code: ${res.class.join_code}).`,
        );
      }
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save class');
    } finally {
      setSavingClass(false);
    }
  }

  async function handleDeleteClass(cls: ClassSummary) {
    setConfirmBusy(true);
    setConfirmError(null);
    setError(null);
    setNotice(null);
    try {
      await api.deleteClass(cls.id);
      setClasses((prev) => prev.filter((c) => c.id !== cls.id));
      if (expandedRosterId === cls.id) setExpandedRosterId(null);
      setConfirmAction(null);
      setNotice(`Deleted class "${cls.name}".`);
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : 'Failed to delete class');
    } finally {
      setConfirmBusy(false);
    }
  }

  async function handleEnrollStudents(classId: string) {
    const parsedEmails = emailInput
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (selectedStudentIds.length === 0 && parsedEmails.length === 0) return;

    setEnrolling(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.enrollClassStudents(classId, {
        student_ids: selectedStudentIds,
        emails: parsedEmails,
      });
      setClasses((prev) => prev.map((c) => (c.id === classId ? res.class : c)));
      setSelectedStudentIds([]);
      setEmailInput('');
      setNotice(
        res.added_count > 0
          ? `Enrolled ${res.added_count} student${res.added_count === 1 ? '' : 's'} into "${res.class.name}".`
          : `Selected students are already enrolled in "${res.class.name}".`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to enroll students');
    } finally {
      setEnrolling(false);
    }
  }

  async function handleRemoveStudent(classId: string, student: ClassStudentMember) {
    setConfirmBusy(true);
    setConfirmError(null);
    setError(null);
    setNotice(null);
    try {
      await api.removeClassStudent(classId, student.id);
      setClasses((prev) =>
        prev.map((c) => {
          if (c.id !== classId) return c;
          const nextStudents = (c.students ?? []).filter((s) => s.id !== student.id);
          return {
            ...c,
            students: nextStudents,
            student_count: nextStudents.length,
          };
        }),
      );
      setConfirmAction(null);
      setNotice(`Removed ${student.name} from class roster.`);
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : 'Failed to remove student');
    } finally {
      setConfirmBusy(false);
    }
  }

  async function copyToken(key: string, value: string) {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      setError('Clipboard copy was blocked by the browser.');
    }
  }

  async function handleSeedDemoFromClasses() {
    if (!onSeedDemoData) return;
    setSeedingDemo(true);
    setError(null);
    setNotice(null);
    try {
      await onSeedDemoData();
      await loadData();
      setNotice('Loaded demo classes, question bank, and all exam modes.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load demo data');
    } finally {
      setSeedingDemo(false);
    }
  }

  const normalizedSearch = classSearch.trim().toLowerCase();
  const filteredClasses = normalizedSearch
    ? classes.filter(
        (c) =>
          c.id.toLowerCase().includes(normalizedSearch) ||
          c.name.toLowerCase().includes(normalizedSearch) ||
          c.subject.toLowerCase().includes(normalizedSearch) ||
          c.section.toLowerCase().includes(normalizedSearch) ||
          c.join_code.toLowerCase().includes(normalizedSearch) ||
          c.teacher_name.toLowerCase().includes(normalizedSearch),
      )
    : classes;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            {isAdmin ? 'All Classes & Cohorts' : 'Classes & Student Cohorts'}
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Create classes, manage student rosters or share join codes, and restrict exams to
            specific classes so students only see exams meant for their group.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {onSeedDemoData && (
            <button
              type="button"
              disabled={seedingDemo}
              onClick={() => void handleSeedDemoFromClasses()}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              <span>{seedingDemo ? 'Loading Demo...' : 'Load Demo Data'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={openNewClassForm}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Create Class</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900"
        >
          {notice}
        </div>
      )}

      {showForm && (
        <form
          onSubmit={handleSaveClass}
          className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {editingClassId !== null ? 'Edit Class Details' : 'Create New Class'}
            </h2>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="cls-name" className="block text-xs font-medium text-slate-700 mb-1">
                Class Name
              </label>
              <input
                id="cls-name"
                type="text"
                required
                minLength={2}
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="CS-301 · Operating Systems"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="cls-subject" className="block text-xs font-medium text-slate-700 mb-1">
                Subject
              </label>
              <input
                id="cls-subject"
                type="text"
                required
                maxLength={80}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Operating Systems"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="cls-section" className="block text-xs font-medium text-slate-700 mb-1">
                Section / Batch (optional)
              </label>
              <input
                id="cls-section"
                type="text"
                maxLength={60}
                value={section}
                onChange={(e) => setSection(e.target.value)}
                placeholder="Fall 2026 — Section A"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="cls-desc" className="block text-xs font-medium text-slate-700 mb-1">
                Description (optional)
              </label>
              <input
                id="cls-desc"
                type="text"
                maxLength={300}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Students enrolled in morning lab cohort."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>

            {editingClassId === null && (
              <div>
                <label htmlFor="cls-id" className="block text-xs font-medium text-slate-700 mb-1">
                  Class ID (optional)
                </label>
                <input
                  id="cls-id"
                  type="text"
                  maxLength={48}
                  value={customClassId}
                  onChange={(e) => setCustomClassId(normalizeClassId(e.target.value))}
                  placeholder="Auto (e.g. CLS-OS301)"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase focus:border-blue-700 focus:outline-none"
                />
              </div>
            )}

            <div className={editingClassId !== null ? 'sm:col-span-2' : undefined}>
              <label htmlFor="cls-code" className="block text-xs font-medium text-slate-700 mb-1">
                Join Code (optional)
              </label>
              <input
                id="cls-code"
                type="text"
                maxLength={12}
                value={joinCode}
                onChange={(e) => setJoinCode(normalizeJoinCode(e.target.value))}
                placeholder={
                  editingClassId !== null ? 'Leave blank to auto-generate' : 'Auto-generated'
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase focus:border-blue-700 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingClass}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60"
            >
              {savingClass
                ? 'Saving...'
                : editingClassId !== null
                  ? 'Save Class'
                  : 'Create Class'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
          Loading classes...
        </div>
      ) : classes.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
          <GraduationCap className="h-7 w-7 text-slate-300 mx-auto" aria-hidden="true" />
          <h2 className="font-display text-base font-semibold text-slate-900">
            No classes created yet
          </h2>
          <p className="text-sm text-slate-500 max-w-md mx-auto">
            Create your first class to group students and assign exams exclusively to that class.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative max-w-xs w-full">
              <Search
                className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Filter classes"
                value={classSearch}
                onChange={(e) => setClassSearch(e.target.value)}
                placeholder="Filter by class, subject, or join code..."
                className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
              />
            </div>
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {filteredClasses.length} of {classes.length} classes
            </span>
          </div>

          <div className="space-y-4">
            {filteredClasses.map((cls) => {
              const rosterOpen = expandedRosterId === cls.id;
              const roster = cls.students ?? [];
              const enrolledIds = new Set(roster.map((s) => s.id));
              const normalizedRosterSearch = rosterSearch.trim().toLowerCase();
              const availableStudents = studentDirectory.filter((stu) => {
                if (enrolledIds.has(stu.id)) return false;
                if (!normalizedRosterSearch) return true;
                return (
                  stu.name.toLowerCase().includes(normalizedRosterSearch) ||
                  stu.email.toLowerCase().includes(normalizedRosterSearch) ||
                  stu.student_id.toLowerCase().includes(normalizedRosterSearch) ||
                  (stu.department || '').toLowerCase().includes(normalizedRosterSearch) ||
                  stu.id.toLowerCase().includes(normalizedRosterSearch)
                );
              });

              return (
                <article
                  key={cls.id}
                  data-testid={`class-card-${cls.id}`}
                  className="bg-white border border-slate-200 rounded-xl overflow-hidden"
                >
                  <div className="p-4 sm:p-5 space-y-4">
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className="font-medium text-slate-700">{cls.subject}</span>
                          {cls.section && <span>· {cls.section}</span>}
                          {isAdmin && <span>· {cls.teacher_name}</span>}
                          <span className="font-mono tabular-nums">
                            · {cls.student_count} {cls.student_count === 1 ? 'student' : 'students'}
                          </span>
                          <span className="font-mono tabular-nums">
                            · {cls.exam_count} {cls.exam_count === 1 ? 'exam' : 'exams'}
                          </span>
                        </div>
                        <h2 className="font-display text-lg font-semibold text-slate-900">
                          <button
                            type="button"
                            aria-expanded={rosterOpen}
                            onClick={() => {
                              setSelectedStudentIds([]);
                              setRosterSearch('');
                              setEmailInput('');
                              setExpandedRosterId(rosterOpen ? null : cls.id);
                            }}
                            className={`text-left inline-flex items-center gap-2 py-0.5 underline underline-offset-4 transition-colors rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                              rosterOpen
                                ? 'text-blue-700 decoration-blue-700'
                                : 'text-slate-900 decoration-slate-300 hover:text-blue-700 hover:decoration-blue-700'
                            }`}
                          >
                            <span>{cls.name}</span>
                            <Users
                              className={`h-4 w-4 shrink-0 ${
                                rosterOpen ? 'text-blue-700' : 'text-slate-400'
                              }`}
                              aria-hidden="true"
                            />
                          </button>
                        </h2>
                        {cls.description && (
                          <p className="text-xs text-slate-600">{cls.description}</p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onCreateExamForClass(cls.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 whitespace-nowrap"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>New Exam</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => openEditClassForm(cls)}
                          aria-label={`Edit ${cls.name}`}
                          className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center p-2 text-slate-500 hover:text-slate-900 border border-slate-200 rounded-lg hover:bg-slate-50"
                        >
                          <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setConfirmError(null);
                            setConfirmAction({kind: 'delete_class', cls});
                          }}
                          aria-label={`Delete ${cls.name}`}
                          className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center p-2 text-slate-500 hover:text-red-700 border border-slate-200 rounded-lg hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 pt-3 border-t border-slate-100 text-xs">
                      <button
                        type="button"
                        onClick={() => copyToken(`id:${cls.id}`, cls.id)}
                        aria-label={`Copy class ID ${cls.id}`}
                        className="min-h-[36px] inline-flex items-center gap-1.5 px-1.5 -ml-1.5 rounded hover:bg-slate-100 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                      >
                        <span className="text-slate-400">Class ID</span>
                        <code
                          data-testid={`class-id-${cls.id}`}
                          className="font-mono font-semibold text-slate-900 tracking-wide"
                        >
                          {cls.id}
                        </code>
                        {copiedKey === `id:${cls.id}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => copyToken(`code:${cls.id}`, cls.join_code)}
                        aria-label={`Copy join code ${cls.join_code}`}
                        className="min-h-[36px] inline-flex items-center gap-1.5 px-1.5 rounded hover:bg-slate-100 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                      >
                        <span className="text-slate-400">Join Code</span>
                        <code
                          data-testid={`class-join-code-${cls.id}`}
                          className="font-mono font-semibold text-slate-900 tracking-wide"
                        >
                          {cls.join_code}
                        </code>
                        {copiedKey === `code:${cls.id}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  {rosterOpen && (
                    <div className="border-t border-slate-200 bg-slate-50/60 p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-2 gap-6">
                      <div className="space-y-3">
                        <h3 className="text-xs font-semibold text-slate-900">
                          Enrolled Students ({roster.length})
                        </h3>
                        {roster.length === 0 ? (
                          <div className="bg-white border border-slate-200 rounded-lg p-4 text-xs text-slate-500">
                            No students enrolled yet. Add students on the right or share join code{' '}
                            <code className="font-mono font-semibold text-slate-800">
                              {cls.join_code}
                            </code>
                            .
                          </div>
                        ) : (
                          <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200 max-h-64 overflow-y-auto">
                            {roster.map((stu) => (
                              <div
                                key={stu.id}
                                className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                              >
                                <div className="min-w-0">
                                  <p className="font-medium text-slate-900 truncate">{stu.name}</p>
                                  <p className="text-slate-500 truncate">
                                    {[
                                      stu.email,
                                      stu.student_id,
                                      stu.department,
                                      stu.enrolled_at ? `Joined ${formatDateTime(stu.enrolled_at)}` : '',
                                    ]
                                      .filter(Boolean)
                                      .join(' · ') || 'Registered Student'}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmError(null);
                                    setConfirmAction({
                                      kind: 'remove_student',
                                      classId: cls.id,
                                      className: cls.name,
                                      student: stu,
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 text-red-700 hover:underline font-semibold shrink-0"
                                >
                                  <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Remove</span>
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="space-y-3">
                        <h3 className="text-xs font-semibold text-slate-900">
                          Enroll Students Directly
                        </h3>

                        <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-3">
                          <div>
                            <label
                              htmlFor={`roster-search-${cls.id}`}
                              className="block text-[11px] font-medium text-slate-600 mb-1"
                            >
                              Pick from registered students ({availableStudents.length} available)
                            </label>
                            <input
                              id={`roster-search-${cls.id}`}
                              type="search"
                              value={rosterSearch}
                              onChange={(e) => setRosterSearch(e.target.value)}
                              placeholder={
                                isAdmin
                                  ? 'Search name, email, or student ID...'
                                  : 'Search student name, department, or UID...'
                              }
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-blue-700 focus:outline-none"
                            />
                          </div>

                          {availableStudents.length > 0 ? (
                            <div className="max-h-36 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                              {availableStudents.map((stu) => {
                                const checked = selectedStudentIds.includes(stu.id);
                                const detailLabel = stu.email || stu.department || 'Student Account';
                                return (
                                  <label
                                    key={stu.id}
                                    className="px-3 py-2 flex items-center gap-2.5 text-xs cursor-pointer hover:bg-slate-50"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        setSelectedStudentIds((prev) =>
                                          prev.includes(stu.id)
                                            ? prev.filter((id) => id !== stu.id)
                                            : [...prev, stu.id],
                                        )
                                      }
                                      className="rounded border-slate-300 text-blue-700"
                                    />
                                    <span className="min-w-0 truncate">
                                      <span className="font-medium text-slate-900">{stu.name}</span>{' '}
                                      <span className="text-slate-500">({detailLabel})</span>
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          ) : (
                            <p className="text-xs text-slate-500">
                              {rosterSearch.trim()
                                ? 'No matching un-enrolled students found.'
                                : 'All registered students are already enrolled in this class.'}
                            </p>
                          )}

                          <div>
                            <label
                              htmlFor={`roster-emails-${cls.id}`}
                              className="block text-[11px] font-medium text-slate-600 mb-1"
                            >
                              {isAdmin
                                ? 'Or enter student email(s), ID(s), or UID(s)'
                                : 'Or enter student email(s), student ID(s), or UID(s) (matched privately on server)'}
                            </label>
                            <input
                              id={`roster-emails-${cls.id}`}
                              type="text"
                              value={emailInput}
                              onChange={(e) => setEmailInput(e.target.value)}
                              placeholder="student2@fairtest.edu, STU-102, or UID"
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-blue-700 focus:outline-none"
                            />
                          </div>

                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={
                                enrolling ||
                                (selectedStudentIds.length === 0 && !emailInput.trim())
                              }
                              onClick={() => handleEnrollStudents(cls.id)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-40"
                            >
                              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{enrolling ? 'Enrolling...' : 'Enroll in Class'}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      )}

      <ConfirmActionDialog
        open={Boolean(confirmAction)}
        title={
          confirmAction?.kind === 'delete_class'
            ? 'Delete Class'
            : 'Remove Student from Class'
        }
        itemLabel={
          confirmAction?.kind === 'delete_class'
            ? confirmAction.cls.name
            : confirmAction?.student.name ?? ''
        }
        itemMeta={
          confirmAction?.kind === 'delete_class'
            ? `${confirmAction.cls.id} · ${confirmAction.cls.student_count} enrolled student(s)`
            : confirmAction
              ? [
                  confirmAction.student.email,
                  confirmAction.student.student_id,
                  confirmAction.className,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : undefined
        }
        description={
          confirmAction?.kind === 'delete_class'
            ? 'This permanently deletes the class and removes all student enrollments. Exams assigned only to this class will no longer be accessible through it.'
            : confirmAction
              ? `Removes this student from "${confirmAction.className}". They will no longer see assessments assigned exclusively to this class unless re-enrolled.`
              : ''
        }
        ackLabel={
          confirmAction?.kind === 'delete_class'
            ? 'I understand this class and all student enrollments will be removed'
            : 'I confirm removing this student from the class roster'
        }
        requiredPhrase={confirmAction?.kind === 'delete_class' ? 'DELETE' : undefined}
        confirmLabel={
          confirmAction?.kind === 'delete_class' ? 'Delete Class' : 'Remove Student'
        }
        busy={confirmBusy}
        error={confirmError}
        onCancel={() => {
          setConfirmAction(null);
          setConfirmError(null);
        }}
        onConfirm={async () => {
          if (!confirmAction) return;
          if (confirmAction.kind === 'delete_class') {
            await handleDeleteClass(confirmAction.cls);
          } else {
            await handleRemoveStudent(confirmAction.classId, confirmAction.student);
          }
        }}
      />
    </div>
  );
}
