// Shared Vanilla ES module bootstrap for all FairTest HTML/CSS/JS pages

const EXTENSION_URL_PREFIXES = [
  'chrome-extension://',
  'moz-extension://',
  'safari-extension://',
  'safari-web-extension://',
  'ms-browser-extension://',
  'edge-extension://',
  'opera-extension://',
  'extension://',
  'resource://',
];

const EXTENSION_SELECTOR = [
  'grammarly-desktop-integration',
  'grammarly-extension',
  'grammarly-popups',
  'lt-toolbar',
  'lt-highlighter',
  'lt-mirror',
  'honey-container',
  '[data-grammarly-shadow-root]',
  '[data-lt-tmp-id]',
  '[data-darkreader-mode]',
].join(', ');

function hasExtensionPrefix(value) {
  if (!value || typeof value !== 'string') return false;
  const lower = value.trim().toLowerCase();
  return EXTENSION_URL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function installHtmlExtensionGuard() {
  if (typeof window === 'undefined' || window.__fairtestHtmlExtensionGuard) return;
  window.__fairtestHtmlExtensionGuard = true;

  const scrubElement = (el) => {
    if (!(el instanceof Element)) return;
    const tag = el.tagName.toLowerCase();
    if (
      tag === 'grammarly-desktop-integration' ||
      tag === 'grammarly-extension' ||
      tag === 'lt-toolbar' ||
      tag === 'lt-highlighter' ||
      tag === 'honey-container'
    ) {
      el.remove();
      return;
    }
    const src = el.getAttribute('src') || '';
    const href = el.getAttribute('href') || '';
    if (hasExtensionPrefix(src) || hasExtensionPrefix(href)) {
      el.remove();
      return;
    }
    if (tag === 'style' && el.hasAttribute('data-darkreader-mode')) {
      el.remove();
    }
  };

  try {
    document.querySelectorAll(EXTENSION_SELECTOR).forEach(scrubElement);
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node instanceof Element) {
            scrubElement(node);
          }
        }
      }
    });
    observer.observe(document.documentElement, {childList: true, subtree: true});
  } catch {
    // Ignore DOM guard failure on restricted contexts
  }
}

export function extractSessionTokenFromStorageEntries(entries) {
  if (!Array.isArray(entries)) return null;
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [key, raw] = entry;
    if (!key || typeof key !== 'string' || !key.startsWith('sb-') || !key.endsWith('-auth-token')) {
      continue;
    }
    if (!raw || typeof raw !== 'string') continue;
    try {
      const parsed = JSON.parse(raw);
      const token =
        parsed?.access_token ||
        parsed?.currentSession?.access_token ||
        parsed?.session?.access_token;
      const expiresAt = Number(
        parsed?.expires_at ||
          parsed?.currentSession?.expires_at ||
          parsed?.session?.expires_at ||
          0,
      );
      if (typeof token === 'string' && token.length > 20) {
        if (!expiresAt || expiresAt * 1000 > Date.now() + 5000) {
          return token;
        }
      }
    } catch {
      // Ignore malformed storage entry
    }
  }
  return null;
}

export function readStoredSupabaseAccessToken() {
  if (typeof window === 'undefined') return null;
  try {
    const entries = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      entries.push([key, window.localStorage.getItem(key)]);
    }
    return extractSessionTokenFromStorageEntries(entries);
  } catch {
    return null;
  }
}

export function resolveDashboardTargetPath(sessionHint) {
  if (sessionHint?.landing_path && typeof sessionHint.landing_path === 'string') {
    return sessionHint.landing_path;
  }
  if (sessionHint?.role === 'admin') return '/admin/users';
  if (sessionHint?.role === 'teacher') return '/teacher/exams';
  return '/student/exams';
}

export const LOGIN_LABEL = 'Log In';
export const LOGOUT_LABEL = 'Logout';
export const REGISTER_LABEL = 'Register';

