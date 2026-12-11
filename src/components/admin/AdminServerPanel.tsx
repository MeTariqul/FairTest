import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  ExternalLink,
  HardDrive,
  Mail,
  Palette,
  RefreshCw,
  Save,
  Server,
  ShieldAlert,
  ShieldOff,
  SlidersHorizontal,
} from 'lucide-react';
import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {api} from '../../api/client';
import type {
  AccentTheme,
  AdminServerDbStats,
  AdminServerOverview,
  ServerSettings,
} from '../../types/index';
import {parseFiniteIntInRange} from '../../utils/examLogic';
import {buildSupabaseSqlEditorUrl, DEFAULT_SERVER_SETTINGS} from '../../utils/rbac';
import {AppLink} from '../common/AppLink';
import {ConfirmActionDialog} from '../common/ConfirmActionDialog';

function formatUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function AdminServerPanel() {
  const [overview, setOverview] = useState<AdminServerOverview | null>(null);
  const [dbStats, setDbStats] = useState<AdminServerDbStats | null>(null);
  const [draft, setDraft] = useState<ServerSettings>({...DEFAULT_SERVER_SETTINGS});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifyingMail, setVerifyingMail] = useState(false);
  const [resettingMail, setResettingMail] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [confirmReleaseAll, setConfirmReleaseAll] = useState(false);
  const [releasingSessions, setReleasingSessions] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [migrationSql, setMigrationSql] = useState<string | null>(null);
  const [loadingSql, setLoadingSql] = useState(false);
  const [showSqlPreview, setShowSqlPreview] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAdminServerOverview();
      setOverview(res.overview);
      setDbStats(res.dbStats);
      setDraft(res.overview.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load server management telemetry.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  async function ensureMigrationSqlLoaded(): Promise<string | null> {
    if (migrationSql) return migrationSql;
    setLoadingSql(true);
    setError(null);
    try {
      const res = await api.getAdminServerMigrationSql();
      setMigrationSql(res.sql);
      return res.sql;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Supabase migration SQL.');
      return null;
    } finally {
      setLoadingSql(false);
    }
  }

  async function handleCopyMigrationSql() {
    const sql = await ensureMigrationSqlLoaded();
    if (!sql) return;
    try {
      await navigator.clipboard.writeText(sql);
      setCopiedSql(true);
      setNotice('Complete Supabase database sync SQL (supabase/schema.sql) copied to clipboard.');
      window.setTimeout(() => setCopiedSql(false), 3000);
    } catch {
      setShowSqlPreview(true);
      setNotice('Clipboard blocked in this browser. Copy the SQL script shown below.');
    }
  }

  async function handleToggleSqlPreview() {
    if (showSqlPreview) {
      setShowSqlPreview(false);
      return;
    }
    const sql = await ensureMigrationSqlLoaded();
    if (sql) {
      setShowSqlPreview(true);
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.updateAdminServerSettings({
        maintenance_mode: draft.maintenance_mode,
        maintenance_message: draft.maintenance_message,
        allow_public_registration: draft.allow_public_registration,
        allow_teacher_requests: draft.allow_teacher_requests,
        enforce_single_student_session: draft.enforce_single_student_session,
        evidence_retention_days: parseFiniteIntInRange(draft.evidence_retention_days, 30, 7, 365),
        mail_daily_quota_limit: parseFiniteIntInRange(draft.mail_daily_quota_limit, 200, 10, 2000),
        mail_rate_limit_per_minute: parseFiniteIntInRange(draft.mail_rate_limit_per_minute, 5, 1, 60),
        portal_title: draft.portal_title,
        support_email: draft.support_email,
        announcement_banner: draft.announcement_banner,
        accent_theme: draft.accent_theme,
        max_exam_duration_minutes: parseFiniteIntInRange(draft.max_exam_duration_minutes, 180, 30, 360),
        default_passing_percentage: parseFiniteIntInRange(draft.default_passing_percentage, 50, 0, 100),
        idle_timeout_minutes: parseFiniteIntInRange(draft.idle_timeout_minutes, 30, 10, 240),
        enforce_exam_io_lockdown: draft.enforce_exam_io_lockdown,
        require_student_face_verification: draft.require_student_face_verification,
        allow_demo_seeding: draft.allow_demo_seeding,
      });
      setDraft(res.settings);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fairtest:policy-updated', {detail: res.settings}));
      }
      setNotice(
        res.persisted_to_db
          ? 'Server policy updated and synced to Supabase PostgreSQL.'
          : res.persisted_to_file
            ? 'Server policy saved to Express local store (persists across restarts). Run the Supabase SQL setup below to sync across instances.'
            : 'Runtime policy applied to Express server.',
      );
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update server policy.');
    } finally {
      setSaving(false);
    }
  }

  async function handleVerifySmtp() {
    setVerifyingMail(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.verifyServerSmtp();
      setNotice(
        `SMTP handshake verified for ${res.sender_masked || 'configured sender'} in ${res.latency_ms}ms.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SMTP verification failed.');
    } finally {
      setVerifyingMail(false);
    }
  }

  async function handleResetMailLimits() {
    setResettingMail(true);
    setError(null);
    setNotice(null);
    try {
      await api.resetServerMailLimits();
      setNotice('Mail per-minute rate limiters and 24-hour quota counters reset.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset mail rate limits.');
    } finally {
      setResettingMail(false);
    }
  }

  async function handleExportAuditCsv() {
    setExportingCsv(true);
    setError(null);
    try {
      const blob = await api.downloadAuditLogCsv();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fairtest_audit_log_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export audit log CSV.');
    } finally {
      setExportingCsv(false);
    }
  }

  async function handleRevokeAllStudentSessions() {
    setReleasingSessions(true);
    setReleaseError(null);
    setNotice(null);
    try {
      const res = await api.revokeAllStudentSessions();
      setConfirmReleaseAll(false);
      setNotice(`Released active session locks for ${res.revoked_count} student account(s).`);
      await loadOverview();
    } catch (err) {
      setReleaseError(err instanceof Error ? err.message : 'Failed to release student sessions.');
    } finally {
      setReleasingSessions(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Server &amp; Policy Management
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Control maintenance mode, signup governance, mail transport limits, and inspect live runtime
            and PostgreSQL telemetry.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh Telemetry</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 flex items-start gap-2.5"
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {overview && !overview.supabase.settings_table_ready && (() => {
        const sqlEditorUrl = buildSupabaseSqlEditorUrl(overview.supabase.host);
        return (
          <div
            role="status"
            data-testid="supabase-sync-pending-card"
            className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-3"
          >
            <div className="space-y-1">
              <p className="font-semibold">
                Supabase policy sync setup pending (public.system_settings)
              </p>
              <p className="text-amber-900 leading-relaxed">
                Changes are active immediately and saved on this Express server across restarts, and
                live PostgreSQL table telemetry is enabled. To upgrade all tables, columns, RLS
                policies, and server settings sync in Supabase, run the complete idempotent sync
                script (<code className="font-mono font-semibold">supabase/schema.sql</code>) in the
                Supabase SQL Editor, then click Verify Sync.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="copy-migration-sql-btn"
                disabled={loadingSql}
                onClick={() => void handleCopyMigrationSql()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-950 bg-white border border-amber-300 rounded-lg hover:bg-amber-100 disabled:opacity-60"
              >
                {copiedSql ? (
                  <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>
                  {loadingSql
                    ? 'Loading SQL...'
                    : copiedSql
                      ? 'Copied SQL'
                      : 'Copy Complete Database Sync SQL'}
                </span>
              </button>
              <button
                type="button"
                disabled={loadingSql}
                onClick={() => void handleToggleSqlPreview()}
                className="px-3 py-1.5 text-xs font-semibold text-amber-900 bg-transparent border border-amber-300 rounded-lg hover:bg-amber-100 disabled:opacity-60"
              >
                {showSqlPreview ? 'Hide SQL' : 'View SQL'}
              </button>
              {sqlEditorUrl && (
                <a
                  href={sqlEditorUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-amber-800 rounded-lg hover:bg-amber-900"
                >
                  <span>Open Supabase SQL Editor</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              )}
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadOverview()}
                className="px-3 py-1.5 text-xs font-semibold text-amber-950 bg-white border border-amber-300 rounded-lg hover:bg-amber-100 disabled:opacity-60"
              >
                Verify Sync
              </button>
            </div>
            {showSqlPreview && migrationSql && (
              <textarea
                readOnly
                aria-label="Complete Supabase database sync SQL"
                rows={10}
                value={migrationSql}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full rounded-lg border border-amber-300 bg-white p-3 font-mono text-[11px] text-slate-800 focus:outline-none"
              />
            )}
          </div>
        );
      })()}

      {loading && !overview ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
          Loading server telemetry...
        </div>
      ) : overview ? (
        <>
          <section
            aria-label="Runtime summary"
            className="border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 overflow-hidden"
          >
            <div className="bg-white px-4 sm:px-5 py-4">
              <p className="text-xs text-slate-500">Process Uptime</p>
              <p className="font-mono text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                {formatUptime(overview.runtime.uptime_seconds)}
              </p>
              <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                {overview.runtime.node_version} · {overview.runtime.environment}
              </p>
            </div>
            <div className="bg-white px-4 sm:px-5 py-4">
              <p className="text-xs text-slate-500">Heap / RSS Memory</p>
              <p className="font-mono text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                {overview.runtime.memory_heap_used_mb} / {overview.runtime.memory_rss_mb} MB
              </p>
              <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                Port {overview.runtime.port}
              </p>
            </div>
            <div className="bg-white px-4 sm:px-5 py-4">
              <p className="text-xs text-slate-500">24h Mail Quota</p>
              <p className="font-mono text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                {overview.mail.daily_quota_used_24h} / {overview.mail.daily_quota_limit}
              </p>
              <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                {overview.mail.configured
                  ? overview.mail.sender_masked || 'SMTP active'
                  : 'SMTP not configured'}
              </p>
            </div>
            <div className="bg-white px-4 sm:px-5 py-4">
              <p className="text-xs text-slate-500">Active Student Sessions</p>
              <p className="font-mono text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                {dbStats ? dbStats.active_student_sessions : '—'}
              </p>
              <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                {dbStats
                  ? `${dbStats.pending_teacher_requests} pending teacher request(s)`
                  : 'Telemetry unavailable'}
              </p>
            </div>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left column: Server Policies & Mail Controls */}
            <form onSubmit={handleSaveSettings} className="lg:col-span-7 space-y-6">
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-3">
                  <div className="flex items-center gap-2">
                    <Server className="h-4 w-4 text-blue-700 shrink-0" aria-hidden="true" />
                    <h2 className="font-display text-base font-semibold text-slate-900">
                      Access &amp; Maintenance Policy
                    </h2>
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      draft.maintenance_mode ? 'text-amber-700' : 'text-emerald-700'
                    }`}
                  >
                    {draft.maintenance_mode ? 'Maintenance Active' : 'Normal Operation'}
                  </span>
                </div>

                <div className="space-y-3">
                  <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      data-testid="server-maintenance-toggle"
                      checked={draft.maintenance_mode}
                      onChange={(e) =>
                        setDraft((prev) => ({...prev, maintenance_mode: e.target.checked}))
                      }
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    <div>
                      <span className="block text-sm font-medium text-slate-900">
                        Enable Maintenance Mode
                      </span>
                      <span className="block text-xs text-slate-500 mt-0.5">
                        Pauses new student exam starts and displays a maintenance banner on sign-in
                        and student views. In-progress exams remain submittable and administrators keep
                        full access.
                      </span>
                    </div>
                  </label>

                  <div>
                    <label
                      htmlFor="maintenance-msg-input"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Maintenance Banner Message
                    </label>
                    <textarea
                      id="maintenance-msg-input"
                      rows={2}
                      maxLength={400}
                      value={draft.maintenance_message}
                      onChange={(e) =>
                        setDraft((prev) => ({...prev, maintenance_message: e.target.value}))
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
                    />
                  </div>

                  <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      data-testid="server-allow-registration-toggle"
                      checked={draft.allow_public_registration}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          allow_public_registration: e.target.checked,
                        }))
                      }
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    <div>
                      <span className="block text-sm font-medium text-slate-900">
                        Allow Public Account Registration
                      </span>
                      <span className="block text-xs text-slate-500 mt-0.5">
                        When unchecked, the Register flow stops accepting new public signups while
                        existing users continue signing in.
                      </span>
                    </div>
                  </label>

                  <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      data-testid="server-allow-teacher-requests-toggle"
                      checked={draft.allow_teacher_requests}
                      onChange={(e) =>
                        setDraft((prev) => ({...prev, allow_teacher_requests: e.target.checked}))
                      }
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    <div>
                      <span className="block text-sm font-medium text-slate-900">
                        Allow Teacher Role Applications on Signup
                      </span>
                      <span className="block text-xs text-slate-500 mt-0.5">
                        When disabled, public registration only permits student accounts; administrators
                        must promote faculty from Users &amp; Roles.
                      </span>
                    </div>
                  </label>

                  <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      data-testid="server-single-session-toggle"
                      checked={draft.enforce_single_student_session}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          enforce_single_student_session: e.target.checked,
                        }))
                      }
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    <div>
                      <span className="block text-sm font-medium text-slate-900">
                        Enforce Single Active Browser Session for Students
                      </span>
                      <span className="block text-xs text-slate-500 mt-0.5">
                        Blocks concurrent student logins on a second browser until the active session is
                        taken over or released.
                      </span>
                    </div>
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                    <div>
                      <label
                        htmlFor="retention-days-input"
                        className="block text-xs font-medium text-slate-700 mb-1.5"
                      >
                        Proctoring Evidence Retention (Days, 7–365)
                      </label>
                      <input
                        id="retention-days-input"
                        type="number"
                        min={7}
                        max={365}
                        value={Number.isFinite(draft.evidence_retention_days) ? draft.evidence_retention_days : ''}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            evidence_retention_days:
                              e.target.value === '' ? Number.NaN : Number(e.target.value),
                          }))
                        }
                        onBlur={() =>
                          setDraft((prev) => ({
                            ...prev,
                            evidence_retention_days: parseFiniteIntInRange(
                              prev.evidence_retention_days,
                              30,
                              7,
                              365,
                            ),
                          }))
                        }
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono tabular-nums text-slate-900 focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="idle-timeout-input"
                        className="block text-xs font-medium text-slate-700 mb-1.5"
                      >
                        Idle Session Timeout (Min, 10–240)
                      </label>
                      <input
                        id="idle-timeout-input"
                        type="number"
                        min={10}
                        max={240}
                        value={Number.isFinite(draft.idle_timeout_minutes) ? draft.idle_timeout_minutes : ''}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            idle_timeout_minutes:
                              e.target.value === '' ? Number.NaN : Number(e.target.value),
                          }))
                        }
                        onBlur={() =>
                          setDraft((prev) => ({
                            ...prev,
                            idle_timeout_minutes: parseFiniteIntInRange(
                              prev.idle_timeout_minutes,
                              30,
                              10,
                              240,
                            ),
                          }))
                        }
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono tabular-nums text-slate-900 focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-3">
                  <div className="flex items-center gap-2">
                    <Palette className="h-4 w-4 text-blue-700 shrink-0" aria-hidden="true" />
                    <h2 className="font-display text-base font-semibold text-slate-900">
                      Institution Branding &amp; Portal Notice
                    </h2>
                  </div>
                  <span className="text-xs font-mono text-slate-500">Global Workspace</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="portal-title-input"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Portal Name (Header &amp; Browser Title)
                    </label>
                    <input
                      id="portal-title-input"
                      data-testid="server-portal-title-input"
                      type="text"
                      maxLength={48}
                      value={draft.portal_title}
                      onChange={(e) =>
                        setDraft((prev) => ({...prev, portal_title: e.target.value}))
                      }
                      placeholder="FairTest"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="support-email-input"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Support Contact Email (optional)
                    </label>
                    <input
                      id="support-email-input"
                      data-testid="server-support-email-input"
                      type="email"
                      maxLength={120}
                      value={draft.support_email}
                      onChange={(e) =>
                        setDraft((prev) => ({...prev, support_email: e.target.value}))
                      }
                      placeholder="exams-support@university.edu"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900 focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <span className="block text-xs font-medium text-slate-700 mb-1.5">
                    Default Institution Accent Palette
                  </span>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                    {(
                      [
                        {id: 'blue', label: 'Academic Blue', swatch: 'bg-[#1d4ed8]'},
                        {id: 'indigo', label: 'Deep Indigo', swatch: 'bg-[#4338ca]'},
                        {id: 'emerald', label: 'Forest Emerald', swatch: 'bg-[#047857]'},
                        {id: 'slate', label: 'Graphite Slate', swatch: 'bg-[#0f172a]'},
                      ] as Array<{id: AccentTheme; label: string; swatch: string}>
                    ).map((opt) => {
                      const active = draft.accent_theme === opt.id;
                      return (
                        <label
                          key={opt.id}
                          className={`flex items-center gap-2 rounded-lg border px-3 py-2 cursor-pointer transition-colors ${
                            active
                              ? 'border-blue-700 bg-blue-50 font-semibold text-slate-900'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="radio"
                            name="server-accent-theme"
                            checked={active}
                            onChange={() =>
                              setDraft((prev) => ({...prev, accent_theme: opt.id}))
                            }
                            className="sr-only"
                          />
                          <span
                            aria-hidden="true"
                            className={`h-3 w-3 rounded-sm shrink-0 ${opt.swatch}`}
                          />
                          <span className="truncate">{opt.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="announcement-banner-input"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Global Portal Announcement Banner (optional)
                  </label>
                  <textarea
                    id="announcement-banner-input"
                    data-testid="server-announcement-input"
                    rows={2}
                    maxLength={320}
                    value={draft.announcement_banner}
                    onChange={(e) =>
                      setDraft((prev) => ({...prev, announcement_banner: e.target.value}))
                    }
                    placeholder="Shown across sign-in, student, and instructor portals when non-empty..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-3">
                  <div className="flex items-center gap-2">
                    <SlidersHorizontal className="h-4 w-4 text-blue-700 shrink-0" aria-hidden="true" />
                    <h2 className="font-display text-base font-semibold text-slate-900">
                      Assessment &amp; Integrity Governance Defaults
                    </h2>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="max-duration-cap-input"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Max Exam Duration Cap (Min, 30–360)
                    </label>
                    <input
                      id="max-duration-cap-input"
                      data-testid="server-max-duration-input"
                      type="number"
                      min={30}
                      max={360}
                      value={Number.isFinite(draft.max_exam_duration_minutes) ? draft.max_exam_duration_minutes : ''}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          max_exam_duration_minutes:
                            e.target.value === '' ? Number.NaN : Number(e.target.value),
                        }))
                      }
                      onBlur={() =>
                        setDraft((prev) => ({
                          ...prev,
                          max_exam_duration_minutes: parseFiniteIntInRange(
                            prev.max_exam_duration_minutes,
                            180,
                            30,
                            360,
                          ),
                        }))
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono tabular-nums text-slate-900 focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="default-pass-pct-input"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Institution Default Passing % (0–100)
                    </label>
                    <input
                      id="default-pass-pct-input"
                      data-testid="server-default-pass-input"
                      type="number"
                      min={0}
                      max={100}
                      value={Number.isFinite(draft.default_passing_percentage) ? draft.default_passing_percentage : ''}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          default_passing_percentage:
                            e.target.value === '' ? Number.NaN : Number(e.target.value),
                        }))
                      }
                      onBlur={() =>
                        setDraft((prev) => ({
                          ...prev,
                          default_passing_percentage: parseFiniteIntInRange(
                            prev.default_passing_percentage,
                            50,
                            0,
                            100,
                          ),
                        }))
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono tabular-nums text-slate-900 focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-3">
                  <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      data-testid="server-io-lockdown-toggle"
                      checked={draft.enforce_exam_io_lockdown}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          enforce_exam_io_lockdown: e.target.checked,
                        }))
                      }
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    <div>
                      <span className="block text-sm font-medium text-slate-900">
                        Enforce Connection &amp; I/O Lockdown During Active Exams
                      </span>
                      <span className="block text-xs text-slate-500 mt-0.5">
                        Blocks external fetch, XHR, WebSocket, Beacon, clipboard, USB/HID, and media
                        I/O connections while a student exam session is in progress.
                      </span>
                    </div>
                  </label>

                  <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      data-testid="server-face-verify-toggle"
                      checked={draft.require_student_face_verification}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          require_student_face_verification: e.target.checked,
                        }))
                      }
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    <div>
                      <span className="block text-sm font-medium text-slate-900">
                        Default Assessments to Mandatory Camera &amp; Face Match
                      </span>
                      <span className="block text-xs text-slate-500 mt-0.5">
                        Sets webcam and live face signature matching as the institutional default for
                        newly authored assessments.
                      </span>
                    </div>
                  </label>

                  <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      data-testid="server-allow-demo-toggle"
                      checked={draft.allow_demo_seeding}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          allow_demo_seeding: e.target.checked,
                        }))
                      }
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    <div>
                      <span className="block text-sm font-medium text-slate-900">
                        Show Demo Data Seeding Controls
                      </span>
                      <span className="block text-xs text-slate-500 mt-0.5">
                        Disable in production exam terms to hide sample class/exam generators from
                        student and instructor dashboards.
                      </span>
                    </div>
                  </label>
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div className="flex items-center gap-2">
                    <Mail className="h-4 w-4 text-blue-700 shrink-0" aria-hidden="true" />
                    <h2 className="font-display text-base font-semibold text-slate-900">
                      Mail Transport &amp; Rate Limiting
                    </h2>
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      overview.mail.configured ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {overview.mail.configured ? 'SMTP Configured' : 'SMTP Unconfigured'}
                  </span>
                </div>

                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs border border-slate-200 rounded-lg bg-slate-50 p-3.5">
                  <div>
                    <dt className="text-slate-500">Sender Account</dt>
                    <dd className="font-mono font-medium text-slate-900 mt-0.5 truncate">
                      {overview.mail.sender_masked || 'Not configured'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Display Name</dt>
                    <dd className="font-medium text-slate-900 mt-0.5 truncate">
                      {overview.mail.from_name}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Active Window Calls</dt>
                    <dd className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                      {overview.mail.rate_limit_active_requests} / {overview.mail.rate_limit_per_minute} min
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">All Email Dispatches</dt>
                    <dd className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                      {overview.mail.dispatch_summary ? (
                        <>
                          {overview.mail.dispatch_summary.sent_dispatches} sent ·{' '}
                          <span
                            className={
                              overview.mail.dispatch_summary.failed_dispatches +
                                overview.mail.dispatch_summary.blocked_dispatches >
                              0
                                ? 'text-red-700'
                                : 'text-slate-500'
                            }
                          >
                            {overview.mail.dispatch_summary.failed_dispatches +
                              overview.mail.dispatch_summary.blocked_dispatches}{' '}
                            failed
                          </span>
                        </>
                      ) : (
                        '0 recorded'
                      )}
                    </dd>
                  </div>
                </dl>

                <div className="flex items-center justify-end">
                  <AppLink
                    to="/admin/mail"
                    className="text-xs font-semibold text-blue-700 hover:underline"
                  >
                    View All Email Sending Statuses &rarr;
                  </AppLink>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="mail-daily-quota-input"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      24-Hour Recipient Quota (10–2,000)
                    </label>
                    <input
                      id="mail-daily-quota-input"
                      type="number"
                      min={10}
                      max={2000}
                      value={Number.isFinite(draft.mail_daily_quota_limit) ? draft.mail_daily_quota_limit : ''}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          mail_daily_quota_limit:
                            e.target.value === '' ? Number.NaN : Number(e.target.value),
                        }))
                      }
                      onBlur={() =>
                        setDraft((prev) => ({
                          ...prev,
                          mail_daily_quota_limit: parseFiniteIntInRange(
                            prev.mail_daily_quota_limit,
                            200,
                            10,
                            2000,
                          ),
                        }))
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono tabular-nums text-slate-900 focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="mail-rpm-input"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Per-Minute Rate Limit (1–60)
                    </label>
                    <input
                      id="mail-rpm-input"
                      type="number"
                      min={1}
                      max={60}
                      value={Number.isFinite(draft.mail_rate_limit_per_minute) ? draft.mail_rate_limit_per_minute : ''}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          mail_rate_limit_per_minute:
                            e.target.value === '' ? Number.NaN : Number(e.target.value),
                        }))
                      }
                      onBlur={() =>
                        setDraft((prev) => ({
                          ...prev,
                          mail_rate_limit_per_minute: parseFiniteIntInRange(
                            prev.mail_rate_limit_per_minute,
                            5,
                            1,
                            60,
                          ),
                        }))
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono tabular-nums text-slate-900 focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={!overview.mail.configured || verifyingMail}
                      onClick={() => void handleVerifySmtp()}
                      className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                    >
                      {verifyingMail ? 'Testing SMTP...' : 'Test SMTP Connection'}
                    </button>
                    <button
                      type="button"
                      disabled={resettingMail}
                      onClick={() => void handleResetMailLimits()}
                      className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                    >
                      {resettingMail ? 'Resetting...' : 'Reset Quota Counters'}
                    </button>
                  </div>
                  <button
                    type="submit"
                    data-testid="save-server-policy-btn"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60"
                  >
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{saving ? 'Saving Policy...' : 'Save Server Policy'}</span>
                  </button>
                </div>
              </section>
            </form>

            {/* Right column: Runtime + DB Telemetry + Governance Actions */}
            <div className="lg:col-span-5 space-y-6">
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
                  <HardDrive className="h-4 w-4 text-blue-700 shrink-0" aria-hidden="true" />
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    Runtime &amp; Database Telemetry
                  </h2>
                </div>

                <dl className="divide-y divide-slate-100 text-xs">
                  <div className="py-2 flex items-center justify-between gap-4">
                    <dt className="text-slate-500">Supabase Host</dt>
                    <dd className="font-mono text-slate-900 truncate">
                      {overview.supabase.host || 'Unconfigured'}
                    </dd>
                  </div>
                  <div className="py-2 flex items-center justify-between gap-4">
                    <dt className="text-slate-500">Core Schema</dt>
                    <dd
                      className={`font-semibold ${
                        overview.supabase.schema_ready ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {overview.supabase.schema_ready ? 'Ready' : 'Pending SQL setup'}
                    </dd>
                  </div>
                  <div className="py-2 flex items-center justify-between gap-4">
                    <dt className="text-slate-500">Policy Storage</dt>
                    <dd
                      className={`font-semibold ${
                        overview.supabase.settings_table_ready ? 'text-emerald-700' : 'text-slate-700'
                      }`}
                    >
                      {overview.supabase.settings_table_ready
                        ? 'Synced (PostgreSQL)'
                        : overview.runtime.local_settings_persisted
                          ? 'Express File Store'
                          : 'Express Memory'}
                    </dd>
                  </div>
                  <div className="py-2 flex items-center justify-between gap-4">
                    <dt className="text-slate-500">Heap Allocated</dt>
                    <dd className="font-mono text-slate-900 tabular-nums">
                      {overview.runtime.memory_heap_used_mb} / {overview.runtime.memory_heap_total_mb} MB
                    </dd>
                  </div>
                  <div className="py-2 flex items-center justify-between gap-4">
                    <dt className="text-slate-500">Node Runtime</dt>
                    <dd className="font-mono text-slate-900">
                      {overview.runtime.node_version} ({overview.runtime.platform})
                    </dd>
                  </div>
                </dl>

                {dbStats && (
                  <div className="border-t border-slate-200 pt-3 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                      <Database className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                      <span>PostgreSQL Table Counts</span>
                    </div>
                    <dl className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                        <dt className="text-slate-500">Accounts</dt>
                        <dd className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                          {dbStats.total_users}{' '}
                          <span className="font-normal text-slate-500">
                            ({dbStats.admin_count}A · {dbStats.teacher_count}T · {dbStats.student_count}S)
                          </span>
                        </dd>
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                        <dt className="text-slate-500">Classes &amp; Exams</dt>
                        <dd className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                          {dbStats.total_classes} cls · {dbStats.total_exams} exams
                        </dd>
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                        <dt className="text-slate-500">Exam Attempts</dt>
                        <dd className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                          {dbStats.total_attempts}{' '}
                          <span className="font-normal text-slate-500">
                            ({dbStats.in_progress_attempts} live)
                          </span>
                        </dd>
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                        <dt className="text-slate-500">Proctoring Evidence</dt>
                        <dd className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                          {dbStats.total_violations} viol · {dbStats.total_snapshots} snap
                        </dd>
                      </div>
                    </dl>
                    {dbStats.expired_evidence_count > 0 && (
                      <p className="text-[11px] font-mono text-amber-800 pt-1">
                        {dbStats.expired_evidence_count} expired proctoring item(s) ready for
                        retention cleanup.
                      </p>
                    )}
                  </div>
                )}
              </section>

              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
                  <Activity className="h-4 w-4 text-blue-700 shrink-0" aria-hidden="true" />
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    Governance &amp; Session Controls
                  </h2>
                </div>

                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={exportingCsv}
                    onClick={() => void handleExportAuditCsv()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{exportingCsv ? 'Exporting Audit CSV...' : 'Export System Audit Trail (CSV)'}</span>
                  </button>

                  <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3.5 space-y-2.5">
                    <div className="flex items-start gap-2 text-xs text-amber-950">
                      <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                      <div>
                        <p className="font-semibold">Global Student Session Lock Release</p>
                        <p className="text-amber-900 mt-0.5 leading-relaxed">
                          Clears active browser session locks for all students (useful after network
                          outages or maintenance). User accounts and exam submissions are untouched.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="release-all-student-sessions-btn"
                      onClick={() => {
                        setReleaseError(null);
                        setConfirmReleaseAll(true);
                      }}
                      className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-semibold text-amber-900 bg-white border border-amber-300 rounded-lg hover:bg-amber-100"
                    >
                      <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Release All Active Student Sessions</span>
                    </button>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </>
      ) : null}

      <ConfirmActionDialog
        open={confirmReleaseAll}
        title="Release All Active Student Sessions"
        itemLabel="All student accounts with active session locks"
        itemMeta={
          dbStats ? `${dbStats.active_student_sessions} currently active lock(s)` : undefined
        }
        description="Clears active_session_id on all student profiles so students disconnected during maintenance or network interruptions can sign in without manual per-account intervention."
        ackLabel="I confirm clearing active session locks for all students"
        requiredPhrase="RELEASE"
        confirmLabel="Release Sessions"
        tone="warning"
        busy={releasingSessions}
        error={releaseError}
        onCancel={() => {
          setConfirmReleaseAll(false);
          setReleaseError(null);
        }}
        onConfirm={handleRevokeAllStudentSessions}
      />
    </div>
  );
}
