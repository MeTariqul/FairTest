import type {
  AttemptStatus,
  BiometricProfile,
  DifficultyLevel,
  Exam,
  ExamVisibilityMode,
  ProctoringConfig,
  QuestionReviewItem,
  QuestionType,
  ReviewDecision,
  RiskLevel,
  RiskThresholds,
  StudentAttemptSummary,
  ViolationType,
  ViolationWeights,
} from '../types/index';

export const DEFAULT_WEIGHTS: ViolationWeights = {
  tab_switch: 3,
  exit_fullscreen: 3,
  no_face: 2,
  multiple_faces: 4,
  copy_paste: 1,
  face_mismatch: 4,
  mouse_anomaly: 2,
  network_io: 3,
};

export const DEFAULT_PROCTORING_CONFIG: ProctoringConfig = {
  detect_tab_switch: true,
  detect_fullscreen_exit: true,
  detect_copy_paste: true,
  detect_no_face: true,
  detect_multiple_faces: true,
  detect_face_match: true,
  detect_mouse_behavior: true,
};

export const DEFAULT_FACE_MATCH_THRESHOLD = 0.46;
export const REGISTRATION_ANGLE_MATCH_THRESHOLD = 0.52;
export const DEFAULT_MIN_COSINE_SIMILARITY = 0.86;
export const DEFAULT_MIN_FACE_CONFIDENCE = 0.55;
export const DEFAULT_MIN_FACE_BOX_RATIO = 0.14;
export const SELF_LEARN_MAX_ANCHORS = 2;
export const SELF_LEARN_MAX_ADAPTED = 3;
export const SELF_LEARN_MIN_SCORE = 0.7;
export const SELF_LEARN_MIN_BOX_RATIO = 0.16;
export const SELF_LEARN_STRICT_ANCHOR_DIST = 0.4;
export const SELF_LEARN_STRICT_ANCHOR_COS = 0.89;
export const SELF_LEARN_ANCHOR_CEILING_DIST = 0.52;
export const SELF_LEARN_ANCHOR_CEILING_COS = 0.83;
export const SELF_LEARN_CENTROID_CLAMP_DIST = 0.36;
export const SELF_LEARN_DIVERSITY_MIN_DIST = 0.18;
export const SELF_LEARN_EMA_ALPHA = 0.15;
export const BIOMETRIC_QUANTIZE_DECIMALS = 4;

export function normalizeProctoringConfig(
  raw?: Partial<ProctoringConfig> | null,
): ProctoringConfig {
  return {
    detect_tab_switch: raw?.detect_tab_switch ?? DEFAULT_PROCTORING_CONFIG.detect_tab_switch,
    detect_fullscreen_exit:
      raw?.detect_fullscreen_exit ?? DEFAULT_PROCTORING_CONFIG.detect_fullscreen_exit,
    detect_copy_paste: raw?.detect_copy_paste ?? DEFAULT_PROCTORING_CONFIG.detect_copy_paste,
    detect_no_face: raw?.detect_no_face ?? DEFAULT_PROCTORING_CONFIG.detect_no_face,
    detect_multiple_faces:
      raw?.detect_multiple_faces ?? DEFAULT_PROCTORING_CONFIG.detect_multiple_faces,
    detect_face_match: raw?.detect_face_match ?? DEFAULT_PROCTORING_CONFIG.detect_face_match,
    detect_mouse_behavior:
      raw?.detect_mouse_behavior ?? DEFAULT_PROCTORING_CONFIG.detect_mouse_behavior,
  };
}

export function isViolationFeatureEnabled(
  type: ViolationType,
  config: ProctoringConfig,
  requireWebcam: boolean,
): boolean {
  switch (type) {
    case 'tab_switch':
    case 'window_blur':
      return config.detect_tab_switch;
    case 'exit_fullscreen':
      return config.detect_fullscreen_exit;
    case 'copy_paste':
      return config.detect_copy_paste;
    case 'mouse_anomaly':
      return config.detect_mouse_behavior;
    case 'no_face':
      return requireWebcam && config.detect_no_face;
    case 'multiple_faces':
      return requireWebcam && config.detect_multiple_faces;
    case 'face_mismatch':
      return requireWebcam && config.detect_face_match;
    default:
      return true;
  }
}

export function euclideanDistance(
  a: number[] | null | undefined,
  b: number[] | null | undefined,
): number | null {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return null;
  }
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i];
    const vb = b[i];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) {
      return null;
    }
    const diff = va - vb;
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

export function isValidFaceDescriptor(vec: unknown): vec is number[] {
  return (
    Array.isArray(vec) &&
    vec.length === 128 &&
    vec.every((v) => typeof v === 'number' && Number.isFinite(v))
  );
}

export function normalizeDescriptorList(
  raw: number[] | number[][] | null | undefined,
): number[][] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  if (typeof raw[0] === 'number') {
    const single = raw as number[];
    return isValidFaceDescriptor(single) ? [single] : [];
  }
  const out: number[][] = [];
  for (const item of raw as number[][]) {
    if (isValidFaceDescriptor(item)) {
      out.push(item);
    }
    if (out.length >= 8) break;
  }
  return out;
}

export function quantizeFaceDescriptor(
  vec: number[],
  decimals: number = BIOMETRIC_QUANTIZE_DECIMALS,
): number[] {
  const factor = 10 ** Math.max(2, Math.min(6, Math.floor(decimals)));
  return vec.map((v) => Math.round(Number(v) * factor) / factor);
}

export function computeDescriptorCentroid(
  vectors: number[][],
  decimals: number = BIOMETRIC_QUANTIZE_DECIMALS,
): number[] | null {
  const valid = normalizeDescriptorList(vectors);
  if (valid.length === 0) return null;
  const sum = new Array<number>(128).fill(0);
  for (const vec of valid) {
    for (let i = 0; i < 128; i += 1) {
      sum[i] += vec[i];
    }
  }
  const avg = sum.map((s) => s / valid.length);
  return quantizeFaceDescriptor(avg, decimals);
}

export function serializeBiometricProfile(profile: BiometricProfile): BiometricProfile {
  const anchors = normalizeDescriptorList(profile.anchors)
    .slice(0, SELF_LEARN_MAX_ANCHORS)
    .map((v) => quantizeFaceDescriptor(v));
  const adapted = normalizeDescriptorList(profile.adapted)
    .slice(-SELF_LEARN_MAX_ADAPTED)
    .map((v) => quantizeFaceDescriptor(v));
  const centroid = isValidFaceDescriptor(profile.centroid)
    ? quantizeFaceDescriptor(profile.centroid)
    : computeDescriptorCentroid(anchors);
  return {
    version: 3,
    anchors,
    adapted,
    centroid,
    learned_count: Math.max(0, Math.floor(Number(profile.learned_count) || 0)),
    last_learned_at: profile.last_learned_at || null,
  };
}

export function createInitialBiometricProfile(
  descriptors: number[] | number[][] | null | undefined,
): BiometricProfile | null {
  const valid = normalizeDescriptorList(descriptors);
  if (valid.length === 0) return null;
  const selectedAnchors: number[][] = [];
  for (const vec of valid) {
    const q = quantizeFaceDescriptor(vec);
    if (selectedAnchors.length === 0) {
      selectedAnchors.push(q);
      continue;
    }
    const minDist = selectedAnchors.reduce((min, anchor) => {
      const d = euclideanDistance(anchor, q);
      return d !== null && d < min ? d : min;
    }, Number.POSITIVE_INFINITY);
    if (minDist >= 0.08 && selectedAnchors.length < SELF_LEARN_MAX_ANCHORS) {
      selectedAnchors.push(q);
    }
  }
  const centroid = computeDescriptorCentroid(selectedAnchors);
  return serializeBiometricProfile({
    version: 3,
    anchors: selectedAnchors,
    adapted: [],
    centroid,
    learned_count: 0,
    last_learned_at: null,
  });
}

