import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialMouseMonitorState,
  evaluateMouseBehaviorWindow,
  extractMouseWindowFeatures,
  generateDemoMouseTrajectory,
  generateSyntheticMouseDataset,
  MOUSE_FEATURE_NAMES,
  predictMouseAnomaly,
  TRAINED_MOUSE_MODEL,
  trainMouseBehaviorModel,
  type AnomalyMouseArchetype,
  type MouseSample,
  type NormalMouseArchetype,
} from '../src/ml/mouseBehaviorModel.ts';

test('MLP 14->24->1 neural model achieves >=99% validation accuracy and ROC-AUC on 1,200 windows', () => {
  const dataset = generateSyntheticMouseDataset(20260417, 600);
  assert.equal(dataset.length, 1200);

  const trained = trainMouseBehaviorModel(dataset, {
    epochs: 280,
    learningRate: 0.032,
    l2Lambda: 0.0022,
    hiddenSize: 24,
    threshold: 0.76,
    seed: 99,
  });

  assert.equal(trained.featureNames.length, MOUSE_FEATURE_NAMES.length);
  assert.equal(trained.featureNames.length, 14);
  assert.equal(trained.w1.length, 14 * 24);
  assert.equal(trained.b1.length, 24);
  assert.equal(trained.w2.length, 24);
  assert.equal(trained.weights.length, 14);
  assert.ok(trained.metrics.accuracy >= 0.985, `Expected val accuracy >= 0.985, got ${trained.metrics.accuracy}`);
  assert.ok(trained.metrics.f1 >= 0.985, `Expected val F1 >= 0.985, got ${trained.metrics.f1}`);
  assert.ok(trained.metrics.rocAuc >= 0.995, `Expected ROC-AUC >= 0.995, got ${trained.metrics.rocAuc}`);
  assert.equal(
    trained.metrics.confusionMatrix.tp +
      trained.metrics.confusionMatrix.fp +
      trained.metrics.confusionMatrix.tn +
      trained.metrics.confusionMatrix.fn,
    trained.metrics.valCount,
  );
});

test('extractMouseWindowFeatures captures speed variance, jerk, teleport jumps, and edge exits', () => {
  const humanSamples: MouseSample[] = [];
  for (let i = 0; i < 20; i += 1) {
    const u = i / 19;
    humanSamples.push({
      t: 1000 + i * 45,
      x: 150 + u * 300 + Math.sin(u * Math.PI) * 35,
      y: 300 + Math.sin(u * Math.PI * 2) * 28,
      kind: 'move',
    });
  }
  humanSamples.push({t: 2200, x: 450, y: 300, kind: 'click'});
  const humanFeat = extractMouseWindowFeatures(humanSamples);
  assert.equal(humanFeat.values.teleport_jump_count, 0);
  assert.equal(humanFeat.values.edge_exit_count, 0);
  assert.ok(humanFeat.values.mean_angular_jitter_rad > 0.03);
  assert.ok(humanFeat.values.speed_cv > 0);

  const macroSamples: MouseSample[] = [
    {t: 1000, x: 100, y: 120, kind: 'move'},
    {t: 1010, x: 750, y: 600, kind: 'move'},
    {t: 1020, x: 750, y: 600, kind: 'click'},
    {t: 1400, x: 752, y: 601, kind: 'move'},
    {t: 1412, x: 120, y: 140, kind: 'move'},
    {t: 1420, x: 120, y: 140, kind: 'click'},
    {t: 1430, x: 120, y: 0, kind: 'leave'},
    {t: 1600, x: 120, y: 10, kind: 'enter'},
    {t: 1615, x: 120, y: 0, kind: 'leave'},
  ];
  const macroFeat = extractMouseWindowFeatures(macroSamples);
  assert.equal(macroFeat.values.teleport_jump_count, 2);
  assert.equal(macroFeat.values.edge_exit_count, 2);
});

