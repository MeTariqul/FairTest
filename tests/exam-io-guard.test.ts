import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateExamConnectionAttempt,
  getExamIoGuardSnapshot,
  installExamIoAndConnectionGuard,
  redactTargetForDisplay,
  resetExamIoGuardForTests,
  subscribeExamIoGuard,
} from '../src/security/examIoGuard.ts';
import {
  calculateRiskScore,
  DEFAULT_WEIGHTS,
  formatViolationLabel,
} from '../src/utils/examLogic.ts';

function createEventTargetHost() {
  const listeners = new Map<string, Set<EventListener>>();
  return {
    listeners,
    addEventListener(type: string, fn: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event: Record<string, unknown> = {}) {
      const ev = {
        type,
        defaultPrevented: false,
        preventDefault() {
          ev.defaultPrevented = true;
        },
        stopPropagation() {},
        ...event,
      };
      listeners.get(type)?.forEach((fn) => fn(ev as unknown as Event));
      return ev;
    },
  };
}

test('evaluateExamConnectionAttempt allows only FairTest endpoints and configured DB sync while blocking all other connections', () => {
  const appOrigin = 'https://fairtest.example.edu';
  const allowedHosts = ['proj123.supabase.co'];

  // Allowed same-origin exam endpoints & local assets
  for (const path of [
    '/api/health',
    '/api/attempts/att-1/answers',
    '/models/tiny_face_detector_model-weights_manifest.json',
    '/assets/index-123.js',
    '/src/entries/auth.tsx',
  ]) {
    const res = evaluateExamConnectionAttempt({
      targetUrl: path,
      channel: 'fetch',
      appOrigin,
      allowedHosts,
    });
    assert.equal(res.allowed, true, `Expected ${path} to be allowed`);
  }

  // Allowed configured Supabase REST & Auth paths over HTTPS
  assert.equal(
    evaluateExamConnectionAttempt({
      targetUrl: 'https://proj123.supabase.co/rest/v1/rpc/save_answers',
      channel: 'fetch',
      appOrigin,
      allowedHosts,
    }).allowed,
    true,
  );
  assert.equal(
    evaluateExamConnectionAttempt({
      targetUrl: 'https://proj123.supabase.co/auth/v1/token?grant_type=refresh_token',
      channel: 'xhr',
      appOrigin,
      allowedHosts,
    }).allowed,
    true,
  );

  // Blocked external AI/API domains, extensions, and unauthorized same-origin navigation/routes
  for (const caseItem of [
    {url: 'https://api.openai.com/v1/chat/completions', channel: 'fetch' as const},
    {url: 'https://evil-solver.example/hint', channel: 'xhr' as const},
    {url: 'http://proj123.supabase.co/rest/v1/profiles', channel: 'fetch' as const},
    {url: 'https://proj123.supabase.co/storage/v1/object/public/file.png', channel: 'fetch' as const},
    {url: '/dashboard', channel: 'fetch' as const},
    {url: 'chrome-extension://abcdef/inject.js', channel: 'dom_resource' as const},
    {url: 'moz-extension://12345/popup.html', channel: 'dom_resource' as const},
    {url: 'javascript:alert(1)', channel: 'navigation' as const},
    {url: 'data:text/javascript,fetch("https://x.test")', channel: 'fetch' as const},
    {url: 'blob:https://fairtest.example.edu/1234', channel: 'fetch' as const},
    {url: 'wss://chat.example/socket', channel: 'websocket' as const},
    {url: 'https://fairtest.example.edu/api/stream', channel: 'eventsource' as const},
    {url: 'https://fairtest.example.edu/api/log', channel: 'beacon' as const},
    {url: 'turn:relay.example.com', channel: 'webrtc' as const},
    {url: 'exam-channel', channel: 'broadcast' as const},
    {url: 'https://google.com', channel: 'popup' as const},
    {url: 'https://cdn.example/worker.js', channel: 'worker' as const},
    {url: '/student/exams', channel: 'navigation' as const},
  ]) {
    const res = evaluateExamConnectionAttempt({
      targetUrl: caseItem.url,
      channel: caseItem.channel,
      appOrigin,
      allowedHosts,
    });
    assert.equal(
      res.allowed,
      false,
      `Expected ${caseItem.channel} -> ${caseItem.url} to be blocked`,
    );
  }

  // Same-origin application worker & internal blob worker/dom_resource stay allowed
  assert.equal(
    evaluateExamConnectionAttempt({
      targetUrl: '/assets/proctor-worker.js',
      channel: 'worker',
      appOrigin,
      allowedHosts,
    }).allowed,
    true,
  );
  assert.equal(
    evaluateExamConnectionAttempt({
      targetUrl: 'blob:https://fairtest.example.edu/camera-frame',
      channel: 'dom_resource',
      appOrigin,
      allowedHosts,
    }).allowed,
    true,
  );
});