export function parseBiometricProfile(raw: unknown): BiometricProfile | null {
  if (!raw) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as {
      version?: unknown;
      anchors?: unknown;
      adapted?: unknown;
      centroid?: unknown;
      learned_count?: unknown;
      last_learned_at?: unknown;
    };
    if (obj.version === 3 && Array.isArray(obj.anchors)) {
      const anchors = normalizeDescriptorList(obj.anchors as number[][]).slice(
        0,
        SELF_LEARN_MAX_ANCHORS,
      );
      if (anchors.length === 0) return null;
      const adapted = Array.isArray(obj.adapted)
        ? normalizeDescriptorList(obj.adapted as number[][]).slice(-SELF_LEARN_MAX_ADAPTED)
        : [];
      const centroid = isValidFaceDescriptor(obj.centroid)
        ? quantizeFaceDescriptor(obj.centroid)
        : computeDescriptorCentroid(anchors);
      return serializeBiometricProfile({
        version: 3,
        anchors,
        adapted,
        centroid,
        learned_count: Number(obj.learned_count ?? 0),
        last_learned_at:
          typeof obj.last_learned_at === 'string' && obj.last_learned_at.trim()
            ? obj.last_learned_at
            : null,
      });
    }
  }

  // Upgrade legacy v1/v2 payloads cleanly into a v3 anchored profile in memory
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const legacyObj = raw as {
      primary?: unknown;
      descriptors?: unknown;
      angles?: Array<{descriptor?: unknown}>;
    };
    const legacyList: number[][] = [];
    if (Array.isArray(legacyObj.angles)) {
      for (const angle of legacyObj.angles) {
        if (Array.isArray(angle?.descriptor) && angle.descriptor.length === 128) {
          const vec = angle.descriptor.map((n) => Number(n));
          if (isValidFaceDescriptor(vec)) legacyList.push(vec);
        }
        if (legacyList.length >= 8) break;
      }
    }
    if (legacyList.length === 0 && Array.isArray(legacyObj.descriptors)) {
      for (const entry of legacyObj.descriptors) {
        if (Array.isArray(entry) && entry.length === 128) {
          const vec = entry.map((n) => Number(n));
          if (isValidFaceDescriptor(vec)) legacyList.push(vec);
        }
        if (legacyList.length >= 8) break;
      }
    }
    if (legacyList.length === 0 && Array.isArray(legacyObj.primary) && legacyObj.primary.length === 128) {
      const vec = legacyObj.primary.map((n) => Number(n));
      if (isValidFaceDescriptor(vec)) legacyList.push(vec);
    }
    return createInitialBiometricProfile(legacyList);
  }

  if (Array.isArray(raw)) {
    if (raw.length === 128 && typeof raw[0] === 'number') {
      const vec = raw.map((n) => Number(n));
      return isValidFaceDescriptor(vec) ? createInitialBiometricProfile([vec]) : null;
    }
    const list: number[][] = [];
    for (const entry of raw) {
      if (Array.isArray(entry) && entry.length === 128) {
        const vec = entry.map((n) => Number(n));
        if (isValidFaceDescriptor(vec)) list.push(vec);
      }
      if (list.length >= 8) break;
    }
    return createInitialBiometricProfile(list);
  }

  return null;
}

export function getBiometricTemplateVectors(profile: BiometricProfile | null | undefined): number[][] {
  if (!profile) return [];
  const out: number[][] = [];
  for (const v of profile.anchors) {
    if (isValidFaceDescriptor(v)) out.push(v);
  }
  if (isValidFaceDescriptor(profile.centroid)) {
    out.push(profile.centroid);
  }
  for (const v of profile.adapted) {
    if (isValidFaceDescriptor(v)) out.push(v);
  }
  return out;
}

export function parseStoredFaceDescriptors(raw: unknown): {
  primary: number[] | null;
  all: number[][];
  profile: BiometricProfile | null;
} {
  if (!raw) return {primary: null, all: [], profile: null};

  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const maybeV3 = raw as {version?: unknown; anchors?: unknown};
    if (maybeV3.version === 3 && Array.isArray(maybeV3.anchors)) {
      const profile = parseBiometricProfile(raw);
      if (!profile) return {primary: null, all: [], profile: null};
      const all = getBiometricTemplateVectors(profile);
      return {
        primary: profile.centroid ?? profile.anchors[0] ?? null,
        all,
        profile,
      };
    }
  }

  if (Array.isArray(raw)) {
    if (raw.length === 128 && typeof raw[0] === 'number') {
      const vec = raw.map((n) => Number(n));
      return isValidFaceDescriptor(vec)
        ? {primary: vec, all: [vec], profile: createInitialBiometricProfile([vec])}
        : {primary: null, all: [], profile: null};
    }
    const list: number[][] = [];
    for (const entry of raw) {
      if (Array.isArray(entry) && entry.length === 128) {
        const vec = entry.map((n) => Number(n));
        if (isValidFaceDescriptor(vec)) list.push(vec);
      }
      if (list.length >= 8) break;
    }
    return {
      primary: list[0] ?? null,
      all: list,
      profile: createInitialBiometricProfile(list),
    };
  }

  if (typeof raw === 'object') {
    const obj = raw as {
      primary?: unknown;
      descriptors?: unknown;
      angles?: Array<{label?: string; descriptor?: unknown}>;
    };
    const list: number[][] = [];
    if (Array.isArray(obj.angles)) {
      for (const angle of obj.angles) {
        if (Array.isArray(angle?.descriptor) && angle.descriptor.length === 128) {
          const vec = angle.descriptor.map((n) => Number(n));
          if (isValidFaceDescriptor(vec)) list.push(vec);
        }
        if (list.length >= 8) break;
      }
    }
    if (list.length === 0 && Array.isArray(obj.descriptors)) {
      for (const entry of obj.descriptors) {
        if (Array.isArray(entry) && entry.length === 128) {
          const vec = entry.map((n) => Number(n));
          if (isValidFaceDescriptor(vec)) list.push(vec);
        }
        if (list.length >= 8) break;
      }
    }
    let primary: number[] | null = list[0] ?? null;
    if (Array.isArray(obj.primary) && obj.primary.length === 128) {
      const vec = obj.primary.map((n) => Number(n));
      if (isValidFaceDescriptor(vec)) {
        primary = vec;
        if (list.length === 0) list.push(vec);
      }
    }
    return {primary, all: list, profile: createInitialBiometricProfile(list)};
  }

  return {primary: null, all: [], profile: null};
}

export function serializeMultiAngleDescriptors(
  descriptors: number[][] | null | undefined,
  labels: string[] = ['front', 'left', 'right'],
): {
  primary: number[];
  storedValue:
    | []
    | {
        version: 2;
        primary: number[];
        angles: Array<{label: string; descriptor: number[]}>;
      };
} {
  const valid = normalizeDescriptorList(descriptors);
  if (valid.length === 0) {
    return {primary: [], storedValue: []};
  }
  const primary = quantizeFaceDescriptor(valid[0]);
  return {
    primary,
    storedValue: {
      version: 2,
      primary,
      angles: valid.map((vec, idx) => ({
        label: labels[idx] || `angle_${idx + 1}`,
        descriptor: quantizeFaceDescriptor(vec),
      })),
    },
  };
}

export function cosineSimilarity(
  a: number[] | null | undefined,
  b: number[] | null | undefined,
): number | null {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return null;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i];
    const vb = b[i];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) {
      return null;
    }
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom <= 1e-12) return null;
  return dot / denom;
}

export function validateFaceBoxQuality(params: {
  boxWidth: number;
  boxHeight: number;
  frameWidth: number;
  frameHeight: number;
  score: number;
  minScore?: number;
  minRelativeSize?: number;
}): {
  valid: boolean;
  reason?: string;
} {
  const minScore = params.minScore ?? DEFAULT_MIN_FACE_CONFIDENCE;
  const minRel = params.minRelativeSize ?? DEFAULT_MIN_FACE_BOX_RATIO;
  if (!Number.isFinite(params.score) || params.score < minScore) {
    return {valid: false, reason: 'Low detection confidence — improve front lighting.'};
  }
  if (params.frameWidth <= 0 || params.frameHeight <= 0) {
    return {valid: false, reason: 'Invalid frame dimensions.'};
  }
  const widthRatio = params.boxWidth / params.frameWidth;
  const heightRatio = params.boxHeight / params.frameHeight;
  if (widthRatio < minRel || heightRatio < minRel) {
    return {valid: false, reason: 'Face is too small or too far from the camera. Move closer.'};
  }
  return {valid: true};
}

