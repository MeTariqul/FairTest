import type {
  EmailDispatchFailure,
  EmailDispatchRecord,
  EmailDispatchStatus,
  EmailDispatchSummary,
} from '../types/index.ts';
import {normalizeEmailAddress, sanitizeHeaderText} from '../utils/mailLogic.ts';

export interface RateLimitCheckResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

export class SlidingWindowLimiter {
  private readonly buckets = new Map<string, number[]>();
  private maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests: number, windowMs: number) {
    this.maxRequests = Math.max(1, Math.floor(maxRequests));
    this.windowMs = windowMs;
  }

  getLimit(): number {
    return this.maxRequests;
  }

  setLimit(maxRequests: number): void {
    this.maxRequests = Math.max(1, Math.floor(maxRequests));
  }

  getActiveCount(nowMs: number = Date.now()): number {
    const cutoff = nowMs - this.windowMs;
    let total = 0;
    for (const [key, timestamps] of this.buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        this.buckets.set(key, active);
        total += active.length;
      }
    }
    return total;
  }

  consume(key: string, nowMs: number = Date.now()): RateLimitCheckResult {
    const cutoff = nowMs - this.windowMs;
    const prev = this.buckets.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= this.maxRequests) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return {
        allowed: false,
        retryAfterSeconds,
        remaining: 0,
      };
    }

    active.push(nowMs);
    this.buckets.set(key, active);
    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: Math.max(0, this.maxRequests - active.length),
    };
  }

  clear(): void {
    this.buckets.clear();
  }
}

interface QuotaEntry {
  timestamp: number;
  units: number;
}

export interface QuotaCheckResult {
  allowed: boolean;
  used: number;
  remaining: number;
  limit: number;
  retryAfterSeconds: number;
}

export class RollingQuotaTracker {
  private readonly ledger = new Map<string, QuotaEntry[]>();
  private maxUnits: number;
  private readonly windowMs: number;

  constructor(maxUnits: number, windowMs: number) {
    this.maxUnits = Math.max(1, Math.floor(maxUnits));
    this.windowMs = windowMs;
  }

  getLimit(): number {
    return this.maxUnits;
  }

  setLimit(maxUnits: number): void {
    this.maxUnits = Math.max(1, Math.floor(maxUnits));
  }

  getTotalUsed(nowMs: number = Date.now()): number {
    const cutoff = nowMs - this.windowMs;
    let total = 0;
    for (const [key, entries] of this.ledger.entries()) {
      const active = entries.filter((entry) => entry.timestamp > cutoff);
      if (active.length === 0) {
        this.ledger.delete(key);
      } else {
        this.ledger.set(key, active);
        total += active.reduce((sum, entry) => sum + entry.units, 0);
      }
    }
    return total;
  }

  consume(key: string, units: number, nowMs: number = Date.now()): QuotaCheckResult {
    const requested = Math.max(0, Math.floor(units));
    const cutoff = nowMs - this.windowMs;
    const active = (this.ledger.get(key) ?? []).filter((entry) => entry.timestamp > cutoff);
    const used = active.reduce((sum, entry) => sum + entry.units, 0);

    if (used + requested > this.maxUnits) {
      this.ledger.set(key, active);
      const oldest = active[0]?.timestamp ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return {
        allowed: false,
        used,
        remaining: Math.max(0, this.maxUnits - used),
        limit: this.maxUnits,
        retryAfterSeconds,
      };
    }

    if (requested > 0) {
      active.push({timestamp: nowMs, units: requested});
    }
    this.ledger.set(key, active);
    const nextUsed = used + requested;
    return {
      allowed: true,
      used: nextUsed,
      remaining: Math.max(0, this.maxUnits - nextUsed),
      limit: this.maxUnits,
      retryAfterSeconds: 0,
    };
  }

  clear(): void {
    this.ledger.clear();
  }
}

export function validateTeacherMailRecipients(
  allowedEmails: Iterable<string>,
  toRecipients: string[],
  ccRecipients: string[] = [],
): {allowed: true} | {allowed: false; unauthorized: string[]} {
  const allowedSet = new Set<string>();
  for (const email of allowedEmails) {
    const clean = normalizeEmailAddress(email);
    if (clean) allowedSet.add(clean);
  }

  const unauthorized: string[] = [];
  for (const raw of [...toRecipients, ...ccRecipients]) {
    const clean = normalizeEmailAddress(raw);
    if (!clean) continue;
    if (!allowedSet.has(clean) && !unauthorized.includes(clean)) {
      unauthorized.push(clean);
    }
  }

  if (unauthorized.length > 0) {
    return {allowed: false, unauthorized};
  }
  return {allowed: true};
}

