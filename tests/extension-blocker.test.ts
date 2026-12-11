import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getExtensionBlockerSnapshot,
  installWebpageExtensionBlocker,
  isExtensionProtocolUrl,
  isKnownExtensionAttribute,
  matchesKnownExtensionSignature,
  resetExtensionBlockerStateForTests,
  scanAndPurgeExtensions,
  shouldBlockForeignElement,
  subscribeExtensionBlocks,
} from '../src/security/extensionBlocker.ts';

test('isExtensionProtocolUrl detects all browser extension URI schemes', () => {
  assert.equal(isExtensionProtocolUrl('chrome-extension://abcdef/content.js'), true);
  assert.equal(isExtensionProtocolUrl('  MOZ-EXTENSION://1234/panel.html '), true);
  assert.equal(isExtensionProtocolUrl('safari-extension://com.test.ext/script.js'), true);
  assert.equal(isExtensionProtocolUrl('safari-web-extension://uuid/app.js'), true);
  assert.equal(isExtensionProtocolUrl('ms-browser-extension://id/overlay.js'), true);
  assert.equal(isExtensionProtocolUrl('edge-extension://id/sidebar.js'), true);
  assert.equal(isExtensionProtocolUrl('blob:chrome-extension://abcdef/worker.js'), true);

  assert.equal(isExtensionProtocolUrl('https://dfsnoqbkeaosqolihovk.supabase.co/rest/v1/exams'), false);
  assert.equal(isExtensionProtocolUrl('/src/entries/auth.tsx'), false);
  assert.equal(isExtensionProtocolUrl('blob:https://localhost:3000/1234'), false);
  assert.equal(isExtensionProtocolUrl(''), false);
});

test('isKnownExtensionAttribute identifies injected extension markers without false positives', () => {
  assert.equal(isKnownExtensionAttribute('data-gr-ext-installed'), true);
  assert.equal(isKnownExtensionAttribute('data-new-gr-c-s-check-loaded'), true);
  assert.equal(isKnownExtensionAttribute('data-darkreader-mode'), true);
  assert.equal(isKnownExtensionAttribute('data-darkreader-inline-bgcolor'), true);
  assert.equal(isKnownExtensionAttribute('data-lt-installed'), true);
  assert.equal(isKnownExtensionAttribute('cz-shortcut-listen'), true);
  assert.equal(isKnownExtensionAttribute('src', 'chrome-extension://abc/inject.js'), true);

  // Opt-out attributes set by FairTest must NOT trigger self-removal loops
  assert.equal(isKnownExtensionAttribute('data-gramm', 'false'), false);
  assert.equal(isKnownExtensionAttribute('data-gramm_editor', 'false'), false);
  assert.equal(isKnownExtensionAttribute('data-enable-grammarly', 'false'), false);
  assert.equal(isKnownExtensionAttribute('data-lt-active', 'false'), false);
  assert.equal(isKnownExtensionAttribute('data-testid', 'proctoring-monitor-card'), false);
});

test('matchesKnownExtensionSignature catches plugins, custom extension tags, and extension tokens', () => {
  assert.equal(
    matchesKnownExtensionSignature({tagName: 'GRAMMARLY-DESKTOP-INTEGRATION'}).matched,
    true,
  );
  assert.equal(matchesKnownExtensionSignature({tagName: 'PLASMO-CSUI'}).matched, true);
  assert.equal(matchesKnownExtensionSignature({tagName: 'MONICA-ROOT'}).matched, true);
  assert.equal(matchesKnownExtensionSignature({tagName: 'SIDER-QUICK-BAR'}).matched, true);
  assert.equal(matchesKnownExtensionSignature({tagName: 'OBJECT', data: '/plugin.swf'}).matched, true);
  assert.equal(matchesKnownExtensionSignature({tagName: 'EMBED'}).matched, true);
  assert.equal(matchesKnownExtensionSignature({tagName: 'PORTAL'}).matched, true);
  assert.equal(
    matchesKnownExtensionSignature({tagName: 'STYLE', className: 'darkreader darkreader--sync'}).matched,
    true,
  );
  assert.equal(
    matchesKnownExtensionSignature({tagName: 'DIV', id: 'chatgpt-sidebar-container'}).matched,
    true,
  );
  assert.equal(
    matchesKnownExtensionSignature({tagName: 'SCRIPT', src: 'chrome-extension://abc/content.js'}).matched,
    true,
  );

  assert.equal(
    matchesKnownExtensionSignature({
      tagName: 'DIV',
      id: 'root',
      className: 'min-h-dvh bg-slate-50',
    }).matched,
    false,
  );
});