export function evaluateMultiAngleConsistency(
  existingDescriptors: number[][] | null | undefined,
  candidateDescriptor: number[] | null | undefined,
  maxPairwiseDistance: number = REGISTRATION_ANGLE_MATCH_THRESHOLD,
): {
  consistent: boolean;
  maxDistance: number | null;
  reason?: string;
} {
  if (!isValidFaceDescriptor(candidateDescriptor)) {
    return {
      consistent: false,
      maxDistance: null,
      reason: 'Missing valid 128-D face biometric signature.',
    };
  }
  const existing = normalizeDescriptorList(existingDescriptors);
  if (existing.length === 0) {
    return {consistent: true, maxDistance: 0};
  }
  let maxDist = 0;
  for (const prev of existing) {
    const dist = euclideanDistance(prev, candidateDescriptor);
    if (dist === null) {
      return {
        consistent: false,
        maxDistance: null,
        reason: 'Could not compare captured face angle with previous angle.',
      };
    }
    if (dist > maxDist) maxDist = dist;
    if (dist > maxPairwiseDistance) {
      return {
        consistent: false,
        maxDistance: Number(dist.toFixed(4)),
        reason:
          'Captured face does not match your earlier angle. Keep only your own face centered in frame.',
      };
    }
  }
  return {consistent: true, maxDistance: Number(maxDist.toFixed(4))};
}

export function evaluateFaceMatch(
  registeredDescriptor: number[] | number[][] | null | undefined,
  liveDescriptor: number[] | null | undefined,
  threshold: number = DEFAULT_FACE_MATCH_THRESHOLD,
  minCosineSimilarity?: number,
): {
  evaluated: boolean;
  matched: boolean;
  distance: number | null;
  similarity?: number | null;
  matchedAngleIndex?: number;
} {
  const candidates = normalizeDescriptorList(registeredDescriptor);
  if (candidates.length === 0 || !isValidFaceDescriptor(liveDescriptor)) {
    return {evaluated: false, matched: true, distance: null, similarity: null};
  }
  let bestDist: number | null = null;
  let bestSim: number | null = null;
  let bestIdx = 0;
  for (let i = 0; i < candidates.length; i += 1) {
    const dist = euclideanDistance(candidates[i], liveDescriptor);
    if (dist !== null && (bestDist === null || dist < bestDist)) {
      bestDist = dist;
      bestSim = cosineSimilarity(candidates[i], liveDescriptor);
      bestIdx = i;
    }
  }
  if (bestDist === null) {
    return {evaluated: false, matched: true, distance: null, similarity: null};
  }
  const effectiveMinCos =
    minCosineSimilarity !== undefined
      ? minCosineSimilarity
      : threshold <= 0.5
        ? DEFAULT_MIN_COSINE_SIMILARITY
        : -1;
  const simOk = bestSim === null || bestSim >= effectiveMinCos;
  return {
    evaluated: true,
    matched: bestDist <= threshold && simOk,
    distance: Number(bestDist.toFixed(4)),
    similarity: bestSim !== null ? Number(bestSim.toFixed(4)) : null,
    matchedAngleIndex: bestIdx,
  };
}

export function evaluateAnchoredFaceMatch(
  source: BiometricProfile | number[] | number[][] | null | undefined,
  liveDescriptor: number[] | null | undefined,
  threshold: number = DEFAULT_FACE_MATCH_THRESHOLD,
): {
  evaluated: boolean;
  matched: boolean;
  distance: number | null;
  anchorDistance: number | null;
  similarity: number | null;
} {
  if (!source || !isValidFaceDescriptor(liveDescriptor)) {
    return {
      evaluated: false,
      matched: true,
      distance: null,
      anchorDistance: null,
      similarity: null,
    };
  }

  const isProfile =
    typeof source === 'object' &&
    !Array.isArray(source) &&
    source.version === 3 &&
    Array.isArray(source.anchors);

  if (!isProfile) {
    const base = evaluateFaceMatch(source as number[] | number[][], liveDescriptor, threshold);
    return {
      evaluated: base.evaluated,
      matched: base.matched,
      distance: base.distance,
      anchorDistance: base.distance,
      similarity: base.similarity ?? null,
    };
  }

  const profile = source as BiometricProfile;
  const templates = getBiometricTemplateVectors(profile);
  const templateMatch = evaluateFaceMatch(templates, liveDescriptor, threshold);
  if (!templateMatch.evaluated) {
    return {
      evaluated: false,
      matched: true,
      distance: null,
      anchorDistance: null,
      similarity: null,
    };
  }

  const anchorMatch = evaluateFaceMatch(
    profile.anchors,
    liveDescriptor,
    SELF_LEARN_ANCHOR_CEILING_DIST,
    SELF_LEARN_ANCHOR_CEILING_COS,
  );

  const anchorOk = !anchorMatch.evaluated || anchorMatch.matched;
  return {
    evaluated: true,
    matched: templateMatch.matched && anchorOk,
    distance: templateMatch.distance,
    anchorDistance: anchorMatch.distance,
    similarity: templateMatch.similarity ?? null,
  };
}

export function evaluateSelfLearningUpdate(
  profile: BiometricProfile | null | undefined,
  liveDescriptor: number[] | null | undefined,
  meta: {
    score: number;
    boxRatio: number;
    nowIso?: string;
  },
): {
  updated: boolean;
  nextProfile: BiometricProfile | null;
  reason: string;
} {
  if (!profile || profile.anchors.length === 0) {
    return {updated: false, nextProfile: profile ?? null, reason: 'missing_profile'};
  }
  if (!isValidFaceDescriptor(liveDescriptor)) {
    return {updated: false, nextProfile: profile, reason: 'invalid_descriptor'};
  }
  if (!Number.isFinite(meta.score) || meta.score < SELF_LEARN_MIN_SCORE) {
    return {updated: false, nextProfile: profile, reason: 'low_confidence'};
  }
  if (!Number.isFinite(meta.boxRatio) || meta.boxRatio < SELF_LEARN_MIN_BOX_RATIO) {
    return {updated: false, nextProfile: profile, reason: 'face_too_small'};
  }

  // Strictly verify against immutable enrollment anchors to prevent template poisoning
  let closestAnchor: number[] | null = null;
  let minAnchorDist = Number.POSITIVE_INFINITY;
  for (const anchor of profile.anchors) {
    const d = euclideanDistance(anchor, liveDescriptor);
    if (d !== null && d < minAnchorDist) {
      minAnchorDist = d;
      closestAnchor = anchor;
    }
  }
  if (!closestAnchor || minAnchorDist > SELF_LEARN_STRICT_ANCHOR_DIST) {
    return {updated: false, nextProfile: profile, reason: 'anchor_distance_exceeded'};
  }
  const anchorCos = cosineSimilarity(closestAnchor, liveDescriptor);
  if (anchorCos === null || anchorCos < SELF_LEARN_STRICT_ANCHOR_COS) {
    return {updated: false, nextProfile: profile, reason: 'anchor_cosine_below_threshold'};
  }

  const quantizedLive = quantizeFaceDescriptor(liveDescriptor);
  const existingPool = [...profile.anchors, ...profile.adapted];
  let minExistingDist = Number.POSITIVE_INFINITY;
  for (const vec of existingPool) {
    const d = euclideanDistance(vec, quantizedLive);
    if (d !== null && d < minExistingDist) {
      minExistingDist = d;
    }
  }

  // Update adaptive centroid via bounded EMA
  const baseCentroid = isValidFaceDescriptor(profile.centroid)
    ? profile.centroid
    : computeDescriptorCentroid(profile.anchors) ?? closestAnchor;
  const rawEma = baseCentroid.map(
    (c, idx) => (1 - SELF_LEARN_EMA_ALPHA) * c + SELF_LEARN_EMA_ALPHA * quantizedLive[idx],
  );
  // Clamp centroid so it can never drift further than SELF_LEARN_CENTROID_CLAMP_DIST from closest anchor
  const emaDistFromAnchor = euclideanDistance(closestAnchor, rawEma);
  let clampedCentroid = rawEma;
  if (emaDistFromAnchor !== null && emaDistFromAnchor > SELF_LEARN_CENTROID_CLAMP_DIST) {
    const scale = SELF_LEARN_CENTROID_CLAMP_DIST / emaDistFromAnchor;
    clampedCentroid = closestAnchor.map((a, idx) => a + (rawEma[idx] - a) * scale);
  }
  const nextCentroid = quantizeFaceDescriptor(clampedCentroid);

  const centroidShiftDist = euclideanDistance(baseCentroid, nextCentroid) ?? 0;
  const centroidChanged = centroidShiftDist >= 0.02;
  const isDiverseVariation = minExistingDist >= SELF_LEARN_DIVERSITY_MIN_DIST;

  if (!isDiverseVariation && !centroidChanged) {
    return {updated: false, nextProfile: profile, reason: 'redundant_sample'};
  }

  const nextAdapted = isDiverseVariation
    ? [...profile.adapted, quantizedLive].slice(-SELF_LEARN_MAX_ADAPTED)
    : [...profile.adapted];

  const nextProfile = serializeBiometricProfile({
    version: 3,
    anchors: profile.anchors,
    adapted: nextAdapted,
    centroid: nextCentroid,
    learned_count: profile.learned_count + 1,
    last_learned_at: meta.nowIso || new Date().toISOString(),
  });

  return {
    updated: true,
    nextProfile,
    reason: isDiverseVariation ? 'added_diverse_template' : 'refined_centroid',
  };
}

