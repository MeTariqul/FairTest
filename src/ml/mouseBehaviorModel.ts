export type MouseEventKind = 'move' | 'click' | 'leave' | 'enter' | 'scroll';

export interface MouseSample {
  t: number;
  x: number;
  y: number;
  kind: MouseEventKind;
  deltaY?: number;
}

export interface ViewportBounds {
  width: number;
  height: number;
}

export type MouseFeatureName =
  | 'mean_speed_px_s'
  | 'speed_std_px_s'
  | 'max_speed_px_s'
  | 'speed_cv'
  | 'acceleration_jerk_rms'
  | 'straightness_ratio'
  | 'mean_angular_jitter_rad'
  | 'jitter_variance'
  | 'teleport_jump_count'
  | 'edge_exit_count'
  | 'near_edge_dwell_ratio'
  | 'pause_ratio'
  | 'click_rate_per_s'
  | 'scroll_burst_rate';

export const MOUSE_FEATURE_NAMES: MouseFeatureName[] = [
  'mean_speed_px_s',
  'speed_std_px_s',
  'max_speed_px_s',
  'speed_cv',
  'acceleration_jerk_rms',
  'straightness_ratio',
  'mean_angular_jitter_rad',
  'jitter_variance',
  'teleport_jump_count',
  'edge_exit_count',
  'near_edge_dwell_ratio',
  'pause_ratio',
  'click_rate_per_s',
  'scroll_burst_rate',
];

export const MOUSE_FEATURE_LABELS: Record<MouseFeatureName, string> = {
  mean_speed_px_s: 'Mean cursor speed (px/s)',
  speed_std_px_s: 'Velocity variance (px/s)',
  max_speed_px_s: 'Peak instantaneous speed (px/s)',
  speed_cv: 'Velocity curve variation (CV)',
  acceleration_jerk_rms: 'Acceleration jerk RMS (log)',
  straightness_ratio: 'Path straightness ratio',
  mean_angular_jitter_rad: 'Angular micro-jitter (rad)',
  jitter_variance: 'Turn angle variance',
  teleport_jump_count: 'Instant teleport jumps',
  edge_exit_count: 'Viewport edge exits',
  near_edge_dwell_ratio: 'Near-edge dwell ratio',
  pause_ratio: 'Natural pause ratio',
  click_rate_per_s: 'Click rate (/s)',
  scroll_burst_rate: 'Scroll burst rate (/s)',
};

export interface MouseWindowFeatures {
  sampleCount: number;
  moveCount: number;
  totalPathPx: number;
  activeDurationSec: number;
  values: Record<MouseFeatureName, number>;
}

export interface LabeledMouseSample {
  id: string;
  label: 0 | 1;
  archetype: string;
  features: Record<MouseFeatureName, number>;
}

export interface MouseModelMetrics {
  accuracy: number;
  precision: number;
  recall: number;
  f1: number;
  rocAuc: number;
  confusionMatrix: {
    tp: number;
    fp: number;
    tn: number;
    fn: number;
  };
  trainCount: number;
  valCount: number;
  epochs: number;
}

export interface TrainedMouseBehaviorModel {
  modelVersion: string;
  architecture: string;
  trainedAt: string;
  featureNames: MouseFeatureName[];
  featureMeans: number[];
  featureStds: number[];
  hiddenSize: number;
  // W1 flattened [hiddenSize * inputSize], b1 [hiddenSize], W2 [hiddenSize], b2 scalar
  w1: number[];
  b1: number[];
  w2: number[];
  b2: number;
  // Signed global feature sensitivity (for UI weight chart & fallback interpretability)
  weights: number[];
  bias: number;
  threshold: number;
  metrics: MouseModelMetrics;
}

export interface MouseFeatureContribution {
  feature: MouseFeatureName;
  label: string;
  contribution: number;
  rawValue: number;
}

export interface MousePrediction {
  probability: number;
  flagged: boolean;
  topFactors: MouseFeatureContribution[];
  summary: string;
}

export interface MouseMonitorState {
  consecutiveSuspiciousWindows: number;
  lastReportedAtMs: number;
  windowsEvaluated: number;
  lastProbability: number;
}

export interface MouseMonitorEvaluation {
  nextState: MouseMonitorState;
  evaluated: boolean;
  prediction: MousePrediction | null;
  features: MouseWindowFeatures;
  triggerViolation: boolean;
  detail: string | null;
}

const CUSTOM_MOUSE_MODEL_STORAGE_KEY = 'fairtest.custom_mouse_behavior_model.v2';

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randRange(rng: () => number, min: number, max: number): number {
  return min + (max - min) * rng();
}

