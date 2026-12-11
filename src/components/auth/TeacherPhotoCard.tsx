import {AlertCircle, Camera, CheckCircle2, RefreshCw, Upload} from 'lucide-react';
import {useCallback, useEffect, useRef, useState, type ChangeEvent} from 'react';
import {hasLiveVideoFeed, requestUserMediaWithFallback} from '../../utils/examLogic';

type PhotoMode = 'upload' | 'camera';

async function encodeImageToBoundedJpeg(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxBytes = 110 * 1024,
): Promise<Blob> {
  const maxDim = 480;
  const scale = Math.min(1, maxDim / Math.max(srcWidth || maxDim, srcHeight || maxDim));
  const width = Math.max(160, Math.round((srcWidth || 320) * scale));
  const height = Math.max(160, Math.round((srcHeight || 320) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to prepare image canvas.');
  }
  ctx.drawImage(source, 0, 0, width, height);

  for (const quality of [0.85, 0.72, 0.58, 0.45]) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', quality),
    );
    if (blob && blob.size <= maxBytes) {
      return blob;
    }
  }
  const fallback = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.35),
  );
  if (!fallback) {
    throw new Error('Unable to encode profile picture.');
  }
  return fallback;
}

export function TeacherPhotoCard({
  capturedBlob,
  onCaptured,
  onClear,
  required = true,
  compact = false,
}: {
  capturedBlob: Blob | null;
  onCaptured: (blob: Blob) => void;
  onClear: () => void;
  required?: boolean;
  compact?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const checkTokenRef = useRef(0);

  const [mode, setMode] = useState<PhotoMode>('upload');
  const [cameraChecking, setCameraChecking] = useState(false);
  const [cameraFeedReady, setCameraFeedReady] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string | null>(null);

  const stopStream = useCallback(() => {
    checkTokenRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraChecking(false);
    setCameraFeedReady(false);
  }, []);

  useEffect(() => {
    return () => {
      stopStream();
    };
  }, [stopStream]);

  useEffect(() => {
    if (!capturedBlob) {
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setSourceLabel(null);
      return;
    }
    const nextUrl = URL.createObjectURL(capturedBlob);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextUrl;
    });
    return () => {
      URL.revokeObjectURL(nextUrl);
    };
  }, [capturedBlob]);

  const startCamera = useCallback(async () => {
    stopStream();
    const token = ++checkTokenRef.current;
    setCameraChecking(true);
    setCameraFeedReady(false);
    setPhotoError(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraChecking(false);
      setPhotoError('Camera access is not available in this browser. Upload an image instead.');
      return;
    }

    try {
      const stream = await requestUserMediaWithFallback(navigator.mediaDevices, 480, 360);

      if (token !== checkTokenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const videoTracks = stream.getVideoTracks();
      if (!videoTracks.some((t) => t.readyState === 'live')) {
        stream.getTracks().forEach((t) => t.stop());
        setCameraChecking(false);
        setPhotoError('No live camera feed detected. Try uploading a profile image.');
        return;
      }

      streamRef.current = stream;
      const videoEl = videoRef.current;
      if (!videoEl) {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setCameraChecking(false);
        setPhotoError('Camera preview container is not ready.');
        return;
      }

      videoEl.srcObject = stream;
      try {
        await videoEl.play();
      } catch {
        // play() may resolve once metadata arrives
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
        setPhotoError('Camera connected without video frames. Upload an image or retry.');
        return;
      }

      setCameraFeedReady(true);
      setCameraChecking(false);
      setPhotoError(null);
    } catch (err) {
      if (token !== checkTokenRef.current) return;
      setCameraChecking(false);
      setCameraFeedReady(false);
      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setPhotoError('Camera permission denied. Allow access or upload a profile photo.');
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setPhotoError('No webcam found on this device. Upload a profile photo instead.');
      } else {
        setPhotoError('Unable to open camera. Upload a profile photo instead.');
      }
    }
  }, [stopStream]);

  async function handleFileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setPhotoError('Choose a valid image file (JPEG, PNG, or WebP).');
      return;
    }

    setProcessing(true);
    setPhotoError(null);
    try {
      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Unable to read the selected image.'));
          el.src = objectUrl;
        });
        const blob = await encodeImageToBoundedJpeg(
          img,
          img.naturalWidth || 320,
          img.naturalHeight || 320,
        );
        stopStream();
        setSourceLabel(`Uploaded (${file.name})`);
        onCaptured(blob);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Unable to process profile image.');
    } finally {
      setProcessing(false);
    }
  }

  async function handleTakeSnapshot() {
    const videoEl = videoRef.current;
    if (!videoEl || !cameraFeedReady) {
      setPhotoError('Enable the camera before taking a profile picture.');
      return;
    }
    setProcessing(true);
    setPhotoError(null);
    try {
      const blob = await encodeImageToBoundedJpeg(
        videoEl,
        videoEl.videoWidth || 320,
        videoEl.videoHeight || 240,
      );
      stopStream();
      setSourceLabel('Captured from camera');
      onCaptured(blob);
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Unable to capture camera photo.');
    } finally {
      setProcessing(false);
    }
  }

  function handleChangePhoto() {
    onClear();
    setSourceLabel(null);
    setPhotoError(null);
    if (mode === 'camera') {
      void startCamera();
    }
  }

  return (
    <div
      data-testid="teacher-photo-section"
      className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 sm:p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-slate-900">
            Teacher Profile Picture {required ? '(Required)' : '(Optional)'}
          </p>
          <p className="text-[11px] text-slate-600 mt-0.5">
            Upload one photo or take a quick camera snapshot for your instructor profile.
          </p>
        </div>
        {capturedBlob && (
          <span className="text-[11px] font-medium text-emerald-700 shrink-0 whitespace-nowrap">
            Photo Ready
          </span>
        )}
      </div>

      {!previewUrl && (
        <div
          className="inline-flex items-center gap-1 p-0.5 bg-slate-200/80 rounded-lg"
          role="group"
          aria-label="Teacher profile photo source"
        >
          <button
            type="button"
            data-testid="teacher-photo-mode-upload"
            disabled={processing}
            onClick={() => {
              stopStream();
              setMode('upload');
              setPhotoError(null);
            }}
            className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-md transition-colors ${
              mode === 'upload'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Upload Image</span>
          </button>
          <button
            type="button"
            data-testid="teacher-photo-mode-camera"
            disabled={processing}
            onClick={() => {
              setMode('camera');
              setPhotoError(null);
            }}
            className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-md transition-colors ${
              mode === 'camera'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Take with Camera</span>
          </button>
        </div>
      )}

      {photoError && (
        <div
          role="alert"
          className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2"
        >
          <AlertCircle className="h-3.5 w-3.5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{photoError}</span>
        </div>
      )}

      <div className={`grid grid-cols-1 ${compact ? '' : 'sm:grid-cols-12'} gap-3 items-center`}>
        <div className={compact ? 'w-full' : 'sm:col-span-5'}>
          <div className="relative rounded-lg overflow-hidden border border-slate-300 bg-slate-900 aspect-4/3 flex items-center justify-center">
            {previewUrl ? (
              <img
                src={previewUrl}
                alt="Teacher profile preview"
                data-testid="teacher-photo-preview"
                className="w-full h-full object-cover"
              />
            ) : mode === 'camera' ? (
              <>
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  aria-label="Teacher profile camera preview"
                  className={`w-full h-full object-cover ${cameraFeedReady ? 'block' : 'hidden'}`}
                />
                {!cameraFeedReady && (
                  <div className="text-center px-3 py-4 text-slate-300 space-y-1">
                    <Camera className="h-5 w-5 mx-auto text-slate-400" aria-hidden="true" />
                    <p className="text-[11px]">
                      {cameraChecking ? 'Starting camera...' : 'Camera off'}
                    </p>
                  </div>
                )}
              </>
            ) : (
              <div className="text-center px-3 py-4 text-slate-300 space-y-1">
                <Upload className="h-5 w-5 mx-auto text-slate-400" aria-hidden="true" />
                <p className="text-[11px]">No image selected</p>
              </div>
            )}
          </div>
        </div>

        <div className={`${compact ? 'w-full' : 'sm:col-span-7'} space-y-2.5`}>
          {previewUrl ? (
            <>
              <p
                data-testid="teacher-photo-status"
                className="text-xs font-medium text-emerald-700 flex items-start gap-1.5"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                <span className="truncate">{sourceLabel || 'Profile photo attached'}</span>
              </p>
              <button
                type="button"
                data-testid="teacher-photo-change-btn"
                onClick={handleChangePhoto}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Change Photo</span>
              </button>
            </>
          ) : mode === 'upload' ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                data-testid="teacher-photo-file-input"
                onChange={(e) => void handleFileSelected(e)}
                className="hidden"
              />
              <button
                type="button"
                data-testid="teacher-photo-upload-btn"
                disabled={processing}
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 transition-colors"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{processing ? 'Processing Image...' : 'Choose Profile Picture'}</span>
              </button>
              <p className="text-[11px] text-slate-500">
                Supports JPG, PNG, or WebP. Automatically resized for fast profile storage.
              </p>
            </>
          ) : (
            <div className="flex flex-wrap gap-2">
              {!cameraFeedReady && (
                <button
                  type="button"
                  data-testid="teacher-photo-enable-camera-btn"
                  disabled={cameraChecking}
                  onClick={() => void startCamera()}
                  className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-60 transition-colors"
                >
                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{cameraChecking ? 'Connecting...' : 'Enable Camera'}</span>
                </button>
              )}
              <button
                type="button"
                data-testid="teacher-photo-capture-btn"
                disabled={!cameraFeedReady || processing}
                onClick={() => void handleTakeSnapshot()}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 transition-colors"
              >
                <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{processing ? 'Saving...' : 'Take Profile Photo'}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