export function resetLearnedBiometricTemplates(profile: BiometricProfile): BiometricProfile {
  return serializeBiometricProfile({
    version: 3,
    anchors: profile.anchors,
    adapted: [],
    centroid: computeDescriptorCentroid(profile.anchors),
    learned_count: 0,
    last_learned_at: null,
  });
}

export const DEFAULT_THRESHOLDS = {
  low_max: 5,
  medium_max: 12,
};

export function classifyRiskLevel(
  riskScore: number,
  lowMax: number = DEFAULT_THRESHOLDS.low_max,
  mediumMax: number = DEFAULT_THRESHOLDS.medium_max,
): RiskLevel {
  if (riskScore <= lowMax) return 'low';
  if (riskScore <= mediumMax) return 'medium';
  return 'high';
}

export function calculateRiskScore(
  events: Array<{type: ViolationType}>,
  weights: ViolationWeights = DEFAULT_WEIGHTS,
): number {
  return events.reduce((total, ev) => {
    switch (ev.type) {
      case 'tab_switch':
      case 'window_blur':
        return total + weights.tab_switch;
      case 'exit_fullscreen':
        return total + weights.exit_fullscreen;
      case 'no_face':
        return total + weights.no_face;
      case 'multiple_faces':
        return total + weights.multiple_faces;
      case 'copy_paste':
        return total + weights.copy_paste;
      case 'face_mismatch':
        return total + (weights.face_mismatch ?? DEFAULT_WEIGHTS.face_mismatch);
      case 'mouse_anomaly':
        return total + (weights.mouse_anomaly ?? DEFAULT_WEIGHTS.mouse_anomaly);
      case 'network_io':
        return total + (weights.network_io ?? DEFAULT_WEIGHTS.network_io ?? 3);
      default:
        return total + 1;
    }
  }, 0);
}

export function normalizeShortAnswer(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function matchShortAnswer(response: string, acceptedAnswers: string[]): boolean {
  const norm = normalizeShortAnswer(response);
  if (!norm) return false;
  return acceptedAnswers.some((ans) => normalizeShortAnswer(ans) === norm);
}

export function parseAcceptedAnswersInput(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((item) => item.trim())
    .filter((item, idx, arr) => item.length > 0 && arr.indexOf(item) === idx);
}

export function buildScoreBuckets(percentages: number[]): Array<{label: string; count: number}> {
  const buckets = [
    {label: '0–39%', count: 0},
    {label: '40–59%', count: 0},
    {label: '60–79%', count: 0},
    {label: '80–100%', count: 0},
  ];
  for (const pct of percentages) {
    if (pct < 40) buckets[0].count += 1;
    else if (pct < 60) buckets[1].count += 1;
    else if (pct < 80) buckets[2].count += 1;
    else buckets[3].count += 1;
  }
  return buckets;
}

export function computeRemainingSeconds(
  startTimeIso: string,
  durationMinutes: number,
  nowMs: number = Date.now(),
): number {
  const startMs = Date.parse(startTimeIso);
  if (Number.isNaN(startMs)) return 0;
  const elapsedSeconds = (nowMs - startMs) / 1000;
  const remaining = Math.floor(durationMinutes * 60 - elapsedSeconds);
  return Math.max(0, remaining);
}

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatViolationLabel(type: ViolationType): string {
  switch (type) {
    case 'tab_switch':
      return 'Tab Switch';
    case 'window_blur':
      return 'Window Focus Lost';
    case 'exit_fullscreen':
      return 'Exited Fullscreen';
    case 'copy_paste':
      return 'Copy / Paste / Shortcut Attempt';
    case 'no_face':
      return 'No Face Detected';
    case 'multiple_faces':
      return 'Multiple Faces Detected';
    case 'face_mismatch':
      return 'Face Identity Mismatch';
    case 'mouse_anomaly':
      return 'Unusual Mouse Behavior';
    case 'network_io':
      return 'Blocked Connection / External I/O';
    default:
      return type;
  }
}

export function formatAttemptStatus(status: AttemptStatus): string {
  switch (status) {
    case 'in_progress':
      return 'In Progress';
    case 'submitted':
      return 'Submitted';
    case 'auto_submitted':
      return 'Auto-Submitted (Limit)';
    case 'time_expired':
      return 'Time Expired';
    default:
      return status;
  }
}

export function formatQuestionType(type: QuestionType): string {
  switch (type) {
    case 'mcq':
      return 'Multiple Choice';
    case 'true_false':
      return 'True / False';
    case 'short_answer':
      return 'Short Answer';
    default:
      return type;
  }
}

export function formatDifficultyLabel(level: DifficultyLevel): string {
  switch (level) {
    case 'easy':
      return 'Easy';
    case 'medium':
      return 'Medium';
    case 'hard':
      return 'Hard';
    default:
      return level;
  }
}

export function formatReviewDecision(decision: ReviewDecision): string {
  switch (decision) {
    case 'pending':
      return 'Pending Review';
    case 'cleared':
      return 'Cleared';
    case 'confirmed_violation':
      return 'Confirmed Violation';
    default:
      return decision;
  }
}

let activeDisplayTimezone: string | undefined;
let activeDisplayTimeFormat: '12h' | '24h' = '12h';

export function setDisplayTimezone(tz?: string | null): void {
  const trimmed = tz?.trim();
  if (!trimmed) {
    activeDisplayTimezone = undefined;
    return;
  }
  try {
    Intl.DateTimeFormat(undefined, {timeZone: trimmed});
    activeDisplayTimezone = trimmed;
  } catch {
    activeDisplayTimezone = undefined;
  }
}

export function setDisplayTimeFormat(fmt?: '12h' | '24h' | null): void {
  activeDisplayTimeFormat = fmt === '24h' ? '24h' : '12h';
}

export function formatDateTime(
  iso: string | null | undefined,
  tz?: string,
  timeFormat?: '12h' | '24h',
): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const resolvedTz = tz || activeDisplayTimezone;
  const resolvedFmt = timeFormat || activeDisplayTimeFormat;
  const baseOptions: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: resolvedFmt !== '24h',
  };
  if (resolvedTz) {
    try {
      return d.toLocaleString(undefined, {...baseOptions, timeZone: resolvedTz});
    } catch {
      return d.toLocaleString(undefined, baseOptions);
    }
  }
  return d.toLocaleString(undefined, baseOptions);
}

export function csvEscapeCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function buildTelemetryCanonical(
  attemptId: string,
  eventType: string,
  seq: number,
  clientTs: number,
  nonce: string,
): string {
  return `${attemptId}|${eventType}|${seq}|${Math.floor(clientTs)}|${nonce}`;
}

export async function signTelemetryPayload(
  telemetryKey: string,
  attemptId: string,
  eventType: string,
  seq: number,
  clientTs: number,
  nonce: string,
): Promise<string> {
  const canonical = buildTelemetryCanonical(attemptId, eventType, seq, clientTs, nonce);
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(telemetryKey),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  );
  const sigBuf = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(canonical));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export type CameraAnomalyType = 'no_face' | 'multiple_faces' | 'face_mismatch';

