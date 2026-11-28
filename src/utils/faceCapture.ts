import {
  DEFAULT_MIN_FACE_BOX_RATIO,
  DEFAULT_MIN_FACE_CONFIDENCE,
  DEFAULT_MODEL_LOAD_TIMEOUT_MS,
  validateFaceBoxQuality,
  withTimeout,
} from './examLogic';

export const MAX_FACE_IMAGE_BYTES = 500 * 1024;

export type FaceApiModule = typeof import('@vladmandic/face-api');

interface BrowserFaceDetectorResult {
  boundingBox: DOMRectReadOnly;
}

interface BrowserFaceDetector {
  detect: (source: HTMLCanvasElement) => Promise<BrowserFaceDetectorResult[]>;
}

declare global {
  interface Window {
    FaceDetector?: new (opts?: {fastMode?: boolean; maxDetectedFaces?: number}) => BrowserFaceDetector;
  }
}

let cachedDetectorPromise: Promise<FaceApiModule | null> | null = null;
let cachedRecognitionPromise: Promise<FaceApiModule | null> | null = null;
let recognitionWarmedUp = false;

export function resetFaceModelsCache(): void {
  cachedDetectorPromise = null;
  cachedRecognitionPromise = null;
  recognitionWarmedUp = false;
}

export function isBasicDetectorReady(faceApi: FaceApiModule | null | undefined): boolean {
  return Boolean(
    faceApi?.nets?.tinyFaceDetector?.isLoaded || faceApi?.nets?.ssdMobilenetv1?.isLoaded,
  );
}

export function isRecognitionPipelineReady(faceApi: FaceApiModule | null | undefined): boolean {
  return Boolean(
    isBasicDetectorReady(faceApi) &&
      faceApi?.nets?.faceLandmark68Net?.isLoaded &&
      faceApi?.nets?.faceRecognitionNet?.isLoaded,
  );
}

async function warmupFacePipeline(mod: FaceApiModule, withRecognition: boolean): Promise<void> {
  if (typeof document === 'undefined') return;
  if (withRecognition && recognitionWarmedUp) return;
  try {
    const warmCanvas = document.createElement('canvas');
    warmCanvas.width = 160;
    warmCanvas.height = 120;
    const ctx = warmCanvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) return;
    ctx.fillStyle = '#777777';
    ctx.fillRect(0, 0, 160, 120);

    if (mod.nets.tinyFaceDetector.isLoaded) {
      await mod.detectAllFaces(
        warmCanvas,
        new mod.TinyFaceDetectorOptions({inputSize: 160, scoreThreshold: 0.7}),
      );
    }
    if (withRecognition && mod.nets.faceRecognitionNet.isLoaded) {
      await mod.computeFaceDescriptor(warmCanvas);
      recognitionWarmedUp = true;
    }
  } catch {
    // Non-fatal: real frames will still run normally
  }
}