test('shouldBlockForeignElement quarantines injected root/body overlays, iframes, and scripts while allowing app assets', () => {
  // Foreign sibling under <html>
  assert.equal(
    shouldBlockForeignElement({tagName: 'DIV', parentTagName: 'HTML'}).blocked,
    true,
  );
  assert.equal(
    shouldBlockForeignElement({tagName: 'HEAD', parentTagName: 'HTML'}).blocked,
    false,
  );
  assert.equal(
    shouldBlockForeignElement({tagName: 'BODY', parentTagName: 'HTML'}).blocked,
    false,
  );

  // Foreign sibling under <body>
  assert.equal(
    shouldBlockForeignElement({tagName: 'DIV', id: 'root', parentTagName: 'BODY'}).blocked,
    false,
  );
  assert.equal(
    shouldBlockForeignElement({
      tagName: 'A',
      hasDownloadAttr: true,
      parentTagName: 'BODY',
    }).blocked,
    false,
  );
  assert.equal(
    shouldBlockForeignElement({
      tagName: 'VITE-ERROR-OVERLAY',
      parentTagName: 'BODY',
    }).blocked,
    false,
  );
  assert.equal(
    shouldBlockForeignElement({
      tagName: 'DIV',
      id: 'floating-ai-solver',
      parentTagName: 'BODY',
    }).blocked,
    true,
  );

  // Iframes and scripts inside #root
  assert.equal(
    shouldBlockForeignElement({
      tagName: 'IFRAME',
      src: 'https://chat.openai.com/embed',
      parentTagName: 'DIV',
      insideAppRoot: true,
    }).blocked,
    true,
  );
  assert.equal(
    shouldBlockForeignElement({
      tagName: 'SCRIPT',
      src: 'https://evil.example/solver.js',
      parentTagName: 'DIV',
      insideAppRoot: true,
    }).blocked,
    true,
  );

  // Vite dev assets are preserved
  assert.equal(
    shouldBlockForeignElement({
      tagName: 'STYLE',
      parentTagName: 'HEAD',
      isViteDevAsset: true,
    }).blocked,
    false,
  );
});

test('scanAndPurgeExtensions removes extension DOM markers and globals, and installWebpageExtensionBlocker guards runtime APIs', async () => {
  resetExtensionBlockerStateForTests();

  const removedNodes: string[] = [];
  const removedAttrs: string[] = [];
  const attrsMap = new Map<string, string>([
    ['data-gr-ext-installed', 'true'],
    ['data-darkreader-mode', 'dynamic'],
  ]);

  const makeMockEl = (tagName: string, id = '', parent?: any): any => {
    const attrMap = tagName === 'HTML' ? attrsMap : new Map<string, string>();
    const el: any = {
      tagName,
      id,
      nodeType: 1,
      isConnected: true,
      parentElement: parent ?? null,
      children: [] as any[],
      attributes: [] as Array<{name: string; value: string}>,
      getAttribute(name: string) {
        return attrMap.get(name) ?? null;
      },
      setAttribute(name: string, val: string) {
        attrMap.set(name, val);
      },
      hasAttribute(name: string) {
        return attrMap.has(name);
      },
      removeAttribute(name: string) {
        attrMap.delete(name);
        removedAttrs.push(name);
      },
      closest(sel: string) {
        if (sel === '#root' && id === 'root') return el;
        return parent?.closest?.(sel) ?? null;
      },
      remove() {
        el.isConnected = false;
        removedNodes.push(`${tagName}#${id}`);
      },
    };
    const syncAttrs = () => {
      el.attributes = Array.from(attrMap.entries()).map(([name, value]) => ({name, value}));
    };
    syncAttrs();
    const origSet = el.setAttribute.bind(el);
    el.setAttribute = (n: string, v: string) => {
      origSet(n, v);
      syncAttrs();
    };
    const origRem = el.removeAttribute.bind(el);
    el.removeAttribute = (n: string) => {
      origRem(n);
      syncAttrs();
    };
    return el;
  };

  const mockHtml = makeMockEl('HTML');
  const mockBody = makeMockEl('BODY', '', mockHtml);
  const mockRoot = makeMockEl('DIV', 'root', mockBody);
  const mockExtensionOverlay = makeMockEl('PLASMO-CSUI', 'monica-ext', mockBody);
  mockBody.children.push(mockRoot, mockExtensionOverlay);
  mockHtml.children.push(mockBody);

  const mockDoc = {
    documentElement: mockHtml,
    body: mockBody,
  } as unknown as Document;

  const mockWin = {
    __GRAMMARLY__: {version: '1.0'},
    __DARKREADER__: {enabled: true},
  } as unknown as Window & Record<string, unknown>;

  const eventsObserved: string[] = [];
  const unsub = subscribeExtensionBlocks((e) => eventsObserved.push(e.category));

  const newEvents = scanAndPurgeExtensions(mockDoc, mockWin);
  assert.ok(newEvents.length >= 4);
  assert.ok(removedAttrs.includes('data-gr-ext-installed'));
  assert.ok(removedAttrs.includes('data-darkreader-mode'));
  assert.ok(removedNodes.includes('PLASMO-CSUI#monica-ext'));
  assert.equal(mockWin.__GRAMMARLY__, undefined);
  assert.equal(mockWin.__DARKREADER__, undefined);
  assert.ok(eventsObserved.includes('extension_widget'));
  assert.ok(eventsObserved.includes('global_marker'));

  // Test global window/fetch/attachShadow runtime guards
  const g = globalThis as any;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevEl = g.Element;
  const prevMO = g.MutationObserver;
  const prevXhr = g.XMLHttpRequest;

  const cspListeners: Array<(ev: any) => void> = [];
  const baseFetch = async () => ({ok: true});
  class MockElement {
    tagName = 'DIV';
    id = 'ext-host';
    isConnected = true;
    attributes: Array<{name: string; value: string}> = [];
    getAttribute() {
      return null;
    }
    hasAttribute() {
      return false;
    }
    closest() {
      return null;
    }
    remove() {
      this.isConnected = false;
    }
    attachShadow(_init?: unknown) {
      return {};
    }
  }
  class MockXhr {
    open(_m: string, _u: string) {}
  }

  try {
    g.Element = MockElement;
    g.XMLHttpRequest = MockXhr;
    g.MutationObserver = class {
      observe() {}
      disconnect() {}
    };
    g.document = {
      documentElement: makeMockEl('HTML'),
      body: makeMockEl('BODY'),
      addEventListener(type: string, fn: any) {
        if (type === 'securitypolicyviolation') cspListeners.push(fn);
      },
      removeEventListener() {},
    };
    g.window = {
      fetch: baseFetch,
    };

    resetExtensionBlockerStateForTests();
    const cleanup = installWebpageExtensionBlocker();

    // Extension fetch URL must reject
    await assert.rejects(
      () => g.window.fetch('chrome-extension://evil123/solve.json'),
      /Extension network requests are blocked/,
    );

    // Extension XHR URL must throw
    const xhr = new g.XMLHttpRequest();
    assert.throws(
      () => xhr.open('GET', 'moz-extension://evil456/payload.js'),
      /Extension network requests are blocked/,
    );

    // Shadow DOM outside #root must throw
    const host = new MockElement();
    assert.throws(
      () => host.attachShadow({mode: 'open'}),
      /Shadow DOM injection is blocked/,
    );

    // CSP violation event increments blocked count
    assert.equal(cspListeners.length, 1);
    cspListeners[0]({
      blockedURI: 'chrome-extension://abc/content.js',
      violatedDirective: 'script-src',
    });

    const snap = getExtensionBlockerSnapshot();
    assert.equal(snap.active, true);
    assert.ok(snap.blockedCount >= 4);

    cleanup();
  } finally {
    unsub();
    resetExtensionBlockerStateForTests();
    g.window = prevWin;
    g.document = prevDoc;
    g.Element = prevEl;
    g.MutationObserver = prevMO;
    g.XMLHttpRequest = prevXhr;
  }
});

