import {AlertCircle, Camera, CheckCircle2, RefreshCw, ShieldCheck} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {
  computeDescriptorCentroid,
  evaluateMultiAngleConsistency,
  hasLiveVideoFeed,
  quantizeFaceDescriptor,
  requestUserMediaWithFallback,
  SELF_LEARN_MAX_ANCHORS,
} from '../../utils/examLogic';
import {
  detectAndExtractFaces,
  extractVideoFrameCanvas,
  isRecognitionPipelineReady,
  loadFaceModels,
  resetFaceModelsCache,
  type FaceApiModule,
} from '../../utils/faceCapture';

const TARGET_SCAN_SAMPLES = 3;
const MAX_SCAN_ATTEMPTS = 10;

export function FaceCaptureCard({
  capturedDescriptor = null,
  onCaptured,
  onClear,
  required = true,
  compact = false,
}: {
  capturedBlob?: Blob | null;
  capturedDescriptor?: number[] | null;
  onCaptured: (
    blob: Blob | null,
    descriptor: number[] | null,
    allDescriptors?: number[][],
  ) => void;
  onClear: () => void;
  required?: boolean;
  compact?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const checkTokenRef = useRef<number>(0);
  const scanTokenRef = useRef<number>(0);
  const faceApiRef = useRef<FaceApiModule | null>(null);

  const [cameraChecking, setCameraChecking] = useState(false);
  const [cameraFeedReady, setCameraFeedReady] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanProgressPct, setScanProgressPct] = useState(0);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsReady, setModelsReady] = useState(false);
  const [captureStatus, setCaptureStatus] = useState<{
    vectorCount: number;
    approxKb: string;
  } | null>(null);

  const isCaptured = Boolean(
    captureStatus || (Array.isArray(capturedDescriptor) && capturedDescriptor.length === 128),
  );

  const stopStream = useCallback(() => {
    checkTokenRef.current += 1;
    scanTokenRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraChecking(false);
    setCameraFeedReady(false);
    setScanning(false);
    setScanProgressPct(0);
  }, []);

  const ensureBiometricModels = useCallback(
    async (forceReload = false): Promise<FaceApiModule | null> => {
      if (!forceReload && isRecognitionPipelineReady(faceApiRef.current)) {
        setModelsReady(true);
        setModelsLoading(false);
        return faceApiRef.current;
      }
      if (forceReload) {
        resetFaceModelsCache();
        faceApiRef.current = null;
      }
      setModelsLoading(true);
      const mod = await loadFaceModels({withRecognition: true, forceReload});
      faceApiRef.current = mod;
      const ready = isRecognitionPipelineReady(mod);
      setModelsReady(ready);
      setModelsLoading(false);
      return ready ? mod : null;
    },
    [],
  );

  useEffect(() => {
    let active = true;
    void ensureBiometricModels().then((mod) => {
      if (!active) return;
      if (!mod) {
        setCameraError(
          'Biometric face recognition models could not be loaded. Refresh or check connection before registering.',
        );
      }
    });
    return () => {
      active = false;
      stopStream();
    };
  }, [ensureBiometricModels, stopStream]);

  useEffect(() => {
    if (!capturedDescriptor) {
      setCaptureStatus(null);
    }
  }, [capturedDescriptor]);

  const startCamera = useCallback(async () => {
    stopStream();
    const token = ++checkTokenRef.current;
    setCameraChecking(true);
    setCameraFeedReady(false);
    setCameraError(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraChecking(false);
      setCameraError('Camera access is not available in this browser environment.');
      return;
    }

    try {
      const stream = await requestUserMediaWithFallback(navigator.mediaDevices, 640, 480);

      if (token !== checkTokenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const videoTracks = stream.getVideoTracks();
      if (!videoTracks.some((t) => t.readyState === 'live')) {
        stream.getTracks().forEach((t) => t.stop());
        setCameraChecking(false);
        setCameraError('No active camera video stream was detected on this device.');
        return;
      }

      const handleTrackEnded = () => {
        if (streamRef.current !== stream) return;
        const stillLive = stream.getVideoTracks().some((t) => t.readyState === 'live');
        if (!stillLive) {
          setCameraFeedReady(false);
          setScanning(false);
          setCameraError('Camera feed stopped. Re-enable camera to scan your face.');
        }
      };
      videoTracks.forEach((track) => {
        track.addEventListener('ended', handleTrackEnded);
        track.addEventListener('mute', handleTrackEnded);
      });

      streamRef.current = stream;
      const videoEl = videoRef.current;
      if (!videoEl) {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setCameraChecking(false);
        setCameraError('Camera preview container is not ready.');
        return;
      }

      videoEl.srcObject = stream;
      try {
        await videoEl.play();
      } catch {
        // play() may resolve asynchronously once metadata arrives
      }

      const verified = await new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          window.clearInterval(pollId);
          window.clearTimeout(timeoutId);
          videoEl.removeEventListener('loadeddata', checkReady);
          videoEl.removeEventListener('playing', checkReady);
          videoEl.removeEventListener('resize', checkReady);
          resolve(ok);
        };
        const checkReady = () => {
          if (token !== checkTokenRef.current) {
            finish(false);
            return;
          }
          const hasLiveTrack = stream.getVideoTracks().some((t) => t.readyState === 'live');
          if (
            hasLiveVideoFeed({
              readyState: videoEl.readyState,
              videoWidth: videoEl.videoWidth,
              videoHeight: videoEl.videoHeight,
              hasLiveTrack,
            })
          ) {
            finish(true);
          }
        };
        videoEl.addEventListener('loadeddata', checkReady);
        videoEl.addEventListener('playing', checkReady);
        videoEl.addEventListener('resize', checkReady);
        const pollId = window.setInterval(checkReady, 100);
        const timeoutId = window.setTimeout(() => finish(false), 5000);
        checkReady();
      });

      if (token !== checkTokenRef.current) return;

      if (!verified) {
        stream.getTracks().forEach((t) => t.stop());
        if (streamRef.current === stream) streamRef.current = null;
        videoEl.srcObject = null;
        setCameraChecking(false);
        setCameraFeedReady(false);
        setCameraError('Camera connected, but no live video frames appeared. Check lens and retry.');
        return;
      }

      setCameraFeedReady(true);
      setCameraChecking(false);
      setCameraError(null);
    } catch (err) {
      if (token !== checkTokenRef.current) return;
      setCameraChecking(false);
      setCameraFeedReady(false);
      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setCameraError('Camera permission denied. Allow camera access and click Enable Camera.');
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setCameraError('No webcam device found. Connect a camera and try again.');
      } else {
        setCameraError('Unable to access camera. Check browser permissions and retry.');
      }
    }
  }, [stopStream]);

  const handleRunBiometricScan = useCallback(async () => {
    const videoEl = videoRef.current;
    if (!videoEl || !cameraFeedReady || scanning) return;

    const myScanToken = ++scanTokenRef.current;
    setScanning(true);
    setCameraError(null);
    setScanProgressPct(10);

    try {
      const mod = await ensureBiometricModels();
      if (scanTokenRef.current !== myScanToken) return;
      if (!mod) {
        setCameraError(
          'Biometric face recognition models failed to load. Check connection and try again.',
        );
        return;
      }

      const collected: number[][] = [];
      let multiFaceBlocked = false;
      let identityMismatchBlocked = false;
      let lastQualityIssue: string | null = null;

      for (let attempt = 0; attempt < MAX_SCAN_ATTEMPTS; attempt += 1) {
        if (scanTokenRef.current !== myScanToken) return;

        const canvas = extractVideoFrameCanvas(videoEl, 320, 240);
        if (canvas) {
          const res = await detectAndExtractFaces(canvas, mod, {withDescriptor: true});
          if (scanTokenRef.current !== myScanToken) return;

          if (!res.isBlank) {
            if (res.faceCount > 1) {
              multiFaceBlocked = true;
            } else if (res.faceCount === 1 && res.descriptors[0]?.length === 128) {
              const descriptor = quantizeFaceDescriptor(res.descriptors[0]);
              const consistency = evaluateMultiAngleConsistency(collected, descriptor);
              if (!consistency.consistent) {
                identityMismatchBlocked = true;
              } else {
                collected.push(descriptor);
                setScanProgressPct(Math.round((collected.length / TARGET_SCAN_SAMPLES) * 100));
                if (collected.length >= TARGET_SCAN_SAMPLES) {
                  break;
                }
              }
            } else if (res.qualityIssues.length > 0) {
              lastQualityIssue = res.qualityIssues[0];
            }
          } else {
            lastQualityIssue = 'Camera frame appears dark or covered.';
          }
        }

        await new Promise((resolve) => window.setTimeout(resolve, 240));
      }

      if (scanTokenRef.current !== myScanToken) return;

      if (collected.length < 2) {
        setCameraError(
          multiFaceBlocked
            ? 'Detected multiple faces in frame. Ensure only your face is visible and retry.'
            : identityMismatchBlocked
              ? 'Detected a different face during biometric scan. Only one person may register.'
              : lastQualityIssue ||
                'Could not capture a clear biometric signature. Look toward the camera in even lighting and retry.',
        );
        setScanProgressPct(0);
        return;
      }

      const centroid = computeDescriptorCentroid(collected) ?? collected[0];
      // Deduplicate into <= SELF_LEARN_MAX_ANCHORS compact anchor vectors
      const anchors: number[][] = [centroid];
      const latest = collected[collected.length - 1];
      if (anchors.length < SELF_LEARN_MAX_ANCHORS) {
        const diffCheck = evaluateMultiAngleConsistency([centroid], latest, 0.08);
        if (!diffCheck.consistent && latest) {
          anchors.push(latest);
        }
      }

      const approxKb = Math.max(0.9, anchors.length * 0.92).toFixed(1);
      setCaptureStatus({vectorCount: anchors.length, approxKb});
      onCaptured(null, centroid, anchors);
      stopStream();
    } finally {
      if (scanTokenRef.current === myScanToken) {
        setScanning(false);
      }
    }
  }, [cameraFeedReady, ensureBiometricModels, onCaptured, scanning, stopStream]);

  function handleRetake() {
    onClear();
    setCaptureStatus(null);
    setScanProgressPct(0);
    void startCamera();
  }

  return (
    <div
      data-testid="register-face-section"
      className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 sm:p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-slate-900">
            Biometric Face Verification {required ? '(Required)' : '(Optional during sign-up)'}
          </p>
          <p className="text-[11px] text-slate-600 mt-0.5">
            {required
              ? 'Look naturally at your camera. Only compact biometric vectors are saved — no photos or videos are stored.'
              : 'Optional during registration — required before starting any camera-enabled exam. Only compact biometric vectors are saved.'}
          </p>
        </div>
        {isCaptured && (
          <span className="text-[11px] font-medium text-emerald-700 shrink-0 whitespace-nowrap">
            Signature Ready
          </span>
        )}
      </div>

      {cameraError && (
        <div
          role="alert"
          className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2"
        >
          <AlertCircle className="h-3.5 w-3.5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{cameraError}</span>
        </div>
      )}

      {isCaptured ? (
        <div
          data-testid="face-capture-status"
          className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <ShieldCheck
              className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-emerald-950">
                Biometric face signature ready
              </p>
              <p className="text-[11px] text-emerald-800 font-mono tabular-nums">
                {captureStatus
                  ? `${captureStatus.vectorCount} compact anchor vector${captureStatus.vectorCount === 1 ? '' : 's'} · ~${captureStatus.approxKb} KB · Zero images stored`
                  : '128-D compact vector ready · Zero images stored'}
              </p>
              <p className="text-[11px] text-emerald-700">
                Adapts automatically during verified exams while anchored to your identity.
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="retake-face-btn"
            onClick={handleRetake}
            className="min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition-colors shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Rescan Face</span>
          </button>
        </div>
      ) : (
        <div className={`grid grid-cols-1 ${compact ? '' : 'sm:grid-cols-12'} gap-3 items-center`}>
          <div className={compact ? 'w-full' : 'sm:col-span-6'}>
            <div className="relative rounded-lg overflow-hidden border border-slate-300 bg-slate-900 aspect-4/3 flex items-center justify-center">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                aria-label="Live biometric face scan preview"
                className={`w-full h-full object-cover ${cameraFeedReady ? 'block' : 'hidden'}`}
              />
              {!cameraFeedReady && (
                <div className="text-center px-3 py-4 text-slate-300 space-y-1">
                  <Camera className="h-5 w-5 mx-auto text-slate-400" aria-hidden="true" />
                  <p className="text-[11px]">
                    {cameraChecking ? 'Starting camera...' : 'Camera preview off'}
                  </p>
                </div>
              )}
              {cameraFeedReady && scanning && (
                <div className="absolute inset-x-0 bottom-0 bg-slate-950/80 px-2.5 py-2 text-white space-y-1">
                  <div className="flex items-center justify-between text-[11px] font-medium">
                    <span>Extracting biometric signature...</span>
                    <span className="font-mono tabular-nums">{scanProgressPct}%</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-700 overflow-hidden">
                    <div
                      className="h-full bg-blue-500 transition-[width] duration-200"
                      style={{width: `${scanProgressPct}%`}}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className={`${compact ? 'w-full' : 'sm:col-span-6'} space-y-2.5`}>
            <ul className="space-y-1 text-[11px] text-slate-600">
              <li className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3 w-3 text-slate-400 shrink-0" aria-hidden="true" />
                <span>No specific poses or video recording required</span>
              </li>
              <li className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3 w-3 text-slate-400 shrink-0" aria-hidden="true" />
                <span>Frames are discarded immediately after vector extraction</span>
              </li>
              <li className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3 w-3 text-slate-400 shrink-0" aria-hidden="true" />
                <span>Self-learning refines accuracy during future exams</span>
              </li>
            </ul>

            <div className="flex flex-wrap gap-2">
              {!cameraFeedReady && (
                <button
                  type="button"
                  data-testid="enable-face-camera-btn"
                  disabled={cameraChecking}
                  onClick={() => void startCamera()}
                  className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-60 transition-colors"
                >
                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{cameraChecking ? 'Connecting...' : 'Enable Camera'}</span>
                </button>
              )}

              {!modelsLoading && !modelsReady && (
                <button
                  type="button"
                  data-testid="retry-capture-models-btn"
                  onClick={() => {
                    setCameraError(null);
                    void ensureBiometricModels(true).then((mod) => {
                      if (!mod) {
                        setCameraError(
                          'Biometric face recognition models could not be loaded. Refresh or check connection before registering.',
                        );
                      }
                    });
                  }}
                  className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-300 rounded-lg hover:bg-amber-100 transition-colors"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Retry Face Models</span>
                </button>
              )}

              <button
                type="button"
                data-testid="capture-face-btn"
                disabled={!cameraFeedReady || scanning || modelsLoading}
                onClick={() => void handleRunBiometricScan()}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 transition-colors"
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {modelsLoading
                    ? 'Loading Face Models...'
                    : scanning
                      ? 'Scanning Biometrics...'
                      : 'Scan Biometric Face'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
