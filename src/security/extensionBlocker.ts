export type ExtensionBlockCategory =
  | 'protocol_url'
  | 'plugin_embed'
  | 'extension_widget'
  | 'foreign_dom'
  | 'shadow_dom'
  | 'extension_attribute'
  | 'network_request'
  | 'csp_violation'
  | 'global_marker';

export interface ExtensionBlockEvent {
  id: string;
  category: ExtensionBlockCategory;
  reason: string;
  target: string;
  timestamp: string;
}

export interface ExtensionBlockSnapshot {
  active: boolean;
  blockedCount: number;
  recentEvents: ExtensionBlockEvent[];
}

export interface ExtensionElementDescriptor {
  tagName: string;
  id?: string;
  className?: string;
  src?: string;
  href?: string;
  data?: string;
  attributeNames?: string[];
  parentTagName?: string;
  insideAppRoot?: boolean;
  hasDownloadAttr?: boolean;
  isViteDevAsset?: boolean;
}

export const EXTENSION_URL_PREFIXES = [
  'chrome-extension://',
  'moz-extension://',
  'safari-extension://',
  'safari-web-extension://',
  'ms-browser-extension://',
  'edge-extension://',
  'opera-extension://',
  'extension://',
  'resource://',
] as const;

const KNOWN_EXTENSION_ATTRS = new Set([
  'data-gr-ext-installed',
  'data-new-gr-c-s-check-loaded',
  'data-gr-ext-disabled',
  'data-lt-installed',
  'data-lt-tmp-id',
  'data-darkreader-mode',
  'data-darkreader-scheme',
  'data-darkreader-inline-bgcolor',
  'data-darkreader-inline-color',
  'data-darkreader-inline-fill',
  'data-darkreader-inline-stroke',
  'data-darkreader-inline-border',
  'data-darkreader-inline-outline',
  'data-darkreader-inline-boxshadow',
  'data-extension-id',
  'data-chrome-extension',
  'data-moz-extension',
  'cz-shortcut-listen',
]);

const KNOWN_EXTENSION_TAG_PREFIXES = [
  'GRAMMARLY-',
  'PLASMO-',
  'MONICA-',
  'SIDER-',
  'CHATGPT-',
  'QUILLBOT-',
  'LANGUAGETOOL-',
  'LT-HIGHLIGHTER',
  'LT-MIRROR',
  'HONEY-',
  'DARKREADER-',
  'MERLIN-',
  'LINER-',
  'GAUTH-',
  'PERPLEXITY-',
  'HARPA-',
  'MAXAI-',
  'CLAUDE-EXT',
  'CHEGG-',
  'BRAINLY-',
  'COURSEHERO-',
  'BITWARDEN-',
  'LASTPASS-',
  'DASHLANE-',
  'ONEPASSWORD-',
];

const KNOWN_EXTENSION_TOKEN_RE =
  /(?:^|[\s_-])(grammarly|plasmo-csui|monica-root|sider-quick-bar|chatgpt-sidebar|quillbot|languagetool|darkreader|merlin-ai|liner-ext|gauthmath|harpa-ai|maxai|honey-extension|rakuten-cashback|bitwarden-notification|lastpass-vault|dashlane|ublock|adguard)(?:$|[\s_-])/i;

const KNOWN_EXTENSION_GLOBALS = [
  '__GRAMMARLY__',
  '__DARKREADER__',
  '__QUILLBOT__',
  '__PLASMO__',
  '__MONICA__',
  '__SIDER__',
  '__MERLIN__',
  '__HARPA__',
] as const;

const PROTECTED_INPUT_ATTRS: ReadonlyArray<readonly [string, string]> = [
  ['data-gramm', 'false'],
  ['data-gramm_editor', 'false'],
  ['data-enable-grammarly', 'false'],
  ['data-lt-active', 'false'],
];

