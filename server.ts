import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createClient } from '@supabase/supabase-js';
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import nodemailer from 'nodemailer';
import {
  buildFormattedCustomEmail,
  formatSmtpFromHeader,
  isValidEmailAddress,
  maskEmailAddress,
  normalizeEmailAddress,
  parseRecipientEmailList,
  resolveSenderNameForSubject,
  sanitizeHeaderText,
  type CustomMailCategory,
  type MailDeliveryMode,
  type MailPriority,
} from './src/utils/mailLogic.ts';
import {
  EmailDispatchLogStore,
  RollingQuotaTracker,
  SlidingWindowLimiter,
  validateTeacherMailRecipients,
} from './src/security/mailSecurity.ts';
import {resolvePreferredLandingPath} from './src/utils/preferences.ts';
import {resolveHtmlEntryForPath} from './src/utils/router.ts';
import {
  clampServerSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
  toPublicServerPolicy,
} from './src/utils/rbac.ts';
import type {
  EmailDispatchStatus,
  PublicServerPolicy,
  ServerSettings,
  UserPreferences,
  UserRole,
} from './src/types/index.ts';

const PORT = Number(process.env.PORT || 3000);
const SERVER_STARTED_AT_ISO = new Date().toISOString();

const SERVER_SETTINGS_FILE_CANDIDATES = [
  path.resolve(process.cwd(), '.fairtest-server-settings.json'),
  path.join(os.tmpdir(), 'fairtest-server-settings.json'),
];

function findExistingServerSettingsFile(): string | null {
  for (const filePath of SERVER_SETTINGS_FILE_CANDIDATES) {
    try {
      if (fs.existsSync(filePath)) return filePath;
    } catch {
      // Ignore permission errors
    }
  }
  return null;
}

function loadLocalServerSettings(): {settings: ServerSettings; fromFile: boolean} {
  for (const filePath of SERVER_SETTINGS_FILE_CANDIDATES) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
      const clamped = clampServerSettingsPatch(raw, {
        ...DEFAULT_SERVER_SETTINGS,
        updated_at: SERVER_STARTED_AT_ISO,
      });
      if (clamped.ok) {
        return {
          settings: {
            ...clamped.next,
            updated_at:
              typeof raw.updated_at === 'string' && raw.updated_at.trim()
                ? raw.updated_at
                : clamped.next.updated_at,
          },
          fromFile: true,
        };
      }
    } catch {
      // Ignore unreadable or corrupt settings file
    }
  }
  return {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      updated_at: SERVER_STARTED_AT_ISO,
    },
    fromFile: false,
  };
}

function saveLocalServerSettings(settings: ServerSettings): boolean {
  const payload = JSON.stringify(settings, null, 2);
  for (const filePath of SERVER_SETTINGS_FILE_CANDIDATES) {
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, filePath);
      return true;
    } catch {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
  return false;
}

const initialLocalSettings = loadLocalServerSettings();
let runtimeServerSettings: ServerSettings = initialLocalSettings.settings;
let localSettingsPersisted = initialLocalSettings.fromFile;

const mailUserRateLimiter = new SlidingWindowLimiter(
  runtimeServerSettings.mail_rate_limit_per_minute,
  60_000,
);
const mailIpRateLimiter = new SlidingWindowLimiter(15, 60_000);
const mailDailyQuotaTracker = new RollingQuotaTracker(
  runtimeServerSettings.mail_daily_quota_limit,
  24 * 60 * 60_000,
);

const MAIL_LOGS_FILE_CANDIDATES = [
  path.resolve(process.cwd(), '.fairtest-mail-logs.json'),
  path.join(os.tmpdir(), 'fairtest-mail-logs.json'),
];

const mailDispatchLogStore = new EmailDispatchLogStore(500);

function loadLocalMailLogs(): void {
  for (const filePath of MAIL_LOGS_FILE_CANDIDATES) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
      if (mailDispatchLogStore.hydrate(parsed) > 0) return;
    } catch {
      // Ignore corrupt or unreadable mail log file
    }
  }
}

function saveLocalMailLogs(): boolean {
  const payload = JSON.stringify(mailDispatchLogStore.serialize(), null, 2);
  for (const filePath of MAIL_LOGS_FILE_CANDIDATES) {
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, filePath);
      return true;
    } catch {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
  return false;
}

loadLocalMailLogs();

function recordEmailDispatch(
  entry: Parameters<EmailDispatchLogStore['record']>[0],
): void {
  mailDispatchLogStore.record(entry);
  saveLocalMailLogs();
}

interface VerifiedInstructor {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'teacher';
  token: string;
}

interface MailServerConfig {
  configured: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  fromEmail: string;
  fromName: string;
}

function readMailServerConfig(): MailServerConfig {
  const host = sanitizeHeaderText(process.env.EMAIL_HOST || '', 120);
  const parsedPort = Number.parseInt(String(process.env.EMAIL_PORT || '587'), 10);
  const port = Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 587;
  const secure = port === 465;
  const user = String(process.env.EMAIL_HOST_USER || '').trim();
  const pass = String(process.env.EMAIL_HOST_PASSWORD || '').trim();
  const rawFromEmail = normalizeEmailAddress(process.env.DEFAULT_FROM_EMAIL || '');
  const fromEmail = isValidEmailAddress(rawFromEmail)
    ? rawFromEmail
    : isValidEmailAddress(user)
      ? normalizeEmailAddress(user)
      : '';
  const fromName = sanitizeHeaderText(
    runtimeServerSettings.portal_title || 'FairTest',
    80,
  );
  return {
    configured: Boolean(host && user && pass.length >= 8 && isValidEmailAddress(fromEmail)),
    host,
    port,
    secure,
    user,
    pass,
    fromEmail,
    fromName,
  };
}

function createSmtpTransporter(mailCfg: MailServerConfig) {
  return nodemailer.createTransport({
    host: mailCfg.host,
    port: mailCfg.port,
    secure: mailCfg.secure,
    requireTLS: !mailCfg.secure && mailCfg.port === 587,
    connectionTimeout: 6000,
    greetingTimeout: 6000,
    auth: {
      user: mailCfg.user,
      pass: mailCfg.pass,
    },
  });
}