export interface FaceGraceState {
  pendingType: CameraAnomalyType | null;
  startedAtMs: number;
  lastUploadedAtMs: number;
}

export interface FaceGraceOptions {
  detectNoFace?: boolean;
  detectMultipleFaces?: boolean;
  detectFaceMatch?: boolean;
  faceMatched?: boolean | null;
}

export function evaluateFaceGraceWindow(
  faceCount: number,
  nowMs: number,
  state: FaceGraceState,
  gracePeriodMs: number = 2000,
  cooldownMs: number = 10000,
  options?: FaceGraceOptions,
): {
  nextState: FaceGraceState;
  triggerViolation: CameraAnomalyType | null;
} {
  const detectNoFace = options?.detectNoFace ?? true;
  const detectMultipleFaces = options?.detectMultipleFaces ?? true;
  const detectFaceMatch = options?.detectFaceMatch ?? false;

  let anomalyType: CameraAnomalyType | null = null;
  if (faceCount === 0) {
    anomalyType = detectNoFace ? 'no_face' : null;
  } else if (faceCount > 1) {
    anomalyType = detectMultipleFaces ? 'multiple_faces' : null;
  } else if (detectFaceMatch && options?.faceMatched === false) {
    anomalyType = 'face_mismatch';
  }

  if (!anomalyType) {
    return {
      nextState: {
        pendingType: null,
        startedAtMs: 0,
        lastUploadedAtMs: state.lastUploadedAtMs,
      },
      triggerViolation: null,
    };
  }

  if (state.pendingType !== anomalyType || state.startedAtMs === 0) {
    return {
      nextState: {
        pendingType: anomalyType,
        startedAtMs: nowMs,
        lastUploadedAtMs: state.lastUploadedAtMs,
      },
      triggerViolation: null,
    };
  }

  const elapsed = nowMs - state.startedAtMs;
  const sinceLastUpload = nowMs - state.lastUploadedAtMs;
  if (elapsed >= gracePeriodMs && (state.lastUploadedAtMs === 0 || sinceLastUpload >= cooldownMs)) {
    return {
      nextState: {
        pendingType: null,
        startedAtMs: 0,
        lastUploadedAtMs: nowMs,
      },
      triggerViolation: anomalyType,
    };
  }

  return {
    nextState: state,
    triggerViolation: null,
  };
}

export function hasLiveVideoFeed(params: {
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  hasLiveTrack: boolean;
}): boolean {
  return (
    params.hasLiveTrack &&
    params.readyState >= 2 &&
    params.videoWidth > 0 &&
    params.videoHeight > 0
  );
}

export function canBeginExamFromPreflight(params: {
  requireWebcam: boolean;
  consentedCamera: boolean;
  cameraFeedReady: boolean;
  needsAccessCode: boolean;
  accessCode: string;
  starting: boolean;
  isOnline?: boolean;
  requireFaceRegistration?: boolean;
  hasRegisteredFace?: boolean;
  requireIdentityMatch?: boolean;
  faceIdentityVerified?: boolean;
}): boolean {
  if (params.starting) return false;
  if (params.isOnline === false) return false;
  if (params.requireWebcam && (!params.consentedCamera || !params.cameraFeedReady)) {
    return false;
  }
  if (params.requireWebcam && params.requireFaceRegistration && !params.hasRegisteredFace) {
    return false;
  }
  if (params.requireWebcam && params.requireIdentityMatch && !params.faceIdentityVerified) {
    return false;
  }
  if (params.needsAccessCode && params.accessCode.trim().length === 0) {
    return false;
  }
  return true;
}

export function isCameraViolationType(type: ViolationType): boolean {
  return type === 'no_face' || type === 'multiple_faces' || type === 'face_mismatch';
}

export function formatInternetStatusLabel(params: {
  browserOnline: boolean;
  serverReachable: boolean;
  latencyMs: number | null;
  checking?: boolean;
}): {
  state: 'online' | 'degraded' | 'offline';
  label: string;
} {
  if (!params.browserOnline) {
    return {state: 'offline', label: 'Offline — No internet connection'};
  }
  if (!params.serverReachable) {
    return {
      state: 'degraded',
      label: params.checking ? 'Reconnecting to server...' : 'Connection interrupted — Retrying',
    };
  }
  return {
    state: 'online',
    label: params.latencyMs !== null ? `Online · ${params.latencyMs} ms` : 'Online · Connected',
  };
}

export function canSubmitRegistration(params: {
  name: string;
  email: string;
  password: string;
  hasFacePhoto: boolean;
  requireFacePhoto?: boolean;
  submitting: boolean;
}): boolean {
  if (params.submitting) return false;
  if (params.name.trim().length < 2) return false;
  const email = params.email.trim();
  if (!email.includes('@') || !email.includes('.')) return false;
  if (params.password.length < 6) return false;
  if (params.requireFacePhoto && !params.hasFacePhoto) return false;
  return true;
}

export function canSubmitProfileOnboarding(params: {
  name: string;
  hasFacePhoto: boolean;
  requireFacePhoto?: boolean;
  submitting: boolean;
}): boolean {
  if (params.submitting) return false;
  if (params.name.trim().length < 2) return false;
  if (params.requireFacePhoto && !params.hasFacePhoto) return false;
  return true;
}

export function normalizeJoinCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 12);
}

export function isValidJoinCodeFormat(raw: string): boolean {
  const code = normalizeJoinCode(raw);
  return code.length >= 4 && code.length <= 12;
}

export function normalizeClassId(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 48);
}

export function isValidClassIdFormat(raw: string): boolean {
  const clean = raw.trim();
  return clean.length >= 3 && clean.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(clean);
}

export function normalizeVisibilityMode(raw?: string | null): ExamVisibilityMode {
  if (raw === 'class_code') return 'class_code';
  return 'classes';
}

export function isStudentEligibleForExam(
  exam: Pick<Exam, 'visibility_mode' | 'assigned_class_ids' | 'assigned_classes' | 'my_attempt'>,
  enrolledClassIds: string[],
): boolean {
  if (exam.my_attempt) return true;
  normalizeVisibilityMode(exam.visibility_mode);
  const ids =
    exam.assigned_class_ids && exam.assigned_class_ids.length > 0
      ? exam.assigned_class_ids
      : (exam.assigned_classes ?? []).map((cls) => cls.id);
  if (ids.length === 0) return false;
  const enrolledSet = new Set(enrolledClassIds);
  return ids.some((id) => enrolledSet.has(id));
}

export function formatExamAudienceLabel(
  exam: Pick<Exam, 'visibility_mode' | 'assigned_classes'>,
  options?: {includeCredentials?: boolean},
): string {
  const mode = normalizeVisibilityMode(exam.visibility_mode);
  const assigned = exam.assigned_classes ?? [];
  if (mode === 'class_code') {
    if (assigned.length === 0) {
      return 'Zoom-Style Join (ID + Join Code)';
    }
    const first = assigned[0];
    const credSuffix =
      options?.includeCredentials && first.join_code
        ? ` · ID: ${first.id} · Code: ${first.join_code}`
        : ` · ID: ${first.id}`;
    return assigned.length === 1
      ? `Zoom-Style Join: ${first.name}${credSuffix}`
      : `Zoom-Style Join (${assigned.length} classes): ${assigned.map((c) => c.name).join(', ')}`;
  }
  if (assigned.length === 0) {
    return 'Class-Based Only';
  }
  if (assigned.length === 1) {
    const cls = assigned[0];
    return cls.section ? `Class: ${cls.name} (${cls.section})` : `Class: ${cls.name}`;
  }
  return `Classes: ${assigned.map((c) => c.name).join(', ')}`;
}