const blockedEvents: ExtensionBlockEvent[] = [];
const blockListeners = new Set<(event: ExtensionBlockEvent) => void>();
let totalBlockedCount = 0;
let blockerInstalled = false;
let cleanupInstalledFn: (() => void) | null = null;
let lastDedupKey = '';
let lastDedupAtMs = 0;

function recordBlockedEvent(
  category: ExtensionBlockCategory,
  reason: string,
  target: string,
): ExtensionBlockEvent | null {
  const nowMs = Date.now();
  const dedupKey = `${category}:${target}:${reason}`;
  if (dedupKey === lastDedupKey && nowMs - lastDedupAtMs < 400) {
    return null;
  }
  lastDedupKey = dedupKey;
  lastDedupAtMs = nowMs;

  totalBlockedCount += 1;
  const event: ExtensionBlockEvent = {
    id: `extblk_${nowMs}_${Math.random().toString(16).slice(2, 8)}`,
    category,
    reason,
    target: target.slice(0, 160),
    timestamp: new Date(nowMs).toISOString(),
  };
  blockedEvents.push(event);
  if (blockedEvents.length > 40) {
    blockedEvents.splice(0, blockedEvents.length - 40);
  }
  for (const listener of blockListeners) {
    try {
      listener(event);
    } catch {
      // Never let listener failure interrupt DOM protection
    }
  }
  return event;
}

export function isExtensionProtocolUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const normalized = rawUrl.trim().toLowerCase();
  if (!normalized) return false;
  const unwrapped = normalized.startsWith('blob:') ? normalized.slice(5) : normalized;
  return EXTENSION_URL_PREFIXES.some((prefix) => unwrapped.startsWith(prefix));
}

export function isKnownExtensionAttribute(name: string, value?: string): boolean {
  const lower = name.trim().toLowerCase();
  if (!lower) return false;
  if (KNOWN_EXTENSION_ATTRS.has(lower)) {
    return true;
  }
  if (
    lower.startsWith('data-darkreader-') ||
    lower.startsWith('data-gr-') ||
    lower.startsWith('data-new-gr-') ||
    lower.startsWith('data-plasmo-') ||
    lower.startsWith('data-extension-')
  ) {
    return true;
  }
  if (typeof value === 'string' && isExtensionProtocolUrl(value)) {
    return true;
  }
  return false;
}

export function matchesKnownExtensionSignature(descriptor: ExtensionElementDescriptor): {
  matched: boolean;
  reason: string;
  category: ExtensionBlockCategory;
} {
  const tag = descriptor.tagName.trim().toUpperCase();
  if (!tag) {
    return {matched: false, reason: '', category: 'extension_widget'};
  }

  for (const candidateUrl of [descriptor.src, descriptor.href, descriptor.data]) {
    if (candidateUrl && isExtensionProtocolUrl(candidateUrl)) {
      return {
        matched: true,
        category: 'protocol_url',
        reason: `Blocked extension resource URL on <${tag.toLowerCase()}>`,
      };
    }
  }

  if (tag === 'OBJECT' || tag === 'EMBED' || tag === 'APPLET' || tag === 'PORTAL') {
    return {
      matched: true,
      category: 'plugin_embed',
      reason: `Blocked plugin/embed tag <${tag.toLowerCase()}>`,
    };
  }

  if (KNOWN_EXTENSION_TAG_PREFIXES.some((prefix) => tag.startsWith(prefix))) {
    return {
      matched: true,
      category: 'extension_widget',
      reason: `Blocked extension custom element <${tag.toLowerCase()}>`,
    };
  }

  const idStr = String(descriptor.id || '');
  const classStr = String(descriptor.className || '');
  if (KNOWN_EXTENSION_TOKEN_RE.test(idStr) || KNOWN_EXTENSION_TOKEN_RE.test(classStr)) {
    return {
      matched: true,
      category: 'extension_widget',
      reason: `Blocked extension container (${idStr || classStr.slice(0, 40)})`,
    };
  }

  const attrs = descriptor.attributeNames || [];
  if (
    attrs.some((attr) => {
      const lower = attr.toLowerCase();
      return (
        lower.startsWith('data-darkreader') ||
        lower.startsWith('data-plasmo') ||
        lower.startsWith('data-extension-id') ||
        lower.startsWith('data-chrome-extension') ||
        lower.startsWith('data-moz-extension')
      );
    })
  ) {
    return {
      matched: true,
      category: 'extension_widget',
      reason: `Blocked element carrying extension marker attribute on <${tag.toLowerCase()}>`,
    };
  }

  return {matched: false, reason: '', category: 'extension_widget'};
}

