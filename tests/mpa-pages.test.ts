import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  getPageGroupForPath,
  parseRoute,
  resolveHtmlEntryForPath,
} from '../src/utils/router.ts';
import {
  extractSessionTokenFromStorageEntries,
  resolveDashboardButtonLabel,
  resolveDashboardTargetPath,
} from '../public/js/site-common.js';

const ROOT_DIR = process.cwd();

const EXPECTED_HTML_FILES = [
  'index.html',
  'pages/auth/login.html',
  'pages/auth/register.html',
  'pages/auth/admin-setup.html',
  'pages/portals/student.html',
  'pages/portals/teacher.html',
  'pages/portals/admin.html',
  'pages/info/overview.html',
  'pages/info/comparison.html',
  'pages/info/privacy.html',
  'pages/info/proctoring-rules.html',
  'pages/info/architecture.html',
  'pages/info/system-status.html',
  'pages/info/help.html',
  'pages/system/offline.html',
  'pages/system/404.html',
];

const EXPECTED_PUBLIC_CSS_FILES = [
  'public/css/pages.css',
  'public/css/tokens.css',
  'public/css/layout.css',
  'public/css/components.css',
];

const EXPECTED_APP_CSS_FILES = [
  'src/styles/index.css',
  'src/styles/tokens.css',
  'src/styles/base.css',
];

test('getPageGroupForPath classifies HTML and extensionless routes cleanly', () => {
  assert.equal(getPageGroupForPath('/'), 'home');
  assert.equal(getPageGroupForPath('/index.html'), 'home');
  assert.equal(getPageGroupForPath('/login'), 'auth');
  assert.equal(getPageGroupForPath('/join'), 'not_found');
  assert.equal(getPageGroupForPath('/join.html'), 'not_found');
  assert.equal(getPageGroupForPath('/register'), 'auth');
  assert.equal(getPageGroupForPath('/admin-setup'), 'auth');

  assert.equal(getPageGroupForPath('/overview'), 'info');
  assert.equal(getPageGroupForPath('/overview.html'), 'info');
  assert.equal(getPageGroupForPath('/comparison'), 'info');
  assert.equal(getPageGroupForPath('/comparison.html'), 'info');
  assert.equal(getPageGroupForPath('/privacy'), 'info');
  assert.equal(getPageGroupForPath('/proctoring-rules.html'), 'info');
  assert.equal(getPageGroupForPath('/architecture'), 'info');
  assert.equal(getPageGroupForPath('/system-status'), 'info');
  assert.equal(getPageGroupForPath('/help'), 'info');
  assert.equal(getPageGroupForPath('/offline'), 'info');

  assert.equal(getPageGroupForPath('/student'), 'student');
  assert.equal(getPageGroupForPath('/student/exams/exam_1'), 'student');
  assert.equal(getPageGroupForPath('/teacher/results/exam_1/analytics'), 'teacher');
  assert.equal(getPageGroupForPath('/admin/server'), 'admin');
  assert.equal(getPageGroupForPath('/missing-page'), 'not_found');
});