const VALID_DISPATCH_STATUSES: ReadonlySet<EmailDispatchStatus> = new Set([
  'sent',
  'partial',
  'failed',
  'blocked',
]);

export function normalizeDispatchRecord(raw: unknown): EmailDispatchRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = sanitizeHeaderText(String(obj.id || ''), 80);
  const createdAt = sanitizeHeaderText(String(obj.created_at || ''), 40);
  const statusRaw = String(obj.status || '') as EmailDispatchStatus;
  if (!id || !createdAt || !VALID_DISPATCH_STATUSES.has(statusRaw)) {
    return null;
  }

  const recipientsPreview = Array.isArray(obj.recipients_preview)
    ? obj.recipients_preview
        .map((v) => normalizeEmailAddress(String(v || '')))
        .filter(Boolean)
        .slice(0, 10)
    : [];

  const failures: EmailDispatchFailure[] | undefined = Array.isArray(obj.failures)
    ? obj.failures
        .slice(0, 10)
        .map((item) => {
          const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
          return {
            recipient: normalizeEmailAddress(String(entry.recipient || '')) || 'unknown',
            error: sanitizeHeaderText(String(entry.error || 'Delivery failed'), 240),
          };
        })
    : undefined;

  const recipientsCount = Math.max(0, Math.floor(Number(obj.recipients_count ?? 0) || 0));
  const sentCount = Math.max(0, Math.floor(Number(obj.sent_count ?? 0) || 0));
  const failedCount = Math.max(0, Math.floor(Number(obj.failed_count ?? 0) || 0));
  const ccCount = Math.max(0, Math.floor(Number(obj.cc_count ?? 0) || 0));

  return {
    id,
    created_at: createdAt,
    status: statusRaw,
    actor_id: sanitizeHeaderText(String(obj.actor_id || ''), 80),
    actor_name: sanitizeHeaderText(String(obj.actor_name || 'Instructor'), 100),
    actor_email: normalizeEmailAddress(String(obj.actor_email || '')),
    actor_role: obj.actor_role === 'admin' ? 'admin' : 'teacher',
    sender_name: sanitizeHeaderText(String(obj.sender_name || 'FairTest'), 80),
    from_email: normalizeEmailAddress(String(obj.from_email || '')),
    subject: sanitizeHeaderText(String(obj.subject || '(No subject)'), 200),
    category: sanitizeHeaderText(String(obj.category || 'custom'), 40),
    priority: obj.priority === 'high' ? 'high' : 'normal',
    delivery_mode:
      obj.delivery_mode === 'bcc' || obj.delivery_mode === 'to'
        ? obj.delivery_mode
        : 'individual',
    recipients_count: recipientsCount,
    sent_count: sentCount,
    failed_count: failedCount,
    recipients_preview: recipientsPreview,
    cc_count: ccCount,
    smtp_host: sanitizeHeaderText(String(obj.smtp_host || 'smtp'), 120),
    message_id:
      typeof obj.message_id === 'string' && obj.message_id.trim()
        ? sanitizeHeaderText(obj.message_id, 160)
        : null,
    error_message:
      typeof obj.error_message === 'string' && obj.error_message.trim()
        ? sanitizeHeaderText(obj.error_message, 320)
        : null,
    failures: failures && failures.length > 0 ? failures : undefined,
  };
}