export function shouldBlockForeignElement(descriptor: ExtensionElementDescriptor): {
  blocked: boolean;
  reason: string;
  category: ExtensionBlockCategory;
} {
  const tag = descriptor.tagName.trim().toUpperCase();
  if (!tag || tag === 'HTML' || tag === 'BODY') {
    return {blocked: false, reason: '', category: 'foreign_dom'};
  }

  if (descriptor.isViteDevAsset) {
    return {blocked: false, reason: '', category: 'foreign_dom'};
  }

  const sig = matchesKnownExtensionSignature(descriptor);
  if (sig.matched) {
    return {blocked: true, reason: sig.reason, category: sig.category};
  }

  if (tag === 'IFRAME' || tag === 'FRAME') {
    const srcLower = (descriptor.src || '').trim().toLowerCase();
    const isWhitelistedFrame =
      Boolean(srcLower) &&
      (srcLower.startsWith('/') || /^https:\/\/[a-z0-9-]+\.supabase\.co(\/|$)/.test(srcLower));
    if (!isWhitelistedFrame) {
      return {
        blocked: true,
        category: 'foreign_dom',
        reason: `Blocked foreign <${tag.toLowerCase()}> injection`,
      };
    }
  }

  if (tag === 'SCRIPT' && descriptor.insideAppRoot) {
    return {
      blocked: true,
      category: 'foreign_dom',
      reason: 'Blocked injected <script> inside application container',
    };
  }

  const parentTag = (descriptor.parentTagName || '').trim().toUpperCase();
  if (parentTag === 'HTML') {
    if (tag !== 'HEAD' && tag !== 'BODY') {
      return {
        blocked: true,
        category: 'foreign_dom',
        reason: `Blocked foreign element <${tag.toLowerCase()}> injected directly under <html>`,
      };
    }
  }

  if (parentTag === 'BODY') {
    const isAppRoot = tag === 'DIV' && descriptor.id === 'root';
    const isViteOverlay = tag === 'VITE-ERROR-OVERLAY' || descriptor.id === 'vite-error-overlay';
    const isBlobDownloadAnchor = tag === 'A' && Boolean(descriptor.hasDownloadAttr);
    if (!isAppRoot && !isViteOverlay && !isBlobDownloadAnchor) {
      return {
        blocked: true,
        category: 'foreign_dom',
        reason: `Blocked foreign root-level overlay <${tag.toLowerCase()}> outside application container`,
      };
    }
  }

  return {blocked: false, reason: '', category: 'foreign_dom'};
}

function buildElementDescriptor(el: Element): ExtensionElementDescriptor {
  const attrNames: string[] = [];
  for (let i = 0; i < el.attributes.length; i += 1) {
    attrNames.push(el.attributes[i].name);
  }
  const tag = el.tagName.toUpperCase();
  const isViteDevAsset =
    el.hasAttribute('data-vite-dev-id') ||
    (tag === 'SCRIPT' &&
      (el.getAttribute('src')?.startsWith('/@vite/') ||
        el.getAttribute('src')?.startsWith('/src/') ||
        el.getAttribute('src')?.startsWith('/assets/')));

  const classRaw =
    typeof (el as HTMLElement).className === 'string'
      ? (el as HTMLElement).className
      : el.getAttribute('class') || '';

  return {
    tagName: tag,
    id: el.id || '',
    className: classRaw,
    src: el.getAttribute('src') || undefined,
    href: el.getAttribute('href') || undefined,
    data: el.getAttribute('data') || undefined,
    attributeNames: attrNames,
    parentTagName: el.parentElement?.tagName.toUpperCase() || '',
    insideAppRoot: Boolean(el.closest('#root')),
    hasDownloadAttr: el.hasAttribute('download'),
    isViteDevAsset,
  };
}

