export type ConnectionChannel =
  | 'fetch'
  | 'xhr'
  | 'websocket'
  | 'eventsource'
  | 'beacon'
  | 'webrtc'
  | 'popup'
  | 'navigation'
  | 'broadcast'
  | 'worker'
  | 'dom_resource';

export type IoEventCategory =
  | 'connection_blocked'
  | 'connection_allowed'
  | 'clipboard_io'
  | 'file_drop_io'
  | 'file_input_io'
  | 'device_change_io'
  | 'hardware_io'
  | 'print_share_io'
  | 'storage_io'
  | 'cross_origin_message_io'
  | 'peripheral_io'
  | 'input_io';

export interface ExamIoEvent {
  id: string;
  timestamp: string;
  category: IoEventCategory;
  channel?: ConnectionChannel;
  blocked: boolean;
  summary: string;
  target: string;
  severity: 'info' | 'warning' | 'violation';
}

export interface ExamIoGuardSnapshot {
  active: boolean;
  allowedNetworkCount: number;
  blockedConnectionCount: number;
  monitoredIoCount: number;
  clipboardIoCount: number;
  hardwareIoCount: number;
  dropIoCount: number;
  recentEvents: ExamIoEvent[];
}

export interface ConnectionEvaluationInput {
  targetUrl: string;
  channel: ConnectionChannel;
  appOrigin: string;
  allowedHosts?: string[];
}

export interface ConnectionEvaluationResult {
  allowed: boolean;
  reason: string;
  normalizedTarget: string;
  host: string;
  channel: ConnectionChannel;
}

const MAX_RECENT_EVENTS = 40;
const DEDUP_WINDOW_MS = 1200;

const BLOCKED_SCHEMES = [
  'chrome-extension:',
  'moz-extension:',
  'safari-extension:',
  'safari-web-extension:',
  'ms-browser-extension:',
  'edge:',
  'extension:',
  'javascript:',
  'vbscript:',
  'file:',
  'ftp:',
  'ftps:',
  'mailto:',
  'tel:',
  'sms:',
];

const SAME_ORIGIN_ALLOWED_PREFIXES = [
  '/api/',
  '/models/',
  '/assets/',
  '/src/',
  '/@vite/',
  '/@fs/',
  '/@id/',
  '/@react-refresh',
  '/node_modules/',
  '/favicon.svg',
];

const SUPABASE_ALLOWED_PATH_PREFIXES = ['/rest/v1/', '/auth/v1/'];

