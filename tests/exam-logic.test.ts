import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEMO_CLASS_SPECS,
  DEMO_QUESTION_BANK,
  buildDemoAttemptScenarioForExam,
  buildDemoEvidenceSvgDataUri,
  buildDemoExamSpecs,
} from '../src/data/demoData.ts';
import {
  DEFAULT_FACE_MATCH_THRESHOLD,
  DEFAULT_PROCTORING_CONFIG,
  DEFAULT_WEIGHTS,
  buildScoreBuckets,
  buildTelemetryCanonical,
  calculateRiskScore,
  canBeginExamFromPreflight,
  canSubmitProfileOnboarding,
  canSubmitRegistration,
  classifyRiskLevel,
  computeRemainingSeconds,
  cosineSimilarity,
  csvEscapeCell,
  euclideanDistance,
  evaluateFaceGraceWindow,
  evaluateFaceMatch,
  evaluateMultiAngleConsistency,
  filterExamsByClass,
  formatAttemptStatus,
  formatCountdown,
  formatExamAudienceLabel,
  formatInternetStatusLabel,
  formatQuestionType,
  formatReviewDecision,
  formatViolationLabel,
  hasLiveVideoFeed,
  hasValidSupabaseConfig,
  isCameraViolationType,
  isStudentEligibleForExam,
  isSupabaseSchemaMissingError,
  isValidClassIdFormat,
  isValidJoinCodeFormat,
  isViolationFeatureEnabled,
  matchShortAnswer,
  normalizeClassId,
  normalizeJoinCode,
  normalizeProctoringConfig,
  normalizeShortAnswer,
  normalizeVisibilityMode,
  buildAuditLogCanonical,
  computeDescriptorCentroid,
  createInitialBiometricProfile,
  evaluateAnchoredFaceMatch,
  evaluateSelfLearningUpdate,
  normalizeIsoTimestamp,
  parseAcceptedAnswersInput,
  parseBiometricProfile,
  parseStoredFaceDescriptors,
  quantizeFaceDescriptor,
  resetLearnedBiometricTemplates,
  serializeBiometricProfile,
  serializeMultiAngleDescriptors,
  sha256HexString,
  signTelemetryPayload,
  normalizeRegistrationRole,
  requiresFaceBioRegistration,
  validateFaceBoxQuality,
  verifyAuditLogEntryHash,
  withTimeout,
  isFullscreenApiSupported,
  shouldEnforceFullscreenGuard,
  getCameraConstraintCandidates,
  requestUserMediaWithFallback,
  canInstructorToggleRetake,
  canStudentRetakeExam,
  formatRetakeStatusLabel,
  normalizeAuthEmail,
  classifySignUpOutcome,
  classifyAuthLoginError,
  classifyAuthMailDeliveryError,
  type FaceGraceState,
} from '../src/utils/examLogic';
import type {Exam} from '../src/types/index';
import {
  buildRoutePath,
  defaultPathForRole,
  isPublicRoute,
  isRouteAllowedForRole,
  parseRoute,
  resolvePageTitle,
} from '../src/utils/router';
import {
  CUSTOM_MAIL_CATEGORIES,
  buildFormattedCustomEmail,
  escapeMailHtml,
  isValidEmailAddress,
  maskEmailAddress,
  parseRecipientEmailList,
  sanitizeHeaderText,
  sanitizeSafeHttpUrl,
} from '../src/utils/mailLogic';

test('classifyRiskLevel categorizes low, medium, and high thresholds accurately', () => {
  assert.equal(classifyRiskLevel(0), 'low');
  assert.equal(classifyRiskLevel(5), 'low');
  assert.equal(classifyRiskLevel(6), 'medium');
  assert.equal(classifyRiskLevel(12), 'medium');
  assert.equal(classifyRiskLevel(13), 'high');
  assert.equal(classifyRiskLevel(24), 'high');
  assert.equal(classifyRiskLevel(4, 3, 8), 'medium');
  assert.equal(classifyRiskLevel(9, 3, 8), 'high');
});

test('calculateRiskScore sums weights across violation types including custom weights', () => {
  const score = calculateRiskScore(
    [
      {type: 'tab_switch'},
      {type: 'exit_fullscreen'},
      {type: 'no_face'},
      {type: 'multiple_faces'},
      {type: 'copy_paste'},
    ],
    DEFAULT_WEIGHTS,
  );
  assert.equal(score, 3 + 3 + 2 + 4 + 1);
  assert.equal(classifyRiskLevel(score), 'high');

  const customScore = calculateRiskScore(
    [{type: 'tab_switch'}, {type: 'window_blur'}],
    {...DEFAULT_WEIGHTS, tab_switch: 5},
  );
  assert.equal(customScore, 10);
  assert.equal(classifyRiskLevel(customScore), 'medium');
});

test('short answer normalization and matching handle whitespace and case', () => {
  assert.equal(normalizeShortAnswer('  Round   Robin  '), 'round robin');
  assert.equal(matchShortAnswer('  TLB ', ['Translation Lookaside Buffer', 'TLB']), true);
  assert.equal(matchShortAnswer('Round   robin', ['round robin']), true);
  assert.equal(matchShortAnswer('', ['TLB']), false);
  assert.equal(matchShortAnswer('FIFO', ['LRU', 'Optimal']), false);
});

test('parseAcceptedAnswersInput splits comma and newline delimited phrases uniquely', () => {
  assert.deepEqual(parseAcceptedAnswersInput('TLB, Translation Lookaside Buffer\nTLB ; '), [
    'TLB',
    'Translation Lookaside Buffer',
  ]);
});

test('buildScoreBuckets distributes percentages into four bands', () => {
  const buckets = buildScoreBuckets([15, 39, 45, 60, 79, 80, 100]);
  assert.deepEqual(buckets, [
    {label: '0–39%', count: 2},
    {label: '40–59%', count: 1},
    {label: '60–79%', count: 2},
    {label: '80–100%', count: 2},
  ]);
});

test('computeRemainingSeconds clamps to zero after duration elapses', () => {
  const start = '2026-11-20T10:00:00.000Z';
  const startMs = Date.parse(start);
  assert.equal(computeRemainingSeconds(start, 15, startMs + 60_000), 14 * 60);
  assert.equal(computeRemainingSeconds(start, 15, startMs + 15 * 60_000), 0);
  assert.equal(computeRemainingSeconds(start, 15, startMs + 20 * 60_000), 0);
});

test('formatCountdown renders MM:SS and HH:MM:SS cleanly', () => {
  assert.equal(formatCountdown(0), '00:00');
  assert.equal(formatCountdown(65), '01:05');
  assert.equal(formatCountdown(3661), '01:01:01');
});