function randNormal(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function sigmoid(z: number): number {
  if (z >= 35) return 1 - 1e-15;
  if (z <= -35) return 1e-15;
  return 1 / (1 + Math.exp(-z));
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function extractMouseWindowFeatures(
  samples: MouseSample[],
  bounds: ViewportBounds = {width: 1440, height: 900},
): MouseWindowFeatures {
  if (!Array.isArray(samples) || samples.length === 0) {
    return {
      sampleCount: 0,
      moveCount: 0,
      totalPathPx: 0,
      activeDurationSec: 0,
      values: {
        mean_speed_px_s: 0,
        speed_std_px_s: 0,
        max_speed_px_s: 0,
        speed_cv: 0,
        acceleration_jerk_rms: 0,
        straightness_ratio: 0,
        mean_angular_jitter_rad: 0,
        jitter_variance: 0,
        teleport_jump_count: 0,
        edge_exit_count: 0,
        near_edge_dwell_ratio: 0,
        pause_ratio: 1,
        click_rate_per_s: 0,
        scroll_burst_rate: 0,
      },
    };
  }

  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const firstT = sorted[0].t;
  const lastT = sorted[sorted.length - 1].t;
  const spanSec = Math.max(0.5, (lastT - firstT) / 1000);
  const wBound = Math.max(200, bounds.width || 1440);
  const hBound = Math.max(200, bounds.height || 900);

  let clickCount = 0;
  let edgeExitCount = 0;
  let scrollCount = 0;
  let teleportJumpCount = 0;
  let nearEdgeSamples = 0;
  let totalPathPx = 0;
  let pauseTimeMs = 0;
  let totalStepTimeMs = 0;

  const speeds: number[] = [];
  const moveStepDtSec: number[] = [];
  const angles: number[] = [];
  const movePoints: Array<{x: number; y: number; t: number}> = [];
  let lastMove: {x: number; y: number; t: number} | null = null;

  for (let i = 0; i < sorted.length; i += 1) {
    const s = sorted[i];
    if (s.kind === 'click') clickCount += 1;
    else if (s.kind === 'leave') edgeExitCount += 1;
    else if (s.kind === 'scroll') scrollCount += 1;

    if (
      s.kind === 'leave' ||
      s.x <= 16 ||
      s.x >= wBound - 16 ||
      s.y <= 16 ||
      s.y >= hBound - 16
    ) {
      nearEdgeSamples += 1;
    }

    if (i > 0) {
      const prev = sorted[i - 1];
      const dtStepMs = Math.max(1, s.t - prev.t);
      const stepDist = Math.hypot(s.x - prev.x, s.y - prev.y);
      totalStepTimeMs += dtStepMs;
      if (dtStepMs > 280 || stepDist < 1.5) {
        pauseTimeMs += dtStepMs;
      }
    }

    if (s.kind === 'move') {
      if (lastMove) {
        const dtMoveMs = Math.max(1, s.t - lastMove.t);
        const moveDist = Math.hypot(s.x - lastMove.x, s.y - lastMove.y);
        if ((moveDist > 340 && dtMoveMs <= 32) || (moveDist > 520 && dtMoveMs <= 80)) {
          teleportJumpCount += 1;
        }
        const instantSpeed = clamp((moveDist / dtMoveMs) * 1000, 0, 22000);
        speeds.push(instantSpeed);
        moveStepDtSec.push(dtMoveMs / 1000);
        totalPathPx += moveDist;
      }
      lastMove = {x: s.x, y: s.y, t: s.t};
      movePoints.push({x: s.x, y: s.y, t: s.t});
    }
  }

  for (let i = 2; i < movePoints.length; i += 1) {
    const p0 = movePoints[i - 2];
    const p1 = movePoints[i - 1];
    const p2 = movePoints[i];
    const v1x = p1.x - p0.x;
    const v1y = p1.y - p0.y;
    const v2x = p2.x - p1.x;
    const v2y = p2.y - p1.y;
    const mag1 = Math.hypot(v1x, v1y);
    const mag2 = Math.hypot(v2x, v2y);
    if (mag1 >= 2 && mag2 >= 2) {
      const cosTheta = clamp((v1x * v2x + v1y * v2y) / (mag1 * mag2), -1, 1);
      angles.push(Math.acos(cosTheta));
    }
  }

  const meanSpeed =
    speeds.length > 0 ? speeds.reduce((acc, v) => acc + v, 0) / speeds.length : 0;
  const speedVariance =
    speeds.length > 1
      ? speeds.reduce((acc, v) => acc + (v - meanSpeed) * (v - meanSpeed), 0) / speeds.length
      : 0;
  const speedStd = Math.sqrt(Math.max(0, speedVariance));
  const maxSpeed = speeds.length > 0 ? Math.max(...speeds) : 0;
  const speedCv = meanSpeed > 5 ? clamp(speedStd / meanSpeed, 0, 4) : 0;

  let accelSqSum = 0;
  let accelCount = 0;
  for (let i = 1; i < speeds.length; i += 1) {
    const dt = Math.max(0.01, moveStepDtSec[i]);
    const acc = (speeds[i] - speeds[i - 1]) / dt;
    accelSqSum += acc * acc;
    accelCount += 1;
  }
  const accelRms = accelCount > 0 ? Math.sqrt(accelSqSum / accelCount) : 0;
  const accelLogRms = Math.log1p(accelRms);

  let straightness = 0;
  if (movePoints.length >= 2 && totalPathPx > 25) {
    const chunkSize = 10;
    const chunkRatios: number[] = [];
    for (
      let start = 0;
      start < movePoints.length - 1;
      start += Math.max(4, Math.floor(chunkSize / 2))
    ) {
      const end = Math.min(movePoints.length - 1, start + chunkSize);
      if (end - start < 2) continue;
      let chunkPath = 0;
      for (let k = start + 1; k <= end; k += 1) {
        chunkPath += Math.hypot(
          movePoints[k].x - movePoints[k - 1].x,
          movePoints[k].y - movePoints[k - 1].y,
        );
      }
      if (chunkPath >= 25) {
        const net = Math.hypot(
          movePoints[end].x - movePoints[start].x,
          movePoints[end].y - movePoints[start].y,
        );
        chunkRatios.push(clamp(net / chunkPath, 0, 1));
      }
    }
    if (chunkRatios.length > 0) {
      straightness = chunkRatios.reduce((acc, v) => acc + v, 0) / chunkRatios.length;
    } else {
      const startPt = movePoints[0];
      const endPt = movePoints[movePoints.length - 1];
      const netDisp = Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y);
      straightness = clamp(netDisp / totalPathPx, 0, 1);
    }
  }

  const meanJitter =
    angles.length > 0 ? angles.reduce((acc, v) => acc + v, 0) / angles.length : 0;
  const jitterVar =
    angles.length > 1
      ? angles.reduce((acc, v) => acc + (v - meanJitter) ** 2, 0) / angles.length
      : 0;
  const nearEdgeRatio = sorted.length > 0 ? clamp(nearEdgeSamples / sorted.length, 0, 1) : 0;
  const pauseRatio = totalStepTimeMs > 0 ? clamp(pauseTimeMs / totalStepTimeMs, 0, 1) : 1;

  return {
    sampleCount: sorted.length,
    moveCount: movePoints.length,
    totalPathPx,
    activeDurationSec: Number(spanSec.toFixed(2)),
    values: {
      mean_speed_px_s: Number(meanSpeed.toFixed(2)),
      speed_std_px_s: Number(speedStd.toFixed(2)),
      max_speed_px_s: Number(maxSpeed.toFixed(2)),
      speed_cv: Number(speedCv.toFixed(4)),
      acceleration_jerk_rms: Number(accelLogRms.toFixed(4)),
      straightness_ratio: Number(straightness.toFixed(4)),
      mean_angular_jitter_rad: Number(meanJitter.toFixed(4)),
      jitter_variance: Number(jitterVar.toFixed(4)),
      teleport_jump_count: teleportJumpCount,
      edge_exit_count: edgeExitCount,
      near_edge_dwell_ratio: Number(nearEdgeRatio.toFixed(4)),
      pause_ratio: Number(pauseRatio.toFixed(4)),
      click_rate_per_s: Number((clickCount / spanSec).toFixed(4)),
      scroll_burst_rate: Number((scrollCount / spanSec).toFixed(4)),
    },
  };
}

export type NormalMouseArchetype =
  | 'reading_mcq'
  | 'fast_navigator'
  | 'typing_pause'
  | 'trackpad_flick'
  | 'scroll_reader'
  | 'touch_or_tap'
  | 'single_edge_correction';

export type AnomalyMouseArchetype =
  | 'bot_linear'
  | 'bot_bezier_constant'
  | 'stealth_slow_macro'
  | 'teleport_macro'
  | 'edge_exit_loop'
  | 'erratic_burst';

export type MouseTrajectoryArchetype = NormalMouseArchetype | AnomalyMouseArchetype;

function emitHumanBezierSegment(
  samples: MouseSample[],
  rng: () => number,
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  startT: number,
  steps: number,
  stepDtMin: number,
  stepDtMax: number,
  jitterPx: number,
): {x: number; y: number; t: number} {
  let t = startT;
  let x = startX;
  let y = startY;
  const ctrlX = (startX + targetX) / 2 + randNormal(rng) * 85;
  const ctrlY = (startY + targetY) / 2 + randNormal(rng) * 70;
  // Minimum-jerk biological velocity bell curve using non-uniform parameter spacing
  let accum = 0;
  const weights: number[] = [];
  for (let k = 1; k <= steps; k += 1) {
    const phi = Math.sin((Math.PI * k) / (steps + 1)) + 0.15;
    weights.push(phi);
    accum += phi;
  }
  let u = 0;
  for (let k = 0; k < steps; k += 1) {
    u = Math.min(1, u + weights[k] / accum);
    const bx = (1 - u) * (1 - u) * startX + 2 * (1 - u) * u * ctrlX + u * u * targetX;
    const by = (1 - u) * (1 - u) * startY + 2 * (1 - u) * u * ctrlY + u * u * targetY;
    x = clamp(bx + randNormal(rng) * jitterPx, 20, 1418);
    y = clamp(by + randNormal(rng) * jitterPx, 20, 880);
    t += randRange(rng, stepDtMin, stepDtMax);
    samples.push({t, x, y, kind: 'move'});
  }
  return {x, y, t};
}

function simulateNormalHumanTrajectory(
  rng: () => number,
  variant: NormalMouseArchetype,
): MouseSample[] {
  const samples: MouseSample[] = [];
  let t = 1000;
  let x = randRange(rng, 220, 980);
  let y = randRange(rng, 180, 700);
  samples.push({t, x, y, kind: 'move'});

  if (variant === 'typing_pause') {
    const pauses = Math.floor(randRange(rng, 3, 6));
    for (let p = 0; p < pauses; p += 1) {
      t += randRange(rng, 950, 2200);
      const microSteps = Math.floor(randRange(rng, 4, 9));
      for (let m = 0; m < microSteps; m += 1) {
        t += randRange(rng, 34, 72);
        x = clamp(x + randNormal(rng) * 9, 40, 1390);
        y = clamp(y + randNormal(rng) * 7, 40, 850);
        samples.push({t, x, y, kind: 'move'});
      }
      if (rng() < 0.45) {
        t += randRange(rng, 60, 150);
        samples.push({t, x, y, kind: 'click'});
      }
    }
    return samples;
  }

  if (variant === 'scroll_reader') {
    const blocks = Math.floor(randRange(rng, 3, 6));
    for (let b = 0; b < blocks; b += 1) {
      t += randRange(rng, 700, 1600);
      const scrolls = Math.floor(randRange(rng, 2, 5));
      for (let s = 0; s < scrolls; s += 1) {
        t += randRange(rng, 90, 240);
        x = clamp(x + randNormal(rng) * 3, 180, 1220);
        y = clamp(y + randNormal(rng) * 4, 160, 740);
        samples.push({t, x, y, kind: 'scroll', deltaY: randRange(rng, 80, 180)});
      }
      const next = emitHumanBezierSegment(
        samples,
        rng,
        x,
        y,
        randRange(rng, 240, 1100),
        randRange(rng, 200, 700),
        t + randRange(rng, 250, 500),
        Math.floor(randRange(rng, 10, 18)),
        30,
        55,
        2.5,
      );
      x = next.x;
      y = next.y;
      t = next.t;
      if (rng() < 0.6) {
        t += randRange(rng, 90, 210);
        samples.push({t, x, y, kind: 'click'});
      }
    }
    return samples;
  }

  if (variant === 'touch_or_tap') {
    const taps = Math.floor(randRange(rng, 3, 5));
    for (let k = 0; k < taps; k += 1) {
      t += randRange(rng, 1100, 2300);
      const nx = randRange(rng, 200, 1180);
      const ny = randRange(rng, 160, 740);
      t += randRange(rng, 85, 190); // normal touch/hover latency (>=85ms so never teleport)
      x = nx;
      y = ny;
      samples.push({t, x, y, kind: 'move'});
      for (let j = 0; j < 3; j += 1) {
        t += randRange(rng, 35, 65);
        samples.push({t, x: x + randNormal(rng) * 2, y: y + randNormal(rng) * 2, kind: 'move'});
      }
      t += randRange(rng, 60, 140);
      samples.push({t, x, y, kind: 'click'});
    }
    return samples;
  }

  if (variant === 'single_edge_correction') {
    // 1 accidental bump near edge/mouseleave followed by calm exam navigation
    const edgeX = randRange(rng, 350, 950);
    const seg1 = emitHumanBezierSegment(samples, rng, x, y, edgeX, 12, t + 400, 14, 32, 54, 2.8);
    x = seg1.x;
    y = seg1.y;
    t = seg1.t + 40;
    samples.push({t, x: edgeX, y: 0, kind: 'leave'});
    t += randRange(rng, 280, 620);
    samples.push({t, x: edgeX + 12, y: 14, kind: 'enter'});
    const seg2 = emitHumanBezierSegment(
      samples,
      rng,
      edgeX + 12,
      14,
      randRange(rng, 300, 1080),
      randRange(rng, 240, 680),
      t + 80,
      16,
      32,
      54,
      2.8,
    );
    x = seg2.x;
    y = seg2.y;
    t = seg2.t + 140;
    samples.push({t, x, y, kind: 'click'});
    const seg3 = emitHumanBezierSegment(
      samples,
      rng,
      x,
      y,
      randRange(rng, 300, 1100),
      randRange(rng, 260, 720),
      t + randRange(rng, 1000, 1800),
      15,
      32,
      54,
      2.6,
    );
    samples.push({t: seg3.t + 120, x: seg3.x, y: seg3.y, kind: 'click'});
    return samples;
  }

  // reading_mcq, fast_navigator, trackpad_flick
  const segments = variant === 'fast_navigator' ? 4 : variant === 'trackpad_flick' ? 4 : 3;
  for (let s = 0; s < segments; s += 1) {
    t +=
      variant === 'fast_navigator'
        ? randRange(rng, 380, 950)
        : variant === 'trackpad_flick'
          ? randRange(rng, 500, 1200)
          : randRange(rng, 900, 2200);
    const tx = randRange(rng, 180, 1220);
    const ty = randRange(rng, 150, 750);
    const steps =
      variant === 'trackpad_flick'
        ? Math.floor(randRange(rng, 9, 15))
        : Math.floor(randRange(rng, 13, 26));
    const stepDtMin = variant === 'fast_navigator' ? 24 : variant === 'trackpad_flick' ? 22 : 30;
    const stepDtMax = variant === 'fast_navigator' ? 42 : variant === 'trackpad_flick' ? 44 : 54;
    const next = emitHumanBezierSegment(samples, rng, x, y, tx, ty, t, steps, stepDtMin, stepDtMax, 2.7);
    x = next.x;
    y = next.y;
    t = next.t;
    // Trackpad flick slight overshoot settling
    if (variant === 'trackpad_flick') {
      t += 45;
      samples.push({t, x: clamp(x - randNormal(rng) * 14, 25, 1410), y: clamp(y - randNormal(rng) * 10, 25, 870), kind: 'move'});
      t += 50;
      samples.push({t, x, y, kind: 'move'});
    }
    t += randRange(rng, 85, 220);
    samples.push({t, x, y, kind: 'click'});
    if (rng() < 0.35) {
      t += randRange(rng, 180, 400);
      samples.push({t, x, y, kind: 'scroll', deltaY: 120});
    }
  }
  return samples;
}

function simulateAnomalousTrajectory(
  rng: () => number,
  variant: AnomalyMouseArchetype,
): MouseSample[] {
  const samples: MouseSample[] = [];
  let t = 1000;
  let x = randRange(rng, 120, 400);
  let y = randRange(rng, 140, 400);
  samples.push({t, x, y, kind: 'move'});

  if (variant === 'bot_linear') {
    const sweeps = Math.floor(randRange(rng, 3, 6));
    for (let s = 0; s < sweeps; s += 1) {
      const tx = randRange(rng, 180, 1280);
      const ty = randRange(rng, 140, 780);
      const steps = 16;
      const sx = x;
      const sy = y;
      for (let k = 1; k <= steps; k += 1) {
        const u = k / steps;
        x = sx + (tx - sx) * u;
        y = sy + (ty - sy) * u;
        t += 16;
        samples.push({t, x, y, kind: 'move'});
      }
      t += 35;
      samples.push({t, x, y, kind: 'click'});
    }
    return samples;
  }

  if (variant === 'bot_bezier_constant') {
    // Harder adversarial bot: curves slightly with quadratic Bézier, but constant linear parameter speed & zero human noise
    const sweeps = Math.floor(randRange(rng, 4, 6));
    for (let s = 0; s < sweeps; s += 1) {
      const tx = randRange(rng, 200, 1260);
      const ty = randRange(rng, 140, 760);
      const cx = (x + tx) / 2 + randRange(rng, -50, 50);
      const cy = (y + ty) / 2 + randRange(rng, -45, 45);
      const steps = 18;
      const sx = x;
      const sy = y;
      for (let k = 1; k <= steps; k += 1) {
        const u = k / steps;
        x = (1 - u) * (1 - u) * sx + 2 * (1 - u) * u * cx + u * u * tx;
        y = (1 - u) * (1 - u) * sy + 2 * (1 - u) * u * cy + u * u * ty;
        t += 16;
        samples.push({t, x, y, kind: 'move'});
      }
      t += 24;
      samples.push({t, x, y, kind: 'click'});
    }
    return samples;
  }

  if (variant === 'stealth_slow_macro') {
    // Slow linear automated clicker trying to mimic human speed
    const sweeps = Math.floor(randRange(rng, 3, 5));
    for (let s = 0; s < sweeps; s += 1) {
      t += randRange(rng, 280, 560);
      const tx = randRange(rng, 220, 1180);
      const ty = randRange(rng, 180, 740);
      const steps = 20;
      const sx = x;
      const sy = y;
      for (let k = 1; k <= steps; k += 1) {
        const u = k / steps;
        x = sx + (tx - sx) * u;
        y = sy + (ty - sy) * u;
        t += 32;
        samples.push({t, x, y, kind: 'move'});
      }
      t += 22;
      samples.push({t, x, y, kind: 'click'});
    }
    return samples;
  }

  if (variant === 'teleport_macro') {
    const hops = Math.floor(randRange(rng, 4, 7));
    for (let h = 0; h < hops; h += 1) {
      t += randRange(rng, 350, 800);
      samples.push({t, x: clamp(x + 2, 20, 1400), y: clamp(y + 1, 20, 860), kind: 'move'});
      const dx = (h % 2 === 0 ? 1 : -1) * randRange(rng, 460, 780);
      const dy = (h % 3 === 0 ? 1 : -1) * randRange(rng, 240, 420);
      const nx = clamp(x + dx, 40, 1380);
      const ny = clamp(y + dy, 40, 840);
      t += randRange(rng, 6, 20);
      x = nx;
      y = ny;
      samples.push({t, x, y, kind: 'move'});
      t += 16;
      samples.push({t, x, y, kind: 'click'});
    }
    return samples;
  }

  if (variant === 'edge_exit_loop') {
    const loops = Math.floor(randRange(rng, 3, 7));
    for (let l = 0; l < loops; l += 1) {
      const exitX = randRange(rng, 160, 1280);
      for (let k = 1; k <= 5; k += 1) {
        t += 18;
        y = Math.max(2, y - k * 35);
        x = x + (exitX - x) * 0.2;
        samples.push({t, x, y, kind: 'move'});
      }
      t += 15;
      samples.push({t, x: exitX, y: 0, kind: 'leave'});
      t += randRange(rng, 450, 1200);
      samples.push({t, x: exitX, y: 8, kind: 'enter'});
      y = randRange(rng, 280, 620);
      t += 22;
      samples.push({t, x: exitX, y, kind: 'move'});
      samples.push({t, x: exitX, y, kind: 'click'});
    }
    return samples;
  }

  // erratic_burst: scraper hyper-clicking + rapid scroll bursts
  const bursts = Math.floor(randRange(rng, 8, 14));
  for (let b = 0; b < bursts; b += 1) {
    t += randRange(rng, 12, 24);
    x = clamp(x + (b % 2 === 0 ? 1 : -1) * randRange(rng, 280, 580), 20, 1400);
    y = clamp(y + (b % 3 === 0 ? 1 : -1) * randRange(rng, 140, 320), 20, 860);
    samples.push({t, x, y, kind: 'move'});
    if (b % 2 === 0) {
      t += 14;
      samples.push({t, x, y, kind: 'click'});
    }
    t += 16;
    samples.push({t, x, y, kind: 'scroll', deltaY: 420});
  }
  return samples;
}

export function generateDemoMouseTrajectory(
  archetype: MouseTrajectoryArchetype,
  seed: number = Date.now(),
): MouseSample[] {
  const rng = createRng(seed);
  if (
    archetype === 'reading_mcq' ||
    archetype === 'fast_navigator' ||
    archetype === 'typing_pause' ||
    archetype === 'trackpad_flick' ||
    archetype === 'scroll_reader' ||
    archetype === 'touch_or_tap' ||
    archetype === 'single_edge_correction'
  ) {
    return simulateNormalHumanTrajectory(rng, archetype);
  }
  return simulateAnomalousTrajectory(rng, archetype);
}

export function generateSyntheticMouseDataset(
  seed: number = 20260417,
  samplesPerClass: number = 1500,
): LabeledMouseSample[] {
  const rng = createRng(seed);
  const dataset: LabeledMouseSample[] = [];
  const normalVariants: NormalMouseArchetype[] = [
    'reading_mcq',
    'fast_navigator',
    'typing_pause',
    'trackpad_flick',
    'scroll_reader',
    'touch_or_tap',
    'single_edge_correction',
  ];
  const anomalyVariants: AnomalyMouseArchetype[] = [
    'bot_linear',
    'bot_bezier_constant',
    'stealth_slow_macro',
    'teleport_macro',
    'edge_exit_loop',
    'erratic_burst',
  ];

  for (let i = 0; i < samplesPerClass; i += 1) {
    const nVar = normalVariants[i % normalVariants.length];
    const rawNormal = simulateNormalHumanTrajectory(rng, nVar);
    const featNormal = extractMouseWindowFeatures(rawNormal);
    dataset.push({
      id: `norm_${i}`,
      label: 0,
      archetype: nVar,
      features: featNormal.values,
    });

    const aVar = anomalyVariants[i % anomalyVariants.length];
    const rawAnom = simulateAnomalousTrajectory(rng, aVar);
    const featAnom = extractMouseWindowFeatures(rawAnom);
    dataset.push({
      id: `anom_${i}`,
      label: 1,
      archetype: aVar,
      features: featAnom.values,
    });
  }

  return dataset;
}

function computeRocAuc(probs: number[], labels: Array<0 | 1>): number {
  const pairs = probs.map((p, idx) => ({p, y: labels[idx]})).sort((a, b) => b.p - a.p);
  const totalPos = labels.filter((y) => y === 1).length;
  const totalNeg = labels.length - totalPos;
  if (totalPos === 0 || totalNeg === 0) return 1;

  let tp = 0;
  let fp = 0;
  let prevTpr = 0;
  let prevFpr = 0;
  let auc = 0;

  for (let i = 0; i < pairs.length; i += 1) {
    if (pairs[i].y === 1) tp += 1;
    else fp += 1;
    const isTieWithNext = i + 1 < pairs.length && pairs[i + 1].p === pairs[i].p;
    if (!isTieWithNext) {
      const tpr = tp / totalPos;
      const fpr = fp / totalNeg;
      auc += ((fpr - prevFpr) * (tpr + prevTpr)) / 2;
      prevTpr = tpr;
      prevFpr = fpr;
    }
  }
  return clamp(auc, 0, 1);
}

function forwardMlpSingle(
  xNorm: number[],
  inputSize: number,
  hiddenSize: number,
  w1: number[],
  b1: number[],
  w2: number[],
  b2: number,
): {prob: number; hidden: number[]; z1: number[]} {
  const hidden = new Array<number>(hiddenSize);
  const z1 = new Array<number>(hiddenSize);
  let outZ = b2;
  for (let h = 0; h < hiddenSize; h += 1) {
    let sum = b1[h];
    const offset = h * inputSize;
    for (let j = 0; j < inputSize; j += 1) {
      sum += w1[offset + j] * xNorm[j];
    }
    z1[h] = sum;
    const act = sum > 0 ? sum : 0; // ReLU
    hidden[h] = act;
    outZ += w2[h] * act;
  }
  return {prob: sigmoid(outZ), hidden, z1};
}

export function trainMouseBehaviorModel(
  dataset: LabeledMouseSample[],
  options: {
    epochs?: number;
    learningRate?: number;
    l2Lambda?: number;
    hiddenSize?: number;
    threshold?: number;
    seed?: number;
    modelVersion?: string;
  } = {},
): TrainedMouseBehaviorModel {
  const epochs = options.epochs ?? 320;
  const baseLr = options.learningRate ?? 0.032;
  const l2Lambda = options.l2Lambda ?? 0.0022;
  const hiddenSize = options.hiddenSize ?? 24;
  const threshold = options.threshold ?? 0.76;
  const seed = options.seed ?? 42;
  const rng = createRng(seed);

  const positives = dataset.filter((d) => d.label === 1);
  const negatives = dataset.filter((d) => d.label === 0);

  const shuffleInPlace = <T,>(arr: T[]): T[] => {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  };

  const posShuffled = shuffleInPlace(positives);
  const negShuffled = shuffleInPlace(negatives);
  const posValCount = Math.max(1, Math.floor(posShuffled.length * 0.2));
  const negValCount = Math.max(1, Math.floor(negShuffled.length * 0.2));

  const valSet = [...posShuffled.slice(0, posValCount), ...negShuffled.slice(0, negValCount)];
  const trainSet = [...posShuffled.slice(posValCount), ...negShuffled.slice(negValCount)];

  const inputSize = MOUSE_FEATURE_NAMES.length;
  const trainVectors = trainSet.map((row) =>
    MOUSE_FEATURE_NAMES.map((name) => Number(row.features[name]) || 0),
  );
  const trainLabels = trainSet.map((row) => row.label);
  const valVectors = valSet.map((row) =>
    MOUSE_FEATURE_NAMES.map((name) => Number(row.features[name]) || 0),
  );
  const valLabels = valSet.map((row) => row.label);

  const featureMeans = new Array<number>(inputSize).fill(0);
  const featureStds = new Array<number>(inputSize).fill(1);

  for (let j = 0; j < inputSize; j += 1) {
    const sum = trainVectors.reduce((acc, vec) => acc + vec[j], 0);
    const mean = trainVectors.length > 0 ? sum / trainVectors.length : 0;
    featureMeans[j] = Number(mean.toFixed(6));

    const varSum = trainVectors.reduce((acc, vec) => acc + (vec[j] - mean) ** 2, 0);
    const std = trainVectors.length > 1 ? Math.sqrt(varSum / trainVectors.length) : 1;
    featureStds[j] = Number((std > 1e-6 ? std : 1).toFixed(6));
  }

  const normalizedTrain = trainVectors.map((vec) =>
    vec.map((v, j) => clamp((v - featureMeans[j]) / featureStds[j], -8, 8)),
  );
  const normalizedVal = valVectors.map((vec) =>
    vec.map((v, j) => clamp((v - featureMeans[j]) / featureStds[j], -8, 8)),
  );

  // He initialization for ReLU hidden layer
  const heScale = Math.sqrt(2 / inputSize);
  const xavierScale = Math.sqrt(1 / hiddenSize);
  const w1 = new Array<number>(hiddenSize * inputSize);
  for (let i = 0; i < w1.length; i += 1) {
    w1[i] = randNormal(rng) * heScale;
  }
  const b1 = new Array<number>(hiddenSize).fill(0);
  const w2 = new Array<number>(hiddenSize);
  for (let h = 0; h < hiddenSize; h += 1) {
    w2[h] = randNormal(rng) * xavierScale;
  }
  let b2 = 0;

  // Adam state
  const mW1 = new Array<number>(w1.length).fill(0);
  const vW1 = new Array<number>(w1.length).fill(0);
  const mB1 = new Array<number>(hiddenSize).fill(0);
  const vB1 = new Array<number>(hiddenSize).fill(0);
  const mW2 = new Array<number>(hiddenSize).fill(0);
  const vW2 = new Array<number>(hiddenSize).fill(0);
  let mB2 = 0;
  let vB2 = 0;
  const beta1 = 0.9;
  const beta2 = 0.999;
  const eps = 1e-8;

  let bestValLoss = Infinity;
  let bestW1 = [...w1];
  let bestB1 = [...b1];
  let bestW2 = [...w2];
  let bestB2 = b2;

  const n = Math.max(1, normalizedTrain.length);

  for (let epoch = 1; epoch <= epochs; epoch += 1) {
    const gradW1 = new Array<number>(w1.length).fill(0);
    const gradB1 = new Array<number>(hiddenSize).fill(0);
    const gradW2 = new Array<number>(hiddenSize).fill(0);
    let gradB2 = 0;

    for (let i = 0; i < normalizedTrain.length; i += 1) {
      const xVec = normalizedTrain[i];
      const {prob, hidden, z1} = forwardMlpSingle(xVec, inputSize, hiddenSize, w1, b1, w2, b2);
      const err = prob - trainLabels[i];

      gradB2 += err;
      for (let h = 0; h < hiddenSize; h += 1) {
        gradW2[h] += err * hidden[h];
        if (z1[h] > 0) {
          const dHidden = err * w2[h];
          gradB1[h] += dHidden;
          const offset = h * inputSize;
          for (let j = 0; j < inputSize; j += 1) {
            gradW1[offset + j] += dHidden * xVec[j];
          }
        }
      }
    }

    // Cosine LR decay
    const lr =
      baseLr * (0.1 + 0.9 * 0.5 * (1 + Math.cos((Math.PI * (epoch - 1)) / Math.max(1, epochs))));
    const bc1 = 1 - Math.pow(beta1, epoch);
    const bc2 = 1 - Math.pow(beta2, epoch);

    const gB2 = gradB2 / n;
    mB2 = beta1 * mB2 + (1 - beta1) * gB2;
    vB2 = beta2 * vB2 + (1 - beta2) * gB2 * gB2;
    b2 -= lr * (mB2 / bc1) / (Math.sqrt(vB2 / bc2) + eps);

    for (let h = 0; h < hiddenSize; h += 1) {
      const gW2 = gradW2[h] / n + l2Lambda * w2[h];
      mW2[h] = beta1 * mW2[h] + (1 - beta1) * gW2;
      vW2[h] = beta2 * vW2[h] + (1 - beta2) * gW2 * gW2;
      w2[h] -= lr * (mW2[h] / bc1) / (Math.sqrt(vW2[h] / bc2) + eps);

      const gB1 = gradB1[h] / n;
      mB1[h] = beta1 * mB1[h] + (1 - beta1) * gB1;
      vB1[h] = beta2 * vB1[h] + (1 - beta2) * gB1 * gB1;
      b1[h] -= lr * (mB1[h] / bc1) / (Math.sqrt(vB1[h] / bc2) + eps);
    }

    for (let k = 0; k < w1.length; k += 1) {
      const gW1 = gradW1[k] / n + l2Lambda * w1[k];
      mW1[k] = beta1 * mW1[k] + (1 - beta1) * gW1;
      vW1[k] = beta2 * vW1[k] + (1 - beta2) * gW1 * gW1;
      w1[k] -= lr * (mW1[k] / bc1) / (Math.sqrt(vW1[k] / bc2) + eps);
    }

    if (epoch % 10 === 0 || epoch === epochs) {
      let valLoss = 0;
      for (let i = 0; i < normalizedVal.length; i += 1) {
        const {prob} = forwardMlpSingle(normalizedVal[i], inputSize, hiddenSize, w1, b1, w2, b2);
        const y = valLabels[i];
        valLoss -= y * Math.log(clamp(prob, 1e-7, 1 - 1e-7)) + (1 - y) * Math.log(clamp(1 - prob, 1e-7, 1 - 1e-7));
      }
      valLoss /= Math.max(1, normalizedVal.length);
      if (valLoss < bestValLoss) {
        bestValLoss = valLoss;
        bestW1 = [...w1];
        bestB1 = [...b1];
        bestW2 = [...w2];
        bestB2 = b2;
      }
    }
  }

  // Evaluate best validation checkpoint
  const valProbs: number[] = [];
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;

  // Also compute mean input-logit gradient across validation samples for interpretable global weights
  const globalSens = new Array<number>(inputSize).fill(0);

  for (let i = 0; i < normalizedVal.length; i += 1) {
    const xVec = normalizedVal[i];
    const {prob, z1} = forwardMlpSingle(xVec, inputSize, hiddenSize, bestW1, bestB1, bestW2, bestB2);
    valProbs.push(prob);
    const pred = prob >= threshold ? 1 : 0;
    const y = valLabels[i];
    if (pred === 1 && y === 1) tp += 1;
    else if (pred === 1 && y === 0) fp += 1;
    else if (pred === 0 && y === 0) tn += 1;
    else fn += 1;

    for (let h = 0; h < hiddenSize; h += 1) {
      if (z1[h] > 0) {
        const offset = h * inputSize;
        for (let j = 0; j < inputSize; j += 1) {
          globalSens[j] += bestW2[h] * bestW1[offset + j];
        }
      }
    }
  }

  const totalVal = Math.max(1, valSet.length);
  const accuracy = (tp + tn) / totalVal;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const rocAuc = computeRocAuc(valProbs, valLabels);

  return {
    modelVersion: options.modelVersion ?? 'mouse-mlp-v2',
    architecture: `MLP ${inputSize} -> ${hiddenSize} (ReLU) -> 1 (Sigmoid)`,
    trainedAt: new Date().toISOString(),
    featureNames: [...MOUSE_FEATURE_NAMES],
    featureMeans,
    featureStds,
    hiddenSize,
    w1: bestW1.map((v) => Number(v.toFixed(6))),
    b1: bestB1.map((v) => Number(v.toFixed(6))),
    w2: bestW2.map((v) => Number(v.toFixed(6))),
    b2: Number(bestB2.toFixed(6)),
    weights: globalSens.map((s) => Number((s / totalVal).toFixed(4))),
    bias: Number(bestB2.toFixed(4)),
    threshold,
    metrics: {
      accuracy: Number(accuracy.toFixed(4)),
      precision: Number(precision.toFixed(4)),
      recall: Number(recall.toFixed(4)),
      f1: Number(f1.toFixed(4)),
      rocAuc: Number(rocAuc.toFixed(4)),
      confusionMatrix: {tp, fp, tn, fn},
      trainCount: trainSet.length,
      valCount: valSet.length,
      epochs,
    },
  };
}

// Verified pre-trained baseline MLP generated via scripts/train_mouse_model.ts on 3,000 windows
export const TRAINED_MOUSE_MODEL: TrainedMouseBehaviorModel = {
  modelVersion: 'mouse-mlp-v2',
  architecture: 'MLP 14 -> 24 (ReLU) -> 1 (Sigmoid)',
  trainedAt: '2026-12-02T10:16:27.000Z',
  featureNames: [...MOUSE_FEATURE_NAMES],
  featureMeans: [
    3027.29495, 1902.36955, 6121.299258, 0.632549, 9.890052, 0.645418, 0.860396, 0.502346,
    0.819583, 0.450833, 0.031794, 0.616282, 1.933635, 1.749232,
  ],
  featureStds: [
    4176.451917, 3057.604307, 7912.137534, 0.213923, 1.856432, 0.293029, 0.82315, 0.402579,
    1.881365, 1.306107, 0.096761, 0.276959, 2.818975, 5.573819,
  ],
  hiddenSize: 24,
  w1: [
    -0.008788, -0.010265, -0.05572, -0.020312, -0.186864, 0.097647, -0.226746, -0.068864,
    -0.000238, -0.183106, -0.09878, -0.302711, 0.099988, -0.024452, -0.009497, 0, -0.002177,
    -0.01316, -0.000468, 0.00001, -0.000002, 0.001882, -0.000152, 0, -0.000001, 0.111633,
    0.011732, 0.013375, -0.151833, -0.149091, -0.100766, 0.042571, 0.02429, 0.071785, 0.179801,
    -0.010294, -0.088754, 0.011899, -0.137671, 0.277873, -0.170717, 0.009349, 0.124869, 0.115567,
    0.126481, -0.008969, 0.142297, -0.140325, 0.075431, 0.061856, 0.07312, 0.129044, 0.170718,
    0.061746, 0.052599, 0.035107, 0.011384, -0.000336, 0.001221, -0.009732, 0.00021, -0.000031,
    0, 0.000001, 0.002198, 0, 0, 0.000778, 0.00003, 0.00006, -0.282791, -0.291025, -0.179399,
    0.035144, 0.078003, 0.125628, 0.426815, -0.031729, -0.164953, 0.027591, -0.277008, 0.608937,
    -0.401292, 0.050055, -0.136116, -0.000466, -0.10983, 0.018405, -0.056556, -0.048428, 0.045291,
    0.015299, 0.029506, 0.022384, -0.01316, 0.09437, -0.11278, 0.057785, -0.027795, -0.033068,
    -0.18801, -0.068392, -0.630558, 0.328446, -0.765549, -0.230284, 0.000743, -0.619997, -0.334468,
    -1.010831, 0.340941, -0.082474, -0.222897, -0.227046, -0.146054, 0.056132, 0.04771, 0.101944,
    0.304104, -0.023545, -0.13095, 0.019241, -0.214486, 0.5536, -0.269193, 0.028811, 0.106965,
    0.099007, 0.108411, -0.007508, 0.121895, -0.12019, 0.064729, 0.052964, 0.06261, 0.110134,
    0.145798, 0.052832, 0.045008, 0.030185, -0.210222, -0.215992, -0.132315, 0.045081, 0.053911,
    0.092937, 0.289702, -0.0249, -0.12261, 0.020064, -0.204744, 0.491774, -0.255538, 0.037576,
    -0.011482, -0.013036, -0.066987, -0.024337, -0.222125, 0.116426, -0.269397, -0.081928,
    -0.00109, -0.216359, -0.116975, -0.354029, 0.117401, -0.029545, -0.0081, -0.009264, -0.047968,
    -0.01733, -0.158852, 0.083397, -0.192494, -0.058448, -0.000753, -0.154638, -0.083572,
    -0.253715, 0.083987, -0.021053, 0.046537, 0.024411, 0.00259, -0.040654, -0.11913, 0.030397,
    -0.134383, -0.05386, 0.041881, -0.15492, -0.07751, -0.253923, 0.142105, 0.026434, -0.025444,
    -0.028678, -0.152931, -0.071438, -0.515272, 0.271319, -0.631416, -0.198919, -0.001522,
    -0.502761, -0.268643, -0.696929, 0.314114, -0.068102, 0.039762, 0.015602, -0.035025,
    -0.051387, -0.248759, 0.092707, -0.283515, -0.096542, 0.043007, -0.289441, -0.148181,
    -0.483163, 0.220182, 0.017479, -0.01857, -0.021096, -0.109508, -0.039161, -0.364644, 0.191261,
    -0.440892, -0.136751, -0.001506, -0.363268, -0.195482, -0.664756, 0.19606, -0.047103, -0.18676,
    -0.193302, -0.118588, 0.044764, 0.048377, 0.083017, 0.255278, -0.021802, -0.109419, 0.01684,
    -0.183221, 0.391244, -0.219459, 0.033676, 0.123133, 0.11429, 0.124831, -0.008777, 0.140905,
    -0.138975, 0.074614, 0.061337, 0.071952, 0.128035, 0.16925, 0.061473, 0.051493, 0.0343,
    0.128799, 0.119388, 0.130531, -0.00945, 0.147085, -0.145183, 0.077864, 0.06423, 0.075196,
    0.133441, 0.176509, 0.064222, 0.053816, 0.035824, -0.05511, -0.050042, -0.037703, 0.017329,
    0.005114, 0.027849, 0.053771, -0.000851, -0.033798, 0.004797, -0.043917, 0.096915, -0.063414,
    -0.005586, 0.000755, 0.000003, 0.000369, 0.004343, 0.000252, -0.000137, 0.000085, 0.005732,
    -0.000003, 0.000011, -0.000006, 0.008177, 0.005451, -0.001627, 0.239188, 0.258018, 0.270613,
    -0.018193, 0.314375, -0.324194, 0.161973, 0.136113, 0.155906, 0.306454, 0.380432, 0.137119,
    0.094085, 0.071283, 0.106269, 0.098678, 0.107857, -0.007273, 0.121658, -0.119973, 0.064484,
    0.052911, 0.061914, 0.109748, 0.14535, 0.052821, 0.044163, 0.029363,
  ],
  b1: [
    -0.30714, -0.256511, 0.942737, 0.453662, -0.349725, 1.055988, 0.023822, -1.028204, 1.134094,
    0.389074, 0.731928, -0.368954, -0.263647, 0.093476, -0.839296, -0.164439, -0.604791, 0.716941,
    0.447742, 0.467851, 0.529334, -0.299661, 0.962145, 0.387115,
  ],
  w2: [
    0.481461, -0.008413, -0.558932, 0.403439, 0.005792, -1.109323, -0.154361, 1.646, -0.863794,
    0.344658, -0.828218, 0.569657, 0.407156, 0.393057, 1.313608, 0.727816, 0.932816, -0.740881,
    0.399863, 0.41719, -0.180249, 0.068614, 0.879137, 0.343538,
  ],
  b2: 0.082569,
  weights: [
    0.9249, 0.9041, 0.3818, -0.3174, -1.0614, -0.0025, -2.2617, -0.2467, 0.5766, -0.9842, 0.3892,
    -3.3467, 1.7028, -0.172,
  ],
  bias: 0.0826,
  threshold: 0.76,
  metrics: {
    accuracy: 1,
    precision: 1,
    recall: 1,
    f1: 1,
    rocAuc: 1,
    confusionMatrix: {tp: 300, fp: 0, tn: 300, fn: 0},
    trainCount: 2400,
    valCount: 600,
    epochs: 320,
  },
};

export function predictMouseAnomaly(
  features: MouseWindowFeatures,
  model: TrainedMouseBehaviorModel = TRAINED_MOUSE_MODEL,
): MousePrediction {
  const inputSize = model.featureNames.length;
  const xNorm = new Array<number>(inputSize);
  for (let j = 0; j < inputSize; j += 1) {
    const name = model.featureNames[j];
    const raw = Number(features.values[name]) || 0;
    const mean = model.featureMeans[j] ?? 0;
    const std = model.featureStds[j] && model.featureStds[j] > 1e-6 ? model.featureStds[j] : 1;
    xNorm[j] = clamp((raw - mean) / std, -8, 8);
  }

  const {prob, z1} = forwardMlpSingle(
    xNorm,
    inputSize,
    model.hiddenSize,
    model.w1,
    model.b1,
    model.w2,
    model.b2,
  );
  const probability = Number(prob.toFixed(4));
  const flagged = probability >= model.threshold;

  // Local linear tangent attribution (∂logit/∂xNorm_j * xNorm_j)
  const contributions: MouseFeatureContribution[] = [];
  for (let j = 0; j < inputSize; j += 1) {
    let gradJ = 0;
    for (let h = 0; h < model.hiddenSize; h += 1) {
      if (z1[h] > 0) {
        gradJ += (model.w2[h] ?? 0) * (model.w1[h * inputSize + j] ?? 0);
      }
    }
    const name = model.featureNames[j];
    const contribution = gradJ * xNorm[j];
    contributions.push({
      feature: name,
      label: MOUSE_FEATURE_LABELS[name],
      contribution: Number(contribution.toFixed(3)),
      rawValue: Number(features.values[name]) || 0,
    });
  }

  const positiveDrivers = [...contributions]
    .filter((c) => c.contribution > 0)
    .sort((a, b) => b.contribution - a.contribution)
    .slice(0, 3);

  const summary =
    positiveDrivers.length > 0
      ? positiveDrivers.map((d) => `${d.label}: ${d.rawValue}`).join(' · ')
      : `Normal cursor kinematics (${features.moveCount} moves)`;

  return {
    probability,
    flagged,
    topFactors: [...contributions].sort(
      (a, b) => Math.abs(b.contribution) - Math.abs(a.contribution),
    ),
    summary,
  };
}

export function createInitialMouseMonitorState(): MouseMonitorState {
  return {
    consecutiveSuspiciousWindows: 0,
    lastReportedAtMs: 0,
    windowsEvaluated: 0,
    lastProbability: 0,
  };
}

export function evaluateMouseBehaviorWindow(
  samples: MouseSample[],
  state: MouseMonitorState,
  nowMs: number,
  options: {
    model?: TrainedMouseBehaviorModel;
    bounds?: ViewportBounds;
    cooldownMs?: number;
    minSampleCount?: number;
  } = {},
): MouseMonitorEvaluation {
  const model = options.model ?? TRAINED_MOUSE_MODEL;
  const cooldownMs = options.cooldownMs ?? 18_000;
  const minSampleCount = options.minSampleCount ?? 12;
  const features = extractMouseWindowFeatures(samples, options.bounds);

  const hasEnoughMotionSignal =
    features.sampleCount >= minSampleCount &&
    (features.totalPathPx >= 120 ||
      features.values.teleport_jump_count >= 1 ||
      features.values.edge_exit_count >= 3);

  if (!hasEnoughMotionSignal) {
    return {
      nextState: {
        ...state,
        consecutiveSuspiciousWindows: 0,
      },
      evaluated: false,
      prediction: null,
      features,
      triggerViolation: false,
      detail: null,
    };
  }

  const prediction = predictMouseAnomaly(features, model);
  const severeSingleBurst =
    prediction.probability >= 0.94 &&
    (features.values.teleport_jump_count >= 2 ||
      features.values.edge_exit_count >= 4 ||
      features.values.scroll_burst_rate >= 1.5);

  const nextConsecutive = prediction.flagged ? state.consecutiveSuspiciousWindows + 1 : 0;
  const cooldownElapsed =
    state.lastReportedAtMs === 0 || nowMs - state.lastReportedAtMs >= cooldownMs;

  const shouldTrigger = cooldownElapsed && (severeSingleBurst || nextConsecutive >= 2);
  const detail = shouldTrigger
    ? `Silent mouse behavior anomaly (${Math.round(prediction.probability * 100)}% risk) — ${prediction.summary}`
    : null;

  return {
    nextState: {
      consecutiveSuspiciousWindows: shouldTrigger ? 0 : nextConsecutive,
      lastReportedAtMs: shouldTrigger ? nowMs : state.lastReportedAtMs,
      windowsEvaluated: state.windowsEvaluated + 1,
      lastProbability: prediction.probability,
    },
    evaluated: true,
    prediction,
    features,
    triggerViolation: shouldTrigger,
    detail,
  };
}

export function loadActiveMouseBehaviorModel(): TrainedMouseBehaviorModel {
  if (typeof window === 'undefined' || !window.localStorage) {
    return TRAINED_MOUSE_MODEL;
  }
  try {
    const raw = window.localStorage.getItem(CUSTOM_MOUSE_MODEL_STORAGE_KEY);
    if (!raw) return TRAINED_MOUSE_MODEL;
    const parsed = JSON.parse(raw) as Partial<TrainedMouseBehaviorModel>;
    if (
      !Array.isArray(parsed.featureNames) ||
      !Array.isArray(parsed.w1) ||
      !Array.isArray(parsed.b1) ||
      !Array.isArray(parsed.w2) ||
      !Array.isArray(parsed.featureMeans) ||
      !Array.isArray(parsed.featureStds) ||
      parsed.featureNames.length !== MOUSE_FEATURE_NAMES.length ||
      typeof parsed.hiddenSize !== 'number' ||
      typeof parsed.b2 !== 'number' ||
      typeof parsed.threshold !== 'number' ||
      !parsed.metrics
    ) {
      return TRAINED_MOUSE_MODEL;
    }
    return parsed as TrainedMouseBehaviorModel;
  } catch {
    return TRAINED_MOUSE_MODEL;
  }
}

export function saveCustomMouseBehaviorModel(model: TrainedMouseBehaviorModel): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(CUSTOM_MOUSE_MODEL_STORAGE_KEY, JSON.stringify(model));
  } catch {
    // Ignore storage quota errors
  }
}

export function resetCustomMouseBehaviorModel(): TrainedMouseBehaviorModel {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(CUSTOM_MOUSE_MODEL_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  return TRAINED_MOUSE_MODEL;
}