export function redactTargetForDisplay(rawTarget: string): string {
  const trimmed = String(rawTarget || '').trim();
  if (!trimmed) return 'unknown';
  if (trimmed.startsWith('data:')) {
    const semi = trimmed.indexOf(';');
    return semi > 0 ? `${trimmed.slice(0, semi)};[redacted]` : 'data:[redacted]';
  }
  if (trimmed.startsWith('blob:')) {
    return trimmed.slice(0, 64);
  }
  try {
    const parsed = new URL(trimmed, 'https://fairtest.local');
    const clean =
      parsed.origin === 'https://fairtest.local'
        ? parsed.pathname
        : `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    return clean.slice(0, 140);
  } catch {
    return trimmed.split('?')[0].slice(0, 140);
  }
}

function normalizeAllowedHosts(hosts?: string[]): Set<string> {
  const out = new Set<string>();
  if (!hosts) return out;
  for (const h of hosts) {
    const clean = String(h || '').trim().toLowerCase();
    if (clean) out.add(clean);
  }
  return out;
}

export function evaluateExamConnectionAttempt(
  input: ConnectionEvaluationInput,
): ConnectionEvaluationResult {
  const channel = input.channel;
  const rawTarget = String(input.targetUrl || '').trim();
  const safeDisplay = redactTargetForDisplay(rawTarget);
  const lower = rawTarget.toLowerCase();

  if (
    channel === 'websocket' ||
    channel === 'eventsource' ||
    channel === 'webrtc' ||
    channel === 'broadcast' ||
    channel === 'popup'
  ) {
    const labelMap: Record<string, string> = {
      websocket: 'WebSocket connection',
      eventsource: 'Server-Sent Events connection',
      webrtc: 'WebRTC peer/media data connection',
      broadcast: 'cross-tab BroadcastChannel connection',
      popup: 'new window / popup navigation',
    };
    return {
      allowed: false,
      reason: `Blocked outbound ${labelMap[channel] || channel} during active exam`,
      normalizedTarget: safeDisplay,
      host: '',
      channel,
    };
  }

  if (channel === 'beacon') {
    return {
      allowed: false,
      reason: 'Blocked navigator.sendBeacon background transmission during active exam',
      normalizedTarget: safeDisplay,
      host: '',
      channel,
    };
  }

  if (!rawTarget) {
    return {
      allowed: false,
      reason: `Blocked empty ${channel} connection target during active exam`,
      normalizedTarget: 'empty',
      host: '',
      channel,
    };
  }

  for (const scheme of BLOCKED_SCHEMES) {
    if (lower.startsWith(scheme)) {
      return {
        allowed: false,
        reason: `Blocked ${scheme.replace(':', '')} protocol ${channel} attempt`,
        normalizedTarget: safeDisplay,
        host: '',
        channel,
      };
    }
  }

  if (lower.startsWith('ws:') || lower.startsWith('wss:')) {
    return {
      allowed: false,
      reason: 'Blocked WebSocket protocol connection during active exam',
      normalizedTarget: safeDisplay,
      host: '',
      channel,
    };
  }

  if (lower.startsWith('data:')) {
    return {
      allowed: false,
      reason: `Blocked data-URI ${channel} connection during active exam`,
      normalizedTarget: safeDisplay,
      host: '',
      channel,
    };
  }

  if (lower.startsWith('blob:')) {
    if (channel === 'dom_resource' || channel === 'worker') {
      return {
        allowed: true,
        reason: 'Internal local blob resource',
        normalizedTarget: safeDisplay,
        host: '',
        channel,
      };
    }
    return {
      allowed: false,
      reason: `Blocked outbound blob ${channel} transmission during active exam`,
      normalizedTarget: safeDisplay,
      host: '',
      channel,
    };
  }

  let parsedAppOrigin: URL;
  try {
    parsedAppOrigin = new URL(input.appOrigin);
  } catch {
    return {
      allowed: false,
      reason: 'Unable to verify exam origin; outbound connection blocked',
      normalizedTarget: safeDisplay,
      host: '',
      channel,
    };
  }

  let parsedTarget: URL;
  try {
    parsedTarget = new URL(rawTarget, parsedAppOrigin.origin);
  } catch {
    return {
      allowed: false,
      reason: `Blocked malformed ${channel} target URL`,
      normalizedTarget: safeDisplay,
      host: '',
      channel,
    };
  }

  if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
    return {
      allowed: false,
      reason: `Blocked non-HTTP protocol (${parsedTarget.protocol}) during active exam`,
      normalizedTarget: safeDisplay,
      host: parsedTarget.host,
      channel,
    };
  }

  const targetHost = parsedTarget.host.toLowerCase();
  const isSameOrigin = parsedTarget.origin === parsedAppOrigin.origin;

  if (channel === 'navigation') {
    return {
      allowed: false,
      reason: `Blocked external navigation / download attempt to ${targetHost || safeDisplay}`,
      normalizedTarget: safeDisplay,
      host: targetHost,
      channel,
    };
  }

  if (channel === 'worker') {
    if (
      isSameOrigin &&
      (parsedTarget.pathname.startsWith('/assets/') ||
        parsedTarget.pathname.startsWith('/src/') ||
        parsedTarget.pathname.startsWith('/models/'))
    ) {
      return {
        allowed: true,
        reason: 'Same-origin application worker',
        normalizedTarget: safeDisplay,
        host: targetHost,
        channel,
      };
    }
    return {
      allowed: false,
      reason: `Blocked unauthorized background Worker (${targetHost || safeDisplay}) during active exam`,
      normalizedTarget: safeDisplay,
      host: targetHost,
      channel,
    };
  }

  if (isSameOrigin) {
    const pathname = parsedTarget.pathname;
    if (SAME_ORIGIN_ALLOWED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
      return {
        allowed: true,
        reason: 'Authorized FairTest exam endpoint or local asset',
        normalizedTarget: safeDisplay,
        host: targetHost,
        channel,
      };
    }
    return {
      allowed: false,
      reason: `Blocked unauthorized same-origin ${channel} target (${pathname})`,
      normalizedTarget: safeDisplay,
      host: targetHost,
      channel,
    };
  }

  const allowedHostSet = normalizeAllowedHosts(input.allowedHosts);
  if (
    (channel === 'fetch' || channel === 'xhr') &&
    allowedHostSet.has(targetHost) &&
    parsedTarget.protocol === 'https:' &&
    SUPABASE_ALLOWED_PATH_PREFIXES.some((prefix) => parsedTarget.pathname.startsWith(prefix))
  ) {
    return {
      allowed: true,
      reason: 'Authorized exam database synchronization request',
      normalizedTarget: safeDisplay,
      host: targetHost,
      channel,
    };
  }

  return {
    allowed: false,
    reason: `Blocked outbound ${channel} connection to unauthorized host (${targetHost || safeDisplay})`,
    normalizedTarget: safeDisplay,
    host: targetHost,
    channel,
  };
}

let guardActive = false;
let cleanupActiveFn: (() => void) | null = null;
let allowedNetworkCount = 0;
let blockedConnectionCount = 0;
let monitoredIoCount = 0;
let clipboardIoCount = 0;
let hardwareIoCount = 0;
let dropIoCount = 0;
let eventSeq = 0;
let lastDedupKey = '';
let lastDedupAtMs = 0;
const recentEvents: ExamIoEvent[] = [];
const listeners = new Set<(event: ExamIoEvent, snapshot: ExamIoGuardSnapshot) => void>();

export function getExamIoGuardSnapshot(): ExamIoGuardSnapshot {
  return {
    active: guardActive,
    allowedNetworkCount,
    blockedConnectionCount,
    monitoredIoCount,
    clipboardIoCount,
    hardwareIoCount,
    dropIoCount,
    recentEvents: [...recentEvents],
  };
}

export function subscribeExamIoGuard(
  listener: (event: ExamIoEvent, snapshot: ExamIoGuardSnapshot) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetExamIoGuardForTests(): void {
  if (cleanupActiveFn) {
    cleanupActiveFn();
    cleanupActiveFn = null;
  }
  guardActive = false;
  allowedNetworkCount = 0;
  blockedConnectionCount = 0;
  monitoredIoCount = 0;
  clipboardIoCount = 0;
  hardwareIoCount = 0;
  dropIoCount = 0;
  eventSeq = 0;
  lastDedupKey = '';
  lastDedupAtMs = 0;
  recentEvents.length = 0;
  listeners.clear();
}

function emitIoEvent(
  event: Omit<ExamIoEvent, 'id' | 'timestamp'>,
  onFlaggedEvent?: (event: ExamIoEvent) => void,
): void {
  const now = Date.now();
  const dedupKey = `${event.category}|${event.channel || ''}|${event.target}|${event.blocked}`;
  if (
    event.severity !== 'info' &&
    dedupKey === lastDedupKey &&
    now - lastDedupAtMs < DEDUP_WINDOW_MS
  ) {
    return;
  }
  if (event.severity !== 'info') {
    lastDedupKey = dedupKey;
    lastDedupAtMs = now;
  }

  eventSeq += 1;
  const fullEvent: ExamIoEvent = {
    ...event,
    id: `io_${eventSeq}_${now.toString(36)}`,
    timestamp: new Date(now).toISOString(),
  };

  if (event.category === 'connection_allowed') {
    allowedNetworkCount += 1;
  } else {
    monitoredIoCount += 1;
    if (event.category === 'connection_blocked') blockedConnectionCount += 1;
    if (event.category === 'clipboard_io') clipboardIoCount += 1;
    if (event.category === 'hardware_io' || event.category === 'device_change_io' || event.category === 'peripheral_io') {
      hardwareIoCount += 1;
    }
    if (event.category === 'file_drop_io' || event.category === 'file_input_io') {
      dropIoCount += 1;
    }
  }

  recentEvents.unshift(fullEvent);
  if (recentEvents.length > MAX_RECENT_EVENTS) {
    recentEvents.length = MAX_RECENT_EVENTS;
  }

  const snap = getExamIoGuardSnapshot();
  listeners.forEach((fn) => {
    try {
      fn(fullEvent, snap);
    } catch {
      // Ignore subscriber errors
    }
  });

  if (fullEvent.severity === 'violation' && onFlaggedEvent) {
    try {
      onFlaggedEvent(fullEvent);
    } catch {
      // Ignore callback errors
    }
  }
}

function patchPropertySafely<T>(
  target: object | null | undefined,
  propName: string,
  createReplacement: (original: T) => T,
): (() => void) | null {
  if (!target) return null;
  const record = target as Record<string, unknown>;
  let current: unknown;
  try {
    current = record[propName];
  } catch {
    return null;
  }
  if (current === undefined || current === null) {
    return null;
  }

  const original = current as T;
  const ownDesc = Object.getOwnPropertyDescriptor(target, propName);

  if (ownDesc && !ownDesc.configurable) {
    if (!ownDesc.writable) {
      return null;
    }
    try {
      const wrapped = createReplacement(original);
      record[propName] = wrapped;
      return () => {
        try {
          record[propName] = original;
        } catch {
          // Ignore restore error on non-configurable globals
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
    const wrapped = createReplacement(original);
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
        // Ignore restore error
      }
    };
  } catch {
    return null;
  }
}

export interface InstallExamIoGuardOptions {
  allowedHosts?: string[];
  appOrigin?: string;
  win?: (Window & Record<string, unknown>) | null;
  doc?: Document | null;
  nav?: (Navigator & Record<string, unknown>) | null;
  onFlaggedEvent?: (event: ExamIoEvent) => void;
}

export function installExamIoAndConnectionGuard(
  options: InstallExamIoGuardOptions = {},
): () => void {
  const win =
    options.win !== undefined
      ? options.win
      : typeof window !== 'undefined'
        ? (window as unknown as Window & Record<string, unknown>)
        : null;
  const doc =
    options.doc !== undefined
      ? options.doc
      : typeof document !== 'undefined'
        ? document
        : null;
  const nav =
    options.nav !== undefined
      ? options.nav
      : typeof navigator !== 'undefined'
        ? (navigator as unknown as Navigator & Record<string, unknown>)
        : null;

  if (!win || !doc) {
    return () => {};
  }

  if (guardActive && cleanupActiveFn) {
    return cleanupActiveFn;
  }

  const appOrigin =
    options.appOrigin ||
    (win.location && typeof win.location.origin === 'string' && win.location.origin !== 'null'
      ? win.location.origin
      : 'http://localhost:3000');
  const allowedHosts = options.allowedHosts ?? [];
  const onFlagged = options.onFlaggedEvent;

  guardActive = true;
  allowedNetworkCount = 0;
  blockedConnectionCount = 0;
  monitoredIoCount = 0;
  clipboardIoCount = 0;
  hardwareIoCount = 0;
  dropIoCount = 0;
  recentEvents.length = 0;

  const restoreHooks: Array<() => void> = [];

  const checkTarget = (rawUrl: string, channel: ConnectionChannel): ConnectionEvaluationResult => {
    return evaluateExamConnectionAttempt({
      targetUrl: rawUrl,
      channel,
      appOrigin,
      allowedHosts,
    });
  };

  // 1. Outbound fetch lockdown
  const restoreFetch = patchPropertySafely<
    (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  >(win, 'fetch', (originalFetch) => {
    return function examLockedFetch(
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
              : String(input || '');

      const verdict = checkTarget(urlStr, 'fetch');
      if (!verdict.allowed) {
        emitIoEvent(
          {
            category: 'connection_blocked',
            channel: 'fetch',
            blocked: true,
            summary: verdict.reason,
            target: verdict.normalizedTarget,
            severity: 'violation',
          },
          onFlagged,
        );
        return Promise.reject(
          new DOMException('Outbound network connection blocked during active exam.', 'SecurityError'),
        );
      }

      emitIoEvent({
        category: 'connection_allowed',
        channel: 'fetch',
        blocked: false,
        summary: `Authorized exam fetch (${verdict.host || 'local'})`,
        target: verdict.normalizedTarget,
        severity: 'info',
      });
      return originalFetch.call(win, input, init);
    };
  });
  if (restoreFetch) restoreHooks.push(restoreFetch);

  // 2. XMLHttpRequest.prototype.open lockdown
  const XhrCtor = (win.XMLHttpRequest as typeof XMLHttpRequest | undefined) ??
    (typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest : undefined);
  if (XhrCtor && XhrCtor.prototype) {
    const restoreXhrOpen = patchPropertySafely<
      (
        this: XMLHttpRequest,
        method: string,
        url: string | URL,
        async?: boolean,
        username?: string | null,
        password?: string | null,
      ) => void
    >(XhrCtor.prototype, 'open', (originalOpen) => {
      return function examLockedXhrOpen(
        this: XMLHttpRequest,
        method: string,
        url: string | URL,
        async?: boolean,
        username?: string | null,
        password?: string | null,
      ): void {
        const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.href : String(url || '');
        const verdict = checkTarget(urlStr, 'xhr');
        if (!verdict.allowed) {
          emitIoEvent(
            {
              category: 'connection_blocked',
              channel: 'xhr',
              blocked: true,
              summary: verdict.reason,
              target: verdict.normalizedTarget,
              severity: 'violation',
            },
            onFlagged,
          );
          throw new DOMException(
            'Outbound XHR connection blocked during active exam.',
            'SecurityError',
          );
        }
        emitIoEvent({
          category: 'connection_allowed',
          channel: 'xhr',
          blocked: false,
          summary: `Authorized exam XHR (${verdict.host || 'local'})`,
          target: verdict.normalizedTarget,
          severity: 'info',
        });
        if (async === undefined) {
          return originalOpen.call(this, method, url, true);
        }
        return originalOpen.call(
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

  // 3. WebSocket lockdown
  const restoreWs = patchPropertySafely<typeof WebSocket>(win, 'WebSocket', (OriginalWs) => {
    const GuardedWebSocket = function (
      this: unknown,
      url: string | URL,
      _protocols?: string | string[],
    ): WebSocket {
      const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.href : String(url || '');
      const verdict = checkTarget(urlStr, 'websocket');
      emitIoEvent(
        {
          category: 'connection_blocked',
          channel: 'websocket',
          blocked: true,
          summary: verdict.reason,
          target: verdict.normalizedTarget,
          severity: 'violation',
        },
        onFlagged,
      );
      throw new DOMException(
        'WebSocket connections are blocked during an active exam.',
        'SecurityError',
      );
    } as unknown as typeof WebSocket;
    try {
      Object.defineProperties(GuardedWebSocket, {
        CONNECTING: {value: 0},
        OPEN: {value: 1},
        CLOSING: {value: 2},
        CLOSED: {value: 3},
      });
      if (OriginalWs && OriginalWs.prototype) {
        GuardedWebSocket.prototype = OriginalWs.prototype;
      }
    } catch {
      // Ignore non-configurable static props
    }
    return GuardedWebSocket;
  });
  if (restoreWs) restoreHooks.push(restoreWs);

  // 4. EventSource (SSE) lockdown
  const restoreEventSource = patchPropertySafely<typeof EventSource>(
    win,
    'EventSource',
    (OriginalEs) => {
      const GuardedEventSource = function (
        this: unknown,
        url: string | URL,
      ): EventSource {
        const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.href : String(url || '');
        const verdict = checkTarget(urlStr, 'eventsource');
        emitIoEvent(
          {
            category: 'connection_blocked',
            channel: 'eventsource',
            blocked: true,
            summary: verdict.reason,
            target: verdict.normalizedTarget,
            severity: 'violation',
          },
          onFlagged,
        );
        throw new DOMException(
          'EventSource connections are blocked during an active exam.',
          'SecurityError',
        );
      } as unknown as typeof EventSource;
      try {
        if (OriginalEs && OriginalEs.prototype) {
          GuardedEventSource.prototype = OriginalEs.prototype;
        }
      } catch {
        // Ignore
      }
      return GuardedEventSource;
    },
  );
  if (restoreEventSource) restoreHooks.push(restoreEventSource);

  // 5. navigator.sendBeacon lockdown
  if (nav) {
    const restoreBeacon = patchPropertySafely<
      (url: string | URL, data?: BodyInit | null) => boolean
    >(nav, 'sendBeacon', () => {
      return function examLockedSendBeacon(
        url: string | URL,
        _data?: BodyInit | null,
      ): boolean {
        const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.href : String(url || '');
        const verdict = checkTarget(urlStr, 'beacon');
        emitIoEvent(
          {
            category: 'connection_blocked',
            channel: 'beacon',
            blocked: true,
            summary: verdict.reason,
            target: verdict.normalizedTarget,
            severity: 'violation',
          },
          onFlagged,
        );
        return false;
      };
    });
    if (restoreBeacon) restoreHooks.push(restoreBeacon);
  }

  // 6. WebRTC RTCPeerConnection lockdown (prevents P2P screen share / data channels)
  for (const rtcKey of ['RTCPeerConnection', 'webkitRTCPeerConnection'] as const) {
    const restoreRtc = patchPropertySafely<unknown>(win, rtcKey, () => {
      return function GuardedRtcPeerConnection(): never {
        emitIoEvent(
          {
            category: 'connection_blocked',
            channel: 'webrtc',
            blocked: true,
            summary: 'Blocked WebRTC peer connection attempt during active exam',
            target: rtcKey,
            severity: 'violation',
          },
          onFlagged,
        );
        throw new DOMException(
          'WebRTC peer connections are blocked during an active exam.',
          'SecurityError',
        );
      };
    });
    if (restoreRtc) restoreHooks.push(restoreRtc);
  }

  // 7. BroadcastChannel lockdown (blocks cross-tab messaging)
  const restoreBroadcast = patchPropertySafely<unknown>(win, 'BroadcastChannel', () => {
    return function GuardedBroadcastChannel(name?: string): never {
      emitIoEvent(
        {
          category: 'connection_blocked',
          channel: 'broadcast',
          blocked: true,
          summary: 'Blocked cross-tab BroadcastChannel during active exam',
          target: String(name || 'channel').slice(0, 60),
          severity: 'violation',
        },
        onFlagged,
      );
      throw new DOMException(
        'BroadcastChannel cross-tab communication is blocked during an active exam.',
        'SecurityError',
      );
    };
  });
  if (restoreBroadcast) restoreHooks.push(restoreBroadcast);

  // 8. Worker & SharedWorker lockdown
  const restoreWorker = patchPropertySafely<typeof Worker>(win, 'Worker', (OriginalWorker) => {
    return function GuardedWorker(
      scriptURL: string | URL,
      workerOpts?: WorkerOptions,
    ): Worker {
      const urlStr =
        typeof scriptURL === 'string'
          ? scriptURL
          : scriptURL instanceof URL
            ? scriptURL.href
            : String(scriptURL || '');
      const verdict = checkTarget(urlStr, 'worker');
      if (!verdict.allowed) {
        emitIoEvent(
          {
            category: 'connection_blocked',
            channel: 'worker',
            blocked: true,
            summary: verdict.reason,
            target: verdict.normalizedTarget,
            severity: 'violation',
          },
          onFlagged,
        );
        throw new DOMException('External background Workers are blocked during active exam.', 'SecurityError');
      }
      return new OriginalWorker(scriptURL, workerOpts);
    } as unknown as typeof Worker;
  });
  if (restoreWorker) restoreHooks.push(restoreWorker);

  const restoreSharedWorker = patchPropertySafely<unknown>(win, 'SharedWorker', () => {
    return function GuardedSharedWorker(scriptURL?: string | URL): never {
      const urlStr =
        typeof scriptURL === 'string'
          ? scriptURL
          : scriptURL instanceof URL
            ? scriptURL.href
            : String(scriptURL || '');
      emitIoEvent(
        {
          category: 'connection_blocked',
          channel: 'worker',
          blocked: true,
          summary: 'Blocked SharedWorker cross-tab connection during active exam',
          target: redactTargetForDisplay(urlStr),
          severity: 'violation',
        },
        onFlagged,
      );
      throw new DOMException('SharedWorker is blocked during an active exam.', 'SecurityError');
    };
  });
  if (restoreSharedWorker) restoreHooks.push(restoreSharedWorker);

  // 9. window.open & window.print lockdown
  const restoreOpen = patchPropertySafely<
    (url?: string | URL, target?: string, features?: string) => Window | null
  >(win, 'open', () => {
    return function examLockedWindowOpen(url?: string | URL): Window | null {
      const urlStr = url ? String(url) : 'about:blank';
      emitIoEvent(
        {
          category: 'connection_blocked',
          channel: 'popup',
          blocked: true,
          summary: 'Blocked new window / popup connection during active exam',
          target: redactTargetForDisplay(urlStr),
          severity: 'violation',
        },
        onFlagged,
      );
      return null;
    };
  });
  if (restoreOpen) restoreHooks.push(restoreOpen);

  const restorePrint = patchPropertySafely<() => void>(win, 'print', () => {
    return function examLockedPrint(): void {
      emitIoEvent(
        {
          category: 'print_share_io',
          blocked: true,
          summary: 'Blocked print output during active exam',
          target: 'window.print',
          severity: 'violation',
        },
        onFlagged,
      );
    };
  });
  if (restorePrint) restoreHooks.push(restorePrint);

  // 10. Programmatic Clipboard & Share & Hardware Device I/O lockdown
  if (nav) {
    const clipboard = nav.clipboard as unknown as Record<string, unknown> | undefined;
    if (clipboard && typeof clipboard === 'object') {
      for (const method of ['read', 'readText', 'write', 'writeText'] as const) {
        const restoreClip = patchPropertySafely<(...args: unknown[]) => Promise<unknown>>(
          clipboard,
          method,
          () => {
            return function examLockedClipboard(): Promise<unknown> {
              emitIoEvent(
                {
                  category: 'clipboard_io',
                  blocked: true,
                  summary: `Blocked navigator.clipboard.${method}() I/O during active exam`,
                  target: `clipboard.${method}`,
                  severity: 'violation',
                },
                onFlagged,
              );
              return Promise.reject(
                new DOMException('Clipboard I/O is blocked during an active exam.', 'SecurityError'),
              );
            };
          },
        );
        if (restoreClip) restoreHooks.push(restoreClip);
      }
    }

    const restoreShare = patchPropertySafely<(data?: ShareData) => Promise<void>>(
      nav,
      'share',
      () => {
        return function examLockedShare(): Promise<void> {
          emitIoEvent(
            {
              category: 'print_share_io',
              blocked: true,
              summary: 'Blocked navigator.share() external share I/O during active exam',
              target: 'navigator.share',
              severity: 'violation',
            },
            onFlagged,
          );
          return Promise.reject(
            new DOMException('External share I/O is blocked during active exam.', 'SecurityError'),
          );
        };
      },
    );
    if (restoreShare) restoreHooks.push(restoreShare);

    const hardwareSpecs: Array<{
      hostKey: string;
      method: string;
      label: string;
    }> = [
      {hostKey: 'usb', method: 'requestDevice', label: 'WebUSB'},
      {hostKey: 'hid', method: 'requestDevice', label: 'WebHID'},
      {hostKey: 'serial', method: 'requestPort', label: 'WebSerial'},
      {hostKey: 'bluetooth', method: 'requestDevice', label: 'WebBluetooth'},
    ];
    for (const hw of hardwareSpecs) {
      const hostObj = nav[hw.hostKey] as Record<string, unknown> | undefined;
      if (hostObj && typeof hostObj === 'object') {
        const restoreHw = patchPropertySafely<(...args: unknown[]) => Promise<unknown>>(
          hostObj,
          hw.method,
          () => {
            return function examLockedHardwareIo(): Promise<unknown> {
              emitIoEvent(
                {
                  category: 'hardware_io',
                  blocked: true,
                  summary: `Blocked ${hw.label} hardware I/O request during active exam`,
                  target: `${hw.hostKey}.${hw.method}`,
                  severity: 'violation',
                },
                onFlagged,
              );
              return Promise.reject(
                new DOMException(`${hw.label} hardware I/O is blocked during exam.`, 'SecurityError'),
              );
            };
          },
        );
        if (restoreHw) restoreHooks.push(restoreHw);
      }
    }

    const restoreMidi = patchPropertySafely<(...args: unknown[]) => Promise<unknown>>(
      nav,
      'requestMIDIAccess',
      () => {
        return function examLockedMidi(): Promise<unknown> {
          emitIoEvent(
            {
              category: 'hardware_io',
              blocked: true,
              summary: 'Blocked WebMIDI hardware I/O request during active exam',
              target: 'navigator.requestMIDIAccess',
              severity: 'violation',
            },
            onFlagged,
          );
          return Promise.reject(
            new DOMException('MIDI hardware access is blocked during active exam.', 'SecurityError'),
          );
        };
      },
    );
    if (restoreMidi) restoreHooks.push(restoreMidi);
  }

  // 11. DOM & I/O Event Listeners
  const onDomClick = (ev: Event) => {
    const target = ev.target as Element | null;
    const anchor = target?.closest?.('a') as HTMLAnchorElement | null;
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    const hasDownload = anchor.hasAttribute('download');
    const isBlankTarget = anchor.getAttribute('target') === '_blank';
    if (!href && !hasDownload && !isBlankTarget) return;
    if (href.startsWith('#')) return;

    const verdict = checkTarget(href || window.location.href, 'navigation');
    if (!verdict.allowed || hasDownload || isBlankTarget) {
      ev.preventDefault();
      ev.stopPropagation();
      emitIoEvent(
        {
          category: 'connection_blocked',
          channel: 'navigation',
          blocked: true,
          summary: hasDownload
            ? 'Blocked file download link during active exam'
            : verdict.reason,
          target: verdict.normalizedTarget,
          severity: 'violation',
        },
        onFlagged,
      );
    }
  };

  const onDomSubmit = (ev: Event) => {
    const form = ev.target as HTMLFormElement | null;
    if (!form || typeof form.getAttribute !== 'function') return;
    const action = form.getAttribute('action') || '';
    if (!action) return;
    const verdict = checkTarget(action, 'navigation');
    if (!verdict.allowed) {
      ev.preventDefault();
      ev.stopPropagation();
      emitIoEvent(
        {
          category: 'connection_blocked',
          channel: 'navigation',
          blocked: true,
          summary: 'Blocked external form submission during active exam',
          target: verdict.normalizedTarget,
          severity: 'violation',
        },
        onFlagged,
      );
    }
  };

  const onDragOver = (ev: Event) => {
    ev.preventDefault();
  };

  const onDrop = (ev: Event) => {
    ev.preventDefault();
    ev.stopPropagation();
    const dragEv = ev as DragEvent;
    const fileCount = dragEv.dataTransfer?.files?.length ?? 0;
    emitIoEvent(
      {
        category: 'file_drop_io',
        blocked: true,
        summary:
          fileCount > 0
            ? `Blocked drag-and-drop file I/O (${fileCount} file${fileCount === 1 ? '' : 's'})`
            : 'Blocked drag-and-drop content I/O into exam window',
        target: fileCount > 0 ? `${fileCount} file(s)` : 'drag-drop',
        severity: 'violation',
      },
      onFlagged,
    );
  };

  const onFileInputChange = (ev: Event) => {
    const target = ev.target as HTMLInputElement | null;
    if (!target || target.tagName !== 'INPUT' || target.type !== 'file') return;
    ev.preventDefault();
    try {
      target.value = '';
    } catch {
      // Ignore read-only reset error
    }
    emitIoEvent(
      {
        category: 'file_input_io',
        blocked: true,
        summary: 'Blocked file picker I/O input during active exam',
        target: 'input[type=file]',
        severity: 'violation',
      },
      onFlagged,
    );
  };

  const onDomClipboard = (ev: Event) => {
    emitIoEvent({
      category: 'clipboard_io',
      blocked: true,
      summary: `Monitored DOM clipboard ${ev.type} I/O attempt`,
      target: `dom.${ev.type}`,
      severity: 'warning',
    });
  };

  const onBeforePrint = (ev: Event) => {
    ev.preventDefault?.();
    emitIoEvent(
      {
        category: 'print_share_io',
        blocked: true,
        summary: 'Blocked browser beforeprint I/O trigger during active exam',
        target: 'beforeprint',
        severity: 'violation',
      },
      onFlagged,
    );
  };

  const onStorageEvent = (ev: StorageEvent) => {
    emitIoEvent(
      {
        category: 'storage_io',
        blocked: false,
        summary: 'Detected cross-tab localStorage I/O mutation during active exam',
        target: String(ev.key || 'storage').slice(0, 60),
        severity: 'warning',
      },
      onFlagged,
    );
  };

  const onWindowMessage = (ev: MessageEvent) => {
    if (!ev.origin || ev.origin === appOrigin || ev.origin === 'null') return;
    emitIoEvent(
      {
        category: 'cross_origin_message_io',
        blocked: false,
        summary: `Monitored cross-origin postMessage from ${redactTargetForDisplay(ev.origin)}`,
        target: redactTargetForDisplay(ev.origin),
        severity: 'warning',
      },
      onFlagged,
    );
  };

  const onGamepadChange = (ev: Event) => {
    emitIoEvent(
      {
        category: 'peripheral_io',
        blocked: false,
        summary: `Detected external controller/HID I/O (${ev.type})`,
        target: ev.type,
        severity: 'warning',
      },
      onFlagged,
    );
  };

  const onDeviceChange = () => {
    emitIoEvent(
      {
        category: 'device_change_io',
        blocked: false,
        summary: 'Detected media/hardware device change during active exam',
        target: 'mediaDevices.devicechange',
        severity: 'warning',
      },
      onFlagged,
    );
  };

  let lastInputBumpMs = 0;
  const onPassiveIoActivity = () => {
    const now = Date.now();
    if (now - lastInputBumpMs < 1500) return;
    lastInputBumpMs = now;
    monitoredIoCount += 1;
  };

  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('click', onDomClick, true);
    doc.addEventListener('submit', onDomSubmit, true);
    doc.addEventListener('dragover', onDragOver, true);
    doc.addEventListener('drop', onDrop, true);
    doc.addEventListener('change', onFileInputChange, true);
    doc.addEventListener('copy', onDomClipboard, true);
    doc.addEventListener('cut', onDomClipboard, true);
    doc.addEventListener('paste', onDomClipboard, true);
    doc.addEventListener('keydown', onPassiveIoActivity, true);
    doc.addEventListener('pointerdown', onPassiveIoActivity, true);
  }

  if (typeof win.addEventListener === 'function') {
    win.addEventListener('beforeprint', onBeforePrint);
    win.addEventListener('storage', onStorageEvent);
    win.addEventListener('message', onWindowMessage);
    win.addEventListener('gamepadconnected', onGamepadChange);
    win.addEventListener('gamepaddisconnected', onGamepadChange);
  }

  const mediaDevices = nav?.mediaDevices as
    | (MediaDevices & {
        addEventListener?: (type: string, fn: EventListener) => void;
        removeEventListener?: (type: string, fn: EventListener) => void;
      })
    | undefined;
  if (mediaDevices && typeof mediaDevices.addEventListener === 'function') {
    mediaDevices.addEventListener('devicechange', onDeviceChange);
  }

  // 12. DOM MutationObserver blocking unauthorized dynamically injected external tags (<script>, <iframe>, <link>, <img>, <object>, <embed>, <meta refresh>)
  let observer: MutationObserver | null = null;
  if (typeof MutationObserver !== 'undefined' && doc.documentElement) {
    const inspectNode = (el: Element) => {
      const tag = el.tagName?.toUpperCase?.() || '';
      if (!tag) return;

      if (tag === 'META') {
        const httpEquiv = (el.getAttribute('http-equiv') || '').toLowerCase();
        if (httpEquiv === 'refresh') {
          el.remove();
          emitIoEvent(
            {
              category: 'connection_blocked',
              channel: 'dom_resource',
              blocked: true,
              summary: 'Blocked dynamic meta-refresh redirect during active exam',
              target: 'meta[http-equiv=refresh]',
              severity: 'violation',
            },
            onFlagged,
          );
        }
        return;
      }

      if (tag === 'SCRIPT' || tag === 'IFRAME' || tag === 'LINK' || tag === 'IMG' || tag === 'OBJECT' || tag === 'EMBED') {
        const rawUrl =
          el.getAttribute('src') ||
          el.getAttribute('href') ||
          el.getAttribute('data') ||
          '';
        if (!rawUrl) return;
        const verdict = checkTarget(rawUrl, 'dom_resource');
        if (!verdict.allowed) {
          try {
            el.removeAttribute('src');
            el.removeAttribute('href');
            el.removeAttribute('data');
            el.remove();
          } catch {
            // Ignore removal failures
          }
          emitIoEvent(
            {
              category: 'connection_blocked',
              channel: 'dom_resource',
              blocked: true,
              summary: `Blocked dynamic <${tag.toLowerCase()}> external connection`,
              target: verdict.normalizedTarget,
              severity: 'violation',
            },
            onFlagged,
          );
        }
      }
    };

    observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'childList') {
          m.addedNodes.forEach((node) => {
            if (node.nodeType === 1) {
              inspectNode(node as Element);
            }
          });
        } else if (m.type === 'attributes' && m.target.nodeType === 1) {
          inspectNode(m.target as Element);
        }
      }
    });
    observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'href', 'data', 'http-equiv'],
    });
  }

  cleanupActiveFn = () => {
    observer?.disconnect();
    if (typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('click', onDomClick, true);
      doc.removeEventListener('submit', onDomSubmit, true);
      doc.removeEventListener('dragover', onDragOver, true);
      doc.removeEventListener('drop', onDrop, true);
      doc.removeEventListener('change', onFileInputChange, true);
      doc.removeEventListener('copy', onDomClipboard, true);
      doc.removeEventListener('cut', onDomClipboard, true);
      doc.removeEventListener('paste', onDomClipboard, true);
      doc.removeEventListener('keydown', onPassiveIoActivity, true);
      doc.removeEventListener('pointerdown', onPassiveIoActivity, true);
    }

    if (typeof win.removeEventListener === 'function') {
      win.removeEventListener('beforeprint', onBeforePrint);
      win.removeEventListener('storage', onStorageEvent);
      win.removeEventListener('message', onWindowMessage);
      win.removeEventListener('gamepadconnected', onGamepadChange);
      win.removeEventListener('gamepaddisconnected', onGamepadChange);
    }

    if (mediaDevices && typeof mediaDevices.removeEventListener === 'function') {
      mediaDevices.removeEventListener('devicechange', onDeviceChange);
    }

    for (let i = restoreHooks.length - 1; i >= 0; i -= 1) {
      restoreHooks[i]();
    }

    guardActive = false;
    cleanupActiveFn = null;
  };

  return cleanupActiveFn;
}