async function verifySupabaseRole(
  req: express.Request,
  cfg: PublicSupabaseConfig,
  allowedRoles: Array<'admin' | 'teacher'>,
): Promise<{ok: true; instructor: VerifiedInstructor} | {ok: false; status: number; message: string}> {
  const authHeader = String(req.headers.authorization || '').trim();
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return {ok: false, status: 401, message: 'Authentication token required.'};
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return {ok: false, status: 401, message: 'Authentication token required.'};
  }

  const origin = resolveSupabaseOrigin(cfg.url);
  if (!origin || !cfg.publicKey) {
    return {ok: false, status: 503, message: 'Supabase authentication is not configured on the server.'};
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const userRes = await fetch(`${origin}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: cfg.publicKey,
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!userRes.ok) {
      return {ok: false, status: 401, message: 'Invalid or expired session token.'};
    }
    const authUser = (await userRes.json()) as {id?: string; email?: string};
    if (!authUser?.id) {
      return {ok: false, status: 401, message: 'Invalid user session.'};
    }

    const profRes = await fetch(
      `${origin}/rest/v1/profiles?id=eq.${encodeURIComponent(authUser.id)}&select=id,name,role&limit=1`,
      {
        method: 'GET',
        headers: {
          apikey: cfg.publicKey,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      },
    );
    if (!profRes.ok) {
      return {ok: false, status: 403, message: 'Unable to verify account permissions.'};
    }
    const profiles = (await profRes.json()) as Array<{id?: string; name?: string; role?: string}>;
    const profile = profiles?.[0];
    if (!profile || (profile.role !== 'admin' && profile.role !== 'teacher')) {
      return {
        ok: false,
        status: 403,
        message: allowedRoles.includes('teacher')
          ? 'Only administrators and teachers can access this resource.'
          : 'Administrator access required.',
      };
    }
    if (!allowedRoles.includes(profile.role)) {
      return {ok: false, status: 403, message: 'Administrator access required.'};
    }

    return {
      ok: true,
      instructor: {
        id: String(profile.id || authUser.id),
        email: normalizeEmailAddress(authUser.email || ''),
        name: sanitizeHeaderText(profile.name || authUser.email || 'Instructor', 100),
        role: profile.role,
        token,
      },
    };
  } catch {
    return {ok: false, status: 502, message: 'Failed to verify authentication with Supabase.'};
  } finally {
    clearTimeout(timer);
  }
}

async function verifySupabaseInstructor(
  req: express.Request,
  cfg: PublicSupabaseConfig,
) {
  return verifySupabaseRole(req, cfg, ['admin', 'teacher']);
}

async function verifySupabaseAdmin(
  req: express.Request,
  cfg: PublicSupabaseConfig,
) {
  return verifySupabaseRole(req, cfg, ['admin']);
}

async function fetchAllowedTeacherRecipientEmails(
  cfg: PublicSupabaseConfig,
  instructor: VerifiedInstructor,
): Promise<{ok: true; emails: Set<string>} | {ok: false; status: number; message: string}> {
  const origin = resolveSupabaseOrigin(cfg.url);
  if (!origin || !cfg.publicKey) {
    return {ok: false, status: 503, message: 'Supabase is not configured on the server.'};
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const allowed = new Set<string>();
    if (isValidEmailAddress(instructor.email)) {
      allowed.add(instructor.email);
    }

    const rpcRes = await fetch(`${origin}/rest/v1/rpc/list_owned_recipient_emails`, {
      method: 'POST',
      headers: {
        apikey: cfg.publicKey,
        Authorization: `Bearer ${instructor.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: '{}',
      signal: controller.signal,
    });

    if (rpcRes.ok) {
      const rows = (await rpcRes.json()) as Array<{email?: unknown}>;
      for (const row of rows || []) {
        const clean = normalizeEmailAddress(String(row?.email || ''));
        if (isValidEmailAddress(clean)) {
          allowed.add(clean);
        }
      }
      return {ok: true, emails: allowed};
    }

    const errText = await rpcRes.text();
    if (rpcRes.status === 404 || errText.includes('PGRST202')) {
      const attRes = await fetch(`${origin}/rest/v1/attempts?select=student_email`, {
        method: 'GET',
        headers: {
          apikey: cfg.publicKey,
          Authorization: `Bearer ${instructor.token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (attRes.ok) {
        const attRows = (await attRes.json()) as Array<{student_email?: unknown}>;
        for (const row of attRows || []) {
          const clean = normalizeEmailAddress(String(row?.student_email || ''));
          if (isValidEmailAddress(clean)) {
            allowed.add(clean);
          }
        }
        return {ok: true, emails: allowed};
      }
    }

    return {
      ok: false,
      status: 502,
      message: 'Unable to verify recipient enrollment authorization.',
    };
  } catch {
    return {
      ok: false,
      status: 502,
      message: 'Failed to verify recipient authorization with Supabase.',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function recordServerAuditLog(
  cfg: PublicSupabaseConfig,
  instructor: VerifiedInstructor,
  action: string,
  targetType: string,
  targetId: string,
  detail: string,
): Promise<void> {
  const origin = resolveSupabaseOrigin(cfg.url);
  if (!origin || !cfg.publicKey) return;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const id = `log_${crypto.randomBytes(8).toString('hex')}`;
    await fetch(`${origin}/rest/v1/audit_logs`, {
      method: 'POST',
      headers: {
        apikey: cfg.publicKey,
        Authorization: `Bearer ${instructor.token}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        id,
        actor_id: instructor.id,
        actor_name: instructor.name.slice(0, 100),
        actor_role: instructor.role,
        action: action.slice(0, 80),
        target_type: targetType.slice(0, 60),
        target_id: targetId.slice(0, 120),
        detail: detail.slice(0, 600),
        prev_hash: 'SERVER_ACTION',
        entry_hash: crypto.createHash('sha256').update(`${id}:${instructor.id}:${detail}`).digest('hex'),
        created_at: new Date().toISOString(),
      }),
      signal: controller.signal,
    });
  } catch {
    // Non-blocking audit log write
  } finally {
    clearTimeout(timer);
  }
}

function applyServerRuntimeLimits(settings: ServerSettings): void {
  runtimeServerSettings = settings;
  mailUserRateLimiter.setLimit(settings.mail_rate_limit_per_minute);
  mailDailyQuotaTracker.setLimit(settings.mail_daily_quota_limit);
}

