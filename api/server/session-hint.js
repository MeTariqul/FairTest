// Mirrors server.ts GET /api/server/session-hint: validates the Supabase
// access token against /auth/v1/user, then loads the public.profiles row to
// report role, display name, preferences, and the preferred landing path.

const LANDING_OPTIONS = {
  admin: ['/admin/users', '/admin/server', '/admin/exams', '/admin/results', '/admin/audit'],
  teacher: ['/teacher/exams', '/teacher/classes', '/teacher/bank', '/teacher/results'],
  student: ['/student/exams', '/student/classes', '/student/history'],
};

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

function sanitizeHeaderText(value, maxLength) {
  return String(value ?? '')
    .replace(/[\r\n<>"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function resolveLandingPath(role, preferences) {
  const options = LANDING_OPTIONS[role] ?? LANDING_OPTIONS.student;
  const requested = String(preferences?.default_landing_section ?? 'auto').trim();
  return options.includes(requested) ? requested : options[0];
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

  const authHeader = String(req.headers.authorization || '').trim();
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return res.status(200).json({ok: true, signed_in: false});
  }

  const token = authHeader.slice(7).trim();
  const cfg = readPublicSupabaseConfig();
  const origin = resolveSupabaseOrigin(cfg.url);
  if (!token || !origin || !cfg.publicKey) {
    return res.status(200).json({ok: true, signed_in: false});
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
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
      return res.status(200).json({ok: true, signed_in: false});
    }
    const authUser = await userRes.json();
    if (!authUser?.id) {
      return res.status(200).json({ok: true, signed_in: false});
    }

    const profRes = await fetch(
      `${origin}/rest/v1/profiles?id=eq.${encodeURIComponent(authUser.id)}&select=id,name,role,preferences&limit=1`,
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
      return res.status(200).json({ok: true, signed_in: false});
    }
    const rows = await profRes.json();
    const profile = Array.isArray(rows) ? rows[0] : null;
    if (!profile) {
      return res.status(200).json({ok: true, signed_in: false, needs_onboarding: true});
    }

    const role =
      profile.role === 'admin' || profile.role === 'teacher' ? profile.role : 'student';
    const preferences = profile.preferences ?? null;
    return res.status(200).json({
      ok: true,
      signed_in: true,
      name: sanitizeHeaderText(profile.name || authUser.email || 'Account', 100),
      role,
      preferences,
      landing_path: resolveLandingPath(role, preferences),
    });
  } catch {
    return res.status(200).json({ok: true, signed_in: false});
  } finally {
    clearTimeout(timer);
  }
}
