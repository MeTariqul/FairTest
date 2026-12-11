import {
  AlertCircle,
  CheckCircle2,
  Mail,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Users,
} from 'lucide-react';
import {useCallback, useEffect, useMemo, useState, type FormEvent} from 'react';
import {
  api,
  type MailRecipientCandidate,
  type MailStatusResponse,
} from '../../api/client';
import type {
  ClassSummary,
  EmailDispatchRecord,
  EmailDispatchStatus,
  EmailDispatchSummary,
  Exam,
  User,
  UserRole,
} from '../../types/index';
import {formatDateTime} from '../../utils/examLogic';
import {
  CUSTOM_MAIL_CATEGORIES,
  getMailCategoryLabel,
  parseRecipientEmailList,
  resolveSenderNameForSubject,
  sanitizeSafeHttpUrl,
  type CustomMailCategory,
  type MailDeliveryMode,
  type MailPriority,
} from '../../utils/mailLogic';
import {filterEmailDispatchLogs} from '../../security/mailSecurity';

type AudienceMode = 'directory' | 'class' | 'exam' | 'custom';
type ExamAudienceFilter = 'all' | 'flagged' | 'retake_on';

interface SentMailLogItem {
  id: string;
  sentAt: string;
  category: CustomMailCategory;
  subject: string;
  recipientsCount: number;
  failedCount: number;
}

