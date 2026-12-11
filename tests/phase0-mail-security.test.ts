import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildEmailDispatchRecord,
  computeEmailDispatchSummary,
  EmailDispatchLogStore,
  filterEmailDispatchLogs,
  RollingQuotaTracker,
  SlidingWindowLimiter,
  validateTeacherMailRecipients,
} from '../src/security/mailSecurity.ts';
import {
  formatSmtpFromHeader,
  resolveSenderNameForSubject,
} from '../src/utils/mailLogic.ts';

test('SlidingWindowLimiter blocks burst requests beyond limit and recovers after window expires', () => {
  const limiter = new SlidingWindowLimiter(5, 60_000);
  const t0 = 1_700_000_000_000;

  for (let i = 0; i < 5; i += 1) {
    const res = limiter.consume('teacher-1', t0 + i * 100);
    assert.equal(res.allowed, true);
    assert.equal(res.remaining, 4 - i);
  }

  const blocked = limiter.consume('teacher-1', t0 + 1_000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSeconds >= 58);

  // Separate user has independent bucket
  const other = limiter.consume('teacher-2', t0 + 1_000);
  assert.equal(other.allowed, true);

  // Window expires after 60s
  const recovered = limiter.consume('teacher-1', t0 + 60_001);
  assert.equal(recovered.allowed, true);
});

test('RollingQuotaTracker enforces 24h recipient quota and expires aged entries', () => {
  const tracker = new RollingQuotaTracker(200, 24 * 60 * 60_000);
  const t0 = 1_700_000_000_000;

  const first = tracker.consume('teacher-1', 120, t0);
  assert.equal(first.allowed, true);
  assert.equal(first.used, 120);
  assert.equal(first.remaining, 80);

  const over = tracker.consume('teacher-1', 81, t0 + 10_000);
  assert.equal(over.allowed, false);
  assert.equal(over.used, 120);
  assert.equal(over.remaining, 80);
  assert.ok(over.retryAfterSeconds > 86_000);

  // Exact fit within remaining quota succeeds
  const exact = tracker.consume('teacher-1', 80, t0 + 20_000);
  assert.equal(exact.allowed, true);
  assert.equal(exact.used, 200);
  assert.equal(exact.remaining, 0);

  // After 24h from first batch, 120 units free up
  const afterDay = tracker.consume('teacher-1', 100, t0 + 24 * 60 * 60_000 + 1);
  assert.equal(afterDay.allowed, true);
  assert.equal(afterDay.used, 180);
});

test('validateTeacherMailRecipients enforces case-insensitive enrollment/examinee allowlist across TO and CC', () => {
  const allowed = ['Teacher@School.edu', 'student.a@school.edu', 'student.b@school.edu'];

  const okSelfAndEnrolled = validateTeacherMailRecipients(
    allowed,
    ['STUDENT.A@SCHOOL.EDU', 'teacher@school.edu'],
    ['student.b@school.edu'],
  );
  assert.deepEqual(okSelfAndEnrolled, {allowed: true});

  const blockedTo = validateTeacherMailRecipients(
    allowed,
    ['student.a@school.edu', 'outsider@gmail.com'],
    [],
  );
  assert.deepEqual(blockedTo, {
    allowed: false,
    unauthorized: ['outsider@gmail.com'],
  });

  const blockedCc = validateTeacherMailRecipients(
    allowed,
    ['student.a@school.edu'],
    ['stranger@evil.org', 'outsider@gmail.com'],
  );
  assert.deepEqual(blockedCc, {
    allowed: false,
    unauthorized: ['stranger@evil.org', 'outsider@gmail.com'],
  });
});