function applyInputProtectionAttributes(el: Element): void {
  const tag = el.tagName.toUpperCase();
  if (tag !== 'HTML' && tag !== 'BODY' && tag !== 'INPUT' && tag !== 'TEXTAREA' && !el.hasAttribute('contenteditable')) {
    return;
  }
  for (const [attr, expected] of PROTECTED_INPUT_ATTRS) {
    if (el.getAttribute(attr) !== expected) {
      el.setAttribute(attr, expected);
    }
  }
}

function scrubExtensionAttributes(el: Element): number {
  let removedCount = 0;
  const toRemove: string[] = [];
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes[i];
    if (isKnownExtensionAttribute(attr.name, attr.value)) {
      toRemove.push(attr.name);
    }
  }
  for (const name of toRemove) {
    el.removeAttribute(name);
    removedCount += 1;
    recordBlockedEvent(
      'extension_attribute',
      `Removed extension-injected attribute "${name}"`,
      el.tagName.toLowerCase(),
    );
  }
  return removedCount;
}

function neutralizeAndRemoveElement(el: Element, reason: string, category: ExtensionBlockCategory): boolean {
  const tag = el.tagName.toUpperCase();
  if (tag === 'HTML' || tag === 'BODY' || tag === 'HEAD' || el.id === 'root') {
    return false;
  }
  try {
    if ('src' in el && typeof (el as HTMLScriptElement).src === 'string') {
      el.removeAttribute('src');
    }
    if (el.hasAttribute('href')) {
      el.removeAttribute('href');
    }
    el.remove();
    recordBlockedEvent(category, reason, `<${tag.toLowerCase()}>`);
    return true;
  } catch {
    return false;
  }
}

function inspectAndGuardElementTree(rootEl: Element): void {
  const stack: Element[] = [rootEl];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || !current.isConnected) continue;

    const desc = buildElementDescriptor(current);
    const check = shouldBlockForeignElement(desc);
    if (check.blocked) {
      if (neutralizeAndRemoveElement(current, check.reason, check.category)) {
        continue;
      }
    }

    scrubExtensionAttributes(current);
    applyInputProtectionAttributes(current);

    for (let i = 0; i < current.children.length; i += 1) {
      stack.push(current.children[i]);
    }
  }
}

export function scanAndPurgeExtensions(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
  win: (Window & Record<string, unknown>) | undefined = typeof window !== 'undefined'
    ? (window as unknown as Window & Record<string, unknown>)
    : undefined,
): ExtensionBlockEvent[] {
  const beforeLen = blockedEvents.length;

  if (doc?.documentElement) {
    inspectAndGuardElementTree(doc.documentElement);
  }

  if (win) {
    for (const globalKey of KNOWN_EXTENSION_GLOBALS) {
      if (globalKey in win && win[globalKey] !== undefined) {
        try {
          delete win[globalKey];
        } catch {
          try {
            win[globalKey] = undefined;
          } catch {
            // Ignore non-configurable extension globals
          }
        }
        recordBlockedEvent(
          'global_marker',
          `Detected extension runtime global (${globalKey})`,
          globalKey,
        );
      }
    }
  }

  return blockedEvents.slice(beforeLen);
}

export function getExtensionBlockerSnapshot(): ExtensionBlockSnapshot {
  return {
    active: blockerInstalled,
    blockedCount: totalBlockedCount,
    recentEvents: [...blockedEvents],
  };
}

export function subscribeExtensionBlocks(
  listener: (event: ExtensionBlockEvent) => void,
): () => void {
  blockListeners.add(listener);
  return () => {
    blockListeners.delete(listener);
  };
}

