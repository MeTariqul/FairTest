import {
  AlertTriangle,
  Bookmark,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Lock,
  Maximize2,
  RefreshCw,
  ShieldAlert,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {api} from '../../api/client';
import {useNetworkStatus} from '../../hooks/useNetworkStatus';
import {supabaseProjectHost} from '../../config/supabase';
import type {
  ActiveAttemptSession,
  BiometricProfile,
  Exam,
  StudentQuestion,
  User,
  ViolationType,
} from '../../types/index';
import {
  canBeginExamFromPreflight,
  computeClockCountdownSeconds,
  computeDescriptorCentroid,
  createInitialBiometricProfile,
  evaluateAnchoredFaceMatch,
  evaluateFaceGraceWindow,
  evaluateMultiAngleConsistency,
  evaluateSelfLearningUpdate,
  formatCountdown,
  formatDateTime,
  formatInternetStatusLabel,
  formatQuestionType,
  formatViolationLabel,
  hasLiveVideoFeed,
  isCameraViolationType,
  isFullscreenApiSupported,
  normalizeDescriptorList,
  normalizeProctoringConfig,
  quantizeFaceDescriptor,
  requestUserMediaWithFallback,
  SELF_LEARN_MAX_ANCHORS,
  shouldEnforceFullscreenGuard,
  type FaceGraceState,
} from '../../utils/examLogic';
import {
  canvasToBoundedJpeg,
  detectAndExtractFaces,
  extractVideoFrameCanvas,
  isBasicDetectorReady,
  isRecognitionPipelineReady,
  loadFaceModels,
  resetFaceModelsCache,
  type FaceApiModule,
} from '../../utils/faceCapture';
import {
  createInitialMouseMonitorState,
  evaluateMouseBehaviorWindow,
  loadActiveMouseBehaviorModel,
  type MouseMonitorState,
  type MouseSample,
} from '../../ml/mouseBehaviorModel';
import {
  getExtensionBlockerSnapshot,
  installWebpageExtensionBlocker,
  scanAndPurgeExtensions,
  subscribeExtensionBlocks,
  type ExtensionBlockEvent,
} from '../../security/extensionBlocker';
import {
  getExamIoGuardSnapshot,
  installExamIoAndConnectionGuard,
  subscribeExamIoGuard,
  type ExamIoGuardSnapshot,
} from '../../security/examIoGuard';
import {BrandLogo} from '../common/BrandLogo';

interface CameraWarningEntry {
  localId: string;
  type: ViolationType;
  detail: string;
  createdAtIso: string;
  hasFrame: boolean;
  syncState: 'saving' | 'saved' | 'queued';
  retentionDays?: number;
}

interface PendingWarningUpload {
  localId: string;
  attemptId: string;
  type: ViolationType;
  detail: string;
  frameBlob: Blob | null;
  createdAtIso: string;
}

type PreflightFaceStatus =
  | 'idle'
  | 'checking'
  | 'matched'
  | 'mismatch'
  | 'no_face'
  | 'multiple_faces'
  | 'missing_signature'
  | 'models_unavailable';

export function ExamRunner({
  exam,
  highContrastTimer = false,
  examFontSize = 'standard',
  confirmBeforeSubmit = true,
  showQuestionPalette = true,
  enforceIoLockdown = true,
  registeredFaceDescriptors = null,
  registeredBiometricProfile = null,
  onBiometricUpdated,
  onOpenProfile,
  onCancel,
  onCompleted,
}: {
  exam: Exam;
  highContrastTimer?: boolean;
  examFontSize?: 'standard' | 'large' | 'xlarge';
  confirmBeforeSubmit?: boolean;
  showQuestionPalette?: boolean;
  enforceIoLockdown?: boolean;
  registeredFaceDescriptors?: number[][] | null;
  registeredBiometricProfile?: BiometricProfile | null;
  onBiometricUpdated?: (updatedUser: User) => void;
  onOpenProfile?: () => void;
  onCancel: () => void;
  onCompleted: (attemptId: string) => void;
}) {
  const [stage, setStage] = useState<'preflight' | 'running'>('preflight');
  const [consentedCamera, setConsentedCamera] = useState(false);
  const [accessCode, setAccessCode] = useState('');
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const needsAccessCode = Boolean(
    exam.has_access_code && exam.my_attempt?.status !== 'in_progress',
  );

  const [session, setSession] = useState<ActiveAttemptSession | null>(null);
  const [questions, setQuestions] = useState<StudentQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [textAnswers, setTextAnswers] = useState<Record<string, string>>({});
  const [flaggedIds, setFlaggedIds] = useState<string[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState(0);

  const [violationCount, setViolationCount] = useState(0);
  const [maxViolations, setMaxViolations] = useState(exam.max_violations);
  const [warningNotice, setWarningNotice] = useState<{
    type: ViolationType;
    chancesLeft: number;
  } | null>(null);
  const [needsFullscreenPrompt, setNeedsFullscreenPrompt] = useState(false);

  const [webcamActive, setWebcamActive] = useState(false);
  const [webcamNotice, setWebcamNotice] = useState<string | null>(null);
  const [cameraChecking, setCameraChecking] = useState(false);
  const [cameraFeedReady, setCameraFeedReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [preflightFaceCheck, setPreflightFaceCheck] = useState<{
    status: PreflightFaceStatus;
    message: string;
    distance: number | null;
  }>({
    status: 'idle',
    message: 'Enable camera preview to verify your face identity.',
    distance: null,
  });
  const [inlineRegisteredDescriptors, setInlineRegisteredDescriptors] = useState<number[][] | null>(
    null,
  );
  const [registeringFace, setRegisteringFace] = useState(false);
  const [faceRegisterProgressPct, setFaceRegisterProgressPct] = useState(0);
  const [faceRegisterError, setFaceRegisterError] = useState<string | null>(null);
  const [lastSnapshotStatus, setLastSnapshotStatus] = useState<string>('Initializing local check');
  const [cameraWarningsLog, setCameraWarningsLog] = useState<CameraWarningEntry[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(showQuestionPalette);
  const networkStatus = useNetworkStatus(true, 15000);
  const [modelReloadTick, setModelReloadTick] = useState(0);
  const [queuedSyncCount, setQueuedSyncCount] = useState(0);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [extensionBlockCount, setExtensionBlockCount] = useState<number>(
    () => getExtensionBlockerSnapshot().blockedCount,
  );
  const [lastExtensionBlock, setLastExtensionBlock] = useState<ExtensionBlockEvent | null>(
    () => {
      const snap = getExtensionBlockerSnapshot();
      return snap.recentEvents[snap.recentEvents.length - 1] ?? null;
    },
  );
  const lastExtensionWarnAtRef = useRef<number>(0);
  const [ioGuardSnapshot, setIoGuardSnapshot] = useState<ExamIoGuardSnapshot>(() =>
    getExamIoGuardSnapshot(),
  );
  const [ioLogExpanded, setIoLogExpanded] = useState(false);
  const lastIoViolationAtRef = useRef<number>(0);

  const preflightVideoRef = useRef<HTMLVideoElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stageRef = useRef<'preflight' | 'running'>('preflight');
  const webcamActiveRef = useRef<boolean>(false);
  const cameraFeedReadyRef = useRef<boolean>(false);
  const cameraCheckTokenRef = useRef<number>(0);
  const lastBlurOrVisRef = useRef<number>(0);
  const lastCopyRef = useRef<number>(0);
  const attemptIdRef = useRef<string | null>(null);
  const finishedRef = useRef<boolean>(false);
  const autoSubmittingRef = useRef<boolean>(false);
  const targetEndMsRef = useRef<number>(0);
  const telemetryKeyRef = useRef<string>('');
  const eventSeqRef = useRef<number>(1);
  const faceGraceRef = useRef<FaceGraceState>({
    pendingType: null,
    startedAtMs: 0,
    lastUploadedAtMs: 0,
  });
  const faceApiRef = useRef<FaceApiModule | null>(null);
  const faceApiReadyRef = useRef<boolean>(false);
  const scanBusyRef = useRef<boolean>(false);
  const preflightScanBusyRef = useRef<boolean>(false);
  const lastLiveFrameBlobRef = useRef<Blob | null>(null);
  const lastLiveFrameCapturedMsRef = useRef<number>(0);
  const lastDisconnectWarnAtRef = useRef<number>(0);
  const pendingWarningsRef = useRef<PendingWarningUpload[]>([]);
  const flushingWarningsRef = useRef<boolean>(false);
  const mouseSamplesRef = useRef<MouseSample[]>([]);
  const lastMouseMoveRef = useRef<number>(0);
  const mouseMonitorRef = useRef<MouseMonitorState>(createInitialMouseMonitorState());
  const textSaveTimersRef = useRef<Record<string, number>>({});
  const textAnswersRef = useRef<Record<string, string>>({});
  const dirtyTextIdsRef = useRef<Set<string>>(new Set());
  const pendingOptionsRef = useRef<Record<string, number>>({});
  const announcedMilestonesRef = useRef<{fiveMin: boolean; oneMin: boolean}>({
    fiveMin: false,
    oneMin: false,
  });
  const selfLearnStreakRef = useRef<number>(0);
  const learnedInPreflightRef = useRef<boolean>(false);
  const learnedInSessionRef = useRef<boolean>(false);

  const rawProctoring = session?.proctoring_config ?? exam.proctoring_config;
  const proctoringConfig = useMemo(
    () => normalizeProctoringConfig(rawProctoring),
    [rawProctoring],
  );
  const rawDescriptorsSource =
    session?.registered_face_descriptors && session.registered_face_descriptors.length > 0
      ? session.registered_face_descriptors
      : session?.registered_face_descriptor
        ? session.registered_face_descriptor
        : registeredFaceDescriptors;
  const registeredDescriptors = useMemo(
    () => normalizeDescriptorList(rawDescriptorsSource),
    [rawDescriptorsSource],
  );
  const effectiveRegisteredDescriptors = useMemo(
    () =>
      inlineRegisteredDescriptors && inlineRegisteredDescriptors.length > 0
        ? inlineRegisteredDescriptors
        : registeredDescriptors,
    [inlineRegisteredDescriptors, registeredDescriptors],
  );
  const registeredDescriptorsRef = useRef<number[][]>(effectiveRegisteredDescriptors);
  registeredDescriptorsRef.current = effectiveRegisteredDescriptors;
  const derivedProfile = useMemo(
    () =>
      session?.registered_biometric_profile ??
      registeredBiometricProfile ??
      createInitialBiometricProfile(effectiveRegisteredDescriptors),
    [session?.registered_biometric_profile, registeredBiometricProfile, effectiveRegisteredDescriptors],
  );
  const biometricProfileRef = useRef<BiometricProfile | null>(derivedProfile);
  if (derivedProfile && !biometricProfileRef.current) {
    biometricProfileRef.current = derivedProfile;
  }
  const onBiometricUpdatedRef = useRef(onBiometricUpdated);
  onBiometricUpdatedRef.current = onBiometricUpdated;
  const registeredDescriptorsCount = effectiveRegisteredDescriptors.length;
  const faceRegistrationRequired = Boolean(exam.require_webcam);
  const hasRegisteredFace = registeredDescriptorsCount > 0;
  const identityMatchRequired = Boolean(exam.require_webcam && proctoringConfig.detect_face_match);
  const shouldMatchFace = Boolean(identityMatchRequired && hasRegisteredFace);
  const fullscreenSupported = isFullscreenApiSupported(
    typeof document !== 'undefined' ? document : null,
  );
  const effectiveFullscreenGuard = shouldEnforceFullscreenGuard(
    proctoringConfig,
    fullscreenSupported,
  );

  useEffect(() => {
    stageRef.current = stage;
  }, [stage]);

  useEffect(() => {
    webcamActiveRef.current = webcamActive;
  }, [webcamActive]);

  useEffect(() => {
    cameraFeedReadyRef.current = cameraFeedReady;
  }, [cameraFeedReady]);

  const maybeSelfLearnFromFrame = useCallback(
    (
      phase: 'preflight' | 'running',
      liveDescriptor: number[],
      meta: {score: number; boxRatio: number} | undefined,
    ) => {
      if (!meta || !biometricProfileRef.current) {
        selfLearnStreakRef.current = 0;
        return;
      }
      selfLearnStreakRef.current += 1;
      const alreadyUpdated =
        phase === 'preflight' ? learnedInPreflightRef.current : learnedInSessionRef.current;
      if (alreadyUpdated || selfLearnStreakRef.current < 3) {
        return;
      }
      const res = evaluateSelfLearningUpdate(biometricProfileRef.current, liveDescriptor, {
        score: meta.score,
        boxRatio: meta.boxRatio,
      });
      if (!res.updated || !res.nextProfile) return;

      biometricProfileRef.current = res.nextProfile;
      if (phase === 'preflight') {
        learnedInPreflightRef.current = true;
      } else {
        learnedInSessionRef.current = true;
      }
      void api
        .updateBiometricProfile(res.nextProfile)
        .then((saved) => {
          onBiometricUpdatedRef.current?.(saved.user);
        })
        .catch(() => {
          // Non-blocking adaptive persistence
        });
    },
    [],
  );

  const reserveTelemetry = useCallback(() => {
    const seq = eventSeqRef.current;
    eventSeqRef.current += 1;
    return {telemetryKey: telemetryKeyRef.current, seq};
  }, []);

  const stopCameraStream = useCallback(() => {
    cameraCheckTokenRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (preflightVideoRef.current) {
      preflightVideoRef.current.srcObject = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    lastLiveFrameBlobRef.current = null;
    setCameraChecking(false);
    setCameraFeedReady(false);
    setWebcamActive(false);
  }, []);

  const stopCameraAndFullscreen = useCallback(() => {
    stopCameraStream();
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }, [stopCameraStream]);

  useEffect(() => {
    return () => {
      Object.values(textSaveTimersRef.current).forEach((timerId) => window.clearTimeout(timerId));
      stopCameraAndFullscreen();
    };
  }, [stopCameraAndFullscreen]);

  const syncRemainingClock = useCallback((seconds: number) => {
    const safeSeconds = Math.max(0, Math.ceil(Number(seconds) || 0));
    targetEndMsRef.current = Date.now() + safeSeconds * 1000;
    setRemainingSeconds(safeSeconds);
  }, []);

  const finishAndGoToResult = useCallback(
    (attemptId: string) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      stopCameraAndFullscreen();
      onCompleted(attemptId);
    },
    [onCompleted, stopCameraAndFullscreen],
  );

  const refreshQueuedCount = useCallback(() => {
    const visibleWarningsCount = pendingWarningsRef.current.filter(
      (item) => item.type !== 'mouse_anomaly',
    ).length;
    const count =
      Object.keys(pendingOptionsRef.current).length +
      dirtyTextIdsRef.current.size +
      visibleWarningsCount;
    setQueuedSyncCount(count);
  }, []);

  const captureCurrentFrameBlob = useCallback(async (): Promise<Blob | null> => {
    const video = videoRef.current;
    if (!video || !webcamActiveRef.current || video.readyState < 2 || video.videoWidth === 0) {
      return null;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvasToBoundedJpeg(canvas);
  }, []);

  const appendOrUpdateCameraWarningLog = useCallback((entry: CameraWarningEntry) => {
    setCameraWarningsLog((prev) => {
      const existingIdx = prev.findIndex((item) => item.localId === entry.localId);
      if (existingIdx >= 0) {
        const copy = [...prev];
        copy[existingIdx] = entry;
        return copy;
      }
      return [entry, ...prev].slice(0, 25);
    });
  }, []);

  const dispatchWarningToServer = useCallback(
    async (
      attemptId: string,
      type: ViolationType,
      detail: string,
      frameBlob: Blob | null,
      localId: string,
      createdAtIso: string,
      trackInCameraLog: boolean,
    ) => {
      if (finishedRef.current) return;
      const isSilentViolation = type === 'mouse_anomaly';
      if (trackInCameraLog && !isSilentViolation) {
        appendOrUpdateCameraWarningLog({
          localId,
          type,
          detail,
          createdAtIso,
          hasFrame: Boolean(frameBlob),
          syncState: 'saving',
        });
      }

      const sendMetadataOnly = async () => {
        const res = await api.reportViolation(attemptId, type, detail, reserveTelemetry());
        if (!isSilentViolation) {
          setViolationCount(res.violation_count);
          setMaxViolations(res.max_violations);
          if (trackInCameraLog) {
            appendOrUpdateCameraWarningLog({
              localId,
              type,
              detail,
              createdAtIso,
              hasFrame: false,
              syncState: 'saved',
              retentionDays: res.retention_days ?? 30,
            });
          }
          if (!res.deduplicated) {
            setWarningNotice({type, chancesLeft: res.chances_left});
            setLiveAnnouncement(
              `Warning recorded: ${formatViolationLabel(type)}. ${res.chances_left} chances remaining.`,
            );
          }
          if (res.auto_submitted) {
            finishAndGoToResult(attemptId);
          }
        }
      };

      try {
        if (frameBlob && !isSilentViolation) {
          try {
            const frameRes = await api.uploadViolationFrame(
              attemptId,
              frameBlob,
              type,
              reserveTelemetry(),
              detail,
            );
            setViolationCount(frameRes.violation_count);
            setMaxViolations(frameRes.max_violations);
            if (trackInCameraLog) {
              appendOrUpdateCameraWarningLog({
                localId,
                type,
                detail,
                createdAtIso,
                hasFrame: true,
                syncState: 'saved',
                retentionDays: frameRes.retention_days ?? 30,
              });
            }
            if (!frameRes.deduplicated) {
              setWarningNotice({type, chancesLeft: frameRes.chances_left});
              setLiveAnnouncement(
                `Warning recorded: ${formatViolationLabel(type)}. ${frameRes.chances_left} chances remaining.`,
              );
            }
            if (frameRes.auto_submitted) {
              finishAndGoToResult(attemptId);
            }
            return;
          } catch (uploadErr) {
            const isNetworkFailure =
              !(uploadErr instanceof Error && 'status' in uploadErr) ||
              !navigator.onLine;
            if (isNetworkFailure) {
              throw uploadErr;
            }
            await sendMetadataOnly();
            return;
          }
        }
        await sendMetadataOnly();
      } catch (err) {
        const hasHttpStatus = err instanceof Error && 'status' in err;
        if (!hasHttpStatus || !navigator.onLine) {
          networkStatus.reportNetworkError();
          if (pendingWarningsRef.current.length < 30) {
            pendingWarningsRef.current.push({
              localId,
              attemptId,
              type,
              detail,
              frameBlob,
              createdAtIso,
            });
            refreshQueuedCount();
          }
          if (trackInCameraLog && !isSilentViolation) {
            appendOrUpdateCameraWarningLog({
              localId,
              type,
              detail,
              createdAtIso,
              hasFrame: Boolean(frameBlob),
              syncState: 'queued',
            });
          }
        }
      }
    },
    [
      appendOrUpdateCameraWarningLog,
      finishAndGoToResult,
      networkStatus,
      refreshQueuedCount,
      reserveTelemetry,
    ],
  );

  const triggerViolation = useCallback(
    async (type: ViolationType, detail: string) => {
      const attemptId = attemptIdRef.current;
      if (!attemptId || finishedRef.current) return;
      const isSilentViolation = type === 'mouse_anomaly';
      const frameBlob =
        !isSilentViolation && webcamActiveRef.current ? await captureCurrentFrameBlob() : null;
      const localId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
      const createdAtIso = new Date().toISOString();
      const trackInCameraLog =
        !isSilentViolation && (isCameraViolationType(type) || Boolean(frameBlob));
      await dispatchWarningToServer(
        attemptId,
        type,
        detail,
        frameBlob,
        localId,
        createdAtIso,
        trackInCameraLog,
      );
    },
    [captureCurrentFrameBlob, dispatchWarningToServer],
  );

  const triggerCameraDisconnectWarning = useCallback(
    async (reason: string) => {
      const attemptId = attemptIdRef.current;
      if (
        !attemptId ||
        finishedRef.current ||
        stageRef.current !== 'running' ||
        !exam.require_webcam ||
        !proctoringConfig.detect_no_face
      ) {
        return;
      }
      const now = Date.now();
      if (now - lastDisconnectWarnAtRef.current < 10_000) {
        return;
      }
      lastDisconnectWarnAtRef.current = now;
      const frameBlob = lastLiveFrameBlobRef.current;
      const localId = `cam-drop-${now}-${Math.random().toString(16).slice(2, 6)}`;
      await dispatchWarningToServer(
        attemptId,
        'no_face',
        reason,
        frameBlob,
        localId,
        new Date(now).toISOString(),
        true,
      );
    },
    [dispatchWarningToServer, exam.require_webcam, proctoringConfig.detect_no_face],
  );

  const requestAndVerifyCameraPreview = useCallback(async (): Promise<boolean> => {
    stopCameraStream();
    const token = ++cameraCheckTokenRef.current;
    setCameraChecking(true);
    setCameraFeedReady(false);
    setCameraError(null);
    setStartError(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraChecking(false);
      setCameraError('Camera access is not available in this browser environment.');
      return false;
    }

    try {
      const stream = await requestUserMediaWithFallback(navigator.mediaDevices, 640, 480);

      if (token !== cameraCheckTokenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }

      const videoTracks = stream.getVideoTracks();
      if (!videoTracks.some((t) => t.readyState === 'live')) {
        stream.getTracks().forEach((t) => t.stop());
        setCameraChecking(false);
        setCameraError('No active camera video stream was detected on this device.');
        return false;
      }

      const handleTrackEnded = () => {
        if (streamRef.current !== stream) return;
        const stillLive = stream.getVideoTracks().some((t) => t.readyState === 'live');
        if (!stillLive) {
          setCameraFeedReady(false);
          setWebcamActive(false);
          setLastSnapshotStatus('Camera feed interrupted');
          setCameraError('Camera feed stopped. Re-enable your camera preview to continue.');
          setWebcamNotice('Camera feed disconnected. Reconnect camera to resume monitoring.');
          if (stageRef.current === 'running' && !finishedRef.current) {
            void triggerCameraDisconnectWarning(
              'Camera feed disconnected or stopped during active exam',
            );
          }
        }
      };
      videoTracks.forEach((track) => {
        track.addEventListener('ended', handleTrackEnded);
        track.addEventListener('mute', handleTrackEnded);
      });

      streamRef.current = stream;
      const videoEl =
        stageRef.current === 'running' ? videoRef.current : preflightVideoRef.current;
      if (!videoEl) {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setCameraChecking(false);
        setCameraError('Camera preview container is not ready. Please try again.');
        return false;
      }

      videoEl.srcObject = stream;
      try {
        await videoEl.play();
      } catch {
        // play() may resolve asynchronously once metadata arrives
      }

      const feedVerified = await new Promise<boolean>((resolve) => {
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
          if (token !== cameraCheckTokenRef.current) {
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

      if (token !== cameraCheckTokenRef.current) {
        return false;
      }

      if (!feedVerified) {
        stream.getTracks().forEach((t) => t.stop());
        if (streamRef.current === stream) {
          streamRef.current = null;
        }
        videoEl.srcObject = null;
        setCameraChecking(false);
        setCameraFeedReady(false);
        setCameraError(
          'Camera connected, but no live video frames are displayed yet. Check your camera lens or device selection and retry.',
        );
        return false;
      }

      setCameraFeedReady(true);
      if (stageRef.current === 'running') {
        setWebcamActive(true);
        setWebcamNotice(null);
        setLastSnapshotStatus('Camera reconnected');
      }
      setCameraChecking(false);
      setCameraError(null);
      return true;
    } catch (err) {
      if (token !== cameraCheckTokenRef.current) {
        return false;
      }
      setCameraChecking(false);
      setCameraFeedReady(false);
      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setCameraError(
          'Camera permission was denied. Allow camera access in your browser settings and click Retry Camera.',
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setCameraError(
          'No webcam device was found. Connect a camera and click Retry Camera.',
        );
      } else {
        setCameraError(
          'Unable to start camera preview. Verify camera permissions and click Retry Camera.',
        );
      }
      return false;
    }
  }, [stopCameraStream, triggerCameraDisconnectWarning]);

  function handleConsentChange(checked: boolean) {
    setConsentedCamera(checked);
    setStartError(null);
    setFaceRegisterError(null);
    if (checked) {
      if (!cameraFeedReady && !cameraChecking) {
        void requestAndVerifyCameraPreview();
      }
    } else {
      stopCameraStream();
      setCameraError(null);
    }
  }

  const handlePreflightRegisterFace = useCallback(async () => {
    const videoEl = preflightVideoRef.current;
    if (!videoEl || !cameraFeedReady || registeringFace) return;

    setRegisteringFace(true);
    setFaceRegisterError(null);
    setStartError(null);
    setFaceRegisterProgressPct(10);

    try {
      let mod = faceApiRef.current;
      if (!isRecognitionPipelineReady(mod)) {
        mod = await loadFaceModels({withRecognition: true});
        faceApiRef.current = mod;
      }
      if (!isRecognitionPipelineReady(mod)) {
        setFaceRegisterError(
          'Biometric face recognition models could not load. Check your connection and retry.',
        );
        return;
      }

      const collected: number[][] = [];
      let multiFaceBlocked = false;
      let identityMismatchBlocked = false;
      let lastQualityIssue: string | null = null;

      for (let attempt = 0; attempt < 10; attempt += 1) {
        const currentVideo = preflightVideoRef.current;
        if (!currentVideo || !cameraFeedReadyRef.current) break;

        const canvas = extractVideoFrameCanvas(currentVideo, 320, 240);
        if (canvas) {
          const res = await detectAndExtractFaces(canvas, mod, {withDescriptor: true});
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
                setFaceRegisterProgressPct(Math.round((collected.length / 3) * 100));
                if (collected.length >= 3) break;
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

      if (collected.length < 2) {
        setFaceRegisterError(
          multiFaceBlocked
            ? 'Multiple faces detected. Ensure only your face is visible in the frame and retry.'
            : identityMismatchBlocked
              ? 'Detected a different face during capture. Keep only your face centered and retry.'
              : lastQualityIssue ||
                'Could not capture a clear biometric signature. Look toward the camera in even lighting and retry.',
        );
        return;
      }

      const centroid = computeDescriptorCentroid(collected) ?? collected[0];
      const anchors: number[][] = [centroid];
      const latest = collected[collected.length - 1];
      if (anchors.length < SELF_LEARN_MAX_ANCHORS && latest) {
        const diffCheck = evaluateMultiAngleConsistency([centroid], latest, 0.08);
        if (!diffCheck.consistent) {
          anchors.push(latest);
        }
      }

      const saved = await api.registerFace(null, centroid, anchors);
      const savedAnchors = saved.user.face_biometric_profile?.anchors;
      const effectiveAnchors =
        savedAnchors && savedAnchors.length > 0 ? savedAnchors : anchors;

      setInlineRegisteredDescriptors(effectiveAnchors);
      registeredDescriptorsRef.current = effectiveAnchors;
      biometricProfileRef.current =
        saved.user.face_biometric_profile ?? createInitialBiometricProfile(effectiveAnchors);
      onBiometricUpdatedRef.current?.(saved.user);
      setFaceRegisterError(null);
      setStartError(null);
      setPreflightFaceCheck({
        status: 'matched',
        message: 'Biometric face registered and verified for this exam.',
        distance: 0,
      });
    } catch (err) {
      setFaceRegisterError(
        err instanceof Error
          ? err.message
          : 'Unable to save biometric face registration right now.',
      );
    } finally {
      setRegisteringFace(false);
      setFaceRegisterProgressPct(0);
    }
  }, [cameraFeedReady, registeringFace]);

  async function handleBeginExam() {
    if (!networkStatus.isOnline) {
      const ok = await networkStatus.recheck();
      if (!ok) {
        setStartError(
          'An active internet connection to the server is required before starting this exam.',
        );
        return;
      }
    }
    if (exam.require_webcam && !consentedCamera) {
      setStartError('Please acknowledge the local webcam privacy notice before starting.');
      return;
    }
    if (exam.require_webcam) {
      const preflightEl = preflightVideoRef.current;
      const liveStream = streamRef.current;
      const hasLiveTrack = Boolean(
        liveStream?.getVideoTracks().some((t) => t.readyState === 'live'),
      );
      const feedShowing =
        cameraFeedReady &&
        Boolean(preflightEl) &&
        hasLiveVideoFeed({
          readyState: preflightEl?.readyState ?? 0,
          videoWidth: preflightEl?.videoWidth ?? 0,
          videoHeight: preflightEl?.videoHeight ?? 0,
          hasLiveTrack,
        });
      if (!feedShowing) {
        setCameraFeedReady(false);
        setStartError(
          'Exam will not start until your live camera feed is shown. Enable your camera preview above and wait for verification.',
        );
        return;
      }
      if (faceRegistrationRequired && !hasRegisteredFace) {
        setStartError(
          'Biometric face registration is required before starting a camera-enabled exam. Click "Register Face Now" above or capture your face in Profile & Settings.',
        );
        return;
      }
      if (identityMatchRequired && preflightFaceCheck.status !== 'matched') {
        setStartError(
          preflightFaceCheck.message ||
            'Your live face must match your registered student identity before starting this exam.',
        );
        return;
      }
    }
    if (needsAccessCode && !accessCode.trim()) {
      setStartError('Please enter the exam access code provided by your instructor.');
      return;
    }
    setStartError(null);
    setStarting(true);
    try {
      if (effectiveFullscreenGuard) {
        try {
          const docEl = document.documentElement as HTMLElement & {
            webkitRequestFullscreen?: () => Promise<void> | void;
          };
          if (docEl.requestFullscreen) {
            await docEl.requestFullscreen();
          } else if (docEl.webkitRequestFullscreen) {
            await docEl.webkitRequestFullscreen();
          }
        } catch {
          // Headless or iframe policies may decline fullscreen; allow continuing
        }
      }

      if (exam.require_webcam) {
        const stillLive = Boolean(
          streamRef.current?.getVideoTracks().some((t) => t.readyState === 'live'),
        );
        if (!stillLive) {
          setCameraFeedReady(false);
          throw new Error(
            'Camera feed stopped before exam launch. Please re-enable your camera preview.',
          );
        }
        setWebcamActive(true);
        setWebcamNotice(null);
      }

      const data = await api.startOrResumeExam(
        exam.id,
        exam.require_webcam ? consentedCamera : true,
        needsAccessCode ? accessCode.trim() : '',
      );
      attemptIdRef.current = data.attempt.id;
      telemetryKeyRef.current = data.attempt.telemetry_key;
      eventSeqRef.current = Math.max(1, data.attempt.next_event_seq || 1);
      faceGraceRef.current = {pendingType: null, startedAtMs: 0, lastUploadedAtMs: 0};
      finishedRef.current = false;
      autoSubmittingRef.current = false;
      setSession(data.attempt);
      setQuestions(data.questions);
      const parsedAnswers: Record<string, number> = {};
      for (const [qid, opt] of Object.entries(data.saved_answers || {})) {
        parsedAnswers[qid] = opt;
      }
      const parsedText: Record<string, string> = {};
      for (const [qid, txt] of Object.entries(data.saved_text_answers || {})) {
        parsedText[qid] = txt;
      }
      setAnswers(parsedAnswers);
      textAnswersRef.current = parsedText;
      dirtyTextIdsRef.current.clear();
      setTextAnswers(parsedText);
      syncRemainingClock(data.attempt.remaining_seconds);
      setViolationCount(data.attempt.violation_count);
      setMaxViolations(data.attempt.max_violations);
      setStage('running');
    } catch (err) {
      if (typeof document !== 'undefined' && document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
      if (!exam.require_webcam) {
        stopCameraAndFullscreen();
      } else if (!streamRef.current?.getVideoTracks().some((t) => t.readyState === 'live')) {
        stopCameraStream();
      }
      setStartError(err instanceof Error ? err.message : 'Unable to start exam');
    } finally {
      setStarting(false);
    }
  }

  useEffect(() => {
    if (stage === 'running' && webcamActive && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [stage, webcamActive]);

  const flushPendingWarnings = useCallback(async () => {
    if (flushingWarningsRef.current || finishedRef.current || pendingWarningsRef.current.length === 0) {
      return;
    }
    if (!navigator.onLine) return;
    flushingWarningsRef.current = true;
    try {
      while (pendingWarningsRef.current.length > 0 && !finishedRef.current) {
        const nextItem = pendingWarningsRef.current[0];
        const queuedDetail = `${nextItem.detail} (captured ${formatDateTime(nextItem.createdAtIso)}, synced on reconnect)`;
        try {
          if (nextItem.frameBlob) {
            const frameRes = await api.uploadViolationFrame(
              nextItem.attemptId,
              nextItem.frameBlob,
              nextItem.type,
              reserveTelemetry(),
              queuedDetail.slice(0, 200),
            );
            setViolationCount(frameRes.violation_count);
            setMaxViolations(frameRes.max_violations);
            appendOrUpdateCameraWarningLog({
              localId: nextItem.localId,
              type: nextItem.type,
              detail: nextItem.detail,
              createdAtIso: nextItem.createdAtIso,
              hasFrame: true,
              syncState: 'saved',
              retentionDays: frameRes.retention_days ?? 30,
            });
            pendingWarningsRef.current.shift();
            if (frameRes.auto_submitted) {
              finishAndGoToResult(nextItem.attemptId);
              break;
            }
          } else {
            const isSilentQueued = nextItem.type === 'mouse_anomaly';
            const res = await api.reportViolation(
              nextItem.attemptId,
              nextItem.type,
              queuedDetail.slice(0, 200),
              reserveTelemetry(),
            );
            if (!isSilentQueued) {
              setViolationCount(res.violation_count);
              setMaxViolations(res.max_violations);
              appendOrUpdateCameraWarningLog({
                localId: nextItem.localId,
                type: nextItem.type,
                detail: nextItem.detail,
                createdAtIso: nextItem.createdAtIso,
                hasFrame: false,
                syncState: 'saved',
                retentionDays: res.retention_days ?? 30,
              });
            }
            pendingWarningsRef.current.shift();
            if (!isSilentQueued && res.auto_submitted) {
              finishAndGoToResult(nextItem.attemptId);
              break;
            }
          }
        } catch (err) {
          const hasHttpStatus = err instanceof Error && 'status' in err;
          if (!hasHttpStatus || !navigator.onLine) {
            networkStatus.reportNetworkError();
            break;
          }
          // Server rejected permanently (e.g. attempt closed), drop from queue
          pendingWarningsRef.current.shift();
        }
      }
    } finally {
      flushingWarningsRef.current = false;
      refreshQueuedCount();
    }
  }, [
    appendOrUpdateCameraWarningLog,
    finishAndGoToResult,
    networkStatus,
    refreshQueuedCount,
    reserveTelemetry,
  ]);

  const flushAllDirtyTextAnswers = useCallback(async () => {
    const attemptId = attemptIdRef.current;
    if (!attemptId || finishedRef.current) return;
    const dirtyIds = Array.from(dirtyTextIdsRef.current);
    for (const qid of dirtyIds) {
      if (textSaveTimersRef.current[qid]) {
        window.clearTimeout(textSaveTimersRef.current[qid]);
        delete textSaveTimersRef.current[qid];
      }
      try {
        await api.saveTextAnswer(attemptId, qid, textAnswersRef.current[qid] ?? '');
        dirtyTextIdsRef.current.delete(qid);
      } catch {
        // Ignore transient failure during flush
      }
    }
    refreshQueuedCount();
  }, [refreshQueuedCount]);

  const flushPendingAnswers = useCallback(async () => {
    const attemptId = attemptIdRef.current;
    if (!attemptId || finishedRef.current) return;
    const optionEntries = Object.entries(pendingOptionsRef.current);
    for (const [qid, displayIdx] of optionEntries) {
      try {
        const res = await api.saveAnswer(attemptId, qid, displayIdx);
        if (pendingOptionsRef.current[qid] === displayIdx) {
          delete pendingOptionsRef.current[qid];
        }
        syncRemainingClock(res.remaining_seconds);
      } catch {
        // Retain queued answer for retry
      }
    }
    await flushAllDirtyTextAnswers();
    await flushPendingWarnings();
    refreshQueuedCount();
  }, [flushAllDirtyTextAnswers, flushPendingWarnings, refreshQueuedCount, syncRemainingClock]);

  useEffect(() => {
    if (stage === 'running' && networkStatus.isOnline) {
      void flushPendingAnswers();
    }
  }, [stage, networkStatus.isOnline, flushPendingAnswers]);

  useEffect(() => {
    if (stage !== 'running' || !session) return;
    if (targetEndMsRef.current <= 0) {
      syncRemainingClock(session.remaining_seconds);
    }

    const tickClock = () => {
      if (finishedRef.current) return;
      const next = computeClockCountdownSeconds(targetEndMsRef.current, Date.now());
      setRemainingSeconds(next);

      if (next <= 300 && next > 60 && !announcedMilestonesRef.current.fiveMin) {
        announcedMilestonesRef.current.fiveMin = true;
        setLiveAnnouncement('Five minutes remaining in this exam.');
      } else if (next <= 60 && next > 0 && !announcedMilestonesRef.current.oneMin) {
        announcedMilestonesRef.current.oneMin = true;
        setLiveAnnouncement('One minute remaining in this exam.');
      }

      if (next <= 0) {
        window.clearInterval(timer);
        if (!finishedRef.current && !autoSubmittingRef.current && attemptIdRef.current) {
          autoSubmittingRef.current = true;
          const aid = attemptIdRef.current;
          void flushPendingAnswers()
            .then(() => api.submitAttempt(aid))
            .then(() => finishAndGoToResult(aid))
            .catch(() => finishAndGoToResult(aid));
        }
      }
    };

    const timer = window.setInterval(tickClock, 1000);
    return () => window.clearInterval(timer);
  }, [stage, session, finishAndGoToResult, flushPendingAnswers, syncRemainingClock]);

  useEffect(() => {
    if (stage !== 'running' || !session) return;
    const cfg = normalizeProctoringConfig(session.proctoring_config ?? exam.proctoring_config);

    const handleVisibility = () => {
      if (document.hidden) {
        const now = Date.now();
        if (now - lastBlurOrVisRef.current > 1000) {
          lastBlurOrVisRef.current = now;
          triggerViolation('tab_switch', 'Browser tab hidden or switched away');
        }
      }
    };

    const handleBlur = () => {
      const now = Date.now();
      if (now - lastBlurOrVisRef.current > 1000) {
        lastBlurOrVisRef.current = now;
        triggerViolation('window_blur', 'Exam window lost focus');
      }
    };

    const handleFullscreen = () => {
      if (!document.fullscreenElement && !finishedRef.current) {
        setNeedsFullscreenPrompt(true);
        triggerViolation('exit_fullscreen', 'Exited mandatory fullscreen mode');
      }
    };

    const handleClipboard = (e: Event) => {
      e.preventDefault();
      const now = Date.now();
      if (now - lastCopyRef.current > 1000) {
        lastCopyRef.current = now;
        triggerViolation('copy_paste', `Blocked ${e.type} attempt`);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const blockedKey =
        (mod && ['c', 'v', 'x', 'u', 's', 'p'].includes(e.key.toLowerCase())) ||
        e.key === 'F12' ||
        e.key === 'PrintScreen';
      if (blockedKey) {
        e.preventDefault();
        const now = Date.now();
        if (now - lastCopyRef.current > 1000) {
          lastCopyRef.current = now;
          triggerViolation('copy_paste', `Blocked keyboard shortcut (${e.key})`);
        }
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      const now = Date.now();
      if (now - lastMouseMoveRef.current < 32) return;
      lastMouseMoveRef.current = now;
      mouseSamplesRef.current.push({t: now, x: e.clientX, y: e.clientY, kind: 'move'});
      if (mouseSamplesRef.current.length > 600) {
        mouseSamplesRef.current = mouseSamplesRef.current.slice(-450);
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      mouseSamplesRef.current.push({t: Date.now(), x: e.clientX, y: e.clientY, kind: 'click'});
    };

    const handleMouseLeave = (e: MouseEvent) => {
      mouseSamplesRef.current.push({t: Date.now(), x: e.clientX, y: e.clientY, kind: 'leave'});
    };

    const handleMouseEnter = (e: MouseEvent) => {
      mouseSamplesRef.current.push({t: Date.now(), x: e.clientX, y: e.clientY, kind: 'enter'});
    };

    const handleWheel = (e: WheelEvent) => {
      const now = Date.now();
      mouseSamplesRef.current.push({
        t: now,
        x: e.clientX,
        y: e.clientY,
        kind: 'scroll',
        deltaY: e.deltaY,
      });
    };

    const fullscreenGuardEnabled = shouldEnforceFullscreenGuard(
      cfg,
      isFullscreenApiSupported(typeof document !== 'undefined' ? document : null),
    );
    if (cfg.detect_tab_switch) {
      document.addEventListener('visibilitychange', handleVisibility);
      window.addEventListener('blur', handleBlur);
    }
    if (fullscreenGuardEnabled) {
      document.addEventListener('fullscreenchange', handleFullscreen);
    }
    if (cfg.detect_copy_paste) {
      document.addEventListener('copy', handleClipboard);
      document.addEventListener('cut', handleClipboard);
      document.addEventListener('paste', handleClipboard);
      document.addEventListener('contextmenu', handleClipboard);
      window.addEventListener('keydown', handleKeyDown);
    }

    let mouseEvalTimer: number | null = null;
    if (cfg.detect_mouse_behavior) {
      mouseSamplesRef.current = [];
      mouseMonitorRef.current = createInitialMouseMonitorState();
      const activeMouseModel = loadActiveMouseBehaviorModel();
      document.addEventListener('mousemove', handleMouseMove, {passive: true});
      document.addEventListener('mousedown', handleMouseDown, {passive: true});
      document.documentElement.addEventListener('mouseleave', handleMouseLeave);
      document.documentElement.addEventListener('mouseenter', handleMouseEnter);
      window.addEventListener('wheel', handleWheel, {passive: true});

      mouseEvalTimer = window.setInterval(() => {
        if (finishedRef.current) return;
        const now = Date.now();
        const cutoff = now - 10_000;
        mouseSamplesRef.current = mouseSamplesRef.current.filter((s) => s.t >= cutoff);
        const evaluation = evaluateMouseBehaviorWindow(
          mouseSamplesRef.current,
          mouseMonitorRef.current,
          now,
          {
            model: activeMouseModel,
            bounds: {
              width: window.innerWidth || 1440,
              height: window.innerHeight || 900,
            },
          },
        );
        mouseMonitorRef.current = evaluation.nextState;
        if (evaluation.triggerViolation && evaluation.detail) {
          void triggerViolation('mouse_anomaly', evaluation.detail);
        }
      }, 2500);
    }

    installWebpageExtensionBlocker();
    scanAndPurgeExtensions();
    const unsubscribeExtensions = subscribeExtensionBlocks((evt) => {
      const snap = getExtensionBlockerSnapshot();
      setExtensionBlockCount(snap.blockedCount);
      setLastExtensionBlock(evt);
      if (finishedRef.current) return;
      const now = Date.now();
      if (cfg.detect_copy_paste && now - lastExtensionWarnAtRef.current > 4000) {
        lastExtensionWarnAtRef.current = now;
        void triggerViolation(
          'copy_paste',
          `[Extension Blocked] ${evt.reason} (${evt.target})`,
        );
      }
    });

    const cleanupIoGuard = enforceIoLockdown
      ? installExamIoAndConnectionGuard({
          allowedHosts: supabaseProjectHost ? [supabaseProjectHost] : [],
          onFlaggedEvent: (evt) => {
            if (finishedRef.current) return;
            const now = Date.now();
            if (now - lastIoViolationAtRef.current > 3500) {
              lastIoViolationAtRef.current = now;
              void triggerViolation(
                'network_io',
                `[${evt.category}] ${evt.summary} (${evt.target})`,
              );
            }
          },
        })
      : () => {};
    setIoGuardSnapshot(getExamIoGuardSnapshot());
    const unsubscribeIoGuard = enforceIoLockdown
      ? subscribeExamIoGuard((_evt, snap) => {
          setIoGuardSnapshot(snap);
        })
      : () => {};

    return () => {
      unsubscribeIoGuard();
      cleanupIoGuard();
      setIoGuardSnapshot(getExamIoGuardSnapshot());
      unsubscribeExtensions();
      if (cfg.detect_tab_switch) {
        document.removeEventListener('visibilitychange', handleVisibility);
        window.removeEventListener('blur', handleBlur);
      }
      if (fullscreenGuardEnabled) {
        document.removeEventListener('fullscreenchange', handleFullscreen);
      }
      if (cfg.detect_copy_paste) {
        document.removeEventListener('copy', handleClipboard);
        document.removeEventListener('cut', handleClipboard);
        document.removeEventListener('paste', handleClipboard);
        document.removeEventListener('contextmenu', handleClipboard);
        window.removeEventListener('keydown', handleKeyDown);
      }
      if (cfg.detect_mouse_behavior) {
        if (mouseEvalTimer !== null) {
          window.clearInterval(mouseEvalTimer);
        }
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mousedown', handleMouseDown);
        document.documentElement.removeEventListener('mouseleave', handleMouseLeave);
        document.documentElement.removeEventListener('mouseenter', handleMouseEnter);
        window.removeEventListener('wheel', handleWheel);
      }
    };
  }, [stage, session, exam.proctoring_config, triggerViolation]);

  useEffect(() => {
    if (stage !== 'preflight') return;
    installWebpageExtensionBlocker();
    scanAndPurgeExtensions();
    const snap = getExtensionBlockerSnapshot();
    setExtensionBlockCount(snap.blockedCount);
    setLastExtensionBlock(snap.recentEvents[snap.recentEvents.length - 1] ?? null);
    return subscribeExtensionBlocks((evt) => {
      setExtensionBlockCount(getExtensionBlockerSnapshot().blockedCount);
      setLastExtensionBlock(evt);
    });
  }, [stage]);

  useEffect(() => {
    if (stage !== 'running' || !session) return;
    const hb = window.setInterval(async () => {
      const aid = attemptIdRef.current;
      if (!aid || finishedRef.current) return;
      try {
        await flushPendingAnswers();
        const res = await api.heartbeatAttempt(aid);
        syncRemainingClock(res.remaining_seconds);
        if (res.status !== 'in_progress') {
          finishAndGoToResult(aid);
        }
      } catch {
        networkStatus.reportNetworkError();
      }
    }, 30000);
    return () => window.clearInterval(hb);
  }, [stage, session, finishAndGoToResult, flushPendingAnswers, networkStatus, syncRemainingClock]);

  // Preload face verification models as soon as preflight mounts, before camera consent/activation
  useEffect(() => {
    if (stage !== 'preflight' || !exam.require_webcam) return;
    let cancelled = false;
    const needRecognitionModels = identityMatchRequired || !hasRegisteredFace;
    const alreadyReady = needRecognitionModels
      ? isRecognitionPipelineReady(faceApiRef.current)
      : isBasicDetectorReady(faceApiRef.current);
    if (alreadyReady && modelReloadTick === 0) return;

    loadFaceModels({
      withRecognition: needRecognitionModels,
      forceReload: modelReloadTick > 0,
    })
      .then((mod) => {
        if (cancelled) return;
        faceApiRef.current = mod;
        const ready = needRecognitionModels
          ? isRecognitionPipelineReady(mod)
          : isBasicDetectorReady(mod);
        if (!ready && cameraFeedReadyRef.current) {
          setPreflightFaceCheck({
            status: 'models_unavailable',
            message:
              'Biometric face verification models timed out or failed to load. Check your connection and retry.',
            distance: null,
          });
        }
      })
      .catch(() => {
        // Handled by preflight scan retry state
      });

    return () => {
      cancelled = true;
    };
  }, [stage, exam.require_webcam, identityMatchRequired, hasRegisteredFace, modelReloadTick]);

  useEffect(() => {
    if (stage !== 'preflight' || !exam.require_webcam) return;
    const updateFaceCheck = (next: {
      status: PreflightFaceStatus;
      message: string;
      distance: number | null;
    }) => {
      setPreflightFaceCheck((prev) =>
        prev.status === next.status &&
        prev.message === next.message &&
        prev.distance === next.distance
          ? prev
          : next,
      );
    };

    if (!cameraFeedReady) {
      updateFaceCheck({
        status: 'idle',
        message: 'Enable camera preview to verify your face identity.',
        distance: null,
      });
      return;
    }
    if (faceRegistrationRequired && registeredDescriptorsCount === 0) {
      updateFaceCheck({
        status: 'missing_signature',
        message:
          'Biometric face registration is required before starting this camera-enabled exam. Click "Register Face Now" using your live preview.',
        distance: null,
      });
      return;
    }

    let cancelled = false;
    const initialReady = identityMatchRequired
      ? isRecognitionPipelineReady(faceApiRef.current)
      : isBasicDetectorReady(faceApiRef.current);
    updateFaceCheck({
      status: 'checking',
      message: initialReady
        ? 'Checking live camera frame for face verification...'
        : identityMatchRequired
          ? 'Loading biometric face verification models...'
          : 'Loading camera face detection models...',
      distance: null,
    });

    const runPreflightFaceCheck = async () => {
      if (cancelled || preflightScanBusyRef.current) return;
      const video = preflightVideoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) return;

      preflightScanBusyRef.current = true;
      try {
        let mod = faceApiRef.current;
        const needLoad = identityMatchRequired
          ? !isRecognitionPipelineReady(mod)
          : !isBasicDetectorReady(mod);
        if (needLoad) {
          mod = await loadFaceModels({withRecognition: identityMatchRequired});
          if (cancelled) return;
          faceApiRef.current = mod;
        }

        const nowReady = identityMatchRequired
          ? isRecognitionPipelineReady(mod)
          : isBasicDetectorReady(mod);
        if (!nowReady) {
          updateFaceCheck({
            status: 'models_unavailable',
            message:
              'Biometric face verification models timed out or could not load. Check your connection and retry.',
            distance: null,
          });
          return;
        }

        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 240;
        const ctx = canvas.getContext('2d', {willReadFrequently: true});
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        const scan = await detectAndExtractFaces(canvas, mod, {
          withDescriptor: identityMatchRequired,
        });
        if (cancelled) return;

        if (scan.isBlank || scan.faceCount === 0) {
          selfLearnStreakRef.current = 0;
          updateFaceCheck({
            status: 'no_face',
            message:
              scan.qualityIssues[0] ||
              'No clear face detected. Position only your face in the center with even lighting.',
            distance: null,
          });
          return;
        }

        if (scan.faceCount > 1) {
          selfLearnStreakRef.current = 0;
          updateFaceCheck({
            status: 'multiple_faces',
            message: `Detected ${scan.faceCount} faces. Only the registered student may appear in frame.`,
            distance: null,
          });
          return;
        }

        if (identityMatchRequired) {
          const liveDescriptor = scan.descriptors[0];
          if (!liveDescriptor || liveDescriptor.length !== 128) {
            selfLearnStreakRef.current = 0;
            updateFaceCheck({
              status: 'no_face',
              message: 'Look directly toward the camera so facial landmarks can be verified.',
              distance: null,
            });
            return;
          }
          const match = evaluateAnchoredFaceMatch(
            biometricProfileRef.current ?? registeredDescriptorsRef.current,
            liveDescriptor,
          );
          if (!match.evaluated || !match.matched) {
            selfLearnStreakRef.current = 0;
            updateFaceCheck({
              status: 'mismatch',
              message: `Face mismatch detected (distance ${match.distance?.toFixed(2) ?? '1.00'}). This face does not match the registered student account.`,
              distance: match.distance,
            });
            return;
          }
          maybeSelfLearnFromFrame('preflight', liveDescriptor, scan.detectionsMeta[0]);
          updateFaceCheck({
            status: 'matched',
            message: `Identity verified against registered face (distance ${match.distance?.toFixed(2) ?? '0.00'})`,
            distance: match.distance,
          });
          return;
        }

        updateFaceCheck({
          status: 'matched',
          message: 'Single face verified in camera preview.',
          distance: null,
        });
      } catch {
        if (!cancelled) {
          updateFaceCheck({
            status: 'checking',
            message: 'Checking live camera frame...',
            distance: null,
          });
        }
      } finally {
        preflightScanBusyRef.current = false;
      }
    };

    void runPreflightFaceCheck();
    const timerId = window.setInterval(() => {
      void runPreflightFaceCheck();
    }, 750);

    return () => {
      cancelled = true;
      window.clearInterval(timerId);
    };
  }, [
    stage,
    exam.require_webcam,
    cameraFeedReady,
    faceRegistrationRequired,
    identityMatchRequired,
    registeredDescriptorsCount,
    modelReloadTick,
    maybeSelfLearnFromFrame,
  ]);

  useEffect(() => {
    if (stage !== 'running' || !webcamActive) return;
    let cancelled = false;
    loadFaceModels({withRecognition: shouldMatchFace})
      .then((faceapi) => {
        if (!cancelled) {
          faceApiRef.current = faceapi;
          faceApiReadyRef.current = shouldMatchFace
            ? isRecognitionPipelineReady(faceapi)
            : isBasicDetectorReady(faceapi);
          setLastSnapshotStatus(
            faceApiReadyRef.current
              ? shouldMatchFace
                ? `Biometric face matcher active (${registeredDescriptorsCount} angle${registeredDescriptorsCount === 1 ? '' : 's'})`
                : 'Local detector active'
              : shouldMatchFace
                ? 'Retrying biometric matcher...'
                : 'Local fallback detector active',
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          faceApiReadyRef.current = false;
          setLastSnapshotStatus(
            shouldMatchFace ? 'Biometric matcher unavailable' : 'Local fallback detector active',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [stage, webcamActive, shouldMatchFace, registeredDescriptorsCount]);

  const scanLocalWebcamFrame = useCallback(async () => {
    const video = videoRef.current;
    const attemptId = attemptIdRef.current;
    if (!video || !attemptId || !webcamActive || finishedRef.current || scanBusyRef.current) return;

    const hasLiveTrack = Boolean(
      streamRef.current?.getVideoTracks().some((t) => t.readyState === 'live'),
    );
    if (!hasLiveTrack) {
      setWebcamActive(false);
      setCameraFeedReady(false);
      setLastSnapshotStatus('Camera feed interrupted');
      setWebcamNotice('Camera feed disconnected. Reconnect camera below.');
      void triggerCameraDisconnectWarning(
        'Camera feed disconnected or stopped during active exam',
      );
      return;
    }

    if (video.readyState < 2 || video.videoWidth === 0) return;

    scanBusyRef.current = true;
    try {
      if (shouldMatchFace && !isRecognitionPipelineReady(faceApiRef.current)) {
        const reloaded = await loadFaceModels({withRecognition: true});
        faceApiRef.current = reloaded;
        faceApiReadyRef.current = isRecognitionPipelineReady(reloaded);
        if (!faceApiReadyRef.current) {
          setLastSnapshotStatus('Loading biometric face matcher...');
          return;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 240;
      const ctx = canvas.getContext('2d', {willReadFrequently: true});
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const nowMs = Date.now();
      if (nowMs - lastLiveFrameCapturedMsRef.current >= 1500) {
        lastLiveFrameCapturedMsRef.current = nowMs;
        void canvasToBoundedJpeg(canvas).then((blob) => {
          if (blob && !finishedRef.current) {
            lastLiveFrameBlobRef.current = blob;
          }
        });
      }

      const scan = await detectAndExtractFaces(canvas, faceApiRef.current, {
        withDescriptor: shouldMatchFace,
      });
      const faceCount = scan.faceCount;

      const currentRegistered = registeredDescriptorsRef.current;
      const matchResult =
        shouldMatchFace && faceCount === 1 && scan.descriptors[0]?.length === 128
          ? evaluateAnchoredFaceMatch(
              biometricProfileRef.current ?? currentRegistered,
              scan.descriptors[0],
            )
          : {evaluated: false, matched: true, distance: null};

      if (shouldMatchFace && faceCount === 1 && matchResult.evaluated && matchResult.matched && scan.descriptors[0]?.length === 128) {
        maybeSelfLearnFromFrame('running', scan.descriptors[0], scan.detectionsMeta[0]);
      } else {
        selfLearnStreakRef.current = 0;
      }

      const templateCount =
        (biometricProfileRef.current?.anchors.length ?? 0) +
        (biometricProfileRef.current?.adapted.length ?? 0);
      const angleSuffix = templateCount > 1 ? ` · ${templateCount} templates` : '';

      if (faceCount === 0) {
        setLastSnapshotStatus(
          proctoringConfig.detect_no_face
            ? 'Warning: No face detected'
            : '0 faces (detector off)',
        );
      } else if (faceCount > 1) {
        setLastSnapshotStatus(
          proctoringConfig.detect_multiple_faces
            ? `Warning: ${faceCount} faces detected`
            : `${faceCount} faces (detector off)`,
        );
      } else if (matchResult.evaluated) {
        setLastSnapshotStatus(
          matchResult.matched
            ? `Face matched (dist ${matchResult.distance?.toFixed(2) ?? '0.00'}${angleSuffix})`
            : `Warning: Face mismatch (dist ${matchResult.distance?.toFixed(2) ?? '1.00'})`,
        );
      } else if (shouldMatchFace) {
        setLastSnapshotStatus('Face unclear — center face toward camera');
      } else if (
        proctoringConfig.detect_face_match &&
        exam.require_webcam &&
        currentRegistered.length === 0
      ) {
        setLastSnapshotStatus('1 face detected (no reference signature)');
      } else {
        setLastSnapshotStatus('1 face verified locally');
      }

      const {nextState, triggerViolation: frameViolation} = evaluateFaceGraceWindow(
        faceCount,
        Date.now(),
        faceGraceRef.current,
        2000,
        10000,
        {
          detectNoFace: proctoringConfig.detect_no_face,
          detectMultipleFaces: proctoringConfig.detect_multiple_faces,
          detectFaceMatch: shouldMatchFace && matchResult.evaluated,
          faceMatched: matchResult.evaluated ? matchResult.matched : null,
        },
      );
      faceGraceRef.current = nextState;

      // Normal frames stay local; ONLY confirmed camera warning frames are captured & stored
      if (!frameViolation) {
        return;
      }

      const frameBlob = await canvasToBoundedJpeg(canvas);
      const detail =
        frameViolation === 'face_mismatch'
          ? `Camera feed warning: live face did not match registered face (dist ${matchResult.distance?.toFixed(2) ?? 'n/a'})`
          : frameViolation === 'no_face'
            ? 'Camera feed warning: 0 faces detected beyond grace period'
            : `Camera feed warning: ${faceCount} faces detected beyond grace period`;
      const localId = `cam-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;

      await dispatchWarningToServer(
        attemptId,
        frameViolation,
        detail,
        frameBlob,
        localId,
        new Date().toISOString(),
        true,
      );
    } catch {
      // Detector error fallback safely yields until next tick
    } finally {
      scanBusyRef.current = false;
    }
  }, [
    dispatchWarningToServer,
    exam.require_webcam,
    maybeSelfLearnFromFrame,
    proctoringConfig.detect_face_match,
    proctoringConfig.detect_multiple_faces,
    proctoringConfig.detect_no_face,
    shouldMatchFace,
    triggerCameraDisconnectWarning,
    webcamActive,
  ]);

  useEffect(() => {
    if (stage !== 'running' || !webcamActive) return;
    const interval = window.setInterval(() => {
      void scanLocalWebcamFrame();
    }, 750);
    return () => {
      window.clearInterval(interval);
    };
  }, [stage, webcamActive, scanLocalWebcamFrame]);

  const handleSelectOption = useCallback(
    async (questionId: string, displayIndex: number) => {
      if (!session || finishedRef.current) return;
      setAnswers((prev) => ({...prev, [questionId]: displayIndex}));
      try {
        const res = await api.saveAnswer(session.id, questionId, displayIndex);
        delete pendingOptionsRef.current[questionId];
        refreshQueuedCount();
        syncRemainingClock(res.remaining_seconds);
      } catch {
        // Queue locally so reconnecting flushes automatically
        pendingOptionsRef.current[questionId] = displayIndex;
        refreshQueuedCount();
        networkStatus.reportNetworkError();
      }
    },
    [networkStatus, refreshQueuedCount, session, syncRemainingClock],
  );

  function handleTextChange(questionId: string, value: string) {
    if (!session || finishedRef.current) return;
    textAnswersRef.current = {...textAnswersRef.current, [questionId]: value};
    dirtyTextIdsRef.current.add(questionId);
    refreshQueuedCount();
    setTextAnswers((prev) => ({...prev, [questionId]: value}));
    if (textSaveTimersRef.current[questionId]) {
      window.clearTimeout(textSaveTimersRef.current[questionId]);
    }
    textSaveTimersRef.current[questionId] = window.setTimeout(async () => {
      delete textSaveTimersRef.current[questionId];
      try {
        const latestVal = textAnswersRef.current[questionId] ?? value;
        const res = await api.saveTextAnswer(session.id, questionId, latestVal);
        if ((textAnswersRef.current[questionId] ?? '') === latestVal) {
          dirtyTextIdsRef.current.delete(questionId);
          refreshQueuedCount();
        }
        syncRemainingClock(res.remaining_seconds);
      } catch {
        refreshQueuedCount();
        networkStatus.reportNetworkError();
      }
    }, 350);
  }

  const flushTextAnswer = useCallback(
    async (questionId: string) => {
      if (!session || finishedRef.current) return;
      const q = questions.find((item) => item.id === questionId);
      if (!q || q.question_type !== 'short_answer') return;
      if (textSaveTimersRef.current[questionId]) {
        window.clearTimeout(textSaveTimersRef.current[questionId]);
        delete textSaveTimersRef.current[questionId];
      }
      if (!dirtyTextIdsRef.current.has(questionId)) return;
      const latestVal = textAnswersRef.current[questionId] ?? '';
      try {
        const res = await api.saveTextAnswer(session.id, questionId, latestVal);
        if ((textAnswersRef.current[questionId] ?? '') === latestVal) {
          dirtyTextIdsRef.current.delete(questionId);
          refreshQueuedCount();
        }
        syncRemainingClock(res.remaining_seconds);
      } catch {
        // Keep in dirty set for next reconnect flush
      }
    },
    [questions, refreshQueuedCount, session, syncRemainingClock],
  );

  const navigateToQuestion = useCallback(
    async (targetIdx: number) => {
      const activeQ = questions[currentIdx];
      if (activeQ && activeQ.question_type === 'short_answer') {
        await flushTextAnswer(activeQ.id);
      }
      setCurrentIdx(targetIdx);
    },
    [currentIdx, flushTextAnswer, questions],
  );

  useEffect(() => {
    if (stage !== 'running' || !session) return;
    const onShortcutKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName ?? '';
      const isEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable);
      if (isEditable) return;

      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        void navigateToQuestion(Math.max(0, currentIdx - 1));
        return;
      }
      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        void navigateToQuestion(Math.min(questions.length - 1, currentIdx + 1));
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && ['1', '2', '3', '4'].includes(e.key)) {
        const activeQ = questions[currentIdx];
        if (!activeQ || activeQ.question_type === 'short_answer') return;
        const optIdx = Number(e.key) - 1;
        if (optIdx >= 0 && optIdx < activeQ.options.length) {
          e.preventDefault();
          void handleSelectOption(activeQ.id, optIdx);
        }
      }
    };
    window.addEventListener('keydown', onShortcutKeyDown);
    return () => window.removeEventListener('keydown', onShortcutKeyDown);
  }, [stage, session, currentIdx, questions, navigateToQuestion, handleSelectOption]);

  async function handleOpenSubmitConfirm() {
    const activeQ = questions[currentIdx];
    if (activeQ && activeQ.question_type === 'short_answer') {
      await flushTextAnswer(activeQ.id);
    }
    const localUnanswered = questions.filter((q) => !isQuestionAnswered(q)).length;
    if (!confirmBeforeSubmit && localUnanswered === 0 && flaggedIds.length === 0) {
      await handleManualSubmit();
      return;
    }
    setConfirmSubmit(true);
  }

  async function handleManualSubmit() {
    if (!session || submitting || finishedRef.current) return;
    setSubmitting(true);
    try {
      await flushPendingAnswers();
      await api.submitAttempt(session.id);
      finishAndGoToResult(session.id);
    } catch (err) {
      setSubmitting(false);
      setConfirmSubmit(false);
      setStartError(err instanceof Error ? err.message : 'Submit failed');
    }
  }

  async function handleReturnFullscreen() {
    setNeedsFullscreenPrompt(false);
    try {
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // ignore if restricted
    }
  }

  function isQuestionAnswered(q: StudentQuestion): boolean {
    if (q.question_type === 'short_answer') {
      return (textAnswers[q.id] ?? '').trim().length > 0;
    }
    return answers[q.id] !== undefined;
  }

  function toggleFlag(questionId: string) {
    setFlaggedIds((prev) =>
      prev.includes(questionId) ? prev.filter((id) => id !== questionId) : [...prev, questionId],
    );
  }

  const internetSummary = formatInternetStatusLabel({
    browserOnline: networkStatus.browserOnline,
    serverReachable: networkStatus.serverReachable,
    latencyMs: networkStatus.latencyMs,
    checking: networkStatus.checking,
  });

  if (stage === 'preflight') {
    return (
      <div className="min-h-dvh bg-slate-50 flex items-center justify-center px-4 sm:px-6 py-8 sm:py-10">
        <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-4 sm:p-8 space-y-6">
          <div className="border-b border-slate-200 pb-5 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <BrandLogo size="sm" />
              <p className="text-xs font-medium text-slate-500">Pre-Exam Integrity Check</p>
            </div>
            <h1 className="font-display text-2xl font-bold text-slate-900">{exam.title}</h1>
            <p className="text-sm text-slate-600 mt-2">{exam.description}</p>
            <p className="text-xs text-slate-500 mt-3 font-mono tabular-nums">
              {exam.duration_minutes} min · {exam.effective_question_count ?? exam.question_count}{' '}
              Questions · Max {exam.max_violations} Warnings ·{' '}
              {exam.require_webcam ? 'Camera Mandatory' : 'Camera Optional (Not required)'}
              {exam.has_access_code ? ' · Access Code Required' : ''}
            </p>
          </div>

          <div className="space-y-3 text-sm text-slate-700">
            <h2 className="text-sm font-semibold text-slate-900">Monitoring Rules &amp; Privacy Notice</h2>
            <ul className="space-y-2 text-sm text-slate-600 list-disc pl-5">
              <li>
                The countdown timer is verified by the server. Refreshing the page preserves your
                elapsed time and saved answers.
              </li>
              <li>
                Questions and MCQ choices are presented in a unique shuffled order for your attempt.
              </li>
              {(proctoringConfig.detect_tab_switch ||
                proctoringConfig.detect_fullscreen_exit ||
                proctoringConfig.detect_copy_paste) && (
                <li>
                  Active browser checks:{' '}
                  {[
                    proctoringConfig.detect_tab_switch ? 'tab/focus changes' : null,
                    proctoringConfig.detect_fullscreen_exit ? 'fullscreen exits' : null,
                    proctoringConfig.detect_copy_paste ? 'copy/paste shortcuts' : null,
                  ]
                    .filter(Boolean)
                    .join(', ')}{' '}
                  record a proctoring warning. Flagged moments are saved on the server for{' '}
                  <span className="font-semibold text-slate-900">30 days</span> before automatic
                  deletion.
                </li>
              )}
              <li>
                Reaching <span className="font-semibold text-slate-900">{exam.max_violations} warnings</span>{' '}
                submits your exam automatically with your current saved answers.
              </li>
              {exam.require_webcam ? (
                <li>
                  Face verification runs locally in your browser. Normal frames stay on your device
                  and are discarded; active camera checks (
                  {[
                    proctoringConfig.detect_face_match ? 'identity match against registered face' : null,
                    proctoringConfig.detect_no_face ? 'missing face / feed drop' : null,
                    proctoringConfig.detect_multiple_faces ? 'multiple faces' : null,
                  ]
                    .filter(Boolean)
                    .join(', ') || 'preview only'}
                  ) capture and store warning frames for 30 days.
                </li>
              ) : (
                <li>
                  Camera monitoring is optional and turned off by your instructor for this exam.
                </li>
              )}
              <li>
                Browser extensions, floating overlays, AI/grammar assistants, and external script
                injections are actively blocked on this webpage.
              </li>
              <li>
                All browser and device I/O events are monitored during the active exam, and outbound
                connections are restricted exclusively to FairTest exam servers.
              </li>
              {!exam.results_published && (
                <li>
                  Scores for this assessment are held until your instructor finishes reviewing and
                  publishes results.
                </li>
              )}
            </ul>
          </div>

          {extensionBlockCount > 0 && (
            <div
              role="alert"
              data-testid="extension-guard-banner"
              className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 space-y-1"
            >
              <p className="font-semibold">
                Browser Extension Guard neutralized {extensionBlockCount} extension injection
                {extensionBlockCount === 1 ? '' : 's'}
              </p>
              <p className="text-amber-800">
                {lastExtensionBlock
                  ? `${lastExtensionBlock.reason}. Disable browser extensions before starting to prevent automatic exam flags.`
                  : 'Disable third-party browser extensions before starting this exam.'}
              </p>
            </div>
          )}

          {needsAccessCode && (
            <div>
              <label htmlFor="preflight-access-code" className="block text-xs font-medium text-slate-700 mb-1">
                Instructor Access Code
              </label>
              <input
                id="preflight-access-code"
                type="text"
                value={accessCode}
                onChange={(e) => setAccessCode(e.target.value)}
                placeholder="Enter exam access code"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>
          )}

          {exam.require_webcam ? (
            <div className="space-y-3">
              <label className="flex items-start gap-3 p-4 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentedCamera}
                  onChange={(e) => handleConsentChange(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  <strong className="text-slate-900">Webcam Privacy Consent:</strong> I consent to
                  local on-device face monitoring during this exam and understand that normal frames
                  are discarded locally, while camera warnings and flagged moments are captured and
                  saved on the server for 30 days for instructor review.
                </span>
              </label>

              <div className="p-4 rounded-lg border border-slate-200 bg-slate-50 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">
                    Camera Feed &amp; Internet Verification
                  </span>
                  <div className="flex flex-wrap items-center gap-3">
                    {cameraFeedReady ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Live camera feed verified</span>
                      </span>
                    ) : cameraChecking ? (
                      <span className="text-xs font-medium text-blue-700">
                        Starting camera preview...
                      </span>
                    ) : cameraError ? (
                      <span className="text-xs font-medium text-red-700">Camera unavailable</span>
                    ) : (
                      <span className="text-xs font-medium text-slate-600">
                        Live feed required to begin
                      </span>
                    )}
                  </div>
                </div>

                <div
                  data-testid="preflight-internet-status"
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md bg-white border border-slate-200 text-xs"
                >
                  <div className="flex items-center gap-2">
                    {internetSummary.state === 'online' ? (
                      <Wifi className="h-3.5 w-3.5 text-emerald-700 shrink-0" aria-hidden="true" />
                    ) : (
                      <WifiOff
                        className={`h-3.5 w-3.5 shrink-0 ${
                          internetSummary.state === 'offline' ? 'text-red-700' : 'text-amber-700'
                        }`}
                        aria-hidden="true"
                      />
                    )}
                    <span className="text-slate-600 font-medium">Internet Status:</span>
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        internetSummary.state === 'online'
                          ? 'text-emerald-700'
                          : internetSummary.state === 'offline'
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {internetSummary.label}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={networkStatus.checking}
                    onClick={() => void networkStatus.recheck()}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:underline disabled:opacity-50"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    <span>{networkStatus.checking ? 'Checking...' : 'Check Connection'}</span>
                  </button>
                </div>

                <div className="flex flex-col sm:flex-row items-start gap-4">
                  <div className="w-full sm:w-56 aspect-4/3 rounded-lg bg-slate-900 border border-slate-200 overflow-hidden relative shrink-0">
                    <video
                      ref={preflightVideoRef}
                      autoPlay
                      muted
                      playsInline
                      aria-label="Pre-exam live camera preview"
                      className={`w-full h-full object-cover ${cameraFeedReady ? 'opacity-100' : 'opacity-0'}`}
                    />
                    {!cameraFeedReady && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center p-3 text-center text-xs text-slate-300 bg-slate-900">
                        <Camera className="h-5 w-5 text-slate-400 mb-1.5" aria-hidden="true" />
                        <span>
                          {cameraChecking
                            ? 'Waiting for live camera frames...'
                            : 'Camera preview not active'}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex-1 space-y-2.5">
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Your live webcam feed and server connection must both be active before you can
                      enter fullscreen and begin this assessment.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={cameraChecking}
                        onClick={() => void requestAndVerifyCameraPreview()}
                        className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-60 transition-colors"
                      >
                        <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {cameraChecking
                            ? 'Checking Camera...'
                            : cameraFeedReady
                              ? 'Restart Camera Preview'
                              : cameraError
                                ? 'Retry Camera'
                                : 'Enable Camera Preview'}
                        </span>
                      </button>
                    </div>
                    {cameraError && (
                      <p role="alert" className="text-xs text-red-700 leading-relaxed">
                        {cameraError}
                      </p>
                    )}
                  </div>
                </div>

                {!hasRegisteredFace && (
                  <div
                    role="alert"
                    data-testid="preflight-face-registration-required-banner"
                    className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-950 space-y-1"
                  >
                    <p className="font-semibold">
                      Face registration required before starting this camera-enabled exam
                    </p>
                    <p className="text-amber-900">
                      Face registration is optional during account sign-up, but mandatory before any
                      camera-proctored assessment. Enable camera preview above to register your face
                      in one step.
                    </p>
                  </div>
                )}

                {cameraFeedReady && (
                  <div
                    data-testid="preflight-face-identity"
                    role={
                      preflightFaceCheck.status === 'mismatch' ||
                      preflightFaceCheck.status === 'multiple_faces' ||
                      preflightFaceCheck.status === 'missing_signature' ||
                      preflightFaceCheck.status === 'models_unavailable'
                        ? 'alert'
                        : 'status'
                    }
                    className={`rounded-md border px-3 py-2.5 text-xs space-y-2 ${
                      preflightFaceCheck.status === 'matched'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : preflightFaceCheck.status === 'mismatch' ||
                            preflightFaceCheck.status === 'multiple_faces' ||
                            preflightFaceCheck.status === 'missing_signature' ||
                            preflightFaceCheck.status === 'models_unavailable'
                          ? 'bg-red-50 border-red-200 text-red-800'
                          : 'bg-white border-slate-200 text-slate-700'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{preflightFaceCheck.message}</span>
                      {preflightFaceCheck.status === 'models_unavailable' && (
                        <button
                          type="button"
                          data-testid="retry-face-models-btn"
                          onClick={() => {
                            resetFaceModelsCache();
                            faceApiRef.current = null;
                            setModelReloadTick((n) => n + 1);
                            setPreflightFaceCheck({
                              status: 'checking',
                              message: 'Retrying biometric face verification models...',
                              distance: null,
                            });
                          }}
                          className="font-semibold text-red-900 underline whitespace-nowrap shrink-0"
                        >
                          Retry Face Models
                        </button>
                      )}
                      {preflightFaceCheck.status === 'missing_signature' && (
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            data-testid="preflight-register-face-btn"
                            disabled={registeringFace}
                            onClick={() => void handlePreflightRegisterFace()}
                            className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
                          >
                            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {registeringFace
                                ? `Saving Face (${faceRegisterProgressPct}%)...`
                                : 'Register Face Now'}
                            </span>
                          </button>
                          {onOpenProfile && (
                            <button
                              type="button"
                              disabled={registeringFace}
                              onClick={() => {
                                stopCameraStream();
                                onOpenProfile();
                              }}
                              className="font-semibold text-red-900 underline whitespace-nowrap"
                            >
                              Open Profile &amp; Settings
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    {faceRegisterError && (
                      <p role="alert" className="text-xs font-medium text-red-900">
                        {faceRegisterError}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div
              data-testid="preflight-internet-status"
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-lg bg-slate-50 border border-slate-200 text-xs"
            >
              <div className="flex items-center gap-2">
                {internetSummary.state === 'online' ? (
                  <Wifi className="h-3.5 w-3.5 text-emerald-700 shrink-0" aria-hidden="true" />
                ) : (
                  <WifiOff
                    className={`h-3.5 w-3.5 shrink-0 ${
                      internetSummary.state === 'offline' ? 'text-red-700' : 'text-amber-700'
                    }`}
                    aria-hidden="true"
                  />
                )}
                <span className="text-slate-700 font-medium">Internet Status:</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    internetSummary.state === 'online'
                      ? 'text-emerald-700'
                      : internetSummary.state === 'offline'
                        ? 'text-red-700'
                        : 'text-amber-700'
                  }`}
                >
                  {internetSummary.label}
                </span>
              </div>
              <button
                type="button"
                disabled={networkStatus.checking}
                onClick={() => void networkStatus.recheck()}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:underline disabled:opacity-50"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                <span>{networkStatus.checking ? 'Checking...' : 'Check Connection'}</span>
              </button>
            </div>
          )}

          {startError && (
            <div role="alert" className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
              {startError}
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-2">
            <p className="text-xs text-slate-500">
              {!networkStatus.isOnline
                ? 'Active internet connection required before exam start.'
                : exam.require_webcam && (!consentedCamera || !cameraFeedReady)
                  ? 'Verify camera consent and live video preview above to unlock exam start.'
                  : faceRegistrationRequired && !hasRegisteredFace
                    ? 'Register your biometric face signature above to unlock this camera-enabled exam.'
                    : identityMatchRequired && preflightFaceCheck.status !== 'matched'
                      ? 'Verify your face identity in the camera preview above to unlock exam start.'
                      : ''}
            </p>
            <div className="flex flex-col-reverse sm:flex-row sm:items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  stopCameraStream();
                  onCancel();
                }}
                className="min-h-[44px] px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="begin-exam-btn"
                disabled={
                  !canBeginExamFromPreflight({
                    requireWebcam: exam.require_webcam,
                    consentedCamera,
                    cameraFeedReady,
                    needsAccessCode,
                    accessCode,
                    starting,
                    isOnline: networkStatus.isOnline,
                    requireFaceRegistration: faceRegistrationRequired,
                    hasRegisteredFace,
                    requireIdentityMatch: identityMatchRequired,
                    faceIdentityVerified: preflightFaceCheck.status === 'matched',
                  })
                }
                onClick={handleBeginExam}
                className="min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <Maximize2 className="h-4 w-4" aria-hidden="true" />
                <span>
                  {starting
                    ? 'Initializing Exam...'
                    : effectiveFullscreenGuard
                      ? 'Enter Fullscreen & Begin Exam'
                      : 'Begin Exam'}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const currentQuestion = questions[currentIdx];
  const answeredCount = questions.filter((q) => isQuestionAnswered(q)).length;
  const unansweredCount = questions.length - answeredCount;
  const isLowTime = remainingSeconds <= 120;
  const isCurrentFlagged = currentQuestion ? flaggedIds.includes(currentQuestion.id) : false;

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col select-none">
      <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 sm:gap-6 sticky top-0 z-20">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div className="hidden sm:block">
            <BrandLogo size="sm" />
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-sm sm:text-base font-bold text-slate-900 truncate">
              {session?.exam_title}
            </h1>
            <p className="text-xs text-slate-500 tabular-nums">
              Answered {answeredCount} of {questions.length}
              {flaggedIds.length > 0 ? ` · ${flaggedIds.length} flagged` : ''}
            </p>
          </div>
        </div>

        <div className="w-full sm:w-auto flex items-center justify-between sm:justify-end gap-2 sm:gap-4 shrink-0">
          <div
            className={`inline-flex items-center gap-1.5 font-mono text-xs sm:text-sm font-semibold tabular-nums whitespace-nowrap ${
              highContrastTimer
                ? violationCount > 0
                  ? 'px-2.5 py-1 rounded-lg bg-amber-100 border border-amber-400 text-amber-950'
                  : 'px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-300 text-slate-900'
                : violationCount > 0
                  ? 'text-amber-700'
                  : 'text-slate-700'
            }`}
            aria-label="Proctoring warnings"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Warnings: {violationCount} / {maxViolations}
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-4 shrink-0">
            <div
              className={`inline-flex items-center gap-1.5 font-mono text-sm sm:text-base font-semibold tabular-nums px-2.5 py-1 rounded-lg border whitespace-nowrap ${
                highContrastTimer
                  ? isLowTime
                    ? 'border-red-800 bg-red-700 text-white'
                    : 'border-slate-900 bg-slate-900 text-white'
                  : isLowTime
                    ? 'border-red-300 bg-red-50 text-red-700'
                    : 'border-slate-200 bg-slate-50 text-slate-900'
              }`}
              data-testid="exam-timer"
              data-high-contrast={highContrastTimer ? 'true' : 'false'}
            >
              <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{formatCountdown(remainingSeconds)}</span>
            </div>

            <button
              type="button"
              onClick={() => void handleOpenSubmitConfirm()}
              className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
            >
              Submit Exam
            </button>
          </div>
        </div>
      </header>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      {warningNotice && (
        <div
          role="alert"
          className="bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-3 flex items-center justify-between gap-4 text-sm text-amber-900"
        >
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0" aria-hidden="true" />
            <span>
              <strong>Warning Recorded:</strong> {formatViolationLabel(warningNotice.type)}.{' '}
              <span className="font-mono tabular-nums">
                {warningNotice.chancesLeft} chance{warningNotice.chancesLeft === 1 ? '' : 's'} left
              </span>{' '}
              before automatic submission.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setWarningNotice(null)}
            className="text-xs font-semibold text-amber-800 hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {(!networkStatus.isOnline || queuedSyncCount > 0) && (
        <div
          role="status"
          className="bg-slate-100 border-b border-slate-200 px-4 sm:px-6 py-2 flex items-center justify-between gap-4 text-xs text-slate-700"
        >
          <span>
            {!networkStatus.isOnline
              ? `Connection lost — ${queuedSyncCount} pending item(s) queued locally and will sync automatically on reconnect.`
              : `${queuedSyncCount} unsynced item(s) queued — syncing to server...`}
          </span>
          {networkStatus.isOnline && queuedSyncCount > 0 && (
            <button
              type="button"
              onClick={() => void flushPendingAnswers()}
              className="font-semibold text-blue-700 hover:underline shrink-0"
            >
              Sync Now
            </button>
          )}
        </div>
      )}

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-5 sm:py-8 grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-8 items-start">
        <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-4 sm:p-6 lg:p-8 space-y-6">
          {currentQuestion ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
                <span className="text-xs font-mono font-semibold text-slate-500 tabular-nums">
                  Question {currentIdx + 1} of {questions.length} ·{' '}
                  {formatQuestionType(currentQuestion.question_type)} · {currentQuestion.marks}{' '}
                  {currentQuestion.marks === 1 ? 'mark' : 'marks'}
                </span>
                <div className="flex items-center gap-4">
                  {isQuestionAnswered(currentQuestion) && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Saved</span>
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => toggleFlag(currentQuestion.id)}
                    aria-pressed={isCurrentFlagged}
                    className={`min-h-[38px] inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-md border transition-colors ${
                      isCurrentFlagged
                        ? 'border-amber-300 bg-amber-50 text-amber-800'
                        : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{isCurrentFlagged ? 'Flagged for Review' : 'Flag for Review'}</span>
                  </button>
                </div>
              </div>

              <h2
                data-exam-font={examFontSize}
                className={`font-display font-semibold text-slate-900 leading-snug ${
                  examFontSize === 'xlarge'
                    ? 'text-2xl sm:text-[1.65rem]'
                    : examFontSize === 'large'
                      ? 'text-xl sm:text-2xl'
                      : 'text-lg sm:text-xl'
                }`}
              >
                {currentQuestion.text}
              </h2>

              {currentQuestion.question_type === 'short_answer' ? (
                <div className="space-y-2">
                  <label htmlFor={`short-ans-${currentQuestion.id}`} className="block text-xs font-medium text-slate-600">
                    Your Answer (saved automatically while typing; external paste is blocked)
                  </label>
                  <textarea
                    id={`short-ans-${currentQuestion.id}`}
                    rows={4}
                    spellCheck={false}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    data-gramm="false"
                    data-gramm_editor="false"
                    data-enable-grammarly="false"
                    data-lt-active="false"
                    value={textAnswers[currentQuestion.id] ?? ''}
                    onChange={(e) => handleTextChange(currentQuestion.id, e.target.value)}
                    onBlur={() => flushTextAnswer(currentQuestion.id)}
                    placeholder="Type your response here..."
                    className={`w-full select-text rounded-lg border border-slate-300 bg-white px-4 py-3 text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20 ${
                      examFontSize === 'xlarge'
                        ? 'text-base'
                        : examFontSize === 'large'
                          ? 'text-[15px]'
                          : 'text-sm'
                    }`}
                  />
                </div>
              ) : (
                <div className="space-y-3">
                  {currentQuestion.options.map((optText, idx) => {
                    const selected = answers[currentQuestion.id] === idx;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleSelectOption(currentQuestion.id, idx)}
                        aria-pressed={selected}
                        className={`min-h-[48px] w-full text-left rounded-lg border px-4 py-3.5 transition-colors flex items-start gap-3 ${
                          examFontSize === 'xlarge'
                            ? 'text-base'
                            : examFontSize === 'large'
                              ? 'text-[15px]'
                              : 'text-sm'
                        } ${
                          selected
                            ? 'border-blue-700 bg-blue-50 text-slate-900 font-medium'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span
                          className={`font-mono text-xs font-semibold h-6 w-6 rounded flex items-center justify-center shrink-0 ${
                            selected
                              ? 'bg-blue-700 text-white'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {currentQuestion.question_type === 'true_false'
                            ? optText[0]
                            : String.fromCharCode(65 + idx)}
                        </span>
                        <span className="pt-0.5">{optText}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between pt-4 border-t border-slate-200">
                <button
                  type="button"
                  disabled={currentIdx === 0}
                  onClick={() => void navigateToQuestion(Math.max(0, currentIdx - 1))}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-40 transition-colors"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Previous</span>
                </button>

                <button
                  type="button"
                  disabled={currentIdx >= questions.length - 1}
                  onClick={() =>
                    void navigateToQuestion(Math.min(questions.length - 1, currentIdx + 1))
                  }
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-40 transition-colors"
                >
                  <span>Next</span>
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </>
          ) : (
            <p className="text-sm text-slate-500">No questions available.</p>
          )}
        </section>

        <aside className="lg:col-span-4 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold text-slate-900">Question Palette</h2>
              <button
                type="button"
                onClick={() => setPaletteOpen((prev) => !prev)}
                className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap"
              >
                {paletteOpen ? 'Hide' : `Show (${answeredCount}/${questions.length})`}
              </button>
            </div>
            {paletteOpen && (
              <>
                <div className="grid grid-cols-5 sm:grid-cols-6 lg:grid-cols-5 gap-2">
                  {questions.map((q, idx) => {
                    const isAnswered = isQuestionAnswered(q);
                    const isCurrent = idx === currentIdx;
                    const isFlagged = flaggedIds.includes(q.id);
                    return (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => void navigateToQuestion(idx)}
                        aria-label={`Question ${idx + 1}${isAnswered ? ' (answered)' : ''}${isFlagged ? ' (flagged)' : ''}`}
                        className={`relative h-11 rounded-lg font-mono text-xs font-semibold tabular-nums border transition-colors ${
                          isCurrent
                            ? 'border-blue-700 bg-blue-700 text-white'
                            : isFlagged
                              ? 'border-amber-400 bg-amber-50 text-amber-900'
                              : isAnswered
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                                : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {idx + 1}
                        {isFlagged && (
                          <>
                            <Bookmark
                              className={`h-2.5 w-2.5 absolute top-1 right-1 ${
                                isCurrent ? 'text-amber-200' : 'text-amber-700'
                              }`}
                              aria-hidden="true"
                            />
                            <span className="sr-only">Flagged</span>
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-slate-500">
                  Blue: Current · Green: Answered · Amber: Flagged
                </p>
              </>
            )}
          </div>

          <div data-testid="proctoring-monitor-card" className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="font-display text-sm font-semibold text-slate-900">Proctoring Monitor</h2>
            <ul className="space-y-1.5 text-xs text-slate-600">
              <li>
                Tab &amp; Focus Monitoring:{' '}
                <span className={proctoringConfig.detect_tab_switch ? 'font-medium text-slate-900' : 'text-slate-400'}>
                  {proctoringConfig.detect_tab_switch ? 'Active' : 'Off (disabled by teacher)'}
                </span>
              </li>
              <li>
                Fullscreen Guard:{' '}
                <span className={effectiveFullscreenGuard ? 'font-medium text-slate-900' : 'text-slate-400'}>
                  {!proctoringConfig.detect_fullscreen_exit
                    ? 'Off (disabled by teacher)'
                    : !fullscreenSupported
                      ? 'Unavailable on this browser'
                      : 'Active'}
                </span>
              </li>
              <li>
                Clipboard &amp; Shortcuts:{' '}
                <span className={proctoringConfig.detect_copy_paste ? 'font-medium text-slate-900' : 'text-slate-400'}>
                  {proctoringConfig.detect_copy_paste ? 'Blocked' : 'Off (disabled by teacher)'}
                </span>
              </li>
              <li>
                Camera Verification:{' '}
                <span className={exam.require_webcam ? 'font-medium text-slate-900' : 'text-slate-400'}>
                  {exam.require_webcam
                    ? `${[
                        proctoringConfig.detect_face_match ? 'Face Match' : null,
                        proctoringConfig.detect_no_face ? 'No Face' : null,
                        proctoringConfig.detect_multiple_faces ? 'Multi-Face' : null,
                      ]
                        .filter(Boolean)
                        .join(', ') || 'Preview Only'}`
                    : 'Optional (disabled)'}
                </span>
              </li>
              <li>
                Extension Blocker:{' '}
                <span className="font-medium text-slate-900">
                  {extensionBlockCount > 0 ? `Active (${extensionBlockCount} blocked)` : 'Active'}
                </span>
              </li>
              <li>
                I/O &amp; Connection Lockdown:{' '}
                <span className="font-medium text-slate-900 tabular-nums">
                  {!enforceIoLockdown
                    ? 'Off (disabled by admin)'
                    : ioGuardSnapshot.active
                      ? ioGuardSnapshot.blockedConnectionCount > 0
                        ? `Locked (${ioGuardSnapshot.blockedConnectionCount} blocked)`
                        : 'Locked (exam servers only)'
                      : 'Standby'}
                </span>
              </li>
              <li className="hidden sm:list-item text-slate-500">
                Keys: 1–4 select choice · Alt+Left/Right switch question
              </li>
            </ul>

            <div
              data-testid="monitor-internet-status"
              className="pt-2.5 border-t border-slate-200 flex items-center justify-between gap-2 text-xs"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {internetSummary.state === 'online' ? (
                  <Wifi className="h-3.5 w-3.5 text-emerald-700 shrink-0" aria-hidden="true" />
                ) : (
                  <WifiOff
                    className={`h-3.5 w-3.5 shrink-0 ${
                      internetSummary.state === 'offline' ? 'text-red-700' : 'text-amber-700'
                    }`}
                    aria-hidden="true"
                  />
                )}
                <span className="text-slate-600 shrink-0">Internet:</span>
                <span
                  className={`font-mono font-semibold tabular-nums truncate ${
                    internetSummary.state === 'online'
                      ? 'text-emerald-700'
                      : internetSummary.state === 'offline'
                        ? 'text-red-700'
                        : 'text-amber-700'
                  }`}
                >
                  {internetSummary.label}
                </span>
              </div>
              {(!networkStatus.isOnline || queuedSyncCount > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    void networkStatus.recheck().then((ok) => {
                      if (ok) void flushPendingAnswers();
                    });
                  }}
                  className="text-[11px] font-semibold text-blue-700 hover:underline shrink-0"
                >
                  Sync
                </button>
              )}
            </div>

            <div data-testid="monitor-io-lockdown" className="pt-2.5 border-t border-slate-200 space-y-2">
              <button
                type="button"
                onClick={() => setIoLogExpanded((prev) => !prev)}
                aria-expanded={ioLogExpanded}
                data-testid="toggle-io-monitor-btn"
                className="w-full flex items-center justify-between gap-2 text-left text-xs font-medium text-slate-800 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <Lock className="h-3.5 w-3.5 text-slate-600 shrink-0" aria-hidden="true" />
                  <span>I/O &amp; Connection Monitor</span>
                </span>
                <span className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                  <span>
                    {ioGuardSnapshot.blockedConnectionCount} blocked · {ioGuardSnapshot.monitoredIoCount}{' '}
                    I/O
                  </span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform duration-150 ${
                      ioLogExpanded ? 'rotate-180' : ''
                    }`}
                    aria-hidden="true"
                  />
                </span>
              </button>

              {ioLogExpanded && (
                <div data-testid="io-monitor-drawer" className="space-y-2 pt-1">
                  <div className="grid grid-cols-3 gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-[11px]">
                    <div>
                      <div className="text-slate-500">Blocked</div>
                      <div
                        className={`font-mono font-semibold tabular-nums ${
                          ioGuardSnapshot.blockedConnectionCount > 0 ? 'text-red-700' : 'text-slate-900'
                        }`}
                      >
                        {ioGuardSnapshot.blockedConnectionCount}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Allowed Sync</div>
                      <div className="font-mono font-semibold tabular-nums text-slate-900">
                        {ioGuardSnapshot.allowedNetworkCount}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">I/O Events</div>
                      <div className="font-mono font-semibold tabular-nums text-slate-900">
                        {ioGuardSnapshot.monitoredIoCount}
                      </div>
                    </div>
                  </div>

                  {ioGuardSnapshot.recentEvents.length === 0 ? (
                    <p className="text-[11px] text-slate-500">
                      No blocked connections or external I/O events detected in this session.
                    </p>
                  ) : (
                    <ul className="max-h-40 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg bg-white">
                      {ioGuardSnapshot.recentEvents.slice(0, 12).map((evt) => (
                        <li key={evt.id} className="px-2.5 py-1.5 text-[11px] space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`font-medium truncate ${
                                evt.blocked
                                  ? 'text-red-700'
                                  : evt.severity === 'warning'
                                    ? 'text-amber-700'
                                    : 'text-slate-700'
                              }`}
                            >
                              {evt.summary}
                            </span>
                            <span className="font-mono text-[10px] text-slate-400 tabular-nums shrink-0">
                              {new Date(evt.timestamp).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })}
                            </span>
                          </div>
                          <div className="font-mono text-[10px] text-slate-500 truncate">
                            {evt.target}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {exam.require_webcam && (
              <div className="pt-3 border-t border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between text-xs gap-2">
                  <span className="font-medium text-slate-700">Live Camera Feed</span>
                  <span className="text-slate-500 text-right">{lastSnapshotStatus}</span>
                </div>
                {webcamActive ? (
                  <video
                    ref={videoRef}
                    autoPlay
                    muted
                    playsInline
                    aria-label="Active exam camera feed"
                    className="w-full aspect-4/3 rounded-lg bg-slate-900 object-cover"
                  />
                ) : (
                  <div className="w-full aspect-4/3 rounded-lg bg-slate-100 border border-slate-200 flex flex-col items-center justify-center p-4 text-center text-xs text-slate-600 space-y-2">
                    <Camera className="h-5 w-5 text-red-700" aria-hidden="true" />
                    <span>{webcamNotice || 'Camera feed disconnected'}</span>
                    <button
                      type="button"
                      disabled={cameraChecking}
                      onClick={() => void requestAndVerifyCameraPreview()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-60"
                    >
                      <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{cameraChecking ? 'Reconnecting...' : 'Reconnect Camera'}</span>
                    </button>
                  </div>
                )}

                <p className="flex items-start gap-1.5 text-[11px] text-slate-600 leading-snug">
                  <Lock className="h-3.5 w-3.5 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    Camera active. Warnings captured from camera feed are stored on the server for
                    30 days.
                  </span>
                </p>

                <div
                  data-testid="camera-warnings-log"
                  className="pt-2.5 border-t border-slate-200 space-y-2"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800">Camera Warnings Stored</span>
                    <span className="font-mono text-slate-600 tabular-nums">
                      {cameraWarningsLog.filter((w) => w.syncState === 'saved').length} /{' '}
                      {cameraWarningsLog.length}
                    </span>
                  </div>
                  {cameraWarningsLog.length === 0 ? (
                    <p className="text-[11px] text-slate-500 leading-snug">
                      No camera feed warnings recorded yet.
                    </p>
                  ) : (
                    <ul className="divide-y divide-slate-200 border border-slate-200 rounded-lg bg-slate-50">
                      {cameraWarningsLog.slice(0, 3).map((entry) => (
                        <li
                          key={entry.localId}
                          className="px-2.5 py-2 flex items-start justify-between gap-2 text-[11px]"
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 truncate">
                              {formatViolationLabel(entry.type)}
                            </p>
                            <p className="text-slate-500 font-mono tabular-nums">
                              {formatDateTime(entry.createdAtIso)}
                              {entry.hasFrame ? ' · Frame' : ''}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 font-semibold ${
                              entry.syncState === 'saved'
                                ? 'text-emerald-700'
                                : entry.syncState === 'queued'
                                  ? 'text-amber-700'
                                  : 'text-blue-700'
                            }`}
                          >
                            {entry.syncState === 'saved'
                              ? `Saved (${entry.retentionDays ?? 30}d)`
                              : entry.syncState === 'queued'
                                ? 'Queued'
                                : 'Saving...'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>
        </aside>
      </main>

      {needsFullscreenPrompt && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 sm:p-6"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full max-h-[90dvh] overflow-y-auto p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-amber-700">
              <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
              <h2 className="font-display text-lg font-bold text-slate-900">
                Fullscreen Required
              </h2>
            </div>
            <p className="text-sm text-slate-600">
              Leaving fullscreen mode has been recorded as a proctoring warning. Return to
              fullscreen to continue your exam.
            </p>
            <button
              type="button"
              onClick={handleReturnFullscreen}
              className="w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors"
            >
              Return to Fullscreen
            </button>
          </div>
        </div>
      )}

      {confirmSubmit && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 sm:p-6"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full max-h-[90dvh] overflow-y-auto p-5 sm:p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-slate-900">Submit Exam?</h2>
            <p className="text-sm text-slate-600">
              You have answered{' '}
              <span className="font-semibold text-slate-900 tabular-nums">
                {answeredCount} of {questions.length}
              </span>{' '}
              questions. Once submitted, answers cannot be changed.
            </p>
            {(unansweredCount > 0 || flaggedIds.length > 0) && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 font-mono tabular-nums">
                {unansweredCount > 0 ? `${unansweredCount} unanswered` : ''}
                {unansweredCount > 0 && flaggedIds.length > 0 ? ' · ' : ''}
                {flaggedIds.length > 0 ? `${flaggedIds.length} flagged for review` : ''}
              </p>
            )}
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmSubmit(false)}
                className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Keep Working
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleManualSubmit}
                className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60"
              >
                {submitting ? 'Grading...' : 'Confirm & Submit'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