test('redactTargetForDisplay strips query tokens and hashes', () => {
  assert.equal(
    redactTargetForDisplay('https://api.example.com/v1/solve?token=secret123#frag'),
    'https://api.example.com/v1/solve',
  );
  assert.equal(
    redactTargetForDisplay('data:image/png;base64,iVBORw0KGgo='),
    'data:image/png;[redacted]',
  );
});

test('installExamIoAndConnectionGuard handles getter-only fetch safely, blocks all unauthorized connections & I/O, and restores globals on cleanup', async () => {
  resetExamIoGuardForTests();

  const winEvents = createEventTargetHost();
  const docEvents = createEventTargetHost();
  const mediaEvents = createEventTargetHost();

  const origFetchCalls: string[] = [];
  const origFetch = async (input: RequestInfo | URL) => {
    origFetchCalls.push(String(input));
    return {ok: true, status: 200} as Response;
  };
  const origXhrOpenCalls: string[] = [];
  class MockXhr {
    open(_method: string, url: string | URL) {
      origXhrOpenCalls.push(String(url));
    }
  }
  class MockWs {}
  class MockEs {}
  class MockWorker {
    url: string | URL;
    constructor(url: string | URL) {
      this.url = url;
    }
  }
  const origSendBeacon = () => true;
  const origOpen = () => null;
  const origPrint = () => {};
  const origClipboardReadText = async () => 'secret';
  const origUsbRequest = async () => ({});
  const origShare = async () => {};
  const origMidi = async () => ({});

  // Use a non-configurable getter-only property on another property, plus standard configurable fetch
  const mockWin = {
    location: {origin: 'https://exam.fairtest.app'},
    fetch: origFetch,
    XMLHttpRequest: MockXhr,
    WebSocket: MockWs,
    EventSource: MockEs,
    RTCPeerConnection: function () {},
    BroadcastChannel: function () {},
    Worker: MockWorker,
    SharedWorker: function () {},
    open: origOpen,
    print: origPrint,
    addEventListener: winEvents.addEventListener,
    removeEventListener: winEvents.removeEventListener,
  } as unknown as Window & Record<string, unknown>;

  const mockDoc = {
    documentElement: null,
    addEventListener: docEvents.addEventListener,
    removeEventListener: docEvents.removeEventListener,
  } as unknown as Document;

  const mockNav = {
    sendBeacon: origSendBeacon,
    share: origShare,
    requestMIDIAccess: origMidi,
    clipboard: {
      read: origClipboardReadText,
      readText: origClipboardReadText,
      write: async () => {},
      writeText: async () => {},
    },
    usb: {requestDevice: origUsbRequest},
    mediaDevices: {
      addEventListener: mediaEvents.addEventListener,
      removeEventListener: mediaEvents.removeEventListener,
    },
  } as unknown as Navigator & Record<string, unknown>;

  const flaggedEvents: string[] = [];
  const subscribedCounts: number[] = [];
  const unsub = subscribeExamIoGuard((_evt, snap) => {
    subscribedCounts.push(snap.blockedConnectionCount + snap.monitoredIoCount);
  });

  const cleanup = installExamIoAndConnectionGuard({
    allowedHosts: ['db.fairtest.supabase.co'],
    appOrigin: 'https://exam.fairtest.app',
    win: mockWin,
    doc: mockDoc,
    nav: mockNav,
    onFlaggedEvent: (evt) => flaggedEvents.push(evt.category),
  });

  assert.equal(getExamIoGuardSnapshot().active, true);

  // Allowed same-origin fetch & allowed Supabase fetch pass through
  await (mockWin.fetch as typeof origFetch)('/api/health');
  await (mockWin.fetch as typeof origFetch)('https://db.fairtest.supabase.co/rest/v1/rpc/save_answers');
  assert.equal(origFetchCalls.length, 2);

  // Blocked external fetch rejects without hitting original fetch
  await assert.rejects(
    () => (mockWin.fetch as typeof origFetch)('https://api.anthropic.com/v1/messages'),
    /Outbound network connection blocked/,
  );
  assert.equal(origFetchCalls.length, 2);

  // Blocked & allowed XHR
  const xhr = new (mockWin.XMLHttpRequest as unknown as {new (): MockXhr})();
  xhr.open('GET', '/api/exams');
  assert.equal(origXhrOpenCalls.length, 1);
  assert.throws(() => xhr.open('POST', 'https://solver.example/upload'), /Outbound XHR connection blocked/);

  // WebSocket, EventSource, WebRTC, BroadcastChannel, SharedWorker, external Worker
  assert.throws(() => new (mockWin.WebSocket as unknown as {new (u: string): unknown})('wss://x.test'));
  assert.throws(() => new (mockWin.EventSource as unknown as {new (u: string): unknown})('https://x.test/sse'));
  assert.throws(() => new (mockWin.RTCPeerConnection as unknown as {new (): unknown})());
  assert.throws(() => new (mockWin.BroadcastChannel as unknown as {new (n: string): unknown})('tab-sync'));
  assert.throws(() => new (mockWin.SharedWorker as unknown as {new (u: string): unknown})('/shared.js'));
  assert.throws(() => new (mockWin.Worker as unknown as {new (u: string): unknown})('https://evil.test/w.js'));
  const okWorker = new (mockWin.Worker as unknown as {new (u: string): MockWorker})('/assets/face-worker.js');
  assert.equal(okWorker.url, '/assets/face-worker.js');

  // Beacon, popup, print, clipboard, share, WebUSB, WebMIDI
  assert.equal((mockNav.sendBeacon as (u: string) => boolean)('/api/beacon'), false);
  assert.equal((mockWin.open as (u: string) => Window | null)('https://google.com'), null);
  (mockWin.print as () => void)();
  await assert.rejects(() => ((mockNav.clipboard as {readText: () => Promise<string>}).readText()));
  await assert.rejects(() => ((mockNav.usb as {requestDevice: () => Promise<unknown>}).requestDevice()));
  await assert.rejects(() => ((mockNav.share as () => Promise<void>)()));
  await assert.rejects(() => ((mockNav.requestMIDIAccess as () => Promise<unknown>)()));

  // DOM & hardware I/O events
  const dropEv = docEvents.dispatch('drop', {dataTransfer: {files: [{name: 'notes.pdf'}]}});
  assert.equal(dropEv.defaultPrevented, true);
  docEvents.dispatch('copy');
  winEvents.dispatch('beforeprint');
  winEvents.dispatch('storage', {key: 'cheat_cache'});
  winEvents.dispatch('gamepadconnected');
  mediaEvents.dispatch('devicechange');

  const snap = getExamIoGuardSnapshot();
  assert.equal(snap.allowedNetworkCount, 3);
  assert.ok(snap.blockedConnectionCount >= 10);
  assert.ok(snap.monitoredIoCount >= 15);
  assert.ok(snap.clipboardIoCount >= 2);
  assert.ok(snap.hardwareIoCount >= 4);
  assert.ok(snap.dropIoCount >= 1);
  assert.ok(flaggedEvents.includes('connection_blocked'));
  assert.ok(flaggedEvents.includes('file_drop_io'));
  assert.ok(flaggedEvents.includes('hardware_io'));
  assert.ok(subscribedCounts.length >= 10);

  // Getter-only non-configurable property check: never throws TypeError on install
  const getterWin = {location: {origin: 'https://exam.fairtest.app'}} as Record<string, unknown>;
  Object.defineProperty(getterWin, 'fetch', {
    get: () => origFetch,
    configurable: false,
  });
  resetExamIoGuardForTests();
  const cleanupGetter = installExamIoAndConnectionGuard({
    win: getterWin as unknown as Window & Record<string, unknown>,
    doc: mockDoc,
    nav: mockNav,
  });
  cleanupGetter();

  // Verify restore on first mock window
  unsub();
  cleanup();
  assert.equal(getExamIoGuardSnapshot().active, false);
  assert.equal(mockWin.fetch, origFetch);
  assert.equal(MockXhr.prototype.open.name, 'open');
  assert.equal(mockWin.WebSocket, MockWs);
  assert.equal(mockNav.sendBeacon, origSendBeacon);
  assert.equal((mockNav.clipboard as {readText: unknown}).readText, origClipboardReadText);
  assert.equal((mockNav.usb as {requestDevice: unknown}).requestDevice, origUsbRequest);

  resetExamIoGuardForTests();
});

test('network_io violation type integrates with risk scoring and violation labels', () => {
  assert.equal(DEFAULT_WEIGHTS.network_io, 3);
  assert.equal(formatViolationLabel('network_io'), 'Blocked Connection / External I/O');
  const score = calculateRiskScore([{type: 'network_io'}, {type: 'tab_switch'}], DEFAULT_WEIGHTS);
  assert.equal(score, 6);
});