test('installWebpageExtensionBlocker handles getter-only and non-configurable window.fetch safely', async () => {
  resetExtensionBlockerStateForTests();
  const g = globalThis as any;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevEl = g.Element;
  const prevMO = g.MutationObserver;
  const prevXhr = g.XMLHttpRequest;

  const baseFetch = async (url: unknown) => ({ok: true, url});

  try {
    g.Element = class {
      tagName = 'DIV';
      id = 'root';
      isConnected = true;
      attributes = [];
      getAttribute() {
        return null;
      }
      hasAttribute() {
        return false;
      }
      closest() {
        return this;
      }
      attachShadow() {
        return {};
      }
    };
    g.XMLHttpRequest = class {
      open() {}
    };
    g.MutationObserver = class {
      observe() {}
      disconnect() {}
    };
    g.document = {
      documentElement: null,
      body: null,
      addEventListener() {},
      removeEventListener() {},
    };

    // Case 1: Configurable getter-only window.fetch (throws TypeError on direct `window.fetch = ...`)
    const configurableWin: Record<string, unknown> = {};
    Object.defineProperty(configurableWin, 'fetch', {
      get: () => baseFetch,
      configurable: true,
      enumerable: true,
    });
    g.window = configurableWin;

    const cleanup1 = installWebpageExtensionBlocker();
    await assert.rejects(
      () => (g.window.fetch as (u: string) => Promise<unknown>)('chrome-extension://id/secret.json'),
      /Extension network requests are blocked/,
    );
    const okRes = await (g.window.fetch as (u: string) => Promise<{ok: boolean}>)('/api/health');
    assert.equal(okRes.ok, true);
    cleanup1();
    const restoredDesc = Object.getOwnPropertyDescriptor(configurableWin, 'fetch');
    assert.equal(typeof restoredDesc?.get, 'function');

    // Case 2: Non-configurable getter-only window.fetch (must skip patching fetch without crashing boot)
    resetExtensionBlockerStateForTests();
    const lockedWin: Record<string, unknown> = {};
    Object.defineProperty(lockedWin, 'fetch', {
      get: () => baseFetch,
      configurable: false,
      enumerable: true,
    });
    g.window = lockedWin;

    const cleanup2 = installWebpageExtensionBlocker();
    assert.equal(getExtensionBlockerSnapshot().active, true);
    const lockedRes = await (g.window.fetch as (u: string) => Promise<{ok: boolean}>)('/api/health');
    assert.equal(lockedRes.ok, true);
    cleanup2();
  } finally {
    resetExtensionBlockerStateForTests();
    g.window = prevWin;
    g.document = prevDoc;
    g.Element = prevEl;
    g.MutationObserver = prevMO;
    g.XMLHttpRequest = prevXhr;
  }
});