export function resolveDashboardButtonLabel(sessionHint) {
  if (sessionHint?.role === 'admin') return 'Admin Dashboard';
  if (sessionHint?.role === 'teacher') return 'Teacher Dashboard';
  if (sessionHint?.role === 'student') return 'Student Dashboard';
  return 'Dashboard';
}

function bindLogoutButtons() {
  document.querySelectorAll('[data-logout-btn]').forEach((el) => {
    if (el.dataset.logoutBound === 'true') return;
    el.dataset.logoutBound = 'true';
    el.addEventListener('click', (event) => {
      event.preventDefault();
      signOutFromStaticPage();
    });
  });
}

export function clearStoredSession() {
  try {
    const keys = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) keys.push(key);
    }
    keys.push('fairtest-auth-token');
    keys.forEach((key) => window.localStorage.removeItem(key));
    window.sessionStorage.clear();
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export function signOutFromStaticPage() {
  clearStoredSession();
  // replace() keeps the protected page out of the back-button history entry
  // the user came from; the React app also re-checks the session on mount.
  window.location.replace('/');
}

function applyOptimisticSignedInState() {
  toggleAuthLinksVisibility(false, false);
  document.querySelectorAll('[data-portal-cta]').forEach((anchor) => {
    const labelNode = anchor.querySelector('[data-portal-cta-label]') || anchor;
    labelNode.textContent = 'Dashboard';
  });
  document.querySelectorAll('[data-logout-btn]').forEach((el) => {
    el.classList.remove('ft-hidden');
  });
  bindLogoutButtons();
}

function applyTitleBranding(portalTitle) {
  const title = (portalTitle || '').trim() || 'FairTest';
  document.querySelectorAll('[data-portal-title]').forEach((el) => {
    el.textContent = title;
  });
  if (title !== 'FairTest' && document.title.includes('FairTest')) {
    document.title = document.title.replace(/FairTest/g, title);
  }
}

function applyAccentAndPrefs(policy, userHint) {
  const root = document.documentElement;
  const prefs = userHint?.preferences || {};
  const userAccent = prefs.accent_color;
  const resolvedAccent =
    userAccent && userAccent !== 'default'
      ? userAccent
      : policy?.accent_theme || 'blue';
  root.dataset.accent = resolvedAccent;
  if (prefs.font_scale) {
    root.dataset.fontScale = prefs.font_scale;
  }
  if (prefs.reduced_motion) {
    root.dataset.reducedMotion = 'true';
  }
}

function setupMobileDrawer() {
  const btn = document.querySelector('[data-mobile-menu-btn]');
  const drawer = document.querySelector('[data-mobile-menu]');
  if (!btn || !drawer) return;

  btn.addEventListener('click', () => {
    const isOpen = drawer.getAttribute('data-open') === 'true';
    const next = !isOpen;
    drawer.setAttribute('data-open', next ? 'true' : 'false');
    btn.setAttribute('aria-expanded', next ? 'true' : 'false');
  });

  drawer.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      drawer.setAttribute('data-open', 'false');
      btn.setAttribute('aria-expanded', 'false');
    });
  });
}

function applyAnnouncementAndSupport(policy) {
  const banner = document.querySelector('[data-announcement-banner]');
  if (banner) {
    const text = String(policy?.announcement_banner || '').trim();
    if (text) {
      banner.textContent = text;
      banner.classList.remove('ft-hidden');
    } else {
      banner.classList.add('ft-hidden');
    }
  }

  const supportText = String(policy?.support_email || '').trim();
  document.querySelectorAll('[data-support-email-wrap]').forEach((wrap) => {
    if (!supportText) {
      wrap.classList.add('ft-hidden');
      return;
    }
    wrap.classList.remove('ft-hidden');
    const link = wrap.querySelector('[data-support-email-link]');
    if (link) {
      link.setAttribute('href', `mailto:${supportText}`);
      link.textContent = supportText;
    }
  });

  if (policy?.evidence_retention_days) {
    document.querySelectorAll('[data-retention-days]').forEach((el) => {
      el.textContent = `${policy.evidence_retention_days} days`;
    });
  }
}