export async function loadFaceModels(options?: {
  withRecognition?: boolean;
  forceReload?: boolean;
  timeoutMs?: number;
}): Promise<FaceApiModule | null> {
  if (typeof window === 'undefined') return null;
  if (options?.forceReload) {
    resetFaceModelsCache();
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_MODEL_LOAD_TIMEOUT_MS;

  if (options?.withRecognition) {
    if (!cachedRecognitionPromise) {
      cachedRecognitionPromise = (async () => {
        try {
          const mod = await withTimeout(
            (async () => {
              const faceApi = await import('@vladmandic/face-api');
              await Promise.all([
                faceApi.nets.tinyFaceDetector.isLoaded
                  ? Promise.resolve()
                  : faceApi.nets.tinyFaceDetector.loadFromUri('/models'),
                faceApi.nets.faceLandmark68Net.isLoaded
                  ? Promise.resolve()
                  : faceApi.nets.faceLandmark68Net.loadFromUri('/models'),
                faceApi.nets.faceRecognitionNet.isLoaded
                  ? Promise.resolve()
                  : faceApi.nets.faceRecognitionNet.loadFromUri('/models'),
              ]);
              return faceApi;
            })(),
            timeoutMs,
            'Timed out while loading biometric face verification models.',
          );
          if (!isRecognitionPipelineReady(mod)) {
            cachedRecognitionPromise = null;
            return null;
          }
          await withTimeout(
            warmupFacePipeline(mod, true),
            Math.min(12000, timeoutMs),
            'Timed out initializing face verification runtime.',
          ).catch(() => {});
          return mod;
        } catch {
          // Reset promise so caller can retry loading; never silently downgrade biometric matching
          cachedRecognitionPromise = null;
          return null;
        }
      })();
    }
    return cachedRecognitionPromise;
  }
  return loadTinyFaceDetector(timeoutMs);
}

export async function loadTinyFaceDetector(
  timeoutMs: number = DEFAULT_MODEL_LOAD_TIMEOUT_MS,
): Promise<FaceApiModule | null> {
  if (typeof window === 'undefined') return null;
  if (!cachedDetectorPromise) {
    cachedDetectorPromise = (async () => {
      try {
        const mod = await withTimeout(
          (async () => {
            const faceApi = await import('@vladmandic/face-api');
            if (!faceApi.nets.tinyFaceDetector.isLoaded && !faceApi.nets.ssdMobilenetv1.isLoaded) {
              await faceApi.nets.tinyFaceDetector.loadFromUri('/models');
            }
            return faceApi;
          })(),
          timeoutMs,
          'Timed out while loading face detector model.',
        );
        await warmupFacePipeline(mod, false).catch(() => {});
        return isBasicDetectorReady(mod) ? mod : null;
      } catch {
        cachedDetectorPromise = null;
        return null;
      }
    })();
  }
  return cachedDetectorPromise;
}

export async function canvasToBoundedJpeg(
  canvas: HTMLCanvasElement,
  maxBytes: number = MAX_FACE_IMAGE_BYTES,
): Promise<Blob | null> {
  const toJpegBlob = (quality: number) =>
    new Promise<Blob | null>((resolve) =>
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality),
    );
  for (const quality of [0.85, 0.7, 0.55, 0.4]) {
    const blob = await toJpegBlob(quality);
    if (blob && blob.size <= maxBytes) {
      return blob;
    }
  }
  return null;
}

export function checkFrameStats(canvas: HTMLCanvasElement): {
  meanLum: number;
  variance: number;
  isBlank: boolean;
} {
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx || canvas.width === 0 || canvas.height === 0) {
    return {meanLum: 0, variance: 0, isBlank: true};
  }
  const {width, height} = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  let sumLum = 0;
  let sumSq = 0;
  let pixelCount = 0;

  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      sumLum += lum;
      sumSq += lum * lum;
      pixelCount++;
    }
  }

  const meanLum = sumLum / Math.max(1, pixelCount);
  const variance = sumSq / Math.max(1, pixelCount) - meanLum * meanLum;
  const isBlank = meanLum < 16 || variance < 25;
  return {meanLum, variance, isBlank};
}

export function extractVideoFrameCanvas(
  video: HTMLVideoElement,
  targetWidth: number = 320,
  targetHeight: number = 240,
): HTMLCanvasElement | null {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, targetWidth, targetHeight);
  return canvas;
}

