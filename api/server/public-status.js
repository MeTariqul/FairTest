// Mirrors server.ts fetchPublicPolicyFromSupabase + toPublicServerPolicy:
// live policy comes from the get_public_server_policy RPC; defaults match
// DEFAULT_SERVER_SETTINGS in src/utils/rbac.ts when the RPC is unavailable.

const DEFAULT_POLICY = {
  maintenance_mode: false,
  maintenance_message:
    'Scheduled server maintenance is active. New exam sessions and signups are temporarily paused.',
  allow_public_registration: true,
  allow_teacher_requests: true,
  enforce_single_student_session: true,
  evidence_retention_days: 30,
  mail_daily_quota_limit: 200,
  mail_rate_limit_per_minute: 5,
  portal_title: 'FairTest',
  support_email: '',
  announcement_banner: '',
  accent_theme: 'blue',
  max_exam_duration_minutes: 180,
  default_passing_percentage: 50,
  idle_timeout_minutes: 30,
  enforce_exam_io_lockdown: true,
  require_student_face_verification: true,
  allow_demo_seeding: true,
  updated_at: new Date(0).toISOString(),
};

const VALID_ACCENTS = new Set(['blue', 'indigo', 'emerald', 'slate']);

function clampInt(value, fallback, min, max) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function toPublicPolicy(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const merged = {...DEFAULT_POLICY, ...src};
  return {
    maintenance_mode: Boolean(merged.maintenance_mode),
    maintenance_message: String(
      merged.maintenance_message || DEFAULT_POLICY.maintenance_message,
    ),
    allow_public_registration: Boolean(merged.allow_public_registration),
    allow_teacher_requests: Boolean(merged.allow_teacher_requests),
    enforce_single_student_session: Boolean(merged.enforce_single_student_session),
    portal_title: String(merged.portal_title || 'FairTest').trim() || 'FairTest',
    support_email: String(merged.support_email || '').trim(),
    announcement_banner: String(merged.announcement_banner || '').trim(),
    accent_theme: VALID_ACCENTS.has(merged.accent_theme) ? merged.accent_theme : 'blue',
    max_exam_duration_minutes: clampInt(merged.max_exam_duration_minutes, 180, 30, 360),
    default_passing_percentage: clampInt(merged.default_passing_percentage ?? 50, 50, 0, 100),
    idle_timeout_minutes: clampInt(merged.idle_timeout_minutes, 30, 10, 240),
    evidence_retention_days: clampInt(merged.evidence_retention_days, 30, 7, 365),
    mail_daily_quota_limit: clampInt(merged.mail_daily_quota_limit, 200, 0, 100000),
    mail_rate_limit_per_minute: clampInt(merged.mail_rate_limit_per_minute, 5, 0, 10000),
    enforce_exam_io_lockdown: merged.enforce_exam_io_lockdown !== false,
    require_student_face_verification: merged.require_student_face_verification !== false,
    allow_demo_seeding: merged.allow_demo_seeding !== false,
    updated_at:
      typeof merged.updated_at === 'string' && merged.updated_at
        ? merged.updated_at
        : DEFAULT_POLICY.updated_at,
  };
}

function readPublicSupabaseConfig() {
  const url = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  const publicKey = (
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
  return {url, publicKey};
}

function resolveSupabaseOrigin(rawUrl) {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.origin : '';
  } catch {
    return '';
  }
}

async function fetchPolicyFromSupabase() {
  const cfg = readPublicSupabaseConfig();
  const origin = resolveSupabaseOrigin(cfg.url);
  if (!origin || !cfg.publicKey) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const headers = {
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
    const raw = await res.json();
    if (!raw || typeof raw !== 'object') return null;
    return toPublicPolicy(raw);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ok: false, error: 'Method not allowed'});
  }

  const policy = (await fetchPolicyFromSupabase()) ?? toPublicPolicy(null);
  return res.status(200).json({ok: true, ...policy});
}