async function fetchPublicPolicyFromSupabase(
  cfg: PublicSupabaseConfig,
): Promise<PublicServerPolicy | null> {
  const origin = resolveSupabaseOrigin(cfg.url);
  if (!origin || !cfg.publicKey) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const headers: Record<string, string> = {
      apikey: cfg.publicKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (cfg.publicKey.startsWith('eyJ')) {
      headers.Authorization = `Bearer ${cfg.publicKey}`;
    }
    const res = await fetch(`${origin}/rest/v1/rpc/get_public_server_policy`, {
      method: 'POST',
      headers,
      body: '{}',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return null;
    const merged = clampServerSettingsPatch(raw, runtimeServerSettings);
    if (merged.ok) {
      runtimeServerSettings = {
        ...runtimeServerSettings,
        ...toPublicServerPolicy(merged.next),
      };
      return toPublicServerPolicy(merged.next);
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function syncAdminSettingsFromSupabase(
  cfg: PublicSupabaseConfig,
  adminToken: string,
): Promise<{settingsTableReady: boolean}> {
  const origin = resolveSupabaseOrigin(cfg.url);
  if (!origin || !cfg.publicKey) return {settingsTableReady: false};

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${origin}/rest/v1/system_settings?id=eq.global&select=*&limit=1`, {
      method: 'GET',
      headers: {
        apikey: cfg.publicKey,
        Authorization: `Bearer ${adminToken}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) return {settingsTableReady: false};
    const rows = (await res.json()) as Array<Record<string, unknown>>;
    const row = rows?.[0];
    if (!row) return {settingsTableReady: true};

    const hasDbEditor = row.updated_by !== null && row.updated_by !== undefined;
    if (hasDbEditor || !findExistingServerSettingsFile()) {
      const clamped = clampServerSettingsPatch(row, runtimeServerSettings);
      if (clamped.ok) {
        const nextSettings: ServerSettings = {
          ...clamped.next,
          updated_at: typeof row.updated_at === 'string' ? row.updated_at : clamped.next.updated_at,
        };
        applyServerRuntimeLimits(nextSettings);
        localSettingsPersisted = saveLocalServerSettings(nextSettings) || localSettingsPersisted;
      }
    }
    return {settingsTableReady: true};
  } catch {
    return {settingsTableReady: false};
  } finally {
    clearTimeout(timer);
  }
}

async function persistAdminSettingsToSupabase(
  cfg: PublicSupabaseConfig,
  admin: VerifiedInstructor,
  nextSettings: ServerSettings,
): Promise<boolean> {
  const origin = resolveSupabaseOrigin(cfg.url);
  if (!origin || !cfg.publicKey) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const corePayload = {
      id: 'global',
      maintenance_mode: nextSettings.maintenance_mode,
      maintenance_message: nextSettings.maintenance_message,
      allow_public_registration: nextSettings.allow_public_registration,
      allow_teacher_requests: nextSettings.allow_teacher_requests,
      enforce_single_student_session: nextSettings.enforce_single_student_session,
      evidence_retention_days: nextSettings.evidence_retention_days,
      mail_daily_quota_limit: nextSettings.mail_daily_quota_limit,
      mail_rate_limit_per_minute: nextSettings.mail_rate_limit_per_minute,
      updated_by: admin.id,
      updated_at: nextSettings.updated_at,
    };
    const extendedPayload = {
      ...corePayload,
      portal_title: nextSettings.portal_title,
      support_email: nextSettings.support_email,
      announcement_banner: nextSettings.announcement_banner,
      accent_theme: nextSettings.accent_theme,
      max_exam_duration_minutes: nextSettings.max_exam_duration_minutes,
      default_passing_percentage: nextSettings.default_passing_percentage,
      idle_timeout_minutes: nextSettings.idle_timeout_minutes,
      enforce_exam_io_lockdown: nextSettings.enforce_exam_io_lockdown,
      require_student_face_verification: nextSettings.require_student_face_verification,
      allow_demo_seeding: nextSettings.allow_demo_seeding,
    };
    const headers = {
      apikey: cfg.publicKey,
      Authorization: `Bearer ${admin.token}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    };

    const res = await fetch(`${origin}/rest/v1/system_settings`, {
      method: 'POST',
      headers,
      body: JSON.stringify(extendedPayload),
      signal: controller.signal,
    });
    if (res.ok) return true;

    // Graceful fallback if remote Supabase has not executed migration 0007 yet
    if (res.status === 400 || res.status === 404) {
      const fallbackRes = await fetch(`${origin}/rest/v1/system_settings`, {
        method: 'POST',
        headers,
        body: JSON.stringify(corePayload),
        signal: controller.signal,
      });
      return fallbackRes.ok;
    }
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

interface PublicSupabaseConfig {
  url: string;
  publicKey: string;
}

function readPublicSupabaseConfig(): PublicSupabaseConfig {
  let fileUrl = '';
  let fileKey = '';
  try {
    const cfgPath = path.resolve(process.cwd(), 'supabase-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        url?: string;
        anonKey?: string;
        publishableKey?: string;
      };
      fileUrl = (parsed.url || '').trim();
      fileKey = (parsed.anonKey || parsed.publishableKey || '').trim();
    }
  } catch {
    // Ignore invalid JSON
  }

  const url = (
    process.env.VITE_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    fileUrl
  ).trim();
  const publicKey = (
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    fileKey
  ).trim();

  return {url, publicKey};
}

function resolveSupabaseOrigin(rawUrl: string): string {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin;
    }
    return '';
  } catch {
    return '';
  }
}

async function checkSupabaseSchemaReady(cfg: PublicSupabaseConfig): Promise<boolean> {
  const origin = resolveSupabaseOrigin(cfg.url);
  if (!origin || !cfg.publicKey) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const headers: Record<string, string> = {
      apikey: cfg.publicKey,
      Accept: 'application/json',
    };
    if (cfg.publicKey.startsWith('eyJ')) {
      headers.Authorization = `Bearer ${cfg.publicKey}`;
    }
    const response = await fetch(`${origin}/rest/v1/profiles?select=id&limit=1`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (response.ok) return true;
    const text = await response.text();
    if (text.includes('PGRST205') || text.includes('schema cache')) {
      return false;
    }
    return response.status === 401 || response.status === 403;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const JWT_EXPIRES = '7d';

function generateToken(payload: { sub: string; email: string; role: string }): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
}

function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

function generateSecureToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

async function sendAuthEmail(to: string, subject: string, message: string): Promise<void> {
  const mailCfg = readMailServerConfig();
  if (!mailCfg.configured) return;
  try {
    const transporter = createSmtpTransporter(mailCfg);
    await transporter.sendMail({
      from: formatSmtpFromHeader(mailCfg.fromName, mailCfg.fromEmail),
      to,
      subject,
      text: message,
    });
  } catch {
    // Non-blocking
  }
}

async function bootstrap() {
  const app = express();
  app.disable('x-powered-by');
  const distDir = path.resolve(process.cwd(), 'dist');
  const hasDist = fs.existsSync(path.join(distDir, 'index.html'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (hasDist && process.env.npm_lifecycle_event !== 'dev' && process.env.NODE_ENV !== 'development');

  const supabaseCfg = readPublicSupabaseConfig();
  const supabaseOrigin = resolveSupabaseOrigin(supabaseCfg.url);
  const supabaseWsOrigin = supabaseOrigin ? supabaseOrigin.replace(/^http/, 'ws') : '';
  const supabaseConnectHosts = [
    'https://*.supabase.co',
    'wss://*.supabase.co',
    supabaseOrigin,
    supabaseWsOrigin,
  ]
    .filter(Boolean)
    .join(' ');

  const imgHosts = [
    "'self'",
    'blob:',
    'data:',
    'https://*.supabase.co',
    supabaseOrigin,
  ]
    .filter(Boolean)
    .join(' ');

  const frameHosts = ["'self'", 'https://*.supabase.co', supabaseOrigin]
    .filter(Boolean)
    .join(' ');

  const cspHeader = isProd
    ? `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src ${imgHosts}; media-src 'self' blob:; connect-src 'self' ${supabaseConnectHosts}; frame-src ${frameHosts}; worker-src 'self' blob:; object-src 'none'; form-action 'self'; frame-ancestors 'self'; base-uri 'self'`
    : `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src ${imgHosts}; media-src 'self' blob:; connect-src 'self' ws: wss: ${supabaseConnectHosts}; frame-src ${frameHosts}; worker-src 'self' blob:; object-src 'none'; form-action 'self'; frame-ancestors 'self'; base-uri 'self'`;

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(self), microphone=(), geolocation=(), usb=(), serial=(), hid=(), display-capture=(), payment=(), interest-cohort=()',
    );
    res.setHeader('Content-Security-Policy', cspHeader);
    if ((req.headers['x-forwarded-proto'] || '').toString().toLowerCase() === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use('/api', express.json({limit: '1mb'}));

  app.get('/api/health', async (_req, res) => {
    const liveCfg = readPublicSupabaseConfig();
    const configured = Boolean(resolveSupabaseOrigin(liveCfg.url) && liveCfg.publicKey);
    const schemaReady = configured ? await checkSupabaseSchemaReady(liveCfg) : false;
    let supabaseHost = '';
    try {
      if (liveCfg.url) supabaseHost = new URL(liveCfg.url).host;
    } catch {
      supabaseHost = '';
    }
    res.json({
      ok: true,
      service: 'fairtest-web',
      supabase_configured: configured,
      supabase_schema_ready: schemaReady,
      supabase_host: supabaseHost,
      timestamp: new Date().toISOString(),
    });
  });

  // --- Custom Auth Routes (no Supabase Auth) ---------------------------------
  app.post('/api/auth/register', async (req, res) => {
    try {
      const { name, email, password, role } = req.body as { name?: string; email?: string; password?: string; role?: 'student' | 'teacher' };
      if (!name || !email || !password) {
        return res.status(400).json({ ok: false, error: 'name, email, password required' });
      }
      if (password.length < 8) {
        return res.status(400).json({ ok: false, error: 'Password must be at least 8 characters' });
      }
      const cleanEmail = email.trim().toLowerCase();
      const cleanName = name.trim();
      const userRole = role === 'teacher' ? 'teacher' : 'student';

      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!supabaseUrl || !serviceKey) {
        return res.status(503).json({ ok: false, error: 'Server not configured for auth' });
      }
      const supabaseAdmin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

      const { data: existing } = await supabaseAdmin.from('profiles').select('id').eq('id', cleanEmail).maybeSingle();
      if (existing) return res.status(409).json({ ok: false, error: 'Account already exists' });

      // Create user in Supabase Auth first (required for FK constraint on profiles)
      const { data: authUser, error: authErr } = await supabaseAdmin.auth.admin.createUser({
        email: cleanEmail,
        password: password,
        email_confirm: false, // we'll handle verification via custom flow
        user_metadata: { full_name: cleanName, requested_role: userRole },
      });

      if (authErr || !authUser?.user) {
        console.error('Auth user creation failed:', authErr);
        return res.status(500).json({ ok: false, error: 'Failed to create user account' });
      }

      const userId = authUser.user.id;
      const passwordHash = await hashPassword(password);
      const verifyToken = generateSecureToken();
      const now = new Date().toISOString();

      const { error } = await supabaseAdmin.from('profiles').insert({
        id: userId,
        name: cleanName,
        role: userRole,
        email: cleanEmail,
        email_verified: false,
        password_hash: passwordHash,
        verify_token: verifyToken,
        verify_token_expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        created_at: now,
        updated_at: now,
      });

      if (error) {
        // Cleanup: delete auth user if profile insert fails
        await supabaseAdmin.auth.admin.deleteUser(userId);
        return res.status(500).json({ ok: false, error: error.message });
      }

      const baseUrl = process.env.VITE_APP_URL || 'https://www.fairtest.tech';
      const verifyUrl = `${baseUrl}/verify-email?token=${verifyToken}`;
      await sendAuthEmail(cleanEmail, 'Verify your FairTest account', `Welcome to FairTest!\n\nClick to verify your email:\n${verifyUrl}\n\nExpires in 24 hours.`);

      return res.status(201).json({ ok: true, message: 'Check your email to verify your account', user: { id: userId, email: cleanEmail, name: cleanName, role: userRole, email_verified: false } });
    } catch (err) {
      console.error('Register error:', err);
      return res.status(500).json({ ok: false, error: 'Registration failed' });
    }
  });

  app.post('/api/auth/verify-email', async (req, res) => {
    try {
      const { token } = req.body as { token?: string };
      if (!token) return res.status(400).json({ ok: false, error: 'token required' });

      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!supabaseUrl || !serviceKey) return res.status(503).json({ ok: false, error: 'Server not configured' });
      const supabaseAdmin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

      const { data: user, error } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('verify_token', token)
        .gt('verify_token_expires', new Date().toISOString())
        .maybeSingle();

      if (error || !user) return res.status(400).json({ ok: false, error: 'Invalid or expired verification token' });

      await supabaseAdmin
        .from('profiles')
        .update({ email_verified: true, verify_token: null, verify_token_expires: null, updated_at: new Date().toISOString() })
        .eq('id', user.id);

      return res.json({ ok: true, user: { id: user.id, email: user.email, name: user.name, role: user.role, email_verified: true, face_registered: user.face_registered, created_at: user.created_at }, message: 'Email verified successfully' });
    } catch (err) {
      return res.status(500).json({ ok: false, error: 'Verification failed' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      if (!email || !password) return res.status(400).json({ ok: false, error: 'email and password required' });

      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!supabaseUrl || !serviceKey) return res.status(503).json({ ok: false, error: 'Server not configured' });
      const supabaseAdmin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

      const cleanEmail = email.trim().toLowerCase();
      
      // Find user by email (profiles.id is UUID from auth.users, need to query by email)
      const { data: user, error } = await supabaseAdmin.from('profiles').select('*').eq('email', cleanEmail).maybeSingle();
      if (error || !user) return res.status(401).json({ ok: false, error: 'Invalid credentials' });

      const valid = await verifyPassword(password, user.password_hash || '');
      if (!valid) return res.status(401).json({ ok: false, error: 'Invalid credentials' });

      if (!user.email_verified) return res.status(403).json({ ok: false, error: 'Please verify your email first' });

      const token = generateToken({ sub: user.id, email: user.email, role: user.role });
      return res.json({ ok: true, user: { id: user.id, email: user.email, name: user.name, role: user.role, email_verified: user.email_verified, face_registered: user.face_registered, created_at: user.created_at }, token });
    } catch (err) {
      return res.status(500).json({ ok: false, error: 'Login failed' });
    }
  });

  app.post('/api/auth/password-reset', async (req, res) => {
    try {
      const { email } = req.body as { email?: string };
      if (!email) return res.status(400).json({ ok: false, error: 'email required' });

      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!supabaseUrl || !serviceKey) return res.status(503).json({ ok: false, error: 'Server not configured' });
      const supabaseAdmin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

      const cleanEmail = email.trim().toLowerCase();
      const { data: user } = await supabaseAdmin.from('profiles').select('id, name').eq('id', cleanEmail).maybeSingle();
      if (!user) return res.json({ ok: true, message: 'If account exists, reset email sent' });

      const resetToken = generateSecureToken();
      await supabaseAdmin
        .from('profiles')
        .update({ reset_token: resetToken, reset_token_expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(), updated_at: new Date().toISOString() })
        .eq('id', user.id);

      const baseUrl = process.env.VITE_APP_URL || 'https://www.fairtest.tech';
      const resetUrl = `${baseUrl}/reset-password?token=${resetToken}`;
      await sendAuthEmail(cleanEmail, 'Reset your FairTest password', `Hi ${user.name},\n\nClick to reset your password:\n${resetUrl}\n\nExpires in 1 hour.\n\nIf you didn\'t request this, ignore this email.`);

      return res.json({ ok: true, message: 'If account exists, reset email sent' });
    } catch (err) {
      return res.status(500).json({ ok: false, error: 'Failed to send reset email' });
    }
  });

  app.post('/api/auth/password-reset/confirm', async (req, res) => {
    try {
      const { token, password } = req.body as { token?: string; password?: string };
      if (!token || !password) return res.status(400).json({ ok: false, error: 'token and password required' });
      if (password.length < 8) return res.status(400).json({ ok: false, error: 'Password must be at least 8 characters' });

      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!supabaseUrl || !serviceKey) return res.status(503).json({ ok: false, error: 'Server not configured' });
      const supabaseAdmin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

      const { data: user, error } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('reset_token', token)
        .gt('reset_token_expires', new Date().toISOString())
        .maybeSingle();

      if (error || !user) return res.status(400).json({ ok: false, error: 'Invalid or expired reset token' });

      const passwordHash = await hashPassword(password);
      await supabaseAdmin
        .from('profiles')
        .update({ password_hash: passwordHash, reset_token: null, reset_token_expires: null, updated_at: new Date().toISOString() })
        .eq('id', user.id);

      return res.json({ ok: true, message: 'Password reset successful' });
    } catch (err) {
      return res.status(500).json({ ok: false, error: 'Reset failed' });
    }
  });

  app.post('/api/auth/resend-verification', async (req, res) => {
    try {
      const { email } = req.body as { email?: string };
      if (!email) return res.status(400).json({ ok: false, error: 'email required' });

      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!supabaseUrl || !serviceKey) return res.status(503).json({ ok: false, error: 'Server not configured' });
      const supabaseAdmin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

      const cleanEmail = email.trim().toLowerCase();
      const { data: user } = await supabaseAdmin.from('profiles').select('*').eq('email', cleanEmail).eq('email_verified', false).maybeSingle();
      if (!user) return res.json({ ok: true, message: 'If unverified account exists, verification email sent' });

      const verifyToken = generateSecureToken();
      await supabaseAdmin
        .from('profiles')
        .update({ verify_token: verifyToken, verify_token_expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() })
        .eq('id', user.id);

      const baseUrl = process.env.VITE_APP_URL || 'https://www.fairtest.tech';
      const verifyUrl = `${baseUrl}/verify-email?token=${verifyToken}`;
      await sendAuthEmail(cleanEmail, 'Verify your FairTest account', `Click to verify:\n${verifyUrl}\n\nExpires in 24 hours.`);

      return res.json({ ok: true, message: 'If unverified account exists, verification email sent' });
    } catch (err) {
      return res.status(500).json({ ok: false, error: 'Failed to resend' });
    }
  });

  app.get('/api/server/public-status', async (_req, res) => {
    const liveCfg = readPublicSupabaseConfig();
    const fromDb = await fetchPublicPolicyFromSupabase(liveCfg);
    const policy = fromDb ?? toPublicServerPolicy(runtimeServerSettings);
    res.json({
      ok: true,
      ...policy,
    });
  });

  app.get('/api/server/session-hint', async (req, res) => {
    const authHeader = String(req.headers.authorization || '').trim();
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      res.json({ok: true, signed_in: false});
      return;
    }
    const token = authHeader.slice(7).trim();
    const liveCfg = readPublicSupabaseConfig();
    const origin = resolveSupabaseOrigin(liveCfg.url);
    if (!token || !origin || !liveCfg.publicKey) {
      res.json({ok: true, signed_in: false});
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const userRes = await fetch(`${origin}/auth/v1/user`, {
        method: 'GET',
        headers: {
          apikey: liveCfg.publicKey,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!userRes.ok) {
        res.json({ok: true, signed_in: false});
        return;
      }
      const authUser = (await userRes.json()) as {id?: string; email?: string};
      if (!authUser?.id) {
        res.json({ok: true, signed_in: false});
        return;
      }

      const profRes = await fetch(
        `${origin}/rest/v1/profiles?id=eq.${encodeURIComponent(authUser.id)}&select=id,name,role,preferences&limit=1`,
        {
          method: 'GET',
          headers: {
            apikey: liveCfg.publicKey,
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        },
      );
      if (!profRes.ok) {
        res.json({ok: true, signed_in: false});
        return;
      }
      const rows = (await profRes.json()) as Array<{
        id?: string;
        name?: string;
        role?: string;
        preferences?: Partial<UserPreferences> | null;
      }>;
      const profile = rows?.[0];
      if (!profile) {
        res.json({ok: true, signed_in: false, needs_onboarding: true});
        return;
      }
      const role: UserRole =
        profile.role === 'admin' || profile.role === 'teacher' ? profile.role : 'student';
      const preferences = profile.preferences ?? null;
      res.json({
        ok: true,
        signed_in: true,
        name: sanitizeHeaderText(profile.name || authUser.email || 'Account', 100),
        role,
        preferences,
        landing_path: resolvePreferredLandingPath(role, preferences),
      });
    } catch {
      res.json({ok: true, signed_in: false});
    } finally {
      clearTimeout(timer);
    }
  });

  app.get('/api/admin/server/overview', async (req, res) => {
    const liveCfg = readPublicSupabaseConfig();
    const auth = await verifySupabaseAdmin(req, liveCfg);
    if (auth.ok === false) {
      res.status(auth.status).json({ok: false, error: auth.message});
      return;
    }

    const configured = Boolean(resolveSupabaseOrigin(liveCfg.url) && liveCfg.publicKey);
    const [schemaReady, syncRes] = await Promise.all([
      configured ? checkSupabaseSchemaReady(liveCfg) : Promise.resolve(false),
      configured ? syncAdminSettingsFromSupabase(liveCfg, auth.instructor.token) : Promise.resolve({settingsTableReady: false}),
    ]);

    let supabaseHost = '';
    try {
      if (liveCfg.url) supabaseHost = new URL(liveCfg.url).host;
    } catch {
      supabaseHost = '';
    }

    const mem = process.memoryUsage();
    const mailCfg = readMailServerConfig();

    res.json({
      ok: true,
      overview: {
        runtime: {
          service: 'fairtest-web',
          node_version: process.version,
          platform: process.platform,
          environment: isProd ? 'production' : 'development',
          port: PORT,
          uptime_seconds: Math.floor(process.uptime()),
          started_at: SERVER_STARTED_AT_ISO,
          memory_rss_mb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
          memory_heap_used_mb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
          memory_heap_total_mb: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
          local_settings_persisted: localSettingsPersisted || Boolean(findExistingServerSettingsFile()),
        },
        supabase: {
          configured,
          schema_ready: schemaReady,
          settings_table_ready: syncRes.settingsTableReady,
          host: supabaseHost,
        },
        mail: {
          configured: mailCfg.configured,
          provider: mailCfg.host || 'smtp',
          sender_masked: mailCfg.configured ? maskEmailAddress(mailCfg.fromEmail) : null,
          from_name: `Dynamic by subject (${mailCfg.fromName})`,
          rate_limit_per_minute: mailUserRateLimiter.getLimit(),
          rate_limit_active_requests: mailUserRateLimiter.getActiveCount(),
          daily_quota_limit: mailDailyQuotaTracker.getLimit(),
          daily_quota_used_24h: mailDailyQuotaTracker.getTotalUsed(),
          dispatch_summary: mailDispatchLogStore.summary(),
        },
        settings: runtimeServerSettings,
      },
    });
  });

  app.get('/api/admin/server/migration-sql', async (req, res) => {
    const liveCfg = readPublicSupabaseConfig();
    const auth = await verifySupabaseAdmin(req, liveCfg);
    if (auth.ok === false) {
      res.status(auth.status).json({ok: false, error: auth.message});
      return;
    }

    const schemaPath = path.resolve(process.cwd(), 'supabase', 'schema.sql');
    if (fs.existsSync(schemaPath)) {
      res.json({
        ok: true,
        files: ['supabase/schema.sql'],
        sql: `${fs.readFileSync(schemaPath, 'utf8').trim()}\n`,
      });
      return;
    }

    const migrationFiles = [
      '0004_rbac_and_server_controls.sql',
      '0005_role_access_and_dashboard_improvements.sql',
      '0006_exam_io_connection_lockdown.sql',
      '0007_customization_options.sql',
      '0008_optional_signup_face_and_exam_gate.sql',
    ];
    const sections: string[] = [];
    const loadedFiles: string[] = [];

    for (const fileName of migrationFiles) {
      const fullPath = path.resolve(process.cwd(), 'supabase', 'migrations', fileName);
      if (fs.existsSync(fullPath)) {
        sections.push(`-- === ${fileName} ===\n${fs.readFileSync(fullPath, 'utf8').trim()}`);
        loadedFiles.push(fileName);
      }
    }

    if (sections.length === 0) {
      res.status(404).json({ok: false, error: 'Database sync SQL file was not found on disk.'});
      return;
    }

    res.json({
      ok: true,
      files: loadedFiles,
      sql: `${sections.join('\n\n')}\n`,
    });
  });

  app.patch('/api/admin/server/settings', async (req, res) => {
    const liveCfg = readPublicSupabaseConfig();
    const auth = await verifySupabaseAdmin(req, liveCfg);
    if (auth.ok === false) {
      res.status(auth.status).json({ok: false, error: auth.message});
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const validation = clampServerSettingsPatch(body, runtimeServerSettings);
    if (validation.ok === false) {
      res.status(400).json({ok: false, error: validation.error});
      return;
    }

    applyServerRuntimeLimits(validation.next);
    const persistedToFile = saveLocalServerSettings(validation.next);
    if (persistedToFile) localSettingsPersisted = true;
    const persisted = await persistAdminSettingsToSupabase(liveCfg, auth.instructor, validation.next);

    await recordServerAuditLog(
      liveCfg,
      auth.instructor,
      'server_settings_updated',
      'server',
      'global',
      `Updated server policy (maintenance=${validation.next.maintenance_mode}, public_reg=${validation.next.allow_public_registration}, retention=${validation.next.evidence_retention_days}d, mail_quota=${validation.next.mail_daily_quota_limit}/24h)`,
    );

    res.json({
      ok: true,
      settings: runtimeServerSettings,
      persisted_to_db: persisted,
      persisted_to_file: persistedToFile,
    });
  });

  app.post('/api/admin/server/mail/verify', async (req, res) => {
    const liveCfg = readPublicSupabaseConfig();
    const auth = await verifySupabaseAdmin(req, liveCfg);
    if (auth.ok === false) {
      res.status(auth.status).json({ok: false, error: auth.message});
      return;
    }

    const mailCfg = readMailServerConfig();
    if (!mailCfg.configured) {
      res.status(503).json({
        ok: false,
        code: 'mail_not_configured',
        error:
          'SMTP credentials (EMAIL_HOST, EMAIL_PORT, EMAIL_HOST_USER, EMAIL_HOST_PASSWORD, DEFAULT_FROM_EMAIL) are not configured.',
      });
      return;
    }

    const startedMs = Date.now();
    const transporter = createSmtpTransporter(mailCfg);

    try {
      await transporter.verify();
      const latencyMs = Math.max(1, Date.now() - startedMs);
      await recordServerAuditLog(
        liveCfg,
        auth.instructor,
        'server_mail_verified',
        'server',
        mailCfg.host || 'smtp',
        `Verified SMTP connection to ${mailCfg.host}:${mailCfg.port} (${latencyMs}ms)`,
      );
      res.json({
        ok: true,
        verified: true,
        sender_masked: maskEmailAddress(mailCfg.fromEmail),
        latency_ms: latencyMs,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        verified: false,
        error: err instanceof Error ? `SMTP verification failed: ${err.message}` : 'SMTP verification failed.',
      });
    }
  });

  app.post('/api/admin/server/mail/reset-limits', async (req, res) => {
    const liveCfg = readPublicSupabaseConfig();
    const auth = await verifySupabaseAdmin(req, liveCfg);
    if (auth.ok === false) {
      res.status(auth.status).json({ok: false, error: auth.message});
      return;
    }

    mailUserRateLimiter.clear();
    mailIpRateLimiter.clear();
    mailDailyQuotaTracker.clear();

    await recordServerAuditLog(
      liveCfg,
      auth.instructor,
      'server_mail_limits_reset',
      'server',
      'mail-limiter',
      'Administrator reset Express mail rate-limiters and 24h recipient quota counters',
    );

    res.json({
      ok: true,
      cleared: true,
    });
  });

  app.get('/api/admin/mail/logs', async (req, res) => {
    const liveCfg = readPublicSupabaseConfig();
    const auth = await verifySupabaseAdmin(req, liveCfg);
    if (auth.ok === false) {
      res.status(auth.status).json({ok: false, error: auth.message});
      return;
    }

    const rawStatus = String(req.query.status || 'all').trim().toLowerCase();
    const statusFilter: 'all' | EmailDispatchStatus =
      rawStatus === 'sent' ||
      rawStatus === 'partial' ||
      rawStatus === 'failed' ||
      rawStatus === 'blocked'
        ? rawStatus
        : 'all';
    const search = String(req.query.q || '').slice(0, 120);
    const parsedLimit = Number.parseInt(String(req.query.limit || '200'), 10);
    const limit = Number.isFinite(parsedLimit) ? parsedLimit : 200;

    const result = mailDispatchLogStore.list({
      status: statusFilter,
      search,
      limit,
    });

    res.json({
      ok: true,
      ...result,
    });
  });

  app.get('/api/mail/status', async (req, res) => {
    const liveCfg = readPublicSupabaseConfig();
    const auth = await verifySupabaseInstructor(req, liveCfg);
    if (auth.ok === false) {
      res.status(auth.status).json({ok: false, error: auth.message});
      return;
    }
    const mailCfg = readMailServerConfig();
    res.json({
      ok: true,
      configured: mailCfg.configured,
      provider: mailCfg.host || 'smtp',
      sender_masked: mailCfg.configured ? maskEmailAddress(mailCfg.fromEmail) : null,
      from_name: `Dynamic by subject (${mailCfg.fromName})`,
    });
  });

  app.post('/api/mail/send', async (req, res) => {
    const liveCfg = readPublicSupabaseConfig();
    const auth = await verifySupabaseInstructor(req, liveCfg);
    if (auth.ok === false) {
      res.status(auth.status).json({ok: false, error: auth.message});
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawTo = Array.isArray(body.to)
      ? body.to.map((v) => String(v || ''))
      : String(body.to || '');
    const parsedTo = parseRecipientEmailList(rawTo, 100);
    const rawCc = Array.isArray(body.cc)
      ? body.cc.map((v) => String(v || ''))
      : String(body.cc || '');
    const parsedCc = parseRecipientEmailList(rawCc, 25);

    const allowedCategories: CustomMailCategory[] = [
      'custom',
      'exam_invite',
      'results_published',
      'retake_granted',
      'integrity_notice',
      'account_notice',
    ];
    const category = allowedCategories.includes(body.category as CustomMailCategory)
      ? (body.category as CustomMailCategory)
      : 'custom';
    const priority: MailPriority = body.priority === 'high' ? 'high' : 'normal';
    const deliveryMode: MailDeliveryMode =
      body.deliveryMode === 'bcc' || body.deliveryMode === 'to' ? body.deliveryMode : 'individual';
    const draftSubject = sanitizeHeaderText(String(body.subject || ''), 200);
    const mailCfg = readMailServerConfig();
    const previewSenderName = resolveSenderNameForSubject(
      draftSubject || 'Mail Dispatch',
      category,
      mailCfg.fromName,
    );

    const logBlocked = (errorMessage: string) => {
      recordEmailDispatch({
        status: 'blocked',
        actor_id: auth.instructor.id,
        actor_name: auth.instructor.name,
        actor_email: auth.instructor.email,
        actor_role: auth.instructor.role,
        sender_name: previewSenderName,
        from_email: mailCfg.fromEmail || mailCfg.user || '',
        subject: draftSubject || '(No subject)',
        category,
        priority,
        delivery_mode: deliveryMode,
        recipients_count: parsedTo.valid.length,
        sent_count: 0,
        failed_count: parsedTo.valid.length,
        recipients_preview: parsedTo.valid.slice(0, 10),
        cc_count: parsedCc.valid.length,
        smtp_host: mailCfg.host || 'unconfigured',
        error_message: errorMessage,
      });
    };

    if (!mailCfg.configured) {
      const errorMsg =
        'SMTP relay credentials are not configured in server environment variables (EMAIL_HOST, EMAIL_PORT, EMAIL_HOST_USER, EMAIL_HOST_PASSWORD, DEFAULT_FROM_EMAIL).';
      logBlocked(errorMsg);
      res.status(503).json({
        ok: false,
        code: 'mail_not_configured',
        error: errorMsg,
      });
      return;
    }

    if (parsedTo.invalid.length > 0) {
      res.status(400).json({
        ok: false,
        error: `Invalid recipient email address: ${parsedTo.invalid.slice(0, 3).join(', ')}`,
      });
      return;
    }
    if (parsedTo.valid.length === 0) {
      res.status(400).json({
        ok: false,
        error: 'At least one valid recipient email address is required.',
      });
      return;
    }

    if (parsedCc.invalid.length > 0) {
      res.status(400).json({
        ok: false,
        error: `Invalid CC email address: ${parsedCc.invalid.slice(0, 3).join(', ')}`,
      });
      return;
    }

    const subject = draftSubject;
    const message = String(body.message || '').trim().slice(0, 15000);
    if (!subject) {
      res.status(400).json({ok: false, error: 'Email subject is required.'});
      return;
    }
    if (!message) {
      res.status(400).json({ok: false, error: 'Email message body is required.'});
      return;
    }

    const replyToRaw = normalizeEmailAddress(String(body.replyTo || ''));
    const replyTo = replyToRaw
      ? isValidEmailAddress(replyToRaw)
        ? replyToRaw
        : null
      : isValidEmailAddress(auth.instructor.email)
        ? auth.instructor.email
        : undefined;
    if (replyToRaw && replyTo === null) {
      res.status(400).json({ok: false, error: 'Reply-To email address is invalid.'});
      return;
    }

    const clientIp =
      String(req.headers['x-forwarded-for'] || req.ip || 'unknown')
        .split(',')[0]
        ?.trim() || 'unknown';
    const userLimit = mailUserRateLimiter.consume(auth.instructor.id);
    if (!userLimit.allowed) {
      const errorMsg = `Mail rate limit exceeded. Please wait ${userLimit.retryAfterSeconds}s before sending another message.`;
      logBlocked(errorMsg);
      res.setHeader('Retry-After', String(userLimit.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        code: 'rate_limit_exceeded',
        error: errorMsg,
      });
      return;
    }
    const ipLimit = mailIpRateLimiter.consume(clientIp);
    if (!ipLimit.allowed) {
      const errorMsg = `Too many mail requests from this network. Retry after ${ipLimit.retryAfterSeconds}s.`;
      logBlocked(errorMsg);
      res.setHeader('Retry-After', String(ipLimit.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        code: 'rate_limit_exceeded',
        error: errorMsg,
      });
      return;
    }

    if (auth.instructor.role === 'teacher') {
      const allowedRes = await fetchAllowedTeacherRecipientEmails(liveCfg, auth.instructor);
      if (allowedRes.ok === false) {
        logBlocked(allowedRes.message);
        res.status(allowedRes.status).json({ok: false, error: allowedRes.message});
        return;
      }
      const recipientCheck = validateTeacherMailRecipients(
        allowedRes.emails,
        parsedTo.valid,
        parsedCc.valid,
      );
      if (recipientCheck.allowed === false) {
        const errorMsg = `Teachers may only email students enrolled in their classes, exam examinees, or themselves. Unauthorized recipient(s): ${recipientCheck.unauthorized.slice(0, 3).join(', ')}`;
        logBlocked(errorMsg);
        res.status(403).json({
          ok: false,
          code: 'unauthorized_recipient',
          error: errorMsg,
        });
        return;
      }
    }

    const totalRecipients = parsedTo.valid.length + parsedCc.valid.length;
    const quotaCheck = mailDailyQuotaTracker.consume(auth.instructor.id, totalRecipients);
    if (!quotaCheck.allowed) {
      const errorMsg = `Daily recipient quota (${quotaCheck.limit}/24h) exceeded. Remaining quota: ${quotaCheck.remaining}.`;
      logBlocked(errorMsg);
      res.setHeader('Retry-After', String(quotaCheck.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        code: 'daily_quota_exceeded',
        error: errorMsg,
      });
      return;
    }

    const subjectSenderName = resolveSenderNameForSubject(
      subject,
      category,
      mailCfg.fromName,
    );

    const compiled = buildFormattedCustomEmail({
      subject,
      message,
      category,
      priority,
      senderName: auth.instructor.name,
      senderRole: auth.instructor.role === 'admin' ? 'Administrator' : 'Teacher',
      actionLabel: typeof body.actionLabel === 'string' ? body.actionLabel : undefined,
      actionUrl: typeof body.actionUrl === 'string' ? body.actionUrl : undefined,
    });

    const transporter = createSmtpTransporter(mailCfg);
    const fromHeader = formatSmtpFromHeader(subjectSenderName, mailCfg.fromEmail);
    const mailHeaders =
      priority === 'high'
        ? {
            'X-Priority': '1',
            Importance: 'high',
          }
        : undefined;

    try {
      if (deliveryMode === 'individual' && parsedTo.valid.length > 1) {
        let sentCount = 0;
        let lastMessageId: string | null = null;
        const failures: Array<{recipient: string; error: string}> = [];

        for (const recipient of parsedTo.valid) {
          try {
            const info = await transporter.sendMail({
              from: fromHeader,
              to: recipient,
              cc: parsedCc.valid.length > 0 ? parsedCc.valid : undefined,
              replyTo: replyTo || undefined,
              subject: compiled.subject,
              text: compiled.text,
              html: compiled.html,
              headers: mailHeaders,
            });
            sentCount += 1;
            if (info?.messageId) lastMessageId = info.messageId;
          } catch (sendErr) {
            failures.push({
              recipient,
              error: sendErr instanceof Error ? sendErr.message : 'SMTP delivery failed',
            });
          }
        }

        if (sentCount === 0) {
          const errorMsg = failures[0]?.error || 'Failed to deliver emails via SMTP relay.';
          recordEmailDispatch({
            status: 'failed',
            actor_id: auth.instructor.id,
            actor_name: auth.instructor.name,
            actor_email: auth.instructor.email,
            actor_role: auth.instructor.role,
            sender_name: subjectSenderName,
            from_email: mailCfg.fromEmail,
            subject: compiled.subject,
            category,
            priority,
            delivery_mode: deliveryMode,
            recipients_count: parsedTo.valid.length,
            sent_count: 0,
            failed_count: failures.length,
            recipients_preview: parsedTo.valid.slice(0, 10),
            cc_count: parsedCc.valid.length,
            smtp_host: mailCfg.host,
            error_message: errorMsg,
            failures: failures.slice(0, 10),
          });
          res.status(502).json({
            ok: false,
            error: errorMsg,
            sent_count: 0,
            failed_count: failures.length,
          });
          return;
        }

        recordEmailDispatch({
          status: failures.length > 0 ? 'partial' : 'sent',
          actor_id: auth.instructor.id,
          actor_name: auth.instructor.name,
          actor_email: auth.instructor.email,
          actor_role: auth.instructor.role,
          sender_name: subjectSenderName,
          from_email: mailCfg.fromEmail,
          subject: compiled.subject,
          category,
          priority,
          delivery_mode: deliveryMode,
          recipients_count: parsedTo.valid.length,
          sent_count: sentCount,
          failed_count: failures.length,
          recipients_preview: parsedTo.valid.slice(0, 10),
          cc_count: parsedCc.valid.length,
          smtp_host: mailCfg.host,
          message_id: lastMessageId,
          error_message: failures.length > 0 ? failures[0]?.error || null : null,
          failures: failures.slice(0, 10),
        });

        await recordServerAuditLog(
          liveCfg,
          auth.instructor,
          'mail_sent',
          'mail',
          category,
          `Server dispatched "${subject.slice(0, 80)}" as "${subjectSenderName}" (${category}) to ${sentCount}/${parsedTo.valid.length} recipient(s)`,
        );

        res.json({
          ok: true,
          sent_count: sentCount,
          failed_count: failures.length,
          recipients_count: parsedTo.valid.length,
          sender_name: subjectSenderName,
          failures: failures.slice(0, 10),
        });
        return;
      }

      const info = await transporter.sendMail({
        from: fromHeader,
        to: deliveryMode === 'bcc' ? mailCfg.fromEmail : parsedTo.valid,
        cc: parsedCc.valid.length > 0 ? parsedCc.valid : undefined,
        bcc: deliveryMode === 'bcc' ? parsedTo.valid : undefined,
        replyTo: replyTo || undefined,
        subject: compiled.subject,
        text: compiled.text,
        html: compiled.html,
        headers: mailHeaders,
      });

      recordEmailDispatch({
        status: 'sent',
        actor_id: auth.instructor.id,
        actor_name: auth.instructor.name,
        actor_email: auth.instructor.email,
        actor_role: auth.instructor.role,
        sender_name: subjectSenderName,
        from_email: mailCfg.fromEmail,
        subject: compiled.subject,
        category,
        priority,
        delivery_mode: deliveryMode,
        recipients_count: parsedTo.valid.length,
        sent_count: parsedTo.valid.length,
        failed_count: 0,
        recipients_preview: parsedTo.valid.slice(0, 10),
        cc_count: parsedCc.valid.length,
        smtp_host: mailCfg.host,
        message_id: info.messageId ?? null,
      });

      await recordServerAuditLog(
        liveCfg,
        auth.instructor,
        'mail_sent',
        'mail',
        category,
        `Server dispatched "${subject.slice(0, 80)}" as "${subjectSenderName}" (${category}) to ${parsedTo.valid.length} recipient(s)`,
      );

      res.json({
        ok: true,
        sent_count: parsedTo.valid.length,
        failed_count: 0,
        recipients_count: parsedTo.valid.length,
        sender_name: subjectSenderName,
        message_id: info.messageId,
      });
    } catch (err) {
      const messageText =
        err instanceof Error ? err.message : 'Failed to send email through SMTP relay.';
      recordEmailDispatch({
        status: 'failed',
        actor_id: auth.instructor.id,
        actor_name: auth.instructor.name,
        actor_email: auth.instructor.email,
        actor_role: auth.instructor.role,
        sender_name: subjectSenderName,
        from_email: mailCfg.fromEmail,
        subject: compiled.subject,
        category,
        priority,
        delivery_mode: deliveryMode,
        recipients_count: parsedTo.valid.length,
        sent_count: 0,
        failed_count: parsedTo.valid.length,
        recipients_preview: parsedTo.valid.slice(0, 10),
        cc_count: parsedCc.valid.length,
        smtp_host: mailCfg.host,
        error_message: messageText,
      });
      res.status(502).json({
        ok: false,
        error: `SMTP error: ${messageText}`,
      });
    }
  });

  const publicModelsDir = path.resolve(process.cwd(), 'public', 'models');
  const distModelsDir = path.resolve(distDir, 'models');
  const activeModelsDir = isProd && fs.existsSync(distModelsDir) ? distModelsDir : publicModelsDir;
  if (fs.existsSync(activeModelsDir)) {
    app.use(
      '/models',
      express.static(activeModelsDir, {
        maxAge: '7d',
        immutable: true,
        etag: true,
      }),
    );
  }

  const isNonHtmlAssetPath = (reqPath: string): boolean => {
    if (reqPath.startsWith('/api/')) return true;
    const ext = path.extname(reqPath).toLowerCase();
    return Boolean(ext && ext !== '.html');
  };

  if (!isProd) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'custom',
    });
    app.use(vite.middlewares);
    app.get('*', async (req, res, next) => {
      if (isNonHtmlAssetPath(req.path)) {
        next();
        return;
      }
      const {file, status} = resolveHtmlEntryForPath(req.path);
      const htmlPath = path.resolve(process.cwd(), file);
      try {
        const rawHtml = fs.readFileSync(htmlPath, 'utf8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res.status(status).setHeader('Content-Type', 'text/html; charset=utf-8').end(transformed);
      } catch (err) {
        if (err instanceof Error) {
          vite.ssrFixStacktrace(err);
        }
        next(err);
      }
    });
  } else {
    app.use(express.static(distDir, {index: false}));
    app.get('*', (req, res, next) => {
      if (isNonHtmlAssetPath(req.path)) {
        next();
        return;
      }
      const {file, status} = resolveHtmlEntryForPath(req.path);
      res.status(status).sendFile(path.join(distDir, file));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`FairTest server running on http://0.0.0.0:${PORT}`);
  });

  const cleanup = () => {
    server.close();
    process.exit(0);
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
