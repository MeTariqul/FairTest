import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

const PORT = Number(process.env.PORT || 3000);

interface PublicSupabaseConfig {
  url: string;
  publicKey: string;
}

function readPublicSupabaseConfig(): PublicSupabaseConfig {
  const url = (
    process.env.VITE_SUPABASE_URL ||
    process.env.SUPABASE_URL
  )?.trim() || '';
  const publicKey = (
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY
  )?.trim() || '';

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

async function bootstrap() {
  const app = express();
  app.disable('x-powered-by');
  const distDir = path.resolve(process.cwd(), 'dist');
  const hasDist = fs.existsSync(path.join(distDir, 'index.html'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (process.env.npm_lifecycle_event === 'start' && hasDist);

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
    ? `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src ${imgHosts}; media-src 'self' blob:; connect-src 'self' ${supabaseConnectHosts}; frame-src ${frameHosts}; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'`
    : `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src ${imgHosts}; media-src 'self' blob:; connect-src 'self' ws: wss: ${supabaseConnectHosts}; frame-src ${frameHosts}; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'`;

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=()');
    res.setHeader('Content-Security-Policy', cspHeader);
    if ((req.headers['x-forwarded-proto'] || '').toString().toLowerCase() === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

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

  if (!isProd) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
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