test('resolveHtmlEntryForPath maps every page route and unknown path to its organized HTML entry', () => {
  const cases: Array<[string, string, number]> = [
    ['/', 'index.html', 200],
    ['/index.html', 'index.html', 200],
    ['/login', 'pages/auth/login.html', 200],
    ['/login.html', 'pages/auth/login.html', 200],
    ['/join', 'pages/system/404.html', 404],
    ['/join.html', 'pages/system/404.html', 404],
    ['/register', 'pages/auth/register.html', 200],
    ['/admin-setup', 'pages/auth/admin-setup.html', 200],
    ['/overview', 'pages/info/overview.html', 200],
    ['/overview.html', 'pages/info/overview.html', 200],
    ['/comparison', 'pages/info/comparison.html', 200],
    ['/comparison.html', 'pages/info/comparison.html', 200],
    ['/privacy', 'pages/info/privacy.html', 200],
    ['/proctoring-rules', 'pages/info/proctoring-rules.html', 200],
    ['/architecture', 'pages/info/architecture.html', 200],
    ['/system-status', 'pages/info/system-status.html', 200],
    ['/help', 'pages/info/help.html', 200],
    ['/offline', 'pages/system/offline.html', 200],
    ['/student', 'pages/portals/student.html', 200],
    ['/student/exams', 'pages/portals/student.html', 200],
    ['/student/attempts/att_42', 'pages/portals/student.html', 200],
    ['/teacher/bank', 'pages/portals/teacher.html', 200],
    ['/teacher/results/exam_7/analytics', 'pages/portals/teacher.html', 200],
    ['/admin/users', 'pages/portals/admin.html', 200],
    ['/admin/server', 'pages/portals/admin.html', 200],
    ['/no-such-route', 'pages/system/404.html', 404],
    ['/random/nested/unknown', 'pages/system/404.html', 404],
  ];

  for (const [input, expectedFile, expectedStatus] of cases) {
    assert.deepEqual(
      resolveHtmlEntryForPath(input),
      {file: expectedFile, status: expectedStatus},
      `Expected ${input} -> ${expectedFile} (${expectedStatus})`,
    );
  }
});

test('parseRoute resolves .html portal aliases identically to extensionless paths', () => {
  assert.deepEqual(parseRoute('/index.html'), {kind: 'home'});
  assert.deepEqual(parseRoute('/login.html'), {kind: 'login'});
  assert.deepEqual(parseRoute('/join'), {kind: 'not_found', pathname: '/join'});
  assert.deepEqual(parseRoute('/join.html'), {kind: 'not_found', pathname: '/join.html'});
  assert.deepEqual(parseRoute('/register.html'), {kind: 'register'});
  assert.deepEqual(parseRoute('/admin-setup.html'), {kind: 'admin_setup'});
  assert.deepEqual(parseRoute('/student.html'), {kind: 'student_exams'});
  assert.deepEqual(parseRoute('/teacher.html'), {kind: 'teacher_exams'});
  assert.deepEqual(parseRoute('/admin.html'), {kind: 'admin_users'});
});

test('all 15 organized HTML entry pages, modular CSS files, and JS modules exist without inline styles or favicon.ico', () => {
  assert.equal(fs.existsSync(path.join(ROOT_DIR, 'favicon.ico')), false);
  assert.equal(fs.existsSync(path.join(ROOT_DIR, 'public', 'favicon.ico')), false);
  assert.equal(fs.existsSync(path.join(ROOT_DIR, 'public', 'favicon.svg')), true);

  for (const cssFile of [...EXPECTED_PUBLIC_CSS_FILES, ...EXPECTED_APP_CSS_FILES]) {
    assert.equal(fs.existsSync(path.join(ROOT_DIR, cssFile)), true, `Missing CSS module: ${cssFile}`);
  }

  for (const htmlFile of EXPECTED_HTML_FILES) {
    const fullPath = path.join(ROOT_DIR, htmlFile);
    assert.equal(fs.existsSync(fullPath), true, `Missing HTML file: ${htmlFile}`);
    const content = fs.readFileSync(fullPath, 'utf8');

    assert.equal(content.includes('favicon.ico'), false, `${htmlFile} must not reference favicon.ico`);
    assert.equal(content.includes('/favicon.svg'), true, `${htmlFile} must reference /favicon.svg`);
    assert.equal(/\sstyle\s*=|<style[\s>]/i.test(content), false, `${htmlFile} must not contain inline styles`);

    const cssMatches = [...content.matchAll(/href="(\/css\/[^"]+)"/g)].map((m) => m[1]);
    for (const cssHref of cssMatches) {
      const publicCss = path.join(ROOT_DIR, 'public', cssHref.slice(1));
      assert.equal(fs.existsSync(publicCss), true, `Missing CSS referenced by ${htmlFile}: ${cssHref}`);
    }

    const jsMatches = [...content.matchAll(/src="(\/(?:js|src)\/[^"]+)"/g)].map((m) => m[1]);
    assert.ok(jsMatches.length >= 1, `${htmlFile} must load at least one JS/TS module`);
    for (const jsSrc of jsMatches) {
      const target = jsSrc.startsWith('/js/')
        ? path.join(ROOT_DIR, 'public', jsSrc.slice(1))
        : path.join(ROOT_DIR, jsSrc.slice(1));
      assert.equal(fs.existsSync(target), true, `Missing script referenced by ${htmlFile}: ${jsSrc}`);
    }
  }
});