export async function detectAndExtractFaces(
  canvas: HTMLCanvasElement,
  faceApi?: FaceApiModule | null,
  options?: {
    withDescriptor?: boolean;
    inputSize?: number;
    scoreThreshold?: number;
    minRelativeSize?: number;
  },
): Promise<{
  faceCount: number;
  descriptors: number[][];
  detectionsMeta: Array<{score: number; boxRatio: number}>;
  isBlank: boolean;
  recognitionReady: boolean;
  qualityIssues: string[];
  engine: 'tiny-face-detector' | 'ssd-mobilenet-v1' | 'face-api' | 'browser' | 'heuristic';
}> {
  const stats = checkFrameStats(canvas);
  if (stats.isBlank) {
    return {
      faceCount: 0,
      descriptors: [],
      detectionsMeta: [],
      isBlank: true,
      recognitionReady: isRecognitionPipelineReady(faceApi),
      qualityIssues: ['Camera frame appears dark or blank.'],
      engine: 'heuristic',
    };
  }

  const minConfidence = options?.scoreThreshold ?? DEFAULT_MIN_FACE_CONFIDENCE;
  const minRelativeSize = options?.minRelativeSize ?? DEFAULT_MIN_FACE_BOX_RATIO;
  const inputSize = options?.inputSize ?? 320;
  const recognitionReady = isRecognitionPipelineReady(faceApi);

  if (options?.withDescriptor) {
    if (!faceApi || !recognitionReady) {
      return {
        faceCount: 0,
        descriptors: [],
        detectionsMeta: [],
        isBlank: false,
        recognitionReady: false,
        qualityIssues: ['Biometric face recognition models are not loaded yet.'],
        engine: 'heuristic',
      };
    }

    try {
      const detectorOpts = faceApi.nets.tinyFaceDetector.isLoaded
        ? new faceApi.TinyFaceDetectorOptions({
            inputSize,
            scoreThreshold: minConfidence,
          })
        : new faceApi.SsdMobilenetv1Options({
            minConfidence,
            maxResults: 5,
          });
      const rawDetections = await faceApi
        .detectAllFaces(canvas, detectorOpts)
        .withFaceLandmarks(false)
        .withFaceDescriptors();

      const qualityIssues: string[] = [];
      const validDetections = rawDetections.filter((det) => {
        const box = det.detection.box;
        const check = validateFaceBoxQuality({
          boxWidth: box.width,
          boxHeight: box.height,
          frameWidth: canvas.width,
          frameHeight: canvas.height,
          score: det.detection.score,
          minScore: minConfidence,
          minRelativeSize,
        });
        if (!check.valid && check.reason) {
          qualityIssues.push(check.reason);
        }
        return check.valid;
      });

      return {
        faceCount: validDetections.length,
        descriptors: validDetections.map((d) => Array.from(d.descriptor)),
        detectionsMeta: validDetections.map((d) => {
          const box = d.detection.box;
          const widthRatio = canvas.width > 0 ? box.width / canvas.width : 0;
          const heightRatio = canvas.height > 0 ? box.height / canvas.height : 0;
          return {
            score: Number(d.detection.score ?? 0),
            boxRatio: Math.min(widthRatio, heightRatio),
          };
        }),
        isBlank: false,
        recognitionReady: true,
        qualityIssues: validDetections.length === 0 ? qualityIssues : [],
        engine: faceApi.nets.tinyFaceDetector.isLoaded ? 'tiny-face-detector' : 'ssd-mobilenet-v1',
      };
    } catch {
      return {
        faceCount: 0,
        descriptors: [],
        detectionsMeta: [],
        isBlank: false,
        recognitionReady: false,
        qualityIssues: ['Unable to extract biometric face landmarks from frame.'],
        engine: 'heuristic',
      };
    }
  }

  if (faceApi?.nets?.tinyFaceDetector?.isLoaded) {
    try {
      const detectorOpts = new faceApi.TinyFaceDetectorOptions({
        inputSize,
        scoreThreshold: minConfidence,
      });
      const detections = await faceApi.detectAllFaces(canvas, detectorOpts);
      const validDetections = detections.filter(
        (d) =>
          validateFaceBoxQuality({
            boxWidth: d.box.width,
            boxHeight: d.box.height,
            frameWidth: canvas.width,
            frameHeight: canvas.height,
            score: d.score,
            minScore: minConfidence,
            minRelativeSize,
          }).valid,
      );
      return {
        faceCount: validDetections.length,
        descriptors: [],
        detectionsMeta: validDetections.map((d) => ({
          score: Number(d.score ?? 0),
          boxRatio: Math.min(
            canvas.width > 0 ? d.box.width / canvas.width : 0,
            canvas.height > 0 ? d.box.height / canvas.height : 0,
          ),
        })),
        isBlank: false,
        recognitionReady,
        qualityIssues: [],
        engine: 'tiny-face-detector',
      };
    } catch {
      // Fall through to SSD or browser detector
    }
  }

  if (faceApi?.nets?.ssdMobilenetv1?.isLoaded) {
    try {
      const ssdOpts = new faceApi.SsdMobilenetv1Options({
        minConfidence,
        maxResults: 5,
      });
      const detections = await faceApi.detectAllFaces(canvas, ssdOpts);
      const validDetections = detections.filter(
        (d) =>
          validateFaceBoxQuality({
            boxWidth: d.box.width,
            boxHeight: d.box.height,
            frameWidth: canvas.width,
            frameHeight: canvas.height,
            score: d.score,
            minScore: minConfidence,
            minRelativeSize,
          }).valid,
      );
      return {
        faceCount: validDetections.length,
        descriptors: [],
        detectionsMeta: validDetections.map((d) => ({
          score: Number(d.score ?? 0),
          boxRatio: Math.min(
            canvas.width > 0 ? d.box.width / canvas.width : 0,
            canvas.height > 0 ? d.box.height / canvas.height : 0,
          ),
        })),
        isBlank: false,
        recognitionReady,
        qualityIssues: [],
        engine: 'ssd-mobilenet-v1',
      };
    } catch {
      // Fall through
    }
  }

  if (typeof window !== 'undefined' && window.FaceDetector) {
    try {
      const detector = new window.FaceDetector({fastMode: true, maxDetectedFaces: 5});
      const faces = await detector.detect(canvas);
      return {
        faceCount: faces.length,
        descriptors: [],
        detectionsMeta: faces.map((f) => ({
          score: 0.75,
          boxRatio: Math.min(
            canvas.width > 0 ? f.boundingBox.width / canvas.width : 0,
            canvas.height > 0 ? f.boundingBox.height / canvas.height : 0,
          ),
        })),
        isBlank: false,
        recognitionReady: false,
        qualityIssues: [],
        engine: 'browser',
      };
    } catch {
      // Fall through
    }
  }

  return {
    faceCount: 0,
    descriptors: [],
    detectionsMeta: [],
    isBlank: false,
    recognitionReady: false,
    qualityIssues: [],
    engine: 'heuristic',
  };
}