export function buildEmailDispatchRecord(
  input: Omit<EmailDispatchRecord, 'id' | 'created_at'> & {
    id?: string;
    created_at?: string;
  },
): EmailDispatchRecord {
  const id =
    sanitizeHeaderText(input.id || '', 80) ||
    `mail_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const created_at = input.created_at || new Date().toISOString();
  return (
    normalizeDispatchRecord({
      ...input,
      id,
      created_at,
    }) ?? {
      id,
      created_at,
      status: input.status,
      actor_id: sanitizeHeaderText(input.actor_id, 80),
      actor_name: sanitizeHeaderText(input.actor_name, 100) || 'Instructor',
      actor_email: normalizeEmailAddress(input.actor_email),
      actor_role: input.actor_role,
      sender_name: sanitizeHeaderText(input.sender_name, 80) || 'FairTest',
      from_email: normalizeEmailAddress(input.from_email),
      subject: sanitizeHeaderText(input.subject, 200) || '(No subject)',
      category: sanitizeHeaderText(input.category, 40) || 'custom',
      priority: input.priority === 'high' ? 'high' : 'normal',
      delivery_mode: input.delivery_mode,
      recipients_count: Math.max(0, Math.floor(input.recipients_count)),
      sent_count: Math.max(0, Math.floor(input.sent_count)),
      failed_count: Math.max(0, Math.floor(input.failed_count)),
      recipients_preview: (input.recipients_preview || []).slice(0, 10),
      cc_count: Math.max(0, Math.floor(input.cc_count)),
      smtp_host: sanitizeHeaderText(input.smtp_host, 120) || 'smtp',
      message_id: input.message_id ?? null,
      error_message: input.error_message ?? null,
      failures: input.failures?.slice(0, 10),
    }
  );
}

export function computeEmailDispatchSummary(
  records: readonly EmailDispatchRecord[],
): EmailDispatchSummary {
  const summary: EmailDispatchSummary = {
    total_dispatches: records.length,
    sent_dispatches: 0,
    partial_dispatches: 0,
    failed_dispatches: 0,
    blocked_dispatches: 0,
    total_recipients_sent: 0,
    total_recipients_failed: 0,
  };

  for (const r of records) {
    if (r.status === 'sent') summary.sent_dispatches += 1;
    else if (r.status === 'partial') summary.partial_dispatches += 1;
    else if (r.status === 'failed') summary.failed_dispatches += 1;
    else if (r.status === 'blocked') summary.blocked_dispatches += 1;

    summary.total_recipients_sent += Math.max(0, r.sent_count);
    summary.total_recipients_failed += Math.max(0, r.failed_count);
  }

  return summary;
}

export function filterEmailDispatchLogs(
  records: readonly EmailDispatchRecord[],
  searchQuery = '',
  statusFilter: 'all' | EmailDispatchStatus = 'all',
): EmailDispatchRecord[] {
  const q = String(searchQuery || '')
    .trim()
    .toLowerCase();
  return records.filter((r) => {
    if (statusFilter !== 'all' && r.status !== statusFilter) {
      return false;
    }
    if (!q) return true;
    return (
      r.subject.toLowerCase().includes(q) ||
      r.sender_name.toLowerCase().includes(q) ||
      r.from_email.toLowerCase().includes(q) ||
      r.actor_name.toLowerCase().includes(q) ||
      r.actor_email.toLowerCase().includes(q) ||
      r.category.toLowerCase().includes(q) ||
      (r.error_message || '').toLowerCase().includes(q) ||
      (r.message_id || '').toLowerCase().includes(q) ||
      r.recipients_preview.some((email) => email.toLowerCase().includes(q))
    );
  });
}

export class EmailDispatchLogStore {
  private entries: EmailDispatchRecord[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 500) {
    this.maxEntries = Math.max(10, Math.floor(maxEntries));
  }

  hydrate(rawList: unknown): number {
    if (!Array.isArray(rawList)) return 0;
    const valid: EmailDispatchRecord[] = [];
    for (const item of rawList) {
      const normalized = normalizeDispatchRecord(item);
      if (normalized) valid.push(normalized);
      if (valid.length >= this.maxEntries) break;
    }
    this.entries = valid;
    return valid.length;
  }

  record(
    input: Omit<EmailDispatchRecord, 'id' | 'created_at'> & {
      id?: string;
      created_at?: string;
    },
  ): EmailDispatchRecord {
    const entry = buildEmailDispatchRecord(input);
    this.entries.unshift(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.length = this.maxEntries;
    }
    return entry;
  }

  list(options?: {
    search?: string;
    status?: 'all' | EmailDispatchStatus;
    limit?: number;
  }): {
    logs: EmailDispatchRecord[];
    summary: EmailDispatchSummary;
    total: number;
  } {
    const filtered = filterEmailDispatchLogs(
      this.entries,
      options?.search || '',
      options?.status || 'all',
    );
    const limit = Math.max(1, Math.min(this.maxEntries, Math.floor(options?.limit ?? 200)));
    return {
      logs: filtered.slice(0, limit),
      summary: computeEmailDispatchSummary(this.entries),
      total: filtered.length,
    };
  }

  summary(): EmailDispatchSummary {
    return computeEmailDispatchSummary(this.entries);
  }

  serialize(): EmailDispatchRecord[] {
    return [...this.entries];
  }
}