test('logged-in session CTA helpers use Dashboard label and role-specific dashboard paths', () => {
  assert.equal(resolveDashboardButtonLabel({role: 'admin'}), 'Admin Dashboard');
  assert.equal(resolveDashboardButtonLabel({role: 'teacher'}), 'Teacher Dashboard');
  assert.equal(resolveDashboardButtonLabel({role: 'student'}), 'Student Dashboard');
  assert.equal(resolveDashboardButtonLabel(), 'Dashboard');

  assert.equal(resolveDashboardTargetPath({role: 'admin'}), '/admin/users');
  assert.equal(resolveDashboardTargetPath({role: 'teacher'}), '/teacher/exams');
  assert.equal(resolveDashboardTargetPath({role: 'student'}), '/student/exams');
  assert.equal(
    resolveDashboardTargetPath({role: 'teacher', landing_path: '/teacher/results'}),
    '/teacher/results',
  );

  const futureExpiry = Math.floor(Date.now() / 1000) + 3600;
  const pastExpiry = Math.floor(Date.now() / 1000) - 60;
  const validToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid_session_token_payload';

  assert.equal(
    extractSessionTokenFromStorageEntries([
      ['unrelated', 'value'],
      [
        'sb-demo-auth-token',
        JSON.stringify({access_token: validToken, expires_at: pastExpiry}),
      ],
    ]),
    null,
  );
  assert.equal(
    extractSessionTokenFromStorageEntries([
      [
        'sb-demo-auth-token',
        JSON.stringify({session: {access_token: validToken, expires_at: futureExpiry}}),
      ],
    ]),
    validToken,
  );
});

test('all public HTML pages tag login/register links and portal CTAs so signed-in users see only Dashboard buttons', () => {
  const publicHtmlPages = [
    'index.html',
    'pages/info/overview.html',
    'pages/info/comparison.html',
    'pages/info/privacy.html',
    'pages/info/proctoring-rules.html',
    'pages/info/architecture.html',
    'pages/info/system-status.html',
    'pages/info/help.html',
    'pages/system/offline.html',
    'pages/system/404.html',
  ];

  for (const relPath of publicHtmlPages) {
    const html = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
    assert.equal(
      /href="\/join(?:\.html)?"/.test(html),
      false,
      `${relPath} must not link to removed /join page`,
    );
    const anchorMatches = [...html.matchAll(/<a\s+[^>]*href="\/(?:login|register)"[^>]*>/g)];
    assert.ok(anchorMatches.length >= 1, `${relPath} should contain portal/auth anchor(s)`);

    for (const match of anchorMatches) {
      const tag = match[0];
      if (tag.includes('ft-inline-underline')) continue;
      const isTagged =
        tag.includes('data-portal-cta') ||
        tag.includes('data-register-link') ||
        tag.includes('data-login-link');
      assert.equal(
        isTagged,
        true,
        `${relPath} has untagged login/register anchor: ${tag}`,
      );
    }
  }
});

test('home page links out to separate dedicated pages instead of embedding all sections inline', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  assert.equal(indexHtml.includes('id="overview"'), false);
  assert.equal(indexHtml.includes('id="anticheat"'), false);
  assert.equal(indexHtml.includes('id="comparison"'), false);
  assert.equal(indexHtml.includes('id="architecture"'), false);

  for (const href of [
    '/overview.html',
    '/proctoring-rules.html',
    '/comparison.html',
    '/architecture.html',
    '/privacy.html',
    '/system-status.html',
  ]) {
    assert.ok(indexHtml.includes(`href="${href}"`), `index.html should link to ${href}`);
  }
});