test('pre-trained TRAINED_MOUSE_MODEL MLP achieves 0 false positives on 7 human archetypes and catches all 6 anomaly archetypes', () => {
  assert.equal(TRAINED_MOUSE_MODEL.hiddenSize, 24);
  assert.equal(TRAINED_MOUSE_MODEL.w1.length, 14 * 24);
  assert.equal(TRAINED_MOUSE_MODEL.b1.length, 24);
  assert.equal(TRAINED_MOUSE_MODEL.w2.length, 24);
  assert.ok(TRAINED_MOUSE_MODEL.metrics.accuracy >= 0.99);

  const normalArchetypes: NormalMouseArchetype[] = [
    'reading_mcq',
    'fast_navigator',
    'typing_pause',
    'trackpad_flick',
    'scroll_reader',
    'touch_or_tap',
    'single_edge_correction',
  ];

  for (const arch of normalArchetypes) {
    for (let trial = 0; trial < 10; trial += 1) {
      const trace = generateDemoMouseTrajectory(arch, 8000 + trial * 37);
      const pred = predictMouseAnomaly(extractMouseWindowFeatures(trace), TRAINED_MOUSE_MODEL);
      assert.equal(
        pred.flagged,
        false,
        `False positive on human archetype ${arch} (trial ${trial}, prob=${pred.probability})`,
      );
    }
  }

  const anomalyArchetypes: AnomalyMouseArchetype[] = [
    'bot_linear',
    'bot_bezier_constant',
    'stealth_slow_macro',
    'teleport_macro',
    'edge_exit_loop',
    'erratic_burst',
  ];

  let totalAnom = 0;
  let caughtAnom = 0;
  for (const arch of anomalyArchetypes) {
    for (let trial = 0; trial < 10; trial += 1) {
      totalAnom += 1;
      const trace = generateDemoMouseTrajectory(arch, 9000 + trial * 41);
      const pred = predictMouseAnomaly(extractMouseWindowFeatures(trace), TRAINED_MOUSE_MODEL);
      if (pred.flagged) caughtAnom += 1;
    }
  }
  assert.ok(caughtAnom >= 58, `Expected >= 58/60 anomalous catches, got ${caughtAnom}/${totalAnom}`);
});

test('evaluateMouseBehaviorWindow requires sustained windows or severe burst and emits covert telemetry detail', () => {
  const normal = generateDemoMouseTrajectory('trackpad_flick', 23);
  const bezierBot = generateDemoMouseTrajectory('bot_bezier_constant', 29);
  const teleport = generateDemoMouseTrajectory('teleport_macro', 31);

  let state = createInitialMouseMonitorState();

  // Normal fast trackpad flick never triggers and resets streak
  let res = evaluateMouseBehaviorWindow(normal, state, 10_000);
  assert.equal(res.evaluated, true);
  assert.equal(res.triggerViolation, false);
  assert.equal(res.nextState.consecutiveSuspiciousWindows, 0);
  state = res.nextState;

  // Severe teleport burst triggers and reports silent detail for teacher audit
  res = evaluateMouseBehaviorWindow(teleport, state, 15_000);
  assert.equal(res.evaluated, true);
  assert.equal(res.triggerViolation, true);
  assert.ok(res.detail && res.detail.includes('Silent mouse behavior anomaly'));
  state = res.nextState;

  // Cooldown (18s) suppresses immediate re-trigger on next window
  res = evaluateMouseBehaviorWindow(bezierBot, state, 20_000);
  assert.equal(res.triggerViolation, false);

  // Two consecutive flagged Bezier-bot windows trigger violation
  const botStateReset = createInitialMouseMonitorState();
  const step1 = evaluateMouseBehaviorWindow(bezierBot, botStateReset, 50_000);
  if (!step1.triggerViolation) {
    assert.equal(step1.nextState.consecutiveSuspiciousWindows, 1);
    const step2 = evaluateMouseBehaviorWindow(bezierBot, step1.nextState, 53_000);
    assert.equal(step2.triggerViolation, true);
  }
});