export function filterExamsByClass(
  exams: Exam[],
  selectedClassFilter: 'all' | 'classes' | 'class_code' | string,
): Exam[] {
  if (selectedClassFilter === 'all') return exams;
  if (selectedClassFilter === 'classes') {
    return exams.filter((ex) => normalizeVisibilityMode(ex.visibility_mode) === 'classes');
  }
  if (selectedClassFilter === 'class_code') {
    return exams.filter((ex) => normalizeVisibilityMode(ex.visibility_mode) === 'class_code');
  }
  return exams.filter((ex) => {
    normalizeVisibilityMode(ex.visibility_mode);
    return (
      (ex.assigned_class_ids ?? []).includes(selectedClassFilter) ||
      (ex.assigned_classes ?? []).some((c) => c.id === selectedClassFilter)
    );
  });
}

export function hasValidSupabaseConfig(
  url?: string | null,
  anonKey?: string | null,
): boolean {
  const cleanUrl = (url || '').trim();
  const cleanKey = (anonKey || '').trim();
  if (!cleanUrl || !cleanKey) return false;
  try {
    const parsed = new URL(cleanUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSupabaseSchemaMissingError(
  code?: string | null,
  message?: string | null,
): boolean {
  const cleanCode = (code || '').trim().toUpperCase();
  if (cleanCode === 'PGRST205' || cleanCode === 'PGRST202' || cleanCode === '42P01') {
    return true;
  }
  const cleanMsg = (message || '').toLowerCase();
  return (
    cleanMsg.includes('schema cache') &&
    (cleanMsg.includes('could not find the table') ||
      cleanMsg.includes('could not find the function'))
  );
}

export function normalizeIsoTimestamp(value: unknown, fallback?: string): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    const trimmed = value.trim();
    const parsedMs = Date.parse(trimmed);
    if (!Number.isNaN(parsedMs)) {
      return new Date(parsedMs).toISOString();
    }
    return trimmed;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  return fallback || new Date().toISOString();
}

export function buildAuditLogCanonical(params: {
  prevHash: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: string;
  createdAtIso: string;
}): string {
  return `${params.prevHash}|${params.actorId}|${params.action}|${params.targetType}|${params.targetId}|${params.detail}|${params.createdAtIso}`;
}

export async function sha256HexString(input: string): Promise<string> {
  const enc = new TextEncoder();
  const digest = await globalThis.crypto.subtle.digest('SHA-256', enc.encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyAuditLogEntryHash(params: {
  prevHash: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: string;
  createdAt: unknown;
  entryHash: string;
}): Promise<'verified' | 'mismatch' | 'unsigned'> {
  if (!params.entryHash || !params.prevHash) {
    return 'unsigned';
  }
  const canonicalIso = normalizeIsoTimestamp(params.createdAt);
  const expectedIsoHash = await sha256HexString(
    buildAuditLogCanonical({
      prevHash: params.prevHash,
      actorId: params.actorId,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId,
      detail: params.detail,
      createdAtIso: canonicalIso,
    }),
  );
  if (expectedIsoHash === params.entryHash) {
    return 'verified';
  }
  if (typeof params.createdAt === 'string' && params.createdAt !== canonicalIso) {
    const rawHash = await sha256HexString(
      buildAuditLogCanonical({
        prevHash: params.prevHash,
        actorId: params.actorId,
        action: params.action,
        targetType: params.targetType,
        targetId: params.targetId,
        detail: params.detail,
        createdAtIso: params.createdAt,
      }),
    );
    if (rawHash === params.entryHash) {
      return 'verified';
    }
  }
  return 'mismatch';
}

export type RegistrationRole = 'student' | 'teacher';

export function normalizeRegistrationRole(raw?: string | null): RegistrationRole {
  return String(raw || '').trim().toLowerCase() === 'teacher' ? 'teacher' : 'student';
}

export function requiresFaceBioRegistration(role: RegistrationRole): boolean {
  return role === 'student';
}

export function normalizeConfirmationText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}

export function isDestructiveConfirmationReady(params: {
  requiredPhrase?: string | null;
  typedValue: string;
  requireAck?: boolean;
  acknowledged: boolean;
  busy?: boolean;
}): boolean {
  if (params.busy) return false;
  if (params.requireAck && !params.acknowledged) return false;
  const target = params.requiredPhrase?.trim();
  if (target) {
    return normalizeConfirmationText(params.typedValue) === normalizeConfirmationText(target);
  }
  return true;
}

export type StudyPriority = 'focus' | 'review' | 'strong';

export interface StudyGuideAttemptInput {
  attemptId: string;
  examTitle: string;
  subject?: string;
  passingPercentage: number;
  score: number | null;
  totalMarks: number;
  resultsPublished: boolean;
  submittedAt: string;
  review?: QuestionReviewItem[];
}

export interface TopicMasteryStat {
  key: string;
  topic: string;
  subject: string;
  questionCount: number;
  correctCount: number;
  unansweredCount: number;
  marksEarned: number;
  marksPossible: number;
  accuracyPct: number;
  priority: StudyPriority;
}

export interface DifficultyMasteryStat {
  difficulty: DifficultyLevel;
  label: string;
  questionCount: number;
  correctCount: number;
  marksEarned: number;
  marksPossible: number;
  accuracyPct: number;
}

export interface QuestionTypeMasteryStat {
  questionType: QuestionType;
  label: string;
  questionCount: number;
  correctCount: number;
  marksEarned: number;
  marksPossible: number;
  accuracyPct: number;
}

export interface MissedQuestionItem {
  attemptId: string;
  examTitle: string;
  topicKey: string;
  topicLabel: string;
  subject: string;
  difficulty: DifficultyLevel;
  unanswered: boolean;
  item: QuestionReviewItem;
}

export interface ExamTrendPoint {
  attemptId: string;
  examTitle: string;
  subject: string;
  score: number;
  totalMarks: number;
  pct: number;
  passingPercentage: number;
  passed: boolean;
  submittedAt: string;
}

export interface StudyGuideStats {
  publishedExamCount: number;
  totalQuestions: number;
  correctQuestions: number;
  missedQuestions: number;
  unansweredQuestions: number;
  totalMarksEarned: number;
  totalMarksPossible: number;
  overallAccuracyPct: number;
  topics: TopicMasteryStat[];
  byDifficulty: DifficultyMasteryStat[];
  byQuestionType: QuestionTypeMasteryStat[];
  missedItems: MissedQuestionItem[];
  examTrends: ExamTrendPoint[];
  focusTopicCount: number;
  strongTopicCount: number;
  recommendations: string[];
}

export function formatStudyPriorityLabel(priority: StudyPriority): string {
  switch (priority) {
    case 'focus':
      return 'Needs Focus';
    case 'review':
      return 'Review';
    case 'strong':
      return 'Strong';
  }
}

export function classifyStudyPriority(accuracyPct: number): StudyPriority {
  if (accuracyPct < 60) return 'focus';
  if (accuracyPct < 80) return 'review';
  return 'strong';
}

function isQuestionUnanswered(item: QuestionReviewItem): boolean {
  if (item.question_type === 'short_answer') {
    return item.chosen_text.trim() === '';
  }
  return item.chosen_option === null;
}

export function buildStudyGuideStats(attempts: StudyGuideAttemptInput[]): StudyGuideStats {
  const published = attempts.filter(
    (a) => a.resultsPublished && a.score !== null,
  );

  const topicMap = new Map<
    string,
    {
      topic: string;
      subject: string;
      questionCount: number;
      correctCount: number;
      unansweredCount: number;
      marksEarned: number;
      marksPossible: number;
    }
  >();

  const diffMap = new Map<
    DifficultyLevel,
    {questionCount: number; correctCount: number; marksEarned: number; marksPossible: number}
  >();
  const typeMap = new Map<
    QuestionType,
    {questionCount: number; correctCount: number; marksEarned: number; marksPossible: number}
  >();

  const missedItems: MissedQuestionItem[] = [];
  const examTrends: ExamTrendPoint[] = [];

  let totalQuestions = 0;
  let correctQuestions = 0;
  let missedQuestions = 0;
  let unansweredQuestions = 0;
  let totalMarksEarned = 0;
  let totalMarksPossible = 0;

  for (const att of published) {
    const score = Number(att.score ?? 0);
    const total = Number(att.totalMarks ?? 0);
    const pct = total > 0 ? Math.round((score / total) * 100) : 0;
    examTrends.push({
      attemptId: att.attemptId,
      examTitle: att.examTitle,
      subject: att.subject || 'General',
      score,
      totalMarks: total,
      pct,
      passingPercentage: att.passingPercentage,
      passed: pct >= att.passingPercentage,
      submittedAt: att.submittedAt,
    });

    const items = att.review ?? [];
    for (const item of items) {
      const subject = (item.subject || att.subject || 'General').trim() || 'General';
      const topic = (item.topic || '').trim() || subject;
      const topicKey = `${subject}::${topic}`;
      const difficulty: DifficultyLevel = item.difficulty || 'medium';
      const qType: QuestionType = item.question_type || 'mcq';
      const marks = Math.max(0, Number(item.marks ?? 1));
      const awarded = Math.max(0, Math.min(marks, Number(item.awarded_marks ?? 0)));
      const unanswered = isQuestionUnanswered(item);

      totalQuestions += 1;
      totalMarksEarned += awarded;
      totalMarksPossible += marks;

      if (item.is_correct) {
        correctQuestions += 1;
      } else {
        missedQuestions += 1;
        if (unanswered) unansweredQuestions += 1;
        missedItems.push({
          attemptId: att.attemptId,
          examTitle: att.examTitle,
          topicKey,
          topicLabel: topic,
          subject,
          difficulty,
          unanswered,
          item,
        });
      }

      const prevTopic = topicMap.get(topicKey) ?? {
        topic,
        subject,
        questionCount: 0,
        correctCount: 0,
        unansweredCount: 0,
        marksEarned: 0,
        marksPossible: 0,
      };
      prevTopic.questionCount += 1;
      if (item.is_correct) prevTopic.correctCount += 1;
      if (!item.is_correct && unanswered) prevTopic.unansweredCount += 1;
      prevTopic.marksEarned += awarded;
      prevTopic.marksPossible += marks;
      topicMap.set(topicKey, prevTopic);

      const prevDiff = diffMap.get(difficulty) ?? {
        questionCount: 0,
        correctCount: 0,
        marksEarned: 0,
        marksPossible: 0,
      };
      prevDiff.questionCount += 1;
      if (item.is_correct) prevDiff.correctCount += 1;
      prevDiff.marksEarned += awarded;
      prevDiff.marksPossible += marks;
      diffMap.set(difficulty, prevDiff);

      const prevType = typeMap.get(qType) ?? {
        questionCount: 0,
        correctCount: 0,
        marksEarned: 0,
        marksPossible: 0,
      };
      prevType.questionCount += 1;
      if (item.is_correct) prevType.correctCount += 1;
      prevType.marksEarned += awarded;
      prevType.marksPossible += marks;
      typeMap.set(qType, prevType);
    }
  }

  const topics: TopicMasteryStat[] = Array.from(topicMap.entries())
    .map(([key, entry]) => {
      const accuracyPct =
        entry.marksPossible > 0
          ? Math.round((entry.marksEarned / entry.marksPossible) * 100)
          : entry.questionCount > 0
            ? Math.round((entry.correctCount / entry.questionCount) * 100)
            : 0;
      return {
        key,
        topic: entry.topic,
        subject: entry.subject,
        questionCount: entry.questionCount,
        correctCount: entry.correctCount,
        unansweredCount: entry.unansweredCount,
        marksEarned: Math.round(entry.marksEarned * 10) / 10,
        marksPossible: entry.marksPossible,
        accuracyPct,
        priority: classifyStudyPriority(accuracyPct),
      };
    })
    .sort((a, b) => {
      if (a.accuracyPct !== b.accuracyPct) return a.accuracyPct - b.accuracyPct;
      const lossA = a.marksPossible - a.marksEarned;
      const lossB = b.marksPossible - b.marksEarned;
      if (lossB !== lossA) return lossB - lossA;
      return a.topic.localeCompare(b.topic);
    });

  const difficultyOrder: DifficultyLevel[] = ['easy', 'medium', 'hard'];
  const byDifficulty: DifficultyMasteryStat[] = difficultyOrder
    .filter((d) => diffMap.has(d))
    .map((d) => {
      const entry = diffMap.get(d)!;
      const accuracyPct =
        entry.marksPossible > 0
          ? Math.round((entry.marksEarned / entry.marksPossible) * 100)
          : Math.round((entry.correctCount / entry.questionCount) * 100);
      return {
        difficulty: d,
        label: formatDifficultyLabel(d),
        questionCount: entry.questionCount,
        correctCount: entry.correctCount,
        marksEarned: Math.round(entry.marksEarned * 10) / 10,
        marksPossible: entry.marksPossible,
        accuracyPct,
      };
    });

  const typeOrder: QuestionType[] = ['mcq', 'true_false', 'short_answer'];
  const byQuestionType: QuestionTypeMasteryStat[] = typeOrder
    .filter((t) => typeMap.has(t))
    .map((t) => {
      const entry = typeMap.get(t)!;
      const accuracyPct =
        entry.marksPossible > 0
          ? Math.round((entry.marksEarned / entry.marksPossible) * 100)
          : Math.round((entry.correctCount / entry.questionCount) * 100);
      return {
        questionType: t,
        label: formatQuestionType(t),
        questionCount: entry.questionCount,
        correctCount: entry.correctCount,
        marksEarned: Math.round(entry.marksEarned * 10) / 10,
        marksPossible: entry.marksPossible,
        accuracyPct,
      };
    });

  const overallAccuracyPct =
    totalMarksPossible > 0
      ? Math.round((totalMarksEarned / totalMarksPossible) * 100)
      : totalQuestions > 0
        ? Math.round((correctQuestions / totalQuestions) * 100)
        : 0;

  const focusTopics = topics.filter((t) => t.priority === 'focus');
  const strongTopics = topics.filter((t) => t.priority === 'strong');

  const recommendations: string[] = [];
  if (focusTopics.length > 0) {
    const topWeak = focusTopics
      .slice(0, 2)
      .map((t) => `${t.topic} (${t.accuracyPct}%)`)
      .join(' and ');
    recommendations.push(
      `Prioritize ${topWeak} first — these topics account for the highest share of missed marks.`,
    );
  } else if (topics.length > 0 && strongTopics.length === topics.length) {
    recommendations.push(
      `All ${topics.length} evaluated topic${topics.length === 1 ? '' : 's'} are at 80% or higher accuracy.`,
    );
  }

  if (unansweredQuestions > 0) {
    recommendations.push(
      `${unansweredQuestions} question${unansweredQuestions === 1 ? ' was' : 's were'} left unanswered — reserve time at the end of timed exams to attempt every prompt.`,
    );
  }

  const weakestDiff = [...byDifficulty].sort((a, b) => a.accuracyPct - b.accuracyPct)[0];
  if (weakestDiff && weakestDiff.accuracyPct < 70 && byDifficulty.length > 1) {
    recommendations.push(
      `${weakestDiff.label} questions averaged ${weakestDiff.accuracyPct}% (${weakestDiff.correctCount}/${weakestDiff.questionCount} correct); practice ${weakestDiff.label.toLowerCase()}-level problems next.`,
    );
  }

  const orderedTrends = [...examTrends].sort(
    (a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt),
  );

  return {
    publishedExamCount: published.length,
    totalQuestions,
    correctQuestions,
    missedQuestions,
    unansweredQuestions,
    totalMarksEarned: Math.round(totalMarksEarned * 10) / 10,
    totalMarksPossible,
    overallAccuracyPct,
    topics,
    byDifficulty,
    byQuestionType,
    missedItems,
    examTrends: orderedTrends,
    focusTopicCount: focusTopics.length,
    strongTopicCount: strongTopics.length,
    recommendations,
  };
}

export function isFullscreenApiSupported(
  doc?: {
    fullscreenEnabled?: boolean;
    webkitFullscreenEnabled?: boolean;
    documentElement?: {
      requestFullscreen?: unknown;
      webkitRequestFullscreen?: unknown;
    } | null;
  } | null,
): boolean {
  if (!doc || !doc.documentElement) return false;
  const hasMethod =
    typeof doc.documentElement.requestFullscreen === 'function' ||
    typeof doc.documentElement.webkitRequestFullscreen === 'function';
  if (!hasMethod) return false;
  if (typeof doc.fullscreenEnabled === 'boolean') return doc.fullscreenEnabled;
  if (typeof doc.webkitFullscreenEnabled === 'boolean') return doc.webkitFullscreenEnabled;
  return true;
}

export function shouldEnforceFullscreenGuard(
  proctoringConfig: ProctoringConfig,
  fullscreenSupported: boolean,
): boolean {
  return Boolean(proctoringConfig.detect_fullscreen_exit && fullscreenSupported);
}

export function getCameraConstraintCandidates(
  idealWidth = 640,
  idealHeight = 480,
): Array<{
  video: boolean | {width?: {ideal: number}; height?: {ideal: number}; facingMode?: string};
  audio: false;
}> {
  return [
    {video: {width: {ideal: idealWidth}, height: {ideal: idealHeight}, facingMode: 'user'}, audio: false},
    {video: {facingMode: 'user'}, audio: false},
    {video: true, audio: false},
  ];
}

export async function requestUserMediaWithFallback(
  mediaDevices: {getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>} | undefined | null,
  idealWidth = 640,
  idealHeight = 480,
): Promise<MediaStream> {
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
    throw new Error('Camera access is not available in this browser environment.');
  }
  const candidates = getCameraConstraintCandidates(idealWidth, idealHeight);
  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i += 1) {
    try {
      return await mediaDevices.getUserMedia(candidates[i]);
    } catch (err) {
      lastErr = err;
      const name = err instanceof DOMException ? err.name : (err as {name?: string} | null)?.name ?? '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        throw err;
      }
    }
  }
  throw lastErr;
}