function toggleAuthLinksVisibility(showAuthLinks, allowPublicRegistration) {
  document.querySelectorAll('[data-register-link]').forEach((el) => {
    const shouldShow = showAuthLinks && allowPublicRegistration !== false;
    el.classList.toggle('ft-hidden', !shouldShow);
  });
  document.querySelectorAll('[data-login-link]').forEach((el) => {
    el.classList.toggle('ft-hidden', !showAuthLinks);
  });
}

function applySessionCtas(sessionHint) {
  if (!sessionHint?.signed_in) return;
  const roleLabel =
    sessionHint.role === 'admin'
      ? 'Administrator'
      : sessionHint.role === 'teacher'
        ? 'Teacher'
        : 'Student';
  const ctaText = resolveDashboardButtonLabel(sessionHint);
  const targetPath = resolveDashboardTargetPath(sessionHint);

  document.querySelectorAll('[data-portal-cta]').forEach((anchor) => {
    anchor.setAttribute('href', targetPath);
    const labelNode = anchor.querySelector('[data-portal-cta-label]') || anchor;
    labelNode.textContent = ctaText;
  });

  document.querySelectorAll('[data-dashboard-only]').forEach((el) => {
    el.classList.remove('ft-hidden');
  });

  toggleAuthLinksVisibility(false, false);

  document.querySelectorAll('[data-logout-btn]').forEach((el) => {
    el.classList.remove('ft-hidden');
  });
  bindLogoutButtons();

  document.querySelectorAll('[data-signed-in-note]').forEach((el) => {
    el.textContent = '';
    const prefix = document.createTextNode('Signed in as ');
    const strong = document.createElement('strong');
    strong.textContent = sessionHint.name || 'Account';
    const suffix = document.createTextNode(` (${roleLabel})`);
    el.append(prefix, strong, suffix);
    el.classList.remove('ft-hidden');
  });
}

export async function bootstrapHtmlPage() {
  installHtmlExtensionGuard();
  setupMobileDrawer();

  // After logout in another tab/page, a bfcache restore must not resurrect
  // a signed-in header for a protected page.
  if (typeof window !== 'undefined' && !window.__fairtestPageshowGuard) {
    window.__fairtestPageshowGuard = true;
    window.addEventListener('pageshow', (event) => {
      if (event.persisted && !readStoredSupabaseAccessToken()) {
        window.location.reload();
      }
    });
  }

  let policy = null;
  let sessionHint = null;

  const token = readStoredSupabaseAccessToken();
  if (token) {
    applyOptimisticSignedInState();
  }

  const requests = [
    fetch('/api/server/public-status', {cache: 'no-store'})
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ];

  if (token) {
    requests.push(
      fetch('/api/server/session-hint', {
        headers: {Authorization: `Bearer ${token}`},
        cache: 'no-store',
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    );
  }

  const [policyRes, hintRes] = await Promise.all(requests);
  policy = policyRes;
  sessionHint = hintRes;

  if (policy) {
    applyTitleBranding(policy.portal_title);
    applyAnnouncementAndSupport(policy);
  }
  applyAccentAndPrefs(policy, sessionHint);
  if (sessionHint?.signed_in) {
    applySessionCtas(sessionHint);
  } else {
    toggleAuthLinksVisibility(true, policy?.allow_public_registration);
    document.querySelectorAll('[data-portal-cta]').forEach((anchor) => {
      const labelNode = anchor.querySelector('[data-portal-cta-label]') || anchor;
      if (labelNode.textContent.trim() === 'Dashboard') {
        labelNode.textContent = LOGIN_LABEL;
      }
    });
    document.querySelectorAll('[data-logout-btn]').forEach((el) => {
      el.classList.add('ft-hidden');
    });
  }

  return {policy, sessionHint};
}