export function resetExtensionBlockerStateForTests(): void {
  blockedEvents.length = 0;
  blockListeners.clear();
  totalBlockedCount = 0;
  lastDedupKey = '';
  lastDedupAtMs = 0;
  if (cleanupInstalledFn) {
    cleanupInstalledFn();
    cleanupInstalledFn = null;
  }
  blockerInstalled = false;
}

function patchMethodSafely<T extends (...args: never[]) => unknown>(
  target: object | null | undefined,
  propName: string,
  createWrapper: (original: T) => T,
): (() => void) | null {
  if (!target) return null;
  const record = target as Record<string, unknown>;
  let current: unknown;
  try {
    current = record[propName];
  } catch {
    return null;
  }
  if (typeof current !== 'function') {
    return null;
  }

  const original = current as T;
  const ownDesc = Object.getOwnPropertyDescriptor(target, propName);

  if (ownDesc && !ownDesc.configurable) {
    if (!ownDesc.writable) {
      return null;
    }
    try {
      const wrapped = createWrapper(original);
      record[propName] = wrapped;
      return () => {
        try {
          record[propName] = original;
        } catch {
          // Ignore restore failure on locked runtime globals
        }
      };
    } catch {
      return null;
    }
  }

  if (!ownDesc && !Object.isExtensible(target)) {
    return null;
  }

  try {
    const wrapped = createWrapper(original);
    Object.defineProperty(target, propName, {
      value: wrapped,
      writable: true,
      configurable: true,
      enumerable: ownDesc ? Boolean(ownDesc.enumerable) : true,
    });
    return () => {
      try {
        if (ownDesc) {
          Object.defineProperty(target, propName, ownDesc);
        } else {
          delete record[propName];
        }
      } catch {
        // Ignore restore failure on locked runtime globals
      }
    };
  } catch {
    return null;
  }
}