export const DEFAULT_MODEL_LOAD_TIMEOUT_MS = 25000;

export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage = 'Operation timed out',
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export function canInstructorToggleRetake(attemptStatus: AttemptStatus | string | null | undefined): boolean {
  return Boolean(attemptStatus && attemptStatus !== 'in_progress');
}

export function canStudentRetakeExam(exam: {
  schedule_state: Exam['schedule_state'];
  question_count: number;
  my_attempt?: Pick<StudentAttemptSummary, 'status' | 'retake_allowed'> | null;
}): boolean {
  const attempt = exam.my_attempt;
  if (!attempt || attempt.status === 'in_progress') return false;
  if (!attempt.retake_allowed) return false;
  if (exam.schedule_state === 'upcoming') return false;
  if (exam.question_count <= 0) return false;
  return true;
}

export function formatRetakeStatusLabel(
  retakeAllowed?: boolean,
  retakeCount?: number,
): string {
  const count = Math.max(0, Math.floor(Number(retakeCount) || 0));
  if (retakeAllowed) {
    return count > 0 ? `Retake ON (${count} used)` : 'Retake ON';
  }
  return count > 0 ? `Retaken ${count}×` : 'Off';
}

export function normalizeAuthEmail(email: string): string {
  return email.trim().toLowerCase();
}

