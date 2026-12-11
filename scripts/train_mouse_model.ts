import {
  extractMouseWindowFeatures,
  generateDemoMouseTrajectory,
  generateSyntheticMouseDataset,
  MOUSE_FEATURE_NAMES,
  predictMouseAnomaly,
  trainMouseBehaviorModel,
  type MouseTrajectoryArchetype,
} from '../src/ml/mouseBehaviorModel.ts';

function main() {
  const dataset = generateSyntheticMouseDataset(20260417, 1500);
  const trained = trainMouseBehaviorModel(dataset, {
    epochs: 320,
    learningRate: 0.032,
    l2Lambda: 0.0022,
    hiddenSize: 24,
    threshold: 0.76,
    seed: 42,
    modelVersion: 'mouse-mlp-v2',
  });

  console.log('=== FairTest Mouse Behavior Neural Model (MLP) Training Report ===');
  console.log(`Architecture  : ${trained.architecture}`);
  console.log(`Dataset size  : ${dataset.length} windows (Train: ${trained.metrics.trainCount}, Val: ${trained.metrics.valCount})`);
  console.log(`Val Accuracy  : ${(trained.metrics.accuracy * 100).toFixed(2)}%`);
  console.log(`Val Precision : ${(trained.metrics.precision * 100).toFixed(2)}%`);
  console.log(`Val Recall    : ${(trained.metrics.recall * 100).toFixed(2)}%`);
  console.log(`Val F1 Score  : ${(trained.metrics.f1 * 100).toFixed(2)}%`);
  console.log(`Val ROC-AUC   : ${trained.metrics.rocAuc.toFixed(4)}`);
  console.log('Confusion Matrix:', JSON.stringify(trained.metrics.confusionMatrix));

  // Unseen test benchmark across all 13 individual archetypes (50 windows each = 650 unseen test samples)
  const normalArchetypes: MouseTrajectoryArchetype[] = [
    'reading_mcq',
    'fast_navigator',
    'typing_pause',
    'trackpad_flick',
    'scroll_reader',
    'touch_or_tap',
    'single_edge_correction',
  ];
  const anomalyArchetypes: MouseTrajectoryArchetype[] = [
    'bot_linear',
    'bot_bezier_constant',
    'stealth_slow_macro',
    'teleport_macro',
    'edge_exit_loop',
    'erratic_burst',
  ];

  console.log('\nUnseen Holdout Benchmark (50 samples per archetype):');
  let unseenTotal = 0;
  let unseenCorrect = 0;

  for (const arch of normalArchetypes) {
    let fp = 0;
    for (let i = 0; i < 50; i += 1) {
      const trace = generateDemoMouseTrajectory(arch, 900000 + unseenTotal);
      const pred = predictMouseAnomaly(extractMouseWindowFeatures(trace), trained);
      if (pred.flagged) fp += 1;
      else unseenCorrect += 1;
      unseenTotal += 1;
    }
    console.log(`  [Normal]  ${arch.padEnd(24)} pass=${50 - fp}/50 (FP=${fp})`);
  }
  for (const arch of anomalyArchetypes) {
    let tp = 0;
    for (let i = 0; i < 50; i += 1) {
      const trace = generateDemoMouseTrajectory(arch, 950000 + unseenTotal);
      const pred = predictMouseAnomaly(extractMouseWindowFeatures(trace), trained);
      if (pred.flagged) {
        tp += 1;
        unseenCorrect += 1;
      }
      unseenTotal += 1;
    }
    console.log(`  [Anomaly] ${arch.padEnd(24)} caught=${tp}/50`);
  }
  console.log(`Overall Unseen Benchmark Accuracy: ${((unseenCorrect / unseenTotal) * 100).toFixed(2)}% (${unseenCorrect}/${unseenTotal})`);

  console.log('\n--- JSON Weights Payload for TRAINED_MOUSE_MODEL ---');
  console.log(
    JSON.stringify({
      featureMeans: trained.featureMeans,
      featureStds: trained.featureStds,
      hiddenSize: trained.hiddenSize,
      w1: trained.w1,
      b1: trained.b1,
      w2: trained.w2,
      b2: trained.b2,
      weights: trained.weights,
      bias: trained.bias,
      metrics: trained.metrics,
    }),
  );
  console.log('\nGlobal Sensitivity Rankings:');
  MOUSE_FEATURE_NAMES.forEach((name, idx) => {
    console.log(`  ${name.padEnd(26)} sens=${trained.weights[idx].toFixed(4)}`);
  });
}

main();