test('csvEscapeCell neutralizes formula prefixes and quotes commas', () => {
  assert.equal(csvEscapeCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(csvEscapeCell('+cmd'), "'+cmd");
  assert.equal(csvEscapeCell('Doe, Jane'), '"Doe, Jane"');
  assert.equal(csvEscapeCell('Normal Text'), 'Normal Text');
});

test('status, question type, review decision, and violation formatters return readable strings', () => {
  assert.equal(formatAttemptStatus('auto_submitted'), 'Auto-Submitted (Limit)');
  assert.equal(formatViolationLabel('multiple_faces'), 'Multiple Faces Detected');
  assert.equal(formatQuestionType('true_false'), 'True / False');
  assert.equal(formatQuestionType('short_answer'), 'Short Answer');
  assert.equal(formatReviewDecision('confirmed_violation'), 'Confirmed Violation');
});

test('buildTelemetryCanonical and signTelemetryPayload produce deterministic SHA-256 HMAC hex', async () => {
  const canonical = buildTelemetryCanonical('att_42', 'tab_switch', 3, 1763680000.9, 'nonce-abc');
  assert.equal(canonical, 'att_42|tab_switch|3|1763680000|nonce-abc');

  const sig1 = await signTelemetryPayload('secret-key-123', 'att_42', 'tab_switch', 3, 1763680000, 'nonce-abc');
  const sig2 = await signTelemetryPayload('secret-key-123', 'att_42', 'tab_switch', 3, 1763680000, 'nonce-abc');
  const sigOther = await signTelemetryPayload('secret-key-123', 'att_42', 'copy_paste', 3, 1763680000, 'nonce-abc');
  assert.equal(sig1.length, 64);
  assert.equal(sig1, sig2);
  assert.notEqual(sig1, sigOther);
});

test('evaluateFaceGraceWindow enforces 2s grace period, ignores normal frames, and enforces 10s cooldown', () => {
  let state: FaceGraceState = {pendingType: null, startedAtMs: 0, lastUploadedAtMs: 0};

  // Normal frame (1 face) triggers nothing
  let step = evaluateFaceGraceWindow(1, 1000, state, 2000, 10000);
  assert.equal(step.triggerViolation, null);
  state = step.nextState;

  // Brief no_face (< 2s) starts pending without triggering
  step = evaluateFaceGraceWindow(0, 2000, state, 2000, 10000);
  assert.equal(step.triggerViolation, null);
  assert.equal(step.nextState.pendingType, 'no_face');
  state = step.nextState;

  // Recovery to 1 face before 2s clears pending
  step = evaluateFaceGraceWindow(1, 3200, state, 2000, 10000);
  assert.equal(step.triggerViolation, null);
  assert.equal(step.nextState.pendingType, null);
  state = step.nextState;

  // Sustained multiple_faces for >= 2s triggers once
  step = evaluateFaceGraceWindow(2, 4000, state, 2000, 10000);
  assert.equal(step.triggerViolation, null);
  state = step.nextState;
  step = evaluateFaceGraceWindow(2, 6000, state, 2000, 10000);
  assert.equal(step.triggerViolation, 'multiple_faces');
  state = step.nextState;

  // Within 10s cooldown (at 9000..11500ms) does not double-upload
  step = evaluateFaceGraceWindow(0, 9000, state, 2000, 10000);
  state = step.nextState;
  step = evaluateFaceGraceWindow(0, 11500, state, 2000, 10000);
  assert.equal(step.triggerViolation, null);
  state = step.nextState;

  // After cooldown passes (>= 16000ms), triggers next violation
  step = evaluateFaceGraceWindow(0, 16500, state, 2000, 10000);
  assert.equal(step.triggerViolation, 'no_face');
});

test('hasLiveVideoFeed requires active live track, readyState >= 2, and non-zero dimensions', () => {
  assert.equal(
    hasLiveVideoFeed({readyState: 4, videoWidth: 320, videoHeight: 240, hasLiveTrack: true}),
    true,
  );
  assert.equal(
    hasLiveVideoFeed({readyState: 1, videoWidth: 320, videoHeight: 240, hasLiveTrack: true}),
    false,
  );
  assert.equal(
    hasLiveVideoFeed({readyState: 4, videoWidth: 0, videoHeight: 0, hasLiveTrack: true}),
    false,
  );
  assert.equal(
    hasLiveVideoFeed({readyState: 4, videoWidth: 320, videoHeight: 240, hasLiveTrack: false}),
    false,
  );
});

test('canBeginExamFromPreflight blocks webcam exams until consent, live feed, and internet are ready', () => {
  assert.equal(
    canBeginExamFromPreflight({
      requireWebcam: true,
      consentedCamera: true,
      cameraFeedReady: false,
      needsAccessCode: false,
      accessCode: '',
      starting: false,
    }),
    false,
  );
  assert.equal(
    canBeginExamFromPreflight({
      requireWebcam: true,
      consentedCamera: false,
      cameraFeedReady: true,
      needsAccessCode: false,
      accessCode: '',
      starting: false,
    }),
    false,
  );
  assert.equal(
    canBeginExamFromPreflight({
      requireWebcam: true,
      consentedCamera: true,
      cameraFeedReady: true,
      needsAccessCode: false,
      accessCode: '',
      starting: false,
      isOnline: false,
    }),
    false,
  );
  assert.equal(
    canBeginExamFromPreflight({
      requireWebcam: true,
      consentedCamera: true,
      cameraFeedReady: true,
      needsAccessCode: false,
      accessCode: '',
      starting: false,
      isOnline: true,
    }),
    true,
  );
  assert.equal(
    canBeginExamFromPreflight({
      requireWebcam: false,
      consentedCamera: false,
      cameraFeedReady: false,
      needsAccessCode: false,
      accessCode: '',
      starting: false,
      isOnline: true,
    }),
    true,
  );
  // Camera-enabled exams block start when face registration is required and missing (even if match toggle is off)
  assert.equal(
    canBeginExamFromPreflight({
      requireWebcam: true,
      consentedCamera: true,
      cameraFeedReady: true,
      needsAccessCode: false,
      accessCode: '',
      starting: false,
      isOnline: true,
      requireFaceRegistration: true,
      hasRegisteredFace: false,
      requireIdentityMatch: false,
    }),
    false,
  );
  assert.equal(
    canBeginExamFromPreflight({
      requireWebcam: true,
      consentedCamera: true,
      cameraFeedReady: true,
      needsAccessCode: false,
      accessCode: '',
      starting: false,
      isOnline: true,
      requireFaceRegistration: true,
      hasRegisteredFace: true,
      requireIdentityMatch: false,
    }),
    true,
  );
});

test('formatInternetStatusLabel and isCameraViolationType report accurate states', () => {
  assert.deepEqual(
    formatInternetStatusLabel({browserOnline: false, serverReachable: false, latencyMs: null}),
    {state: 'offline', label: 'Offline — No internet connection'},
  );
  assert.deepEqual(
    formatInternetStatusLabel({browserOnline: true, serverReachable: false, latencyMs: null, checking: true}),
    {state: 'degraded', label: 'Reconnecting to server...'},
  );
  assert.deepEqual(
    formatInternetStatusLabel({browserOnline: true, serverReachable: true, latencyMs: 14}),
    {state: 'online', label: 'Online · 14 ms'},
  );
  assert.equal(isCameraViolationType('no_face'), true);
  assert.equal(isCameraViolationType('multiple_faces'), true);
  assert.equal(isCameraViolationType('tab_switch'), false);
});

test('multipage router parses paths, enforces role access, and builds canonical URLs', () => {
  assert.deepEqual(parseRoute('/'), {kind: 'home'});
  assert.deepEqual(parseRoute('/login/'), {kind: 'login'});
  assert.deepEqual(parseRoute('/join'), {kind: 'not_found', pathname: '/join'});
  assert.deepEqual(parseRoute('/student/exams/ex_12'), {kind: 'student_exam_run', examId: 'ex_12'});
  assert.deepEqual(parseRoute('/student/attempts/att_44'), {kind: 'student_attempt', attemptId: 'att_44'});
  assert.deepEqual(parseRoute('/teacher/exams/ex_7/questions'), {
    kind: 'teacher_exam_questions',
    examId: 'ex_7',
  });
  assert.deepEqual(parseRoute('/teacher/results/ex_7/analytics'), {
    kind: 'teacher_results',
    examId: 'ex_7',
    subView: 'analytics',
  });
  assert.deepEqual(parseRoute('/admin/attempts/att_99'), {kind: 'admin_attempt', attemptId: 'att_99'});
  assert.deepEqual(parseRoute('/unknown/page'), {kind: 'not_found', pathname: '/unknown/page'});

  assert.equal(defaultPathForRole('student'), '/student/exams');
  assert.equal(defaultPathForRole('teacher'), '/teacher/exams');
  assert.equal(defaultPathForRole('admin'), '/admin/users');

  assert.equal(isPublicRoute(parseRoute('/login')), true);
  assert.equal(isPublicRoute(parseRoute('/join')), false);
  assert.equal(isPublicRoute(parseRoute('/student/exams')), false);

  assert.equal(isRouteAllowedForRole(parseRoute('/student/history'), 'student'), true);
  assert.equal(isRouteAllowedForRole(parseRoute('/teacher/bank'), 'student'), false);
  assert.equal(isRouteAllowedForRole(parseRoute('/admin/audit'), 'teacher'), false);
  assert.equal(isRouteAllowedForRole(parseRoute('/admin/audit'), 'admin'), true);

  assert.equal(buildRoutePath({kind: 'register'}), '/register');
  assert.equal(
    buildRoutePath({kind: 'teacher_results', examId: 'ex_5', subView: 'analytics'}),
    '/teacher/results/ex_5/analytics',
  );
  assert.match(resolvePageTitle(parseRoute('/login')), /Sign In/);
  assert.match(resolvePageTitle(parseRoute('/join')), /Page Not Found/);
  assert.match(resolvePageTitle(parseRoute('/teacher/bank')), /Question Bank/);
});

test('canSubmitRegistration allows optional face photo by default and enforces valid account inputs', () => {
  // Face registration is optional at signup by default
  assert.equal(
    canSubmitRegistration({
      name: 'Maya Patel',
      email: 'maya@university.edu',
      password: 'Password123!',
      hasFacePhoto: false,
      submitting: false,
    }),
    true,
  );
  // Strict opt-in enforcement still blocks missing face photo when requireFacePhoto=true
  assert.equal(
    canSubmitRegistration({
      name: 'Maya Patel',
      email: 'maya@university.edu',
      password: 'Password123!',
      hasFacePhoto: false,
      requireFacePhoto: true,
      submitting: false,
    }),
    false,
  );
  assert.equal(
    canSubmitRegistration({
      name: 'M',
      email: 'maya@university.edu',
      password: 'Password123!',
      hasFacePhoto: true,
      submitting: false,
    }),
    false,
  );
  assert.equal(
    canSubmitRegistration({
      name: 'Maya Patel',
      email: 'invalid-email',
      password: 'Password123!',
      hasFacePhoto: true,
      submitting: false,
    }),
    false,
  );
  assert.equal(
    canSubmitRegistration({
      name: 'Maya Patel',
      email: 'maya@university.edu',
      password: '123',
      hasFacePhoto: true,
      submitting: false,
    }),
    false,
  );
  assert.equal(
    canSubmitRegistration({
      name: 'Maya Patel',
      email: 'maya@university.edu',
      password: 'Password123!',
      hasFacePhoto: true,
      submitting: true,
    }),
    false,
  );
  assert.equal(
    canSubmitRegistration({
      name: 'Maya Patel',
      email: 'maya@university.edu',
      password: 'Password123!',
      hasFacePhoto: true,
      submitting: false,
    }),
    true,
  );
});

test('DEFAULT_PROCTORING_CONFIG enables all cheat detection features by default and respects selective toggles', () => {
  assert.deepEqual(DEFAULT_PROCTORING_CONFIG, {
    detect_tab_switch: true,
    detect_fullscreen_exit: true,
    detect_copy_paste: true,
    detect_no_face: true,
    detect_multiple_faces: true,
    detect_face_match: true,
    detect_mouse_behavior: true,
  });

  const partial = normalizeProctoringConfig({
    detect_copy_paste: false,
    detect_face_match: false,
    detect_mouse_behavior: false,
  });
  assert.equal(partial.detect_tab_switch, true);
  assert.equal(partial.detect_fullscreen_exit, true);
  assert.equal(partial.detect_copy_paste, false);
  assert.equal(partial.detect_no_face, true);
  assert.equal(partial.detect_multiple_faces, true);
  assert.equal(partial.detect_face_match, false);
  assert.equal(partial.detect_mouse_behavior, false);

  // Camera detectors are gated by both requireWebcam and feature flags
  assert.equal(isViolationFeatureEnabled('face_mismatch', DEFAULT_PROCTORING_CONFIG, false), false);
  assert.equal(isViolationFeatureEnabled('no_face', DEFAULT_PROCTORING_CONFIG, false), false);
  assert.equal(isViolationFeatureEnabled('multiple_faces', DEFAULT_PROCTORING_CONFIG, false), false);
  assert.equal(isViolationFeatureEnabled('tab_switch', DEFAULT_PROCTORING_CONFIG, false), true);
  assert.equal(isViolationFeatureEnabled('mouse_anomaly', DEFAULT_PROCTORING_CONFIG, false), true);
  assert.equal(isViolationFeatureEnabled('mouse_anomaly', partial, true), false);
  assert.equal(isViolationFeatureEnabled('copy_paste', partial, true), false);
  assert.equal(isViolationFeatureEnabled('face_mismatch', partial, true), false);
  assert.equal(isViolationFeatureEnabled('no_face', partial, true), true);
  assert.equal(formatViolationLabel('mouse_anomaly'), 'Unusual Mouse Behavior');
  assert.equal(
    calculateRiskScore([{type: 'mouse_anomaly'}], DEFAULT_WEIGHTS),
    DEFAULT_WEIGHTS.mouse_anomaly,
  );
});

test('euclideanDistance, evaluateFaceMatch, and face_mismatch risk & label work accurately', () => {
  const base = Array.from({length: 128}, (_, i) => (i % 5) * 0.05);
  const close = base.map((v, i) => (i === 0 ? v + 0.1 : v));
  const far = base.map((v) => v + 0.1); // sqrt(128 * 0.01) ~= 1.1314

  assert.equal(euclideanDistance(base, base), 0);
  assert.equal(euclideanDistance([1, 2], [1, 2, 3]), null);

  const sameMatch = evaluateFaceMatch(base, close, 0.6);
  assert.equal(sameMatch.evaluated, true);
  assert.equal(sameMatch.matched, true);
  assert.ok(sameMatch.distance !== null && sameMatch.distance < 0.6);

  const mismatch = evaluateFaceMatch(base, far, 0.6);
  assert.equal(mismatch.evaluated, true);
  assert.equal(mismatch.matched, false);
  assert.ok(mismatch.distance !== null && mismatch.distance > 0.6);

  const missing = evaluateFaceMatch(null, far, 0.6);
  assert.equal(missing.evaluated, false);
  assert.equal(missing.matched, true);

  assert.equal(formatViolationLabel('face_mismatch'), 'Face Identity Mismatch');
  assert.equal(isCameraViolationType('face_mismatch'), true);
  assert.equal(
    calculateRiskScore([{type: 'face_mismatch'}], DEFAULT_WEIGHTS),
    DEFAULT_WEIGHTS.face_mismatch,
  );
});

test('evaluateFaceGraceWindow handles face_mismatch and skips disabled detectors', () => {
  let state: FaceGraceState = {pendingType: null, startedAtMs: 0, lastUploadedAtMs: 0};

  // When no_face detector is disabled, 0 faces does not trigger
  let step = evaluateFaceGraceWindow(0, 1000, state, 2000, 10000, {detectNoFace: false});
  assert.equal(step.nextState.pendingType, null);
  assert.equal(step.triggerViolation, null);

  // When detectFaceMatch is enabled and 1 face does not match, triggers face_mismatch after grace window
  step = evaluateFaceGraceWindow(1, 2000, state, 2000, 10000, {
    detectFaceMatch: true,
    faceMatched: false,
  });
  assert.equal(step.nextState.pendingType, 'face_mismatch');
  assert.equal(step.triggerViolation, null);
  state = step.nextState;

  step = evaluateFaceGraceWindow(1, 4100, state, 2000, 10000, {
    detectFaceMatch: true,
    faceMatched: false,
  });
  assert.equal(step.triggerViolation, 'face_mismatch');
});

test('canSubmitProfileOnboarding requires valid name while treating face photo as optional by default', () => {
  assert.equal(canSubmitProfileOnboarding({name: 'A', hasFacePhoto: true, submitting: false}), false);
  assert.equal(canSubmitProfileOnboarding({name: 'Maya Patel', hasFacePhoto: false, submitting: false}), true);
  assert.equal(
    canSubmitProfileOnboarding({
      name: 'Maya Patel',
      hasFacePhoto: false,
      requireFacePhoto: true,
      submitting: false,
    }),
    false,
  );
  assert.equal(canSubmitProfileOnboarding({name: 'Maya Patel', hasFacePhoto: true, submitting: true}), false);
  assert.equal(canSubmitProfileOnboarding({name: 'Maya Patel', hasFacePhoto: true, submitting: false}), true);
});

test('join code helpers, class eligibility, audience formatting, and class router paths work accurately', () => {
  assert.equal(normalizeJoinCode('  cs-301a! '), 'CS-301A');
  assert.equal(isValidJoinCodeFormat('CS301A'), true);
  assert.equal(isValidJoinCodeFormat('AB'), false);

  const legacyUnscopedExam = {
    id: 'ex_1',
    visibility_mode: 'all' as unknown as Exam['visibility_mode'],
    assigned_class_ids: [],
    assigned_classes: [],
  } as unknown as Exam;
  const scopedExam = {
    id: 'ex_2',
    visibility_mode: 'classes' as const,
    assigned_class_ids: ['cls_10'],
    assigned_classes: [{id: 'cls_10', name: 'CS-301 · OS', subject: 'Operating Systems', section: 'Sec A'}],
  } as unknown as Exam;
  const attemptedScoped = {
    id: 'ex_3',
    visibility_mode: 'classes' as const,
    assigned_class_ids: ['cls_99'],
    assigned_classes: [{id: 'cls_99', name: 'Other Class', subject: 'Other', section: ''}],
    my_attempt: {
      id: 'att_50',
      status: 'submitted' as const,
      score: 10,
      total_marks: 10,
      violation_count: 0,
      risk_score: 0,
      risk_level: 'low' as const,
      results_published: true,
    },
  } as unknown as Exam;

  assert.equal(isStudentEligibleForExam(legacyUnscopedExam, []), false);
  assert.equal(isStudentEligibleForExam(scopedExam, []), false);
  assert.equal(isStudentEligibleForExam(scopedExam, ['cls_10']), true);
  assert.equal(isStudentEligibleForExam(attemptedScoped, []), true);

  assert.equal(formatExamAudienceLabel(legacyUnscopedExam), 'Class-Based Only');
  assert.equal(formatExamAudienceLabel(scopedExam), 'Class: CS-301 · OS (Sec A)');

  assert.equal(filterExamsByClass([legacyUnscopedExam, scopedExam], 'all').length, 2);
  assert.deepEqual(
    filterExamsByClass([legacyUnscopedExam, scopedExam], 'classes').map((e) => e.id),
    ['ex_1', 'ex_2'],
  );
  assert.deepEqual(
    filterExamsByClass([legacyUnscopedExam, scopedExam], 'cls_10').map((e) => e.id),
    ['ex_2'],
  );

  assert.deepEqual(parseRoute('/student/classes'), {kind: 'student_classes'});
  assert.deepEqual(parseRoute('/teacher/classes'), {kind: 'teacher_classes'});
  assert.deepEqual(parseRoute('/admin/classes'), {kind: 'admin_classes'});
  assert.equal(isRouteAllowedForRole(parseRoute('/student/classes'), 'student'), true);
  assert.equal(isRouteAllowedForRole(parseRoute('/teacher/classes'), 'teacher'), true);
  assert.equal(isRouteAllowedForRole(parseRoute('/teacher/classes'), 'student'), false);
  assert.equal(buildRoutePath({kind: 'teacher_classes'}), '/teacher/classes');
});

test('default class visibility, Class ID formatters, and class_code exam filtering work accurately', () => {
  assert.equal(normalizeVisibilityMode(undefined), 'classes');
  assert.equal(normalizeVisibilityMode(null), 'classes');
  assert.equal(normalizeVisibilityMode('all'), 'classes');
  assert.equal(normalizeVisibilityMode('class_code'), 'class_code');
  assert.equal(normalizeVisibilityMode('classes'), 'classes');

  assert.equal(normalizeClassId('  cls-sec410! '), 'CLS-SEC410');
  assert.equal(isValidClassIdFormat('CLS-SEC410'), true);
  assert.equal(isValidClassIdFormat('ab'), false);
  assert.equal(isValidClassIdFormat('bad space'), false);

  const classCodeExam = {
    id: 'ex_cc',
    visibility_mode: 'class_code' as const,
    assigned_class_ids: ['CLS-SEC410'],
    assigned_classes: [
      {
        id: 'CLS-SEC410',
        name: 'CS-410 · Web Security',
        subject: 'Web Security',
        section: 'Lab C',
        join_code: 'SEC410C',
      },
    ],
  } as unknown as Exam;
  const classExam = {
    id: 'ex_cls',
    visibility_mode: 'classes' as const,
    assigned_class_ids: ['CLS-OS301'],
    assigned_classes: [{id: 'CLS-OS301', name: 'CS-301 · OS', subject: 'OS', section: 'Sec A'}],
  } as unknown as Exam;

  assert.equal(isStudentEligibleForExam(classCodeExam, []), false);
  assert.equal(isStudentEligibleForExam(classCodeExam, ['CLS-OS301']), false);
  assert.equal(isStudentEligibleForExam(classCodeExam, ['CLS-SEC410']), true);

  assert.equal(
    formatExamAudienceLabel(classCodeExam),
    'Zoom-Style Join: CS-410 · Web Security · ID: CLS-SEC410',
  );
  assert.equal(
    formatExamAudienceLabel(classCodeExam, {includeCredentials: true}),
    'Zoom-Style Join: CS-410 · Web Security · ID: CLS-SEC410 · Code: SEC410C',
  );

  const mixed = [classExam, classCodeExam];
  assert.deepEqual(
    filterExamsByClass(mixed, 'class_code').map((e) => e.id),
    ['ex_cc'],
  );
  assert.deepEqual(
    filterExamsByClass(mixed, 'CLS-SEC410').map((e) => e.id),
    ['ex_cc'],
  );
  assert.deepEqual(
    filterExamsByClass(mixed, 'classes').map((e) => e.id),
    ['ex_cls'],
  );
});

test('hasValidSupabaseConfig and isSupabaseSchemaMissingError validate keys and schema errors', () => {
  assert.equal(hasValidSupabaseConfig('', ''), false);
  assert.equal(hasValidSupabaseConfig('https://xyzcompany.supabase.co', ''), false);
  assert.equal(hasValidSupabaseConfig('not-a-url', 'sb_publishable_demo'), false);
  assert.equal(hasValidSupabaseConfig('ftp://xyzcompany.supabase.co', 'sb_publishable_demo'), false);
  assert.equal(
    hasValidSupabaseConfig('https://xyzcompany.supabase.co', 'sb_publishable_demo_key'),
    true,
  );

  assert.equal(isSupabaseSchemaMissingError('PGRST205', null), true);
  assert.equal(isSupabaseSchemaMissingError('PGRST202', null), true);
  assert.equal(isSupabaseSchemaMissingError('42P01', null), true);
  assert.equal(
    isSupabaseSchemaMissingError(null, "Could not find the table 'public.profiles' in the schema cache"),
    true,
  );
  assert.equal(isSupabaseSchemaMissingError('42501', 'permission denied'), false);
});

test('multi-angle face descriptor serialization, parsing, and matching pick closest registered angle', () => {
  const front = Array.from({length: 128}, (_, i) => (i % 4) * 0.04);
  const left = front.map((v, i) => (i < 64 ? v + 0.09 : v)); // dist ~ 0.72 from front
  const right = front.map((v, i) => (i >= 64 ? v - 0.09 : v));
  const liveTurnedLeft = left.map((v, i) => (i === 0 ? v + 0.02 : v)); // very close to left angle
  const intruder = front.map((v) => v + 0.15);

  const serialized = serializeMultiAngleDescriptors([front, left, right], ['front', 'left', 'right']);
  assert.deepEqual(serialized.primary, front);
  assert.ok(!Array.isArray(serialized.storedValue));
  if (!Array.isArray(serialized.storedValue)) {
    assert.equal(serialized.storedValue.version, 2);
    assert.equal(serialized.storedValue.angles.length, 3);
    assert.equal(serialized.storedValue.angles[1]?.label, 'left');
  }

  // Legacy 128-d single array parses cleanly
  const parsedV1 = parseStoredFaceDescriptors(front);
  assert.equal(parsedV1.all.length, 1);
  assert.deepEqual(parsedV1.primary, front);

  // V2 multi-angle object parses all 3 angles cleanly
  const parsedV2 = parseStoredFaceDescriptors(serialized.storedValue);
  assert.equal(parsedV2.all.length, 3);
  assert.deepEqual(parsedV2.primary, front);

  // Single front angle alone might fail on a turned-left frame, while multi-angle matches angle index 1
  const singleOnly = evaluateFaceMatch(front, liveTurnedLeft, 0.6);
  assert.equal(singleOnly.matched, false);

  const multiMatch = evaluateFaceMatch(parsedV2.all, liveTurnedLeft, 0.6);
  assert.equal(multiMatch.evaluated, true);
  assert.equal(multiMatch.matched, true);
  assert.equal(multiMatch.matchedAngleIndex, 1);
  assert.ok(multiMatch.distance !== null && multiMatch.distance < 0.05);

  // Intruder still fails across all angles
  const multiIntruder = evaluateFaceMatch(parsedV2.all, intruder, 0.6);
  assert.equal(multiIntruder.evaluated, true);
  assert.equal(multiIntruder.matched, false);
});

test('audit log timestamp normalization and hash verification handle PostgreSQL +00:00 format accurately', async () => {
  assert.equal(
    normalizeIsoTimestamp('2026-11-25T09:45:12.3+00:00'),
    '2026-11-25T09:45:12.300Z',
  );
  assert.equal(
    normalizeIsoTimestamp('2026-11-25T09:45:12+00:00'),
    '2026-11-25T09:45:12.000Z',
  );

  const createdAtIso = '2026-11-25T09:45:12.300Z';
  const entryHash = await sha256HexString(
    buildAuditLogCanonical({
      prevHash: 'GENESIS',
      actorId: 'user-123',
      action: 'exam_created',
      targetType: 'exam',
      targetId: 'ex_1',
      detail: 'Created exam',
      createdAtIso,
    }),
  );

  // PostgreSQL timestamptz returns trimmed fractional seconds and +00:00 instead of Z
  const verifiedStatus = await verifyAuditLogEntryHash({
    prevHash: 'GENESIS',
    actorId: 'user-123',
    action: 'exam_created',
    targetType: 'exam',
    targetId: 'ex_1',
    detail: 'Created exam',
    createdAt: '2026-11-25T09:45:12.3+00:00',
    entryHash,
  });
  assert.equal(verifiedStatus, 'verified');

  // Tampered detail triggers mismatch
  const tamperedStatus = await verifyAuditLogEntryHash({
    prevHash: 'GENESIS',
    actorId: 'user-123',
    action: 'exam_created',
    targetType: 'exam',
    targetId: 'ex_1',
    detail: 'Tampered exam detail',
    createdAt: '2026-11-25T09:45:12.3+00:00',
    entryHash,
  });
  assert.equal(tamperedStatus, 'mismatch');
});

test('registration role helpers distinguish student face bio vs teacher single profile photo safely', () => {
  assert.equal(normalizeRegistrationRole(undefined), 'student');
  assert.equal(normalizeRegistrationRole('student'), 'student');
  assert.equal(normalizeRegistrationRole('admin'), 'student');
  assert.equal(normalizeRegistrationRole('teacher'), 'teacher');
  assert.equal(normalizeRegistrationRole(' Teacher '), 'teacher');

  assert.equal(requiresFaceBioRegistration('student'), true);
  assert.equal(requiresFaceBioRegistration('teacher'), false);
});

test('isDestructiveConfirmationReady blocks accidental submissions until acknowledgment and phrase match', async () => {
  const {isDestructiveConfirmationReady, normalizeConfirmationText} = await import('../src/utils/examLogic');

  assert.equal(normalizeConfirmationText('  delete  '), 'DELETE');

  // High-impact: requires both ack checkbox and typed phrase
  assert.equal(
    isDestructiveConfirmationReady({
      requiredPhrase: 'DELETE',
      typedValue: '',
      requireAck: true,
      acknowledged: false,
    }),
    false,
  );
  assert.equal(
    isDestructiveConfirmationReady({
      requiredPhrase: 'DELETE',
      typedValue: 'DELETE',
      requireAck: true,
      acknowledged: false,
    }),
    false,
  );
  assert.equal(
    isDestructiveConfirmationReady({
      requiredPhrase: 'DELETE',
      typedValue: 'DEL',
      requireAck: true,
      acknowledged: true,
    }),
    false,
  );
  assert.equal(
    isDestructiveConfirmationReady({
      requiredPhrase: 'DELETE',
      typedValue: '  delete ',
      requireAck: true,
      acknowledged: true,
    }),
    true,
  );

  // Leave class requires LEAVE phrase + checkbox
  assert.equal(
    isDestructiveConfirmationReady({
      requiredPhrase: 'LEAVE',
      typedValue: 'leave',
      requireAck: true,
      acknowledged: true,
    }),
    true,
  );

  // Row-level removal: checkbox only
  assert.equal(
    isDestructiveConfirmationReady({
      typedValue: '',
      requireAck: true,
      acknowledged: false,
    }),
    false,
  );
  assert.equal(
    isDestructiveConfirmationReady({
      typedValue: '',
      requireAck: true,
      acknowledged: true,
    }),
    true,
  );

  // Busy state locks confirm button
  assert.equal(
    isDestructiveConfirmationReady({
      requiredPhrase: 'DELETE',
      typedValue: 'DELETE',
      requireAck: true,
      acknowledged: true,
      busy: true,
    }),
    false,
  );
});

test('buildStudyGuideStats aggregates topic mastery, difficulty, question type, missed items, and excludes unpublished results', async () => {
  const {buildStudyGuideStats, formatStudyPriorityLabel} = await import('../src/utils/examLogic');

  assert.equal(formatStudyPriorityLabel('focus'), 'Needs Focus');
  assert.equal(formatStudyPriorityLabel('review'), 'Review');
  assert.equal(formatStudyPriorityLabel('strong'), 'Strong');

  const stats = buildStudyGuideStats([
    {
      attemptId: 'att_1',
      examTitle: 'OS Midterm',
      subject: 'Operating Systems',
      passingPercentage: 60,
      score: 6,
      totalMarks: 10,
      resultsPublished: true,
      submittedAt: '2026-10-10T10:00:00Z',
      review: [
        {
          question_id: 'q1',
          question_type: 'mcq',
          subject: 'Operating Systems',
          topic: 'CPU Scheduling',
          difficulty: 'easy',
          text: 'Which scheduler is preemptive?',
          options: ['FCFS', 'Round Robin', 'SJF Non-preemptive', 'Batch'],
          chosen_option: 1,
          chosen_text: '',
          correct_option: 1,
          accepted_answers: [],
          marks: 4,
          awarded_marks: 4,
          is_correct: true,
          manually_graded: false,
        },
        {
          question_id: 'q2',
          question_type: 'mcq',
          subject: 'Operating Systems',
          topic: 'Virtual Memory',
          difficulty: 'hard',
          text: 'What causes thrashing?',
          options: ['Excessive paging', 'Fast cache', 'DMA', 'Interrupt'],
          chosen_option: 2,
          chosen_text: '',
          correct_option: 0,
          accepted_answers: [],
          marks: 4,
          awarded_marks: 0,
          is_correct: false,
          manually_graded: false,
        },
        {
          question_id: 'q3',
          question_type: 'short_answer',
          subject: 'Operating Systems',
          topic: 'Virtual Memory',
          difficulty: 'medium',
          text: 'Name one page replacement algorithm.',
          options: [],
          chosen_option: null,
          chosen_text: '',
          correct_option: -1,
          accepted_answers: ['LRU'],
          marks: 2,
          awarded_marks: 2,
          is_correct: true,
          manually_graded: false,
        },
      ],
    },
    {
      attemptId: 'att_2_unpublished',
      examTitle: 'Networks Quiz',
      subject: 'Computer Networks',
      passingPercentage: 50,
      score: null,
      totalMarks: 5,
      resultsPublished: false,
      submittedAt: '2026-10-12T10:00:00Z',
      review: [],
    },
  ]);

  assert.equal(stats.publishedExamCount, 1);
  assert.equal(stats.totalQuestions, 3);
  assert.equal(stats.correctQuestions, 2);
  assert.equal(stats.missedQuestions, 1);
  assert.equal(stats.totalMarksEarned, 6);
  assert.equal(stats.totalMarksPossible, 10);
  assert.equal(stats.overallAccuracyPct, 60);

  // Weakest topic sorted first: Virtual Memory (2/6 = 33%) before CPU Scheduling (4/4 = 100%)
  assert.equal(stats.topics.length, 2);
  assert.equal(stats.topics[0].topic, 'Virtual Memory');
  assert.equal(stats.topics[0].accuracyPct, 33);
  assert.equal(stats.topics[0].priority, 'focus');
  assert.equal(stats.topics[1].topic, 'CPU Scheduling');
  assert.equal(stats.topics[1].accuracyPct, 100);
  assert.equal(stats.topics[1].priority, 'strong');

  assert.equal(stats.focusTopicCount, 1);
  assert.equal(stats.strongTopicCount, 1);
  assert.equal(stats.missedItems.length, 1);
  assert.equal(stats.missedItems[0].topicLabel, 'Virtual Memory');
  assert.equal(stats.byDifficulty.length, 3);
  assert.equal(stats.byQuestionType.length, 2);
  assert.ok(stats.recommendations.some((r) => r.includes('Virtual Memory (33%)')));
});

test('demoData covers all class cohorts, question formats/difficulties, exam modes, and attempt scenarios', () => {
  assert.equal(DEMO_CLASS_SPECS.length, 4);
  for (const cls of DEMO_CLASS_SPECS) {
    assert.ok(isValidClassIdFormat(cls.id), `Invalid Class ID ${cls.id}`);
    assert.ok(isValidJoinCodeFormat(cls.join_code), `Invalid join code ${cls.join_code}`);
  }

  assert.equal(DEMO_QUESTION_BANK.length, 20);
  const qTypes = new Set(DEMO_QUESTION_BANK.map((q) => q.question_type));
  const difficulties = new Set(DEMO_QUESTION_BANK.map((q) => q.difficulty));
  const subjects = new Set(DEMO_QUESTION_BANK.map((q) => q.subject));
  assert.deepEqual([...qTypes].sort(), ['mcq', 'short_answer', 'true_false']);
  assert.deepEqual([...difficulties].sort(), ['easy', 'hard', 'medium']);
  assert.equal(subjects.size, 4);

  const nowMs = Date.parse('2026-11-26T10:00:00Z');
  const exams = buildDemoExamSpecs(
    {os: 'CLS-OS301', db: 'CLS-DB204', sec: 'CLS-SEC410', alg: 'CLS-ALG310'},
    nowMs,
  );
  assert.equal(exams.length, 8);
  assert.ok(exams.some((e) => e.payload.visibility_mode === 'class_code'));
  assert.ok(exams.some((e) => e.payload.require_webcam === false));
  assert.ok(exams.some((e) => e.payload.results_published === false));
  assert.ok(exams.some((e) => Boolean(e.payload.access_code)));
  assert.ok(exams.some((e) => (e.payload.pool_count ?? 0) > 0));
  assert.ok(exams.some((e) => e.payload.class_ids.length > 1));
  assert.ok(exams.some((e) => Date.parse(e.payload.start_time) > nowMs));
  assert.ok(exams.some((e) => Date.parse(e.payload.end_time) < nowMs));

  const diagExam = exams[exams.length - 1];
  const diagQuestions = diagExam.questions.map((q, idx) => ({
    id: `dq_${idx}`,
    question_type: q.question_type,
    options: q.options,
    marks: q.marks,
    correct_option: q.correct_option,
    accepted_answers: q.accepted_answers,
  }));
  const diagScenario = buildDemoAttemptScenarioForExam({
    profile: 'diagnostic_mixed',
    questions: diagQuestions,
    nowMs,
  });
  assert.equal(diagScenario.status, 'submitted');
  assert.equal(diagScenario.riskLevel, 'low');
  assert.equal(diagScenario.questionIds.length, 6);
  assert.equal(Object.keys(diagScenario.answers).length + Object.keys(diagScenario.textAnswers).length, 5);

  const mediumRisk = buildDemoAttemptScenarioForExam({
    profile: 'medium_archive',
    questions: diagQuestions.slice(0, 4),
    nowMs,
  });
  assert.equal(mediumRisk.status, 'submitted');
  assert.equal(mediumRisk.riskLevel, 'medium');

  const highRisk = buildDemoAttemptScenarioForExam({
    profile: 'high_risk_auto',
    questions: diagQuestions.slice(0, 3),
    nowMs,
  });
  assert.equal(highRisk.status, 'auto_submitted');
  assert.equal(highRisk.riskLevel, 'high');
  assert.equal(highRisk.flaggedSuspicious, true);
  assert.equal(highRisk.violations.length, 4);
  assert.equal(highRisk.snapshots.length, 2);

  const svgUri = buildDemoEvidenceSvgDataUri('FLAGGED: TEST', 'Synthetic frame', 'red');
  assert.ok(svgUri.startsWith('data:image/svg+xml;charset=utf-8,'));
});

test('strict biometric face matching rejects borderline impostors, enforces cosine similarity, and guards multi-angle registration', () => {
  assert.equal(DEFAULT_FACE_MATCH_THRESHOLD, 0.46);

  // Unit-length style embeddings matching real ResNet-34 face-api descriptors (norm ~ 1.0)
  const personA = Array.from({length: 128}, (_, i) => (i === 0 ? 0.8 : i === 1 ? 0.6 : 0));
  const personASame = Array.from({length: 128}, (_, i) => (i === 0 ? 0.78 : i === 1 ? 0.62 : 0.01));
  // Impostor ~0.53 Euclidean distance away (would have passed old 0.60 threshold, must FAIL under 0.46)
  const personB = Array.from({length: 128}, (_, i) =>
    i === 0 ? 0.46 : i === 1 ? 0.72 : i === 2 ? 0.4 : 0,
  );

  const distAB = euclideanDistance(personA, personB);
  assert.ok(distAB !== null && distAB > 0.46 && distAB < 0.6);

  const matchSame = evaluateFaceMatch(personA, personASame);
  assert.equal(matchSame.evaluated, true);
  assert.equal(matchSame.matched, true);
  assert.ok((matchSame.similarity ?? 0) >= 0.86);

  const matchImpostor = evaluateFaceMatch(personA, personB);
  assert.equal(matchImpostor.evaluated, true);
  assert.equal(matchImpostor.matched, false);

  // Cosine similarity rejects orthogonal/opposite direction vectors even if scaled closely
  const smallA = Array.from({length: 128}, (_, i) => (i === 0 ? 0.2 : 0));
  const smallOrthogonal = Array.from({length: 128}, (_, i) => (i === 1 ? 0.2 : 0));
  assert.equal(cosineSimilarity(smallA, smallOrthogonal), 0);
  const orthoRes = evaluateFaceMatch(smallA, smallOrthogonal);
  assert.equal(orthoRes.evaluated, true);
  assert.equal(orthoRes.matched, false);

  // Multi-angle registration blocks mixing two different people into one profile
  const consistentOk = evaluateMultiAngleConsistency([personA], personASame);
  assert.equal(consistentOk.consistent, true);
  const consistentMixed = evaluateMultiAngleConsistency([personA], personB);
  assert.equal(consistentMixed.consistent, false);
  assert.ok(consistentMixed.reason?.includes('does not match'));

  // Bounding-box quality checks confidence and minimum relative size
  assert.equal(
    validateFaceBoxQuality({
      boxWidth: 160,
      boxHeight: 180,
      frameWidth: 480,
      frameHeight: 360,
      score: 0.91,
    }).valid,
    true,
  );
  assert.equal(
    validateFaceBoxQuality({
      boxWidth: 160,
      boxHeight: 180,
      frameWidth: 480,
      frameHeight: 360,
      score: 0.35,
    }).valid,
    false,
  );
  assert.equal(
    validateFaceBoxQuality({
      boxWidth: 40,
      boxHeight: 45,
      frameWidth: 480,
      frameHeight: 360,
      score: 0.92,
    }).valid,
    false,
  );

  // Preflight gate blocks starting an identity-monitored webcam exam until face matches
  assert.equal(
    canBeginExamFromPreflight({
      requireWebcam: true,
      consentedCamera: true,
      cameraFeedReady: true,
      needsAccessCode: false,
      accessCode: '',
      starting: false,
      isOnline: true,
      requireIdentityMatch: true,
      faceIdentityVerified: false,
    }),
    false,
  );
  assert.equal(
    canBeginExamFromPreflight({
      requireWebcam: true,
      consentedCamera: true,
      cameraFeedReady: true,
      needsAccessCode: false,
      accessCode: '',
      starting: false,
      isOnline: true,
      requireIdentityMatch: true,
      faceIdentityVerified: true,
    }),
    true,
  );
});

test('cross-device fullscreen detection and camera constraint fallback handle iOS/restricted browsers', async () => {
  assert.equal(isFullscreenApiSupported(null), false);
  assert.equal(isFullscreenApiSupported({documentElement: {}}), false);
  assert.equal(
    isFullscreenApiSupported({
      documentElement: {requestFullscreen: () => {}},
      fullscreenEnabled: false,
    }),
    false,
  );
  assert.equal(
    isFullscreenApiSupported({
      documentElement: {webkitRequestFullscreen: () => {}},
      webkitFullscreenEnabled: true,
    }),
    true,
  );
  assert.equal(
    isFullscreenApiSupported({
      documentElement: {requestFullscreen: () => {}},
      fullscreenEnabled: true,
    }),
    true,
  );

  assert.equal(
    shouldEnforceFullscreenGuard(
      {...DEFAULT_PROCTORING_CONFIG, detect_fullscreen_exit: true},
      false,
    ),
    false,
  );
  assert.equal(
    shouldEnforceFullscreenGuard(
      {...DEFAULT_PROCTORING_CONFIG, detect_fullscreen_exit: false},
      true,
    ),
    false,
  );
  assert.equal(
    shouldEnforceFullscreenGuard(
      {...DEFAULT_PROCTORING_CONFIG, detect_fullscreen_exit: true},
      true,
    ),
    true,
  );

  const candidates = getCameraConstraintCandidates(480, 360);
  assert.equal(candidates.length, 3);
  assert.deepEqual(candidates[2], {video: true, audio: false});

  // Retries OverconstrainedError until generic {video: true, audio: false} succeeds
  let attemptCount = 0;
  const fallbackStream = await requestUserMediaWithFallback(
    {
      getUserMedia: async (constraints) => {
        attemptCount += 1;
        if (constraints.video !== true) {
          const err = new Error('Overconstrained');
          err.name = 'OverconstrainedError';
          throw err;
        }
        return {id: 'fallback-stream'} as unknown as MediaStream;
      },
    },
    480,
    360,
  );
  assert.equal(attemptCount, 3);
  assert.equal((fallbackStream as unknown as {id: string}).id, 'fallback-stream');

  // Permission denial aborts immediately without retrying looser constraints
  let deniedAttempts = 0;
  await assert.rejects(
    () =>
      requestUserMediaWithFallback(
        {
          getUserMedia: async () => {
            deniedAttempts += 1;
            const err = new Error('Permission denied');
            err.name = 'NotAllowedError';
            throw err;
          },
        },
        640,
        480,
      ),
    (err: Error) => err.name === 'NotAllowedError',
  );
  assert.equal(deniedAttempts, 1);
});

test('withTimeout resolves fast promises and rejects stalled promises cleanly', async () => {
  const fastResult = await withTimeout(Promise.resolve('models-ready'), 500, 'Timed out');
  assert.equal(fastResult, 'models-ready');

  const stalled = new Promise<string>(() => {
    // Intentionally never settles
  });
  await assert.rejects(
    () => withTimeout(stalled, 25, 'Model load timed out'),
    (err: Error) => err.message === 'Model load timed out',
  );
});

test('compact biometric quantization, v3 profile persistence, self-learning guardrails, and anchored matching', () => {
  const rawAnchor = Array.from({length: 128}, (_, i) =>
    i === 0 ? 0.8123456789 : i === 1 ? 0.5832198765 : 0.00123456,
  );
  const quantized = quantizeFaceDescriptor(rawAnchor);
  assert.equal(quantized[0], 0.8123);
  assert.equal(quantized[1], 0.5832);
  assert.ok(JSON.stringify(quantized).length < JSON.stringify(rawAnchor).length * 0.7);

  // Build compact initial v3 profile from consistent scan frames (deduplicates near-identical frames)
  const nearDuplicate = rawAnchor.map((v, idx) => (idx === 2 ? v + 0.003 : v));
  const distinctAngle = Array.from({length: 128}, (_, i) =>
    i === 0 ? 0.72 : i === 1 ? 0.65 : i === 2 ? 0.14 : 0.001,
  );
  const initial = createInitialBiometricProfile([rawAnchor, nearDuplicate, distinctAngle]);
  assert.ok(initial);
  assert.equal(initial.version, 3);
  assert.equal(initial.anchors.length, 2);
  assert.equal(initial.adapted.length, 0);
  assert.equal(initial.learned_count, 0);
  assert.ok(initial.centroid && initial.centroid.length === 128);

  // Round-trip via parseBiometricProfile and parseStoredFaceDescriptors
  const roundTripped = parseBiometricProfile(serializeBiometricProfile(initial));
  assert.ok(roundTripped);
  assert.equal(roundTripped.version, 3);
  assert.equal(roundTripped.anchors.length, 2);
  const parsedStored = parseStoredFaceDescriptors(roundTripped);
  assert.ok(parsedStored.primary);
  assert.ok(parsedStored.all.length >= 2);
  assert.equal(parsedStored.profile?.version, 3);

  // Rejects low confidence, small face box, and impostor/drift outside strict anchor bounds
  const legitimateShift = Array.from({length: 128}, (_, i) =>
    i === 0 ? 0.76 : i === 1 ? 0.61 : i === 3 ? 0.19 : 0.001,
  );
  const lowConf = evaluateSelfLearningUpdate(initial, legitimateShift, {
    score: 0.58,
    boxRatio: 0.28,
  });
  assert.equal(lowConf.updated, false);
  assert.equal(lowConf.reason, 'low_confidence');

  const smallBox = evaluateSelfLearningUpdate(initial, legitimateShift, {
    score: 0.91,
    boxRatio: 0.11,
  });
  assert.equal(smallBox.updated, false);
  assert.equal(smallBox.reason, 'face_too_small');

  const impostorDrift = Array.from({length: 128}, (_, i) =>
    i === 0 ? 0.42 : i === 1 ? 0.68 : i === 4 ? 0.45 : 0,
  );
  const blockedDrift = evaluateSelfLearningUpdate(initial, impostorDrift, {
    score: 0.95,
    boxRatio: 0.35,
  });
  assert.equal(blockedDrift.updated, false);
  assert.equal(blockedDrift.reason, 'anchor_distance_exceeded');

  // Accepts clean diverse genuine frame, increments learned_count, preserves immutable anchors
  const learned1 = evaluateSelfLearningUpdate(initial, legitimateShift, {
    score: 0.92,
    boxRatio: 0.28,
    nowIso: '2026-11-27T10:00:00Z',
  });
  assert.equal(learned1.updated, true);
  assert.equal(learned1.reason, 'added_diverse_template');
  assert.ok(learned1.nextProfile);
  assert.deepEqual(learned1.nextProfile.anchors, initial.anchors);
  assert.equal(learned1.nextProfile.adapted.length, 1);
  assert.equal(learned1.nextProfile.learned_count, 1);

  // Redundant near-centroid frame is ignored to avoid wasting DB space
  const nearCentroid = learned1.nextProfile.centroid!.map((v, idx) =>
    idx === 5 ? v + 0.005 : v,
  );
  const redundant = evaluateSelfLearningUpdate(learned1.nextProfile, nearCentroid, {
    score: 0.94,
    boxRatio: 0.3,
  });
  assert.equal(redundant.updated, false);
  assert.equal(redundant.reason, 'redundant_sample');
  assert.equal(redundant.nextProfile?.adapted.length, 1);

  // Anchored matcher accepts genuine variation & rejects template poisoning beyond anchor ceiling
  const genuineMatch = evaluateAnchoredFaceMatch(learned1.nextProfile, legitimateShift);
  assert.equal(genuineMatch.evaluated, true);
  assert.equal(genuineMatch.matched, true);

  const poisonedProfile = {
    ...learned1.nextProfile,
    adapted: [impostorDrift],
  };
  // Even if an adapted vector were somehow close, anchor ceiling (0.52) still blocks impostor
  const blockedByCeiling = evaluateAnchoredFaceMatch(poisonedProfile, impostorDrift);
  assert.equal(blockedByCeiling.evaluated, true);
  assert.equal(blockedByCeiling.matched, false);

  // Reset learned templates restores anchors-only state
  const reset = resetLearnedBiometricTemplates(learned1.nextProfile);
  assert.equal(reset.adapted.length, 0);
  assert.equal(reset.learned_count, 0);
  assert.equal(reset.last_learned_at, null);
  assert.deepEqual(reset.anchors, initial.anchors);
  assert.ok(computeDescriptorCentroid(reset.anchors));
});

test('exam retake helpers enforce instructor toggle eligibility, student retake gates, and readable status labels', () => {
  // Instructors cannot toggle retake while an attempt is still actively in_progress or missing
  assert.equal(canInstructorToggleRetake(null), false);
  assert.equal(canInstructorToggleRetake(undefined), false);
  assert.equal(canInstructorToggleRetake('in_progress'), false);
  assert.equal(canInstructorToggleRetake('submitted'), true);
  assert.equal(canInstructorToggleRetake('auto_submitted'), true);
  assert.equal(canInstructorToggleRetake('time_expired'), true);

  // Student retake requires finished attempt with retake_allowed=true, non-upcoming schedule, and >=1 question
  assert.equal(
    canStudentRetakeExam({
      schedule_state: 'open',
      question_count: 5,
      my_attempt: null,
    }),
    false,
  );
  assert.equal(
    canStudentRetakeExam({
      schedule_state: 'open',
      question_count: 5,
      my_attempt: {status: 'in_progress', retake_allowed: true},
    }),
    false,
  );
  assert.equal(
    canStudentRetakeExam({
      schedule_state: 'open',
      question_count: 5,
      my_attempt: {status: 'submitted', retake_allowed: false},
    }),
    false,
  );
  assert.equal(
    canStudentRetakeExam({
      schedule_state: 'upcoming',
      question_count: 5,
      my_attempt: {status: 'submitted', retake_allowed: true},
    }),
    false,
  );
  assert.equal(
    canStudentRetakeExam({
      schedule_state: 'open',
      question_count: 0,
      my_attempt: {status: 'submitted', retake_allowed: true},
    }),
    false,
  );
  assert.equal(
    canStudentRetakeExam({
      schedule_state: 'open',
      question_count: 5,
      my_attempt: {status: 'submitted', retake_allowed: true},
    }),
    true,
  );
  // Also works when exam window has closed as long as instructor enabled retake
  assert.equal(
    canStudentRetakeExam({
      schedule_state: 'closed',
      question_count: 5,
      my_attempt: {status: 'auto_submitted', retake_allowed: true},
    }),
    true,
  );
  assert.equal(
    canStudentRetakeExam({
      schedule_state: 'closed',
      question_count: 5,
      my_attempt: {status: 'time_expired', retake_allowed: true},
    }),
    true,
  );

  // Readable status labels
  assert.equal(formatRetakeStatusLabel(false, 0), 'Off');
  assert.equal(formatRetakeStatusLabel(undefined, 2), 'Retaken 2×');
  assert.equal(formatRetakeStatusLabel(true, 0), 'Retake ON');
  assert.equal(formatRetakeStatusLabel(true, 1), 'Retake ON (1 used)');
});

test('auth email normalization, signup outcome classification, and login error recovery flags work accurately', () => {
  assert.equal(normalizeAuthEmail('  Maya.Patel@University.EDU '), 'maya.patel@university.edu');

  assert.equal(
    classifySignUpOutcome({hasSession: true, identitiesCount: 1}),
    'authenticated',
  );
  assert.equal(
    classifySignUpOutcome({hasSession: false, identitiesCount: 1}),
    'needs_confirmation',
  );
  assert.equal(
    classifySignUpOutcome({hasSession: false, identitiesCount: null}),
    'needs_confirmation',
  );
  assert.equal(
    classifySignUpOutcome({hasSession: false, identitiesCount: 0}),
    'already_exists',
  );

  const unconfirmed = classifyAuthLoginError('Email not confirmed');
  assert.equal(unconfirmed.code, 'email_not_confirmed');
  assert.equal(unconfirmed.showResendConfirmation, true);
  assert.equal(unconfirmed.showPasswordReset, false);

  const invalidCreds = classifyAuthLoginError('Invalid login credentials');
  assert.equal(invalidCreds.code, 'invalid_credentials');
  assert.equal(invalidCreds.showResendConfirmation, true);
  assert.equal(invalidCreds.showPasswordReset, true);

  const rateLimited = classifyAuthLoginError('Email rate limit exceeded');
  assert.equal(rateLimited.code, 'rate_limited');
  assert.equal(rateLimited.showResendConfirmation, false);
});

test('mailLogic validates/deduplicates recipients, blocks unsafe URLs/XSS, masks sender, and routes mail pages cleanly', () => {
  assert.equal(isValidEmailAddress('Teacher.One@University.EDU'), true);
  assert.equal(isValidEmailAddress('bad\r\ninjection@example.com'), false);
  assert.equal(isValidEmailAddress('missing-domain@'), false);

  const parsed = parseRecipientEmailList(
    'Alice@Uni.edu, bob@uni.edu\nALICE@uni.edu; not-an-email',
    10,
  );
  assert.deepEqual(parsed.valid, ['alice@uni.edu', 'bob@uni.edu']);
  assert.deepEqual(parsed.invalid, ['not-an-email']);

  assert.equal(maskEmailAddress('instructor.demo@gmail.com'), 'in***@gmail.com');
  assert.equal(maskEmailAddress('a@domain.org'), 'a***@domain.org');

  assert.equal(sanitizeSafeHttpUrl('https://example.com/exam?id=1'), 'https://example.com/exam?id=1');
  assert.equal(sanitizeSafeHttpUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeSafeHttpUrl('data:text/html,<script>'), null);

  assert.equal(escapeMailHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  assert.equal(sanitizeHeaderText('Line1\r\nBcc: evil@attacker.com'), 'Line1 Bcc: evil@attacker.com');

  assert.equal(CUSTOM_MAIL_CATEGORIES.length, 6);
  const email = buildFormattedCustomEmail({
    subject: 'Exam Update\r\nInjectedHeader: bad',
    message: 'Hello <student>,\n\nPlease join via portal.',
    category: 'exam_invite',
    priority: 'high',
    senderName: 'Dr. Smith',
    senderRole: 'Teacher',
    actionLabel: 'Join Now',
    actionUrl: 'javascript:alert(1)',
  });
  assert.equal(email.subject, 'Exam Update InjectedHeader: bad');
  assert.ok(email.html.includes('&lt;student&gt;'));
  assert.ok(!email.html.includes('javascript:alert'));
  assert.ok(email.text.includes('[IMPORTANT]'));

  // Mail Center routes allowed only for Admin and Teacher
  assert.deepEqual(parseRoute('/admin/mail'), {kind: 'admin_mail'});
  assert.deepEqual(parseRoute('/teacher/mail'), {kind: 'teacher_mail'});
  assert.equal(buildRoutePath({kind: 'admin_mail'}), '/admin/mail');
  assert.equal(buildRoutePath({kind: 'teacher_mail'}), '/teacher/mail');
  assert.equal(isRouteAllowedForRole(parseRoute('/admin/mail'), 'admin'), true);
  assert.equal(isRouteAllowedForRole(parseRoute('/admin/mail'), 'teacher'), false);
  assert.equal(isRouteAllowedForRole(parseRoute('/teacher/mail'), 'teacher'), true);
  assert.equal(isRouteAllowedForRole(parseRoute('/teacher/mail'), 'student'), false);
});

test('classifyAuthMailDeliveryError distinguishes rate limits, SMTP errors, invalid emails, and generic failures', () => {
  const rateLimit = classifyAuthMailDeliveryError(
    'For security purposes, you can only request this after 58 seconds.',
  );
  assert.equal(rateLimit.code, 'rate_limited');
  assert.match(rateLimit.message, /Custom SMTP/i);

  const projectLimit = classifyAuthMailDeliveryError('Email rate limit exceeded');
  assert.equal(projectLimit.code, 'rate_limited');

  const smtpErr = classifyAuthMailDeliveryError('Error sending confirmation email');
  assert.equal(smtpErr.code, 'smtp_error');
  assert.match(smtpErr.message, /Confirm email/i);

  const badEmail = classifyAuthMailDeliveryError('Unable to validate email address: invalid format');
  assert.equal(badEmail.code, 'invalid_email');

  const fallback = classifyAuthMailDeliveryError('');
  assert.equal(fallback.code, 'other');
  assert.equal(fallback.message, 'Unable to send authentication email.');
});