export type SignUpOutcome = 'authenticated' | 'needs_confirmation' | 'already_exists';

export function classifySignUpOutcome(params: {
  hasSession: boolean;
  identitiesCount?: number | null;
}): SignUpOutcome {
  if (params.hasSession) return 'authenticated';
  if (typeof params.identitiesCount === 'number' && params.identitiesCount === 0) {
    return 'already_exists';
  }
  return 'needs_confirmation';
}

export function classifyAuthLoginError(rawMessage?: string | null): {
  code: 'email_not_confirmed' | 'invalid_credentials' | 'rate_limited' | 'other';
  message: string;
  showResendConfirmation: boolean;
  showPasswordReset: boolean;
} {
  const msg = (rawMessage || '').trim();
  const lower = msg.toLowerCase();

  if (lower.includes('email not confirmed')) {
    return {
      code: 'email_not_confirmed',
      message:
        'Your email address is not confirmed yet. Open the confirmation link in your inbox (or Spam/Junk), or resend the confirmation email below.',
      showResendConfirmation: true,
      showPasswordReset: false,
    };
  }

  if (lower.includes('invalid login credentials') || lower.includes('invalid_credentials')) {
    return {
      code: 'invalid_credentials',
      message:
        'Invalid email or password. If you registered earlier with a different password or have not confirmed your email yet, use "Reset password" or "Resend confirmation" below.',
      showResendConfirmation: true,
      showPasswordReset: true,
    };
  }

  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return {
      code: 'rate_limited',
      message: 'Too many authentication attempts. Please wait a minute and try again.',
      showResendConfirmation: false,
      showPasswordReset: false,
    };
  }

  return {
    code: 'other',
    message: msg || 'Invalid email or password.',
    showResendConfirmation: false,
    showPasswordReset: false,
  };
}

export function classifyAuthMailDeliveryError(rawMessage?: string | null): {
  code: 'rate_limited' | 'smtp_error' | 'invalid_email' | 'other';
  message: string;
} {
  const msg = (rawMessage || '').trim();
  const lower = msg.toLowerCase();

  if (
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('for security purposes') ||
    lower.includes('only request this after')
  ) {
    return {
      code: 'rate_limited',
      message:
        'Supabase Auth rate-limited verification emails for this project. Wait a minute before retrying, configure Custom SMTP in Supabase Authentication Settings, or turn off "Confirm email" in Supabase Dashboard.',
    };
  }

  if (
    lower.includes('error sending confirmation') ||
    lower.includes('error sending recovery') ||
    lower.includes('error sending email') ||
    lower.includes('smtp') ||
    lower.includes('mailer')
  ) {
    return {
      code: 'smtp_error',
      message:
        'Supabase Auth could not send the email. Configure Custom SMTP (or turn off "Confirm email") in Supabase Dashboard → Authentication.',
    };
  }

  if (lower.includes('invalid email') || lower.includes('unable to validate email')) {
    return {
      code: 'invalid_email',
      message: 'Enter a valid email address.',
    };
  }

  return {
    code: 'other',
    message: msg || 'Unable to send authentication email.',
  };
}

export function computeClockCountdownSeconds(targetEndMs: number, nowMs: number = Date.now()): number {
  if (!Number.isFinite(targetEndMs)) return 0;
  return Math.max(0, Math.ceil((targetEndMs - nowMs) / 1000));
}

export function parseFiniteIntInRange(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === '' || raw === null || raw === undefined) {
    return Math.max(min, Math.min(max, Math.round(fallback)));
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    return Math.max(min, Math.min(max, Math.round(fallback)));
  }
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function normalizeRiskThresholds(
  lowMaxRaw: unknown,
  mediumMaxRaw: unknown,
  fallback: RiskThresholds = DEFAULT_THRESHOLDS,
): RiskThresholds {
  const low_max = parseFiniteIntInRange(lowMaxRaw, fallback.low_max, 0, 199);
  const candidateMedium = parseFiniteIntInRange(mediumMaxRaw, fallback.medium_max, 1, 200);
  return {
    low_max,
    medium_max: Math.max(low_max + 1, candidateMedium),
  };
}

export function validateExamScheduleWindow(
  startTime: string,
  endTime: string,
): {valid: true; startIso: string; endIso: string} | {valid: false; error: string} {
  const startRaw = (startTime || '').trim();
  const endRaw = (endTime || '').trim();
  const startMs = Date.parse(startRaw);
  const endMs = Date.parse(endRaw);
  if (!startRaw || !Number.isFinite(startMs)) {
    return {valid: false, error: 'Enter a valid exam start date and time.'};
  }
  if (!endRaw || !Number.isFinite(endMs)) {
    return {valid: false, error: 'Enter a valid exam closing date and time.'};
  }
  if (endMs <= startMs) {
    return {valid: false, error: 'Exam closing time must be after the opening time.'};
  }
  return {
    valid: true,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

export function sortAnalyticsQuestionsHardestFirst<
  T extends {
    question_id: string;
    accuracy_pct: number;
    responses: number;
    unanswered_count: number;
    correct_count: number;
  },
>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.accuracy_pct !== b.accuracy_pct) {
      return a.accuracy_pct - b.accuracy_pct;
    }
    const seenA = a.responses + a.unanswered_count;
    const seenB = b.responses + b.unanswered_count;
    if (seenB !== seenA) {
      return seenB - seenA;
    }
    if (a.correct_count !== b.correct_count) {
      return a.correct_count - b.correct_count;
    }
    return a.question_id.localeCompare(b.question_id);
  });
}