test('resolveSenderNameForSubject and formatSmtpFromHeader assign distinct sanitized sender names per subject', () => {
  const inviteName = resolveSenderNameForSubject('Exam Scheduled: CS301 Join Code', 'exam_invite');
  const resultsName = resolveSenderNameForSubject('Exam Results Published on FairTest', 'results_published');
  const retakeName = resolveSenderNameForSubject('Exam Retake Approved', 'retake_granted');
  const integrityName = resolveSenderNameForSubject('Proctoring & Integrity Review Update', 'integrity_notice');
  const securityName = resolveSenderNameForSubject('Verify your account password reset', 'account_notice');
  const diagnosticsName = resolveSenderNameForSubject('FairTest Mail Server Test Delivery', 'account_notice');
  const customTopicA = resolveSenderNameForSubject('CS101 Lab Room Change', 'custom');
  const customTopicB = resolveSenderNameForSubject('Department Seminar Schedule', 'custom');

  assert.equal(inviteName, 'FairTest Exam Invitations');
  assert.equal(resultsName, 'FairTest Exam Results');
  assert.equal(retakeName, 'FairTest Retake Approvals');
  assert.equal(integrityName, 'FairTest Integrity & Proctoring');
  assert.equal(securityName, 'FairTest Account & Security');
  assert.equal(diagnosticsName, 'FairTest System Diagnostics');
  assert.equal(customTopicA, 'FairTest · CS101 Lab Room Change');
  assert.equal(customTopicB, 'FairTest · Department Seminar Schedule');

  assert.equal(
    new Set([
      inviteName,
      resultsName,
      retakeName,
      integrityName,
      securityName,
      diagnosticsName,
      customTopicA,
      customTopicB,
    ]).size,
    8,
  );

  const injected = resolveSenderNameForSubject('Holiday "Notice"\r\nBcc: evil@attacker.com', 'custom');
  assert.equal(/[\r\n"<>]/.test(injected), false);

  assert.equal(
    formatSmtpFromHeader(resultsName, 'Print-Edge@Outlook.com'),
    '"FairTest Exam Results" <print-edge@outlook.com>',
  );
});

test('unified SMTP configuration keeps secrets out of source code and .env.example', () => {
  const root = process.cwd();
  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  const serverSource = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');

  for (const key of [
    'EMAIL_HOST',
    'EMAIL_PORT',
    'EMAIL_HOST_USER',
    'EMAIL_HOST_PASSWORD',
    'DEFAULT_FROM_EMAIL',
  ]) {
    assert.ok(envExample.includes(key), `.env.example must define ${key}`);
  }
  assert.equal(envExample.includes('xsmtpsib-'), false);
  assert.equal(serverSource.includes('xsmtpsib-'), false);
  assert.equal(serverSource.includes('smtp.gmail.com'), false);
  assert.equal(serverSource.includes('GMAIL_USER'), false);
});

test('buildEmailDispatchRecord sanitizes headers and caps preview/failure arrays', () => {
  const rec = buildEmailDispatchRecord({
    status: 'partial',
    actor_id: 'teacher-1',
    actor_name: 'Prof. Ada\r\nBcc: evil@attacker.com',
    actor_email: 'ADA@SCHOOL.EDU',
    actor_role: 'teacher',
    sender_name: 'FairTest Exam Results\r\nX-Injected: 1',
    from_email: 'Print-Edge@Outlook.com',
    subject: 'Midterm Grades\r\nPublished',
    category: 'results_published',
    priority: 'high',
    delivery_mode: 'individual',
    recipients_count: 15,
    sent_count: 13,
    failed_count: 2,
    recipients_preview: Array.from({length: 14}, (_, i) => `Student${i}@School.edu`),
    cc_count: 1,
    smtp_host: 'smtp-relay.brevo.com',
    message_id: '<msg-123@brevo>',
    error_message: '550 User unknown\r\nretry stopped',
    failures: Array.from({length: 12}, (_, i) => ({
      recipient: `Bad${i}@School.edu`,
      error: `550\r\nRejected ${i}`,
    })),
  });

  assert.equal(/[\r\n]/.test(rec.actor_name), false);
  assert.equal(/[\r\n]/.test(rec.sender_name), false);
  assert.equal(/[\r\n]/.test(rec.subject), false);
  assert.equal(/[\r\n]/.test(rec.error_message || ''), false);
  assert.equal(rec.actor_email, 'ada@school.edu');
  assert.equal(rec.from_email, 'print-edge@outlook.com');
  assert.equal(rec.recipients_preview.length, 10);
  assert.equal(rec.recipients_preview[0], 'student0@school.edu');
  assert.equal(rec.failures?.length, 10);
  assert.equal(/[\r\n]/.test(rec.failures?.[0]?.error || ''), false);
});

test('EmailDispatchLogStore records newest-first, enforces cap, hydrates safely, and filters/summarizes accurately', () => {
  const store = new EmailDispatchLogStore(12);

  for (let i = 0; i < 15; i += 1) {
    store.record({
      id: `mail_${i}`,
      created_at: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z`,
      status: i % 4 === 0 ? 'sent' : i % 4 === 1 ? 'partial' : i % 4 === 2 ? 'failed' : 'blocked',
      actor_id: i % 2 === 0 ? 'admin-1' : 'teacher-1',
      actor_name: i % 2 === 0 ? 'System Admin' : 'Dr. Turing',
      actor_email: i % 2 === 0 ? 'admin@school.edu' : 'turing@school.edu',
      actor_role: i % 2 === 0 ? 'admin' : 'teacher',
      sender_name: i === 14 ? 'FairTest Exam Results' : 'FairTest Notices',
      from_email: 'print-edge@outlook.com',
      subject: `Dispatch Topic ${i}`,
      category: 'custom',
      priority: 'normal',
      delivery_mode: 'individual',
      recipients_count: 5,
      sent_count: i % 4 === 0 ? 5 : i % 4 === 1 ? 3 : 0,
      failed_count: i % 4 === 0 ? 0 : i % 4 === 1 ? 2 : 5,
      recipients_preview: [`rcpt${i}@school.edu`],
      cc_count: 0,
      smtp_host: 'smtp-relay.brevo.com',
      message_id: i % 4 === 0 ? `<ok-${i}>` : null,
      error_message: i % 4 >= 2 ? `SMTP Error ${i}` : null,
    });
  }

  // Ring buffer kept newest 12 (mail_14 down to mail_3)
  const listedAll = store.list();
  assert.equal(listedAll.logs.length, 12);
  assert.equal(listedAll.logs[0].id, 'mail_14');
  assert.equal(listedAll.logs[11].id, 'mail_3');

  const summary = computeEmailDispatchSummary(listedAll.logs);
  assert.equal(summary.total_dispatches, 12);
  assert.equal(summary.sent_dispatches, 3);
  assert.equal(summary.partial_dispatches, 3);
  assert.equal(summary.failed_dispatches, 3);
  assert.equal(summary.blocked_dispatches, 3);
  assert.equal(summary.total_recipients_sent, 3 * 5 + 3 * 3);
  assert.equal(summary.total_recipients_failed, 3 * 2 + 3 * 5 + 3 * 5);

  const failedOnly = filterEmailDispatchLogs(listedAll.logs, '', 'failed');
  assert.equal(failedOnly.length, 3);
  assert.ok(failedOnly.every((r) => r.status === 'failed'));

  const byRecipient = filterEmailDispatchLogs(listedAll.logs, 'rcpt14@school.edu', 'all');
  assert.equal(byRecipient.length, 1);
  assert.equal(byRecipient[0].id, 'mail_14');

  const byActor = store.list({search: 'turing', status: 'blocked'});
  assert.ok(byActor.logs.length >= 1);
  assert.ok(byActor.logs.every((r) => r.actor_name.includes('Turing') && r.status === 'blocked'));

  // Round-trip hydration skips malformed records
  const rehydrated = new EmailDispatchLogStore(12);
  const count = rehydrated.hydrate([
    ...store.serialize(),
    {id: 'bad', status: 'unknown_status'},
    null,
  ]);
  assert.equal(count, 12);
  assert.equal(rehydrated.summary().total_dispatches, 12);
});

test('server exposes admin-only /api/admin/mail/logs protected by verifySupabaseAdmin', () => {
  const serverSource = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
  const routeIndex = serverSource.indexOf("app.get('/api/admin/mail/logs'");
  assert.ok(routeIndex > -1, 'GET /api/admin/mail/logs route must exist in server.ts');
  const routeBlock = serverSource.slice(routeIndex, routeIndex + 600);
  assert.ok(
    routeBlock.includes('verifySupabaseAdmin'),
    'GET /api/admin/mail/logs must enforce verifySupabaseAdmin',
  );
  assert.ok(
    serverSource.includes('mailDispatchLogStore.list'),
    'server.ts must return mailDispatchLogStore.list in /api/admin/mail/logs',
  );
});