test('vercel.json rewrites cover portal sub-routes and extensionless info routes', () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8')) as {
    rewrites: Array<{source: string; destination: string}>;
  };
  const resolve = (pathname: string): string | null => {
    for (const rule of config.rewrites) {
      if (rule.source === pathname) return rule.destination;
      if (rule.source.endsWith('/(.*)')) {
        const prefix = rule.source.slice(0, -5);
        if (pathname.startsWith(prefix)) return rule.destination;
      }
    }
    return null;
  };

  const cases: Array<[string, string]> = [
    ['/api/health', '/api/$1'],
    ['/admin', '/pages/portals/admin.html'],
    ['/admin.html', '/pages/portals/admin.html'],
    ['/admin/users', '/pages/portals/admin.html'],
    ['/admin/exams/exam_1/questions', '/pages/portals/admin.html'],
    ['/teacher/exams', '/pages/portals/teacher.html'],
    ['/teacher/results/exam_7/analytics', '/pages/portals/teacher.html'],
    ['/student/exams', '/pages/portals/student.html'],
    ['/student/classes', '/pages/portals/student.html'],
    ['/student/attempts/att_42', '/pages/portals/student.html'],
    ['/login.html', '/pages/auth/login.html'],
    ['/register.html', '/pages/auth/register.html'],
    ['/admin-setup.html', '/pages/auth/admin-setup.html'],
    ['/overview', '/pages/info/overview.html'],
    ['/help', '/pages/info/help.html'],
    ['/proctoring-rules', '/pages/info/proctoring-rules.html'],
    ['/no-such-route', '/pages/system/404.html'],
  ];
  for (const [pathname, expected] of cases) {
    assert.equal(resolve(pathname), expected, `${pathname} should rewrite to ${expected}`);
  }
});

test('public sitemap.xml is real XML and robots.txt references it', () => {
  const sitemap = fs.readFileSync(path.join(ROOT_DIR, 'public/sitemap.xml'), 'utf8');
  assert.ok(sitemap.trimStart().startsWith('<?xml'), 'sitemap.xml must be XML, not an HTML page');
  for (const loc of [
    'https://fairtest.tech/',
    'https://fairtest.tech/overview',
    'https://fairtest.tech/comparison',
    'https://fairtest.tech/architecture',
    'https://fairtest.tech/proctoring-rules',
    'https://fairtest.tech/privacy',
    'https://fairtest.tech/system-status',
    'https://fairtest.tech/help',
    'https://fairtest.tech/login',
    'https://fairtest.tech/register',
  ]) {
    assert.ok(sitemap.includes(`<loc>${loc}</loc>`), `sitemap.xml should list ${loc}`);
  }

  const robots = fs.readFileSync(path.join(ROOT_DIR, 'public/robots.txt'), 'utf8');
  assert.ok(
    robots.includes('Sitemap: https://fairtest.tech/sitemap.xml'),
    'robots.txt should reference the sitemap',
  );
});

test('static pages load CSS in parallel (no @import waterfall) and use static font weights', () => {
  const statics = EXPECTED_HTML_FILES.filter(
    (rel) => rel === 'index.html' || rel.startsWith('pages/info/') || rel.startsWith('pages/system/'),
  );
  for (const rel of statics) {
    const html = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    assert.equal(html.includes('/css/pages.css'), false, `${rel} should not use @import-only pages.css`);
    for (const css of ['/css/tokens.css', '/css/layout.css', '/css/components.css']) {
      assert.ok(html.includes(`href="${css}"`), `${rel} should link ${css} directly`);
    }
  }

  for (const rel of EXPECTED_HTML_FILES) {
    const html = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    assert.equal(
      html.includes('DM+Sans:ital,opsz'),
      false,
      `${rel} should request static DM Sans weights, not the full variable+italic axis file`,
    );
  }
});