export function installWebpageExtensionBlocker(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }
  if (blockerInstalled && cleanupInstalledFn) {
    return cleanupInstalledFn;
  }

  blockerInstalled = true;

  // Apply root protection attributes and purge any pre-injected nodes immediately
  if (document.documentElement) {
    applyInputProtectionAttributes(document.documentElement);
  }
  if (document.body) {
    applyInputProtectionAttributes(document.body);
  }
  scanAndPurgeExtensions(document, window as unknown as Window & Record<string, unknown>);

  const restoreHooks: Array<() => void> = [];

  // 1. Guard Element.prototype.attachShadow against extension shadow hosts outside #root
  if (typeof Element !== 'undefined' && Element.prototype) {
    const restoreAttachShadow = patchMethodSafely<
      (this: Element, init: ShadowRootInit) => ShadowRoot
    >(Element.prototype, 'attachShadow', (originalAttachShadow) => {
      return function guardedAttachShadow(this: Element, init: ShadowRootInit): ShadowRoot {
        const desc = buildElementDescriptor(this);
        const sig = matchesKnownExtensionSignature(desc);
        const isOutsideRoot = !this.closest('#root') && this.id !== 'root';
        const isViteOverlay =
          this.tagName.toUpperCase() === 'VITE-ERROR-OVERLAY' ||
          this.id === 'vite-error-overlay';

        if ((isOutsideRoot && !isViteOverlay) || sig.matched) {
          const reason = sig.matched
            ? sig.reason
            : `Blocked extension Shadow DOM host <${this.tagName.toLowerCase()}>`;
          recordBlockedEvent('shadow_dom', reason, `<${this.tagName.toLowerCase()}>`);
          if (this.isConnected && !isViteOverlay) {
            try {
              this.remove();
            } catch {
              // Ignore removal error
            }
          }
          throw new DOMException(
            'Browser extension Shadow DOM injection is blocked on this webpage.',
            'SecurityError',
          );
        }
        return originalAttachShadow.call(this, init);
      };
    });
    if (restoreAttachShadow) restoreHooks.push(restoreAttachShadow);
  }

  // 2. Guard window.fetch against extension protocol URLs (handles getter-only or locked descriptors safely)
  const restoreFetch = patchMethodSafely<
    (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  >(window, 'fetch', (originalFetch) => {
    return function guardedFetch(
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : typeof Request !== 'undefined' && input instanceof Request
              ? input.url
              : '';
      if (isExtensionProtocolUrl(urlStr)) {
        recordBlockedEvent(
          'network_request',
          'Blocked fetch request to browser extension URL',
          urlStr,
        );
        return Promise.reject(
          new DOMException('Extension network requests are blocked on this webpage.', 'SecurityError'),
        );
      }
      return originalFetch.call(window, input, init);
    };
  });
  if (restoreFetch) restoreHooks.push(restoreFetch);

  // 3. Guard XMLHttpRequest.prototype.open against extension protocol URLs
  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
    const restoreXhrOpen = patchMethodSafely<
      (
        this: XMLHttpRequest,
        method: string,
        url: string | URL,
        async?: boolean,
        username?: string | null,
        password?: string | null,
      ) => void
    >(XMLHttpRequest.prototype, 'open', (originalXhrOpen) => {
      return function guardedXhrOpen(
        this: XMLHttpRequest,
        method: string,
        url: string | URL,
        async?: boolean,
        username?: string | null,
        password?: string | null,
      ): void {
        const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.href : '';
        if (isExtensionProtocolUrl(urlStr)) {
          recordBlockedEvent(
            'network_request',
            'Blocked XHR request to browser extension URL',
            urlStr,
          );
          throw new DOMException(
            'Extension network requests are blocked on this webpage.',
            'SecurityError',
          );
        }
        if (async === undefined) {
          return originalXhrOpen.call(this, method, url, true);
        }
        return originalXhrOpen.call(
          this,
          method,
          url,
          async,
          username ?? undefined,
          password ?? undefined,
        );
      };
    });
    if (restoreXhrOpen) restoreHooks.push(restoreXhrOpen);
  }

  // 4. Listen to CSP violations triggered by extension scripts/frames/styles
  const handleCspViolation = (event: SecurityPolicyViolationEvent) => {
    const blockedUri = String(event.blockedURI || '').trim();
    const directive = String(event.violatedDirective || event.effectiveDirective || '').trim();
    const isExtensionUri =
      isExtensionProtocolUrl(blockedUri) ||
      blockedUri === 'eval' ||
      blockedUri === 'inline' ||
      Boolean(blockedUri && blockedUri !== 'self');
    if (isExtensionUri) {
      recordBlockedEvent(
        'csp_violation',
        `CSP (${directive || 'policy'}) blocked injected resource`,
        blockedUri || directive || 'csp',
      );
    }
  };
  document.addEventListener('securitypolicyviolation', handleCspViolation);

  // 5. Real-time MutationObserver watching child additions and extension attribute injection
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'childList') {
        m.addedNodes.forEach((node) => {
          if (node.nodeType === 1) {
            inspectAndGuardElementTree(node as Element);
          }
        });
      } else if (m.type === 'attributes' && m.target.nodeType === 1) {
        const targetEl = m.target as Element;
        const attrName = m.attributeName || '';
        const attrVal = attrName ? targetEl.getAttribute(attrName) || '' : '';
        if (attrName && isKnownExtensionAttribute(attrName, attrVal)) {
          targetEl.removeAttribute(attrName);
          recordBlockedEvent(
            'extension_attribute',
            `Blocked extension attribute mutation "${attrName}"`,
            targetEl.tagName.toLowerCase(),
          );
        }
        const desc = buildElementDescriptor(targetEl);
        const check = shouldBlockForeignElement(desc);
        if (check.blocked) {
          neutralizeAndRemoveElement(targetEl, check.reason, check.category);
        }
      }
    }
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
    });
  }

  cleanupInstalledFn = () => {
    observer.disconnect();
    document.removeEventListener('securitypolicyviolation', handleCspViolation);
    for (const restore of restoreHooks) {
      restore();
    }
    blockerInstalled = false;
  };

  return cleanupInstalledFn;
}