export function MailCenterPanel({user}: {user: User}) {
  const [mailStatus, setMailStatus] = useState<MailStatusResponse | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [directory, setDirectory] = useState<MailRecipientCandidate[]>([]);
  const [classes, setClasses] = useState<ClassSummary[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [loading, setLoading] = useState(true);

  const [category, setCategory] = useState<CustomMailCategory>('custom');
  const [priority, setPriority] = useState<MailPriority>('normal');
  const [deliveryMode, setDeliveryMode] = useState<MailDeliveryMode>('individual');
  const [audienceMode, setAudienceMode] = useState<AudienceMode>('directory');

  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [selectedDirectoryEmails, setSelectedDirectoryEmails] = useState<string[]>([]);

  const [selectedClassId, setSelectedClassId] = useState('');
  const [selectedExamId, setSelectedExamId] = useState('');
  const [examFilter, setExamFilter] = useState<ExamAudienceFilter>('all');
  const [examAudienceEmails, setExamAudienceEmails] = useState<string[]>([]);
  const [loadingExamAudience, setLoadingExamAudience] = useState(false);

  const [customEmailsInput, setCustomEmailsInput] = useState('');
  const [ccInput, setCcInput] = useState('');
  const [replyToInput, setReplyToInput] = useState(user.email || '');

  const [subject, setSubject] = useState(CUSTOM_MAIL_CATEGORIES[0].defaultSubject);
  const [message, setMessage] = useState(CUSTOM_MAIL_CATEGORIES[0].defaultMessage);
  const [actionLabel, setActionLabel] = useState(CUSTOM_MAIL_CATEGORIES[0].defaultActionLabel);
  const [actionUrl, setActionUrl] = useState(() =>
    typeof window !== 'undefined' ? `${window.location.origin}/login` : '',
  );

  const [prefillExamId, setPrefillExamId] = useState('');
  const [prefillClassId, setPrefillClassId] = useState('');

  const [sending, setSending] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendNotice, setSendNotice] = useState<string | null>(null);
  const [sentHistory, setSentHistory] = useState<SentMailLogItem[]>([]);

  const isAdmin = user.role === 'admin';
  const [adminMailLogs, setAdminMailLogs] = useState<EmailDispatchRecord[]>([]);
  const [adminMailSummary, setAdminMailSummary] = useState<EmailDispatchSummary | null>(null);
  const [loadingAdminLogs, setLoadingAdminLogs] = useState(false);
  const [adminLogsError, setAdminLogsError] = useState<string | null>(null);
  const [dispatchStatusFilter, setDispatchStatusFilter] = useState<'all' | EmailDispatchStatus>('all');
  const [dispatchSearch, setDispatchSearch] = useState('');

  const loadAdminMailLogs = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingAdminLogs(true);
    setAdminLogsError(null);
    try {
      const res = await api.listAdminMailLogs({limit: 200});
      setAdminMailLogs(res.logs);
      setAdminMailSummary(res.summary);
    } catch (err) {
      setAdminLogsError(
        err instanceof Error ? err.message : 'Unable to load system email dispatch logs.',
      );
    } finally {
      setLoadingAdminLogs(false);
    }
  }, [isAdmin]);

  const loadMailWorkspace = useCallback(async () => {
    setLoading(true);
    setStatusError(null);
    try {
      const [statusRes, dirRes] = await Promise.all([
        api.getMailStatus().catch((err) => {
          setStatusError(err instanceof Error ? err.message : 'Unable to check mail status.');
          return null;
        }),
        api.listMailDirectory(),
        isAdmin ? loadAdminMailLogs() : Promise.resolve(),
      ]);
      if (statusRes) setMailStatus(statusRes);
      setDirectory(dirRes.recipients);
      setClasses(dirRes.classes);
      setExams(dirRes.exams);
      if (dirRes.classes.length > 0) {
        setSelectedClassId((prev) => prev || dirRes.classes[0].id);
      }
      if (dirRes.exams.length > 0) {
        setSelectedExamId((prev) => prev || dirRes.exams[0].id);
      }
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Failed to load mail directory.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin, loadAdminMailLogs]);

  useEffect(() => {
    loadMailWorkspace();
  }, [loadMailWorkspace]);

  useEffect(() => {
    let active = true;
    if (audienceMode !== 'exam' || !selectedExamId) {
      setExamAudienceEmails([]);
      return;
    }
    setLoadingExamAudience(true);
    api
      .listExamAttempts(selectedExamId)
      .then((res) => {
        if (!active) return;
        const filtered = res.attempts.filter((a) => {
          if (examFilter === 'flagged') return a.flagged_suspicious || a.risk_level === 'high';
          if (examFilter === 'retake_on') return Boolean(a.retake_allowed);
          return true;
        });
        const parsed = parseRecipientEmailList(
          filtered.map((a) => a.student_email),
          100,
        );
        setExamAudienceEmails(parsed.valid);
      })
      .catch(() => {
        if (active) setExamAudienceEmails([]);
      })
      .finally(() => {
        if (active) setLoadingExamAudience(false);
      });
    return () => {
      active = false;
    };
  }, [audienceMode, selectedExamId, examFilter]);

  const directoryByUid = useMemo(() => {
    const map = new Map<string, MailRecipientCandidate>();
    for (const r of directory) {
      map.set(r.id, r);
    }
    return map;
  }, [directory]);

  const selectedClassObj = useMemo(
    () => classes.find((c) => c.id === selectedClassId) || null,
    [classes, selectedClassId],
  );

  const classRecipientResolution = useMemo(() => {
    if (!selectedClassObj) return {emails: [] as string[], missingCount: 0, total: 0};
    const members = selectedClassObj.students || [];
    const emails: string[] = [];
    let missingCount = 0;
    for (const m of members) {
      const candidateEmail = m.email || directoryByUid.get(m.id)?.email || '';
      const parsed = parseRecipientEmailList(candidateEmail, 1);
      if (parsed.valid.length > 0) {
        emails.push(parsed.valid[0]);
      } else {
        missingCount += 1;
      }
    }
    return {
      emails: Array.from(new Set(emails)),
      missingCount,
      total: members.length,
    };
  }, [selectedClassObj, directoryByUid]);

  const parsedCustomEmails = useMemo(
    () => parseRecipientEmailList(customEmailsInput, 100),
    [customEmailsInput],
  );

  const parsedCcEmails = useMemo(() => parseRecipientEmailList(ccInput, 25), [ccInput]);

  const activeRecipients = useMemo(() => {
    let base: string[] = [];
    if (audienceMode === 'directory') {
      base = selectedDirectoryEmails;
    } else if (audienceMode === 'class') {
      base = classRecipientResolution.emails;
    } else if (audienceMode === 'exam') {
      base = examAudienceEmails;
    }
    return parseRecipientEmailList([...base, ...parsedCustomEmails.valid], 100);
  }, [
    audienceMode,
    selectedDirectoryEmails,
    classRecipientResolution.emails,
    examAudienceEmails,
    parsedCustomEmails.valid,
  ]);

  const filteredDirectory = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return directory.filter((r) => {
      const matchesRole = roleFilter === 'all' || r.role === roleFilter;
      const matchesQuery =
        !q ||
        r.name.toLowerCase().includes(q) ||
        r.email.toLowerCase().includes(q) ||
        (r.department || '').toLowerCase().includes(q);
      return matchesRole && matchesQuery;
    });
  }, [directory, userSearch, roleFilter]);

  function applyCategoryPreset(nextCat: CustomMailCategory) {
    setCategory(nextCat);
    const preset = CUSTOM_MAIL_CATEGORIES.find((p) => p.category === nextCat);
    if (!preset) return;
    setSubject(preset.defaultSubject);
    setMessage(preset.defaultMessage);
    setPriority(preset.defaultPriority);
    setActionLabel(preset.defaultActionLabel);
    if (typeof window !== 'undefined') {
      const targetPath =
        nextCat === 'results_published'
          ? '/student/history'
          : nextCat === 'account_notice'
            ? '/student/profile'
            : '/login';
      setActionUrl(`${window.location.origin}${targetPath}`);
    }
  }

  function handlePrefillFromExam(examId: string) {
    setPrefillExamId(examId);
    const ex = exams.find((item) => item.id === examId);
    if (!ex) return;
    const classLines = (ex.assigned_classes || []).map((c) =>
      c.join_code ? `${c.name} (Class ID: ${c.id} · Join Code: ${c.join_code})` : `${c.name} (${c.id})`,
    );
    const accessLine = ex.access_code ? `\nExam Access Code: ${ex.access_code}` : '';
    const classBlock = classLines.length > 0 ? `\nAssigned Class: ${classLines.join(', ')}` : '';
    const windowText = `${formatDateTime(ex.start_time)} to ${formatDateTime(ex.end_time)}`;

    if (category === 'results_published') {
      setSubject(`Results Published: ${ex.title}`);
      setMessage(
        `Hello,\n\nResults and detailed answer reviews for "${ex.title}" (${ex.subject}) are now published on FairTest.\n\nPassing threshold: ${ex.passing_percentage}%\nSign in to inspect your verified score and study guide breakdown.`,
      );
    } else if (category === 'retake_granted') {
      setSubject(`Exam Retake Unlocked: ${ex.title}`);
      setMessage(
        `Hello,\n\nA retake has been enabled for "${ex.title}" (${ex.duration_minutes} minutes).\nWindow: ${windowText}${classBlock}${accessLine}\n\nPlease sign in to FairTest when ready to begin your monitored retake.`,
      );
    } else {
      setSubject(`Exam Notice: ${ex.title}`);
      setMessage(
        `Hello,\n\nHere are the details for "${ex.title}" (${ex.subject}):\n• Duration: ${ex.duration_minutes} minutes\n• Window: ${windowText}\n• Proctoring: ${ex.require_webcam ? 'Webcam + browser safeguards active' : 'Browser safeguards active'}${classBlock}${accessLine}\n\nPlease sign in before the exam window closes.`,
      );
    }
  }

  function handlePrefillFromClass(classId: string) {
    setPrefillClassId(classId);
    const cls = classes.find((c) => c.id === classId);
    if (!cls) return;
    setSubject(`Class Join Details: ${cls.name}`);
    setMessage(
      `Hello,\n\nYou have been invited to join "${cls.name}" (${cls.subject}${cls.section ? ` · ${cls.section}` : ''}) on FairTest.\n\n• Class ID: ${cls.id}\n• Join Code: ${cls.join_code}\n• Instructor: ${cls.teacher_name}\n\nSign in to your FairTest student account to enroll under My Classes.`,
    );
    if (typeof window !== 'undefined') {
      setActionLabel('Sign In to Join Class');
      setActionUrl(`${window.location.origin}/login`);
    }
  }

  function toggleDirectoryEmail(email: string) {
    setSelectedDirectoryEmails((prev) =>
      prev.includes(email) ? prev.filter((item) => item !== email) : [...prev, email],
    );
  }

  function selectAllVisibleDirectory() {
    const visibleEmails = filteredDirectory.map((r) => r.email);
    setSelectedDirectoryEmails((prev) => Array.from(new Set([...prev, ...visibleEmails])));
  }

  async function handleSendTestEmail() {
    if (!user.email) {
      setSendError('Your current account does not have an email address.');
      return;
    }
    setSendingTest(true);
    setSendError(null);
    setSendNotice(null);
    try {
      const res = await api.sendCustomMail({
        to: [user.email],
        subject: 'FairTest Mail Server Test Delivery',
        message: `Hello ${user.name},\n\nThis test email confirms your SMTP mail server connection in FairTest is active and ready to deliver custom messages and automated exam alerts.`,
        category: 'account_notice',
        priority: 'normal',
        deliveryMode: 'individual',
        actionLabel: 'Open FairTest Workspace',
        actionUrl: typeof window !== 'undefined' ? window.location.origin : undefined,
      });
      setSendNotice(
        `Test email sent to ${user.email}${res.sender_name ? ` as "${res.sender_name}"` : ''}.`,
      );
      setSentHistory((prev) => [
        {
          id: `${Date.now()}`,
          sentAt: new Date().toISOString(),
          category: 'account_notice',
          subject: 'FairTest Mail Server Test Delivery',
          recipientsCount: res.sent_count,
          failedCount: res.failed_count,
        },
        ...prev.slice(0, 14),
      ]);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Test email failed.');
    } finally {
      setSendingTest(false);
      if (isAdmin) void loadAdminMailLogs();
    }
  }

  async function handleSendSubmit(e: FormEvent) {
    e.preventDefault();
    setSendError(null);
    setSendNotice(null);

    if (parsedCustomEmails.invalid.length > 0) {
      setSendError(
        `Fix invalid custom email address(es): ${parsedCustomEmails.invalid.slice(0, 3).join(', ')}`,
      );
      return;
    }
    if (parsedCcEmails.invalid.length > 0) {
      setSendError(`Fix invalid CC email address(es): ${parsedCcEmails.invalid.slice(0, 3).join(', ')}`);
      return;
    }
    if (activeRecipients.valid.length === 0) {
      setSendError('Select at least one recipient or enter a valid custom email address.');
      return;
    }
    if (!subject.trim()) {
      setSendError('Enter an email subject.');
      return;
    }
    if (!message.trim()) {
      setSendError('Enter an email message body.');
      return;
    }
    if (actionUrl.trim() && !sanitizeSafeHttpUrl(actionUrl)) {
      setSendError('Action button link must start with http:// or https://');
      return;
    }

    setSending(true);
    try {
      const res = await api.sendCustomMail({
        to: activeRecipients.valid,
        cc: parsedCcEmails.valid.length > 0 ? parsedCcEmails.valid : undefined,
        subject: subject.trim(),
        message: message.trim(),
        category,
        priority,
        deliveryMode,
        replyTo: replyToInput.trim() || undefined,
        actionLabel: actionUrl.trim() ? actionLabel.trim() || 'Open FairTest' : undefined,
        actionUrl: actionUrl.trim() || undefined,
      });

      setSendNotice(
        res.failed_count > 0
          ? `Delivered ${res.sent_count} email(s) with ${res.failed_count} delivery failure(s).`
          : `Successfully sent email to ${res.sent_count} recipient(s)${res.sender_name ? ` as "${res.sender_name}"` : ''}.`,
      );
      setSentHistory((prev) => [
        {
          id: `${Date.now()}`,
          sentAt: new Date().toISOString(),
          category,
          subject: subject.trim(),
          recipientsCount: res.sent_count,
          failedCount: res.failed_count,
        },
        ...prev.slice(0, 14),
      ]);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Failed to send custom email.');
    } finally {
      setSending(false);
      if (isAdmin) void loadAdminMailLogs();
    }
  }

  const safePreviewUrl = sanitizeSafeHttpUrl(actionUrl);
  const resolvedSenderName = useMemo(
    () => resolveSenderNameForSubject(subject, category),
    [subject, category],
  );
  const filteredAdminLogs = useMemo(
    () => filterEmailDispatchLogs(adminMailLogs, dispatchSearch, dispatchStatusFilter),
    [adminMailLogs, dispatchSearch, dispatchStatusFilter],
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Mail Center &amp; Custom Dispatch
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Send custom announcements, class invitations, exam notices, retake alerts, and direct emails via the unified SMTP relay.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={loadMailWorkspace}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={handleSendTestEmail}
            disabled={sendingTest || !mailStatus?.configured}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 disabled:opacity-50"
          >
            <Mail className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{sendingTest ? 'Sending Test...' : 'Send Test Email'}</span>
          </button>
        </div>
      </div>

      {/* SMTP Configuration Status */}
      <div
        className={`rounded-xl border px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          mailStatus?.configured
            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
            : 'bg-amber-50 border-amber-200 text-amber-950'
        }`}
      >
        <div className="flex items-start gap-2.5 text-xs">
          {mailStatus?.configured ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <AlertCircle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <div className="space-y-0.5">
            <p className="font-semibold">
              {loading
                ? 'Checking server SMTP configuration...'
                : mailStatus?.configured
                  ? `SMTP Connected (${mailStatus.sender_masked} via ${mailStatus.provider})`
                  : 'Server SMTP credentials not configured yet'}
            </p>
            <p className="opacity-85">
              {mailStatus?.configured
                ? `Sender display name adapts automatically to each subject (currently "${resolvedSenderName}"). Automated emails also fire for published results, enabled retakes, and integrity reviews when students opt in.`
                : 'Set EMAIL_HOST, EMAIL_PORT, EMAIL_HOST_USER, EMAIL_HOST_PASSWORD, and DEFAULT_FROM_EMAIL in your host environment (or local .env) and restart the server.'}
            </p>
          </div>
        </div>
        {statusError ? <span className="text-xs font-medium text-red-700">{statusError}</span> : null}
      </div>

      {sendError ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800"
        >
          {sendError}
        </div>
      ) : null}

      {sendNotice ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900"
        >
          {sendNotice}
        </div>
      ) : null}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Composer Column */}
        <form
          onSubmit={handleSendSubmit}
          className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-6"
        >
          {/* Mail Category Presets */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                1. Choose Mail Type
              </h2>
              <span className="text-xs text-slate-500">Applies subject &amp; layout preset</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {CUSTOM_MAIL_CATEGORIES.map((preset) => {
                const active = category === preset.category;
                return (
                  <button
                    key={preset.category}
                    type="button"
                    onClick={() => applyCategoryPreset(preset.category)}
                    className={`text-left rounded-lg border p-3 transition-colors ${
                      active
                        ? 'border-blue-600 bg-blue-50/70 text-blue-950'
                        : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <p className="text-xs font-semibold">{preset.label}</p>
                    <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">
                      {preset.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quick Context Prefill */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
            <div>
              <label
                htmlFor="mail-prefill-exam"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Quick-fill from Exam
              </label>
              <select
                id="mail-prefill-exam"
                value={prefillExamId}
                onChange={(e) => handlePrefillFromExam(e.target.value)}
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800"
              >
                <option value="">Select an exam to insert details...</option>
                {exams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.title} ({ex.subject})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="mail-prefill-class"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Quick-fill Class Join Info
              </label>
              <select
                id="mail-prefill-class"
                value={prefillClassId}
                onChange={(e) => handlePrefillFromClass(e.target.value)}
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800"
              >
                <option value="">Select a class to insert ID &amp; Code...</option>
                {classes.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.name} ({cls.id})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Recipient Selection */}
          <div className="space-y-3 border-t border-slate-200 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                2. Recipients ({activeRecipients.valid.length} ready)
              </h2>
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Recipient source">
                {(
                  [
                    ['directory', 'Directory'],
                    ['class', 'By Class'],
                    ['exam', 'By Exam'],
                    ['custom', 'Custom Only'],
                  ] as Array<[AudienceMode, string]>
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={audienceMode === mode}
                    onClick={() => setAudienceMode(mode)}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                      audienceMode === mode
                        ? 'bg-blue-700 text-white border-blue-700'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {audienceMode === 'directory' ? (
              <div className="border border-slate-200 rounded-lg p-3 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="search"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Filter by name or email..."
                    aria-label="Filter directory recipients"
                    className="flex-1 min-w-[180px] h-9 px-3 text-xs border border-slate-300 rounded-lg"
                  />
                  <select
                    value={roleFilter}
                    onChange={(e) => setRoleFilter(e.target.value as 'all' | UserRole)}
                    aria-label="Filter directory by role"
                    className="h-9 px-2.5 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="all">All roles</option>
                    <option value="student">Students</option>
                    <option value="teacher">Teachers</option>
                    <option value="admin">Admins</option>
                  </select>
                  <button
                    type="button"
                    onClick={selectAllVisibleDirectory}
                    className="h-9 px-2.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100"
                  >
                    Select Visible ({filteredDirectory.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedDirectoryEmails([])}
                    className="h-9 px-2.5 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    Clear
                  </button>
                </div>

                {filteredDirectory.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3 text-center">
                    No directory emails found for this filter. You can still paste any addresses below.
                  </p>
                ) : (
                  <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-lg">
                    {filteredDirectory.map((person) => {
                      const checked = selectedDirectoryEmails.includes(person.email);
                      return (
                        <label
                          key={person.id}
                          className="flex items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer"
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleDirectoryEmail(person.email)}
                              className="h-4 w-4 rounded border-slate-300 text-blue-700"
                            />
                            <span className="truncate font-medium text-slate-900">
                              {person.name}
                            </span>
                            <span className="truncate text-slate-500 font-mono text-[11px]">
                              {person.email}
                            </span>
                          </span>
                          <span className="shrink-0 text-[11px] text-slate-500 capitalize">
                            {person.role}
                            {!person.email_notifications ? ' · opted out' : ''}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}

            {audienceMode === 'class' ? (
              <div className="border border-slate-200 rounded-lg p-3.5 space-y-2 bg-slate-50/70">
                <label
                  htmlFor="mail-class-select"
                  className="block text-xs font-medium text-slate-700"
                >
                  Target Enrolled Class
                </label>
                <select
                  id="mail-class-select"
                  value={selectedClassId}
                  onChange={(e) => setSelectedClassId(e.target.value)}
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  {classes.length === 0 ? (
                    <option value="">No classes available</option>
                  ) : (
                    classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.id}) · {c.student_count} student(s)
                      </option>
                    ))
                  )}
                </select>
                <p className="text-xs text-slate-600 flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  <span>
                    {classRecipientResolution.emails.length} of {classRecipientResolution.total}{' '}
                    enrolled student email(s) resolved
                    {classRecipientResolution.missingCount > 0
                      ? ' (students who have not attempted an exam yet can be added below)'
                      : '.'}
                  </span>
                </p>
              </div>
            ) : null}

            {audienceMode === 'exam' ? (
              <div className="border border-slate-200 rounded-lg p-3.5 space-y-2.5 bg-slate-50/70">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="mail-exam-select"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Exam Cohort
                    </label>
                    <select
                      id="mail-exam-select"
                      value={selectedExamId}
                      onChange={(e) => setSelectedExamId(e.target.value)}
                      className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
                    >
                      {exams.length === 0 ? (
                        <option value="">No exams available</option>
                      ) : (
                        exams.map((ex) => (
                          <option key={ex.id} value={ex.id}>
                            {ex.title}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="mail-exam-filter"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Participant Filter
                    </label>
                    <select
                      id="mail-exam-filter"
                      value={examFilter}
                      onChange={(e) => setExamFilter(e.target.value as ExamAudienceFilter)}
                      className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="all">All attempted students</option>
                      <option value="flagged">Flagged / High-risk attempts</option>
                      <option value="retake_on">Students with Retake ON</option>
                    </select>
                  </div>
                </div>
                <p className="text-xs text-slate-600">
                  {loadingExamAudience
                    ? 'Loading exam participants...'
                    : `${examAudienceEmails.length} participant email(s) matched.`}
                </p>
              </div>
            ) : null}

            <div>
              <label
                htmlFor="mail-custom-recipients"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                {audienceMode === 'custom'
                  ? 'Recipient Email Addresses (comma, space, or newline separated)'
                  : 'Additional Custom Email Addresses (optional)'}
              </label>
              <textarea
                id="mail-custom-recipients"
                rows={2}
                value={customEmailsInput}
                onChange={(e) => setCustomEmailsInput(e.target.value)}
                placeholder="student1@university.edu, colleague@department.edu"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
              />
              {parsedCustomEmails.invalid.length > 0 ? (
                <p className="text-[11px] text-red-700 mt-1">
                  Invalid email(s): {parsedCustomEmails.invalid.join(', ')}
                </p>
              ) : null}
            </div>
          </div>

          {/* Message Composition */}
          <div className="space-y-4 border-t border-slate-200 pt-5">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              3. Message Details
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="mail-priority" className="block text-xs font-medium text-slate-700 mb-1">
                  Priority
                </label>
                <select
                  id="mail-priority"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as MailPriority)}
                  className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="normal">Normal</option>
                  <option value="high">High / Important</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="mail-delivery-mode"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Recipient Privacy
                </label>
                <select
                  id="mail-delivery-mode"
                  value={deliveryMode}
                  onChange={(e) => setDeliveryMode(e.target.value as MailDeliveryMode)}
                  className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="individual">Individual Emails (Private)</option>
                  <option value="bcc">Single Batch (BCC)</option>
                  <option value="to">Shared Recipient List (To)</option>
                </select>
              </div>
              <div>
                <label htmlFor="mail-reply-to" className="block text-xs font-medium text-slate-700 mb-1">
                  Reply-To
                </label>
                <input
                  id="mail-reply-to"
                  type="email"
                  value={replyToInput}
                  onChange={(e) => setReplyToInput(e.target.value)}
                  placeholder="instructor@university.edu"
                  className="w-full h-9 px-3 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label htmlFor="mail-cc" className="block text-xs font-medium text-slate-700 mb-1">
                CC (optional, comma-separated)
              </label>
              <input
                id="mail-cc"
                type="text"
                value={ccInput}
                onChange={(e) => setCcInput(e.target.value)}
                placeholder="coordinator@university.edu"
                className="w-full h-9 px-3 text-xs border border-slate-300 rounded-lg font-mono"
              />
            </div>

            <div>
              <label htmlFor="mail-subject" className="block text-xs font-medium text-slate-700 mb-1">
                Subject
              </label>
              <input
                id="mail-subject"
                type="text"
                required
                maxLength={200}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Enter email subject"
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-lg font-medium"
              />
            </div>

            <div>
              <label htmlFor="mail-body" className="block text-xs font-medium text-slate-700 mb-1">
                Message Body
              </label>
              <textarea
                id="mail-body"
                required
                rows={7}
                maxLength={15000}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Write your custom email message..."
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg leading-relaxed"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="mail-action-label"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Action Button Label (optional)
                </label>
                <input
                  id="mail-action-label"
                  type="text"
                  maxLength={60}
                  value={actionLabel}
                  onChange={(e) => setActionLabel(e.target.value)}
                  placeholder="Open FairTest Portal"
                  className="w-full h-9 px-3 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label
                  htmlFor="mail-action-url"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Action Button URL (optional)
                </label>
                <input
                  id="mail-action-url"
                  type="url"
                  maxLength={2000}
                  value={actionUrl}
                  onChange={(e) => setActionUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full h-9 px-3 text-xs border border-slate-300 rounded-lg font-mono"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
            <p className="text-xs text-slate-500 tabular-nums">
              Ready to send to <strong className="text-slate-900">{activeRecipients.valid.length}</strong>{' '}
              recipient(s)
            </p>
            <button
              type="submit"
              disabled={sending || activeRecipients.valid.length === 0}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 transition-colors"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              <span>{sending ? 'Sending Email...' : 'Send Email Now'}</span>
            </button>
          </div>
        </form>

        {/* Live Preview & Sent History Column */}
        <div className="xl:col-span-5 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                Email Preview
              </span>
              <span className="text-[11px] font-mono text-slate-500">
                {deliveryMode === 'individual'
                  ? 'Private per-recipient'
                  : deliveryMode === 'bcc'
                    ? 'BCC batch'
                    : 'Shared To list'}
              </span>
            </div>

            <div className="p-5 bg-slate-50">
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200">
                  <p className="text-sm font-bold text-slate-900">{resolvedSenderName}</p>
                  <p className="text-[11px] text-slate-500">
                    From: {mailStatus?.sender_masked || 'configured sender'} · Dynamic name from subject
                  </p>
                </div>
                <div className="p-5 space-y-3.5">
                  <span
                    className={`inline-block px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                      priority === 'high'
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : 'bg-blue-50 text-blue-700 border-blue-200'
                    }`}
                  >
                    {priority === 'high' ? 'Important · ' : ''}
                    {getMailCategoryLabel(category)}
                  </span>

                  <h3 className="text-base font-bold text-slate-900 leading-snug break-words">
                    {subject.trim() || 'Email Subject Preview'}
                  </h3>

                  <div className="text-xs text-slate-600 leading-relaxed space-y-2.5 whitespace-pre-wrap break-words">
                    {message.trim() || 'Your formatted message body will appear here.'}
                  </div>

                  {safePreviewUrl ? (
                    <div className="pt-2">
                      <span className="inline-block px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg">
                        {actionLabel.trim() || 'Open FairTest'}
                      </span>
                    </div>
                  ) : null}
                </div>
                <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 text-[11px] text-slate-500">
                  Sent by <strong className="text-slate-700">{user.name}</strong> ({user.role}) via FairTest Mail Server.
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Recent Dispatches (This Session)
            </h3>
            {sentHistory.length === 0 ? (
              <p className="text-xs text-slate-500">
                No custom emails sent in this session yet. All sent dispatches also record into the Admin Audit Log.
              </p>
            ) : (
              <ul className="divide-y divide-slate-200 text-xs">
                {sentHistory.map((item) => (
                  <li key={item.id} className="py-2.5 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 truncate">{item.subject}</p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {getMailCategoryLabel(item.category)} · {formatDateTime(item.sentAt)}
                      </p>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md tabular-nums">
                      {item.recipientsCount} sent
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      {isAdmin ? (
        <section
          aria-label="All System Email Sendings"
          data-testid="admin-mail-dispatch-monitor"
          className="bg-white border border-slate-200 rounded-xl overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                All System Email Sendings
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live delivery status across all administrator, teacher, and automated exam email dispatches.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadAdminMailLogs()}
              disabled={loadingAdminLogs}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 self-start sm:self-auto"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingAdminLogs ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh Statuses</span>
            </button>
          </div>

          {adminMailSummary ? (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 border-b border-slate-200">
              <div className="bg-white px-4 py-3">
                <p className="text-[11px] text-slate-500">Total Dispatches</p>
                <p className="font-mono text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                  {adminMailSummary.total_dispatches}
                </p>
              </div>
              <div className="bg-white px-4 py-3">
                <p className="text-[11px] text-slate-500">Delivered</p>
                <p className="font-mono text-lg font-bold text-emerald-700 tabular-nums mt-0.5">
                  {adminMailSummary.sent_dispatches}
                  <span className="text-xs font-normal text-slate-500 ml-1.5">
                    ({adminMailSummary.total_recipients_sent} rcpt)
                  </span>
                </p>
              </div>
              <div className="bg-white px-4 py-3">
                <p className="text-[11px] text-slate-500">Partial Delivery</p>
                <p className="font-mono text-lg font-bold text-amber-700 tabular-nums mt-0.5">
                  {adminMailSummary.partial_dispatches}
                </p>
              </div>
              <div className="bg-white px-4 py-3">
                <p className="text-[11px] text-slate-500">Failed / Blocked</p>
                <p className="font-mono text-lg font-bold text-red-700 tabular-nums mt-0.5">
                  {adminMailSummary.failed_dispatches + adminMailSummary.blocked_dispatches}
                  <span className="text-xs font-normal text-slate-500 ml-1.5">
                    ({adminMailSummary.failed_dispatches} failed · {adminMailSummary.blocked_dispatches} blocked)
                  </span>
                </p>
              </div>
            </div>
          ) : null}

          <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative w-full sm:w-64">
                <Search
                  className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  aria-label="Filter email dispatches"
                  value={dispatchSearch}
                  onChange={(e) => setDispatchSearch(e.target.value)}
                  placeholder="Search subject, sender, actor, recipient..."
                  className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                />
              </div>
              <select
                aria-label="Filter email dispatches by status"
                value={dispatchStatusFilter}
                onChange={(e) =>
                  setDispatchStatusFilter(e.target.value as 'all' | EmailDispatchStatus)
                }
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
              >
                <option value="all">All Statuses</option>
                <option value="sent">Sent</option>
                <option value="partial">Partial</option>
                <option value="failed">Failed</option>
                <option value="blocked">Blocked</option>
              </select>
            </div>
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {filteredAdminLogs.length} of {adminMailLogs.length} dispatches
            </span>
          </div>

          {adminLogsError ? (
            <div className="p-4 text-xs text-red-700 bg-red-50 border-b border-red-200">
              {adminLogsError}
            </div>
          ) : null}

          {loadingAdminLogs && adminMailLogs.length === 0 ? (
            <div className="p-8 text-xs text-slate-500">Loading system email dispatch statuses...</div>
          ) : filteredAdminLogs.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              {adminMailLogs.length === 0
                ? 'No email dispatches recorded on this server yet.'
                : 'No email dispatches match the current search or status filter.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500 font-semibold">
                    <th className="py-2.5 px-4">Time</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Subject &amp; Sender</th>
                    <th className="py-2.5 px-4">Initiated By</th>
                    <th className="py-2.5 px-4">Recipients</th>
                    <th className="py-2.5 px-4">Result / Error</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredAdminLogs.map((log) => {
                    const statusStyle =
                      log.status === 'sent'
                        ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                        : log.status === 'partial'
                          ? 'text-amber-800 bg-amber-50 border-amber-200'
                          : log.status === 'blocked'
                            ? 'text-slate-700 bg-slate-100 border-slate-300'
                            : 'text-red-700 bg-red-50 border-red-200';
                    const statusLabel =
                      log.status === 'sent'
                        ? 'Sent'
                        : log.status === 'partial'
                          ? 'Partial'
                          : log.status === 'blocked'
                            ? 'Blocked'
                            : 'Failed';
                    const previewList = log.recipients_preview.slice(0, 2).join(', ');
                    const extraRecipients = Math.max(
                      0,
                      log.recipients_count - log.recipients_preview.slice(0, 2).length,
                    );

                    return (
                      <tr key={log.id} className="hover:bg-slate-50 align-top">
                        <td className="py-3 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap tabular-nums">
                          {formatDateTime(log.created_at)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span
                            className={`inline-block font-semibold px-2 py-0.5 rounded border text-[11px] ${statusStyle}`}
                          >
                            {statusLabel}
                          </span>
                        </td>
                        <td className="py-3 px-4 max-w-[260px]">
                          <p className="font-semibold text-slate-900 break-words">{log.subject}</p>
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            As <span className="font-medium text-slate-800">{log.sender_name}</span>
                            {log.from_email ? ` <${log.from_email}>` : ''}
                          </p>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            {getMailCategoryLabel(log.category as CustomMailCategory)} ·{' '}
                            {log.delivery_mode.toUpperCase()}
                            {log.priority === 'high' ? ' · High Priority' : ''}
                          </p>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <p className="font-medium text-slate-900">{log.actor_name}</p>
                          <p className="text-[11px] text-slate-500 capitalize">
                            {log.actor_role} · {log.actor_email || 'system'}
                          </p>
                        </td>
                        <td className="py-3 px-4 max-w-[220px]">
                          <p className="font-mono font-medium text-slate-800 tabular-nums">
                            {log.sent_count}/{log.recipients_count} delivered
                            {log.cc_count > 0 ? ` (+${log.cc_count} CC)` : ''}
                          </p>
                          {previewList ? (
                            <p className="text-[11px] text-slate-500 mt-0.5 break-all">
                              {previewList}
                              {extraRecipients > 0 ? ` +${extraRecipients} more` : ''}
                            </p>
                          ) : null}
                        </td>
                        <td className="py-3 px-4 max-w-[240px]">
                          {log.error_message ? (
                            <p className="text-[11px] text-red-700 break-words">
                              {log.error_message}
                            </p>
                          ) : log.message_id ? (
                            <p className="font-mono text-[11px] text-slate-600 break-all">
                              ID: {log.message_id}
                            </p>
                          ) : (
                            <p className="text-[11px] text-emerald-700">Accepted by {log.smtp_host}</p>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