export async function detectLocalFaces(
  canvas: HTMLCanvasElement,
  faceApi?: FaceApiModule | null,
): Promise<{
  faceCount: number;
  isBlank: boolean;
  engine: 'tiny-face-detector' | 'ssd-mobilenet-v1' | 'face-api' | 'browser' | 'heuristic';
}> {
  const result = await detectAndExtractFaces(canvas, faceApi, {withDescriptor: false});
  return {faceCount: result.faceCount, isBlank: result.isBlank, engine: result.engine};
}

export async function captureVideoFrameForRegistration(
  video: HTMLVideoElement,
  targetWidth: number = 320,
  targetHeight: number = 240,
): Promise<{blob: Blob; canvas: HTMLCanvasElement} | null> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, targetWidth, targetHeight);
  const blob = await canvasToBoundedJpeg(canvas, MAX_FACE_IMAGE_BYTES);
  if (!blob) return null;
  return {blob, canvas};
}

export async function composeMultiAngleStrip(
  canvases: HTMLCanvasElement[],
  labels: string[] = [],
  maxBytes: number = 110 * 1024,
): Promise<Blob | null> {
  if (canvases.length === 0) return null;
  if (canvases.length === 1) {
    return canvasToBoundedJpeg(canvases[0], maxBytes);
  }
  const tileW = 160;
  const tileH = 120;
  const strip = document.createElement('canvas');
  strip.width = tileW * canvases.length;
  strip.height = tileH;
  const ctx = strip.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, strip.width, strip.height);

  canvases.forEach((src, idx) => {
    const x = idx * tileW;
    ctx.drawImage(src, x, 0, tileW, tileH);
    const label = labels[idx];
    if (label) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.fillRect(x + 4, tileH - 20, Math.min(tileW - 8, label.length * 7 + 12), 16);
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 10px sans-serif';
      ctx.fillText(label, x + 9, tileH - 8);
    }
    if (idx > 0) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, 0, 1, tileH);
    }
  });

  return canvasToBoundedJpeg(strip, maxBytes);
}

