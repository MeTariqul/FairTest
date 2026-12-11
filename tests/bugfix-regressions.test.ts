import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  computeClockCountdownSeconds,
  normalizeRiskThresholds,
  parseFiniteIntInRange,
  sortAnalyticsQuestionsHardestFirst,
  validateExamScheduleWindow,
} from '../src/utils/examLogic';

test('computeClockCountdownSeconds handles wall-clock jumps and floors at zero', () => {
  const startMs = 1_700_000_000_000;
  const targetEndMs = startMs + 60_000;
  assert.equal(computeClockCountdownSeconds(targetEndMs, startMs), 60);
  // Simulated 12.2s browser background throttling jump -> 47.8s left -> ceil to 48s
  assert.equal(computeClockCountdownSeconds(targetEndMs, startMs + 12_200), 48);
  // Past target -> clamped at 0
  assert.equal(computeClockCountdownSeconds(targetEndMs, targetEndMs + 5_000), 0);
  assert.equal(computeClockCountdownSeconds(Number.NaN, startMs), 0);
});

test('parseFiniteIntInRange preserves explicit zero and clamps invalid or out-of-range inputs', () => {
  assert.equal(parseFiniteIntInRange(0, 50, 0, 100), 0);
  assert.equal(parseFiniteIntInRange('0', 50, 0, 100), 0);
  assert.equal(parseFiniteIntInRange('', 50, 0, 100), 50);
  assert.equal(parseFiniteIntInRange(Number.NaN, 30, 1, 360), 30);
  assert.equal(parseFiniteIntInRange(150, 50, 0, 100), 100);
  assert.equal(parseFiniteIntInRange(-10, 50, 0, 100), 0);
  assert.equal(parseFiniteIntInRange(42.6, 1, 1, 100), 43);
});

test('normalizeRiskThresholds preserves low_max = 0 and keeps medium_max > low_max', () => {
  assert.deepEqual(normalizeRiskThresholds(0, 0), {low_max: 0, medium_max: 1});
  assert.deepEqual(normalizeRiskThresholds(0, 8), {low_max: 0, medium_max: 8});
  assert.deepEqual(normalizeRiskThresholds(10, 5), {low_max: 10, medium_max: 11});
  assert.deepEqual(normalizeRiskThresholds('', ''), {low_max: 5, medium_max: 12});
});

test('validateExamScheduleWindow rejects invalid dates and end <= start', () => {
  const missing = validateExamScheduleWindow('', '2026-10-10T10:00');
  assert.equal(missing.valid, false);

  const inverted = validateExamScheduleWindow('2026-10-10T12:00:00Z', '2026-10-10T12:00:00Z');
  assert.equal(inverted.valid, false);

  const reversed = validateExamScheduleWindow('2026-10-10T14:00:00Z', '2026-10-10T12:00:00Z');
  assert.equal(reversed.valid, false);

  const ok = validateExamScheduleWindow('2026-10-10T12:00:00Z', '2026-10-10T13:30:00Z');
  assert.equal(ok.valid, true);
  if (ok.valid) {
    assert.equal(ok.startIso, '2026-10-10T12:00:00.000Z');
    assert.equal(ok.endIso, '2026-10-10T13:30:00.000Z');
  }
});

test('sortAnalyticsQuestionsHardestFirst sorts ascending by accuracy_pct with deterministic tie-breakers', () => {
  const sorted = sortAnalyticsQuestionsHardestFirst([
    {question_id: 'q3', accuracy_pct: 80, responses: 10, unanswered_count: 0, correct_count: 8},
    {question_id: 'q2', accuracy_pct: 40, responses: 8, unanswered_count: 2, correct_count: 4},
    {question_id: 'q1', accuracy_pct: 40, responses: 12, unanswered_count: 0, correct_count: 5},
    {question_id: 'q4', accuracy_pct: 25, responses: 4, unanswered_count: 0, correct_count: 1},
  ]);
  assert.deepEqual(
    sorted.map((q) => q.question_id),
    ['q4', 'q1', 'q2', 'q3'],
  );
});

test('server.ts includes onboarding session guard, migration 0008, and pre-rate-limit mail validation', () => {
  const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');

  const sessionHintIdx = serverSource.indexOf("app.get('/api/server/session-hint'");
  assert.ok(sessionHintIdx >= 0, 'session-hint route should exist');
  const sessionHintBlock = serverSource.slice(sessionHintIdx, sessionHintIdx + 3000);
  assert.ok(
    sessionHintBlock.includes('needs_onboarding: true'),
    'session-hint must return signed_in: false + needs_onboarding: true when profile is missing',
  );

  assert.ok(
    serverSource.includes('0008_optional_signup_face_and_exam_gate.sql'),
    'migration-sql fallback list must include 0008_optional_signup_face_and_exam_gate.sql',
  );

  const mailSendIdx = serverSource.indexOf("app.post('/api/mail/send'");
  assert.ok(mailSendIdx >= 0, 'mail/send route should exist');
  const mailSendBlock = serverSource.slice(mailSendIdx, mailSendIdx + 5500);
  const cfgCheckPos = mailSendBlock.indexOf('if (!mailCfg.configured)');
  const payloadValidationPos = mailSendBlock.indexOf('if (parsedTo.valid.length === 0)');
  const rateLimitPos = mailSendBlock.indexOf('mailUserRateLimiter.consume');
  assert.ok(cfgCheckPos > 0 && payloadValidationPos > cfgCheckPos && rateLimitPos > payloadValidationPos);
});
