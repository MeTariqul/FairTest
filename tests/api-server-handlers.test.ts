import test from 'node:test';
import assert from 'node:assert/strict';
import publicStatusHandler from '../api/server/public-status.js';
import sessionHintHandler from '../api/server/session-hint.js';

const ENV_KEYS = [
  'VITE_SUPABASE_URL',
  'SUPABASE_URL',
  'VITE_SUPABASE_ANON_KEY',
  'VITE_SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_ANON_KEY',
  'SUPABASE_PUBLISHABLE_KEY',
] as const;

function withSupabaseEnvCleared<T>(fn: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  return fn().finally(() => {
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function mockRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    setHeader() {
      return res;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
    end() {
      return res;
    },
  };
  return res;
}

test('public-status falls back to rbac defaults when Supabase is unconfigured', async () => {
  await withSupabaseEnvCleared(async () => {
    const res = mockRes();
    await publicStatusHandler({method: 'GET', headers: {}}, res);
    assert.equal(res.statusCode, 200);
    const body = res.body as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(body.allow_public_registration, true);
    assert.equal(body.portal_title, 'FairTest');
    assert.equal(body.accent_theme, 'blue');
    assert.equal(body.evidence_retention_days, 30);
    assert.equal(body.default_passing_percentage, 50);
  });
});

test('public-status rejects non-GET methods', async () => {
  const res = mockRes();
  await publicStatusHandler({method: 'POST', headers: {}}, res);
  assert.equal(res.statusCode, 405);
});

test('session-hint reports signed_in:false without a bearer token', async () => {
  await withSupabaseEnvCleared(async () => {
    const res = mockRes();
    await sessionHintHandler({method: 'GET', headers: {}}, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {ok: true, signed_in: false});
  });
});

test('session-hint reports signed_in:false for a token when Supabase is unconfigured', async () => {
  await withSupabaseEnvCleared(async () => {
    const res = mockRes();
    await sessionHintHandler(
      {method: 'GET', headers: {authorization: 'Bearer fake-token'}},
      res,
    );
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {ok: true, signed_in: false});
  });
});
