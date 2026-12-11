import {Activity, MousePointer2, Play, RotateCcw, SlidersHorizontal, Trash2} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {UserRole} from '../../types/index';
import {
  extractMouseWindowFeatures,
  generateDemoMouseTrajectory,
  generateSyntheticMouseDataset,
  loadActiveMouseBehaviorModel,
  MOUSE_FEATURE_LABELS,
  MOUSE_FEATURE_NAMES,
  predictMouseAnomaly,
  resetCustomMouseBehaviorModel,
  saveCustomMouseBehaviorModel,
  trainMouseBehaviorModel,
  type LabeledMouseSample,
  type MouseFeatureName,
  type MouseSample,
  type MouseTrajectoryArchetype,
  type TrainedMouseBehaviorModel,
} from '../../ml/mouseBehaviorModel';
import {parseFiniteIntInRange} from '../../utils/examLogic';

const SANDBOX_BOUNDS = {width: 680, height: 280};

export function MouseBehaviorModelPanel({userRole}: {userRole?: UserRole} = {}) {
  const [model, setModel] = useState<TrainedMouseBehaviorModel>(() => loadActiveMouseBehaviorModel());
  const [samples, setSamples] = useState<MouseSample[]>(() =>
    generateDemoMouseTrajectory('reading_mcq', 101),
  );
  const [customSamples, setCustomSamples] = useState<LabeledMouseSample[]>([]);
  const [activeSimulation, setActiveSimulation] = useState<string>('Sample: Natural Human Reading');
  const [thresholdInput, setThresholdInput] = useState<number>(() => model.threshold);
  const [epochsInput, setEpochsInput] = useState<number>(() => model.metrics.epochs || 320);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const samplesRef = useRef<MouseSample[]>(samples);
  const lastMoveCaptureRef = useRef<number>(0);
  const pendingRenderRef = useRef<number | null>(null);

  useEffect(() => {
    samplesRef.current = samples;
  }, [samples]);

  const features = useMemo(
    () => extractMouseWindowFeatures(samples, SANDBOX_BOUNDS),
    [samples],
  );

  const prediction = useMemo(
    () =>
      samples.length >= 4
        ? predictMouseAnomaly(features, {...model, threshold: thresholdInput})
        : null,
    [features, model, samples.length, thresholdInput],
  );

  const drawCanvas = useCallback((pts: MouseSample[]) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Background & subtle 40px instrument grid
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    for (let gx = 40; gx < w; gx += 40) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }
    for (let gy = 40; gy < h; gy += 40) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    if (pts.length === 0) return;

    // Normalize coordinates if simulated points came from 1440x900 desktop coords
    const maxX = Math.max(w, ...pts.map((p) => p.x));
    const maxY = Math.max(h, ...pts.map((p) => p.y));
    const scaleX = maxX > w + 4 ? (w - 24) / maxX : 1;
    const scaleY = maxY > h + 4 ? (h - 24) / maxY : 1;
    const toCanvasX = (x: number) => (scaleX < 1 ? 12 + x * scaleX : Math.max(4, Math.min(w - 4, x)));
    const toCanvasY = (y: number) => (scaleY < 1 ? 12 + y * scaleY : Math.max(4, Math.min(h - 4, y)));

    let prevMove: {cx: number; cy: number; t: number; rawX: number; rawY: number} | null = null;
    for (const p of pts) {
      const cx = toCanvasX(p.x);
      const cy = toCanvasY(p.y);

      if (p.kind === 'move') {
        if (prevMove) {
          const dtMs = Math.max(1, p.t - prevMove.t);
          const rawDist = Math.hypot(p.x - prevMove.rawX, p.y - prevMove.rawY);
          const isTeleport = (rawDist > 340 && dtMs <= 32) || (rawDist > 520 && dtMs <= 80);

          ctx.beginPath();
          ctx.moveTo(prevMove.cx, prevMove.cy);
          ctx.lineTo(cx, cy);
          ctx.strokeStyle = isTeleport ? '#dc2626' : '#1d4ed8';
          ctx.lineWidth = isTeleport ? 2 : 1.75;
          if (isTeleport) {
            ctx.setLineDash([5, 4]);
          } else {
            ctx.setLineDash([]);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
        prevMove = {cx, cy, t: p.t, rawX: p.x, rawY: p.y};
      } else if (p.kind === 'click') {
        ctx.beginPath();
        ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#0f172a';
        ctx.fill();
      } else if (p.kind === 'leave') {
        ctx.beginPath();
        ctx.arc(cx, Math.min(cy, 10), 5, 0, Math.PI * 2);
        ctx.fillStyle = '#d97706';
        ctx.fill();
      }
    }

    if (prevMove) {
      ctx.beginPath();
      ctx.arc(prevMove.cx, prevMove.cy, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#1d4ed8';
      ctx.fill();
    }
  }, []);

  useEffect(() => {
    drawCanvas(samples);
  }, [samples, drawCanvas]);

  const scheduleAppendSample = useCallback((nextSample: MouseSample) => {
    const next = [...samplesRef.current, nextSample].slice(-450);
    samplesRef.current = next;
    if (pendingRenderRef.current === null) {
      pendingRenderRef.current = window.setTimeout(() => {
        pendingRenderRef.current = null;
        setSamples([...samplesRef.current]);
      }, 80);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (pendingRenderRef.current !== null) {
        window.clearTimeout(pendingRenderRef.current);
      }
    };
  }, []);

  function getCanvasCoords(clientX: number, clientY: number): {x: number; y: number} {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return {x: 0, y: 0};
    return {
      x: ((clientX - rect.left) / rect.width) * SANDBOX_BOUNDS.width,
      y: ((clientY - rect.top) / rect.height) * SANDBOX_BOUNDS.height,
    };
  }

  function handleRunSimulation(archetype: MouseTrajectoryArchetype, label: string) {
    const next = generateDemoMouseTrajectory(archetype, Date.now() % 1000000);
    samplesRef.current = next;
    setSamples(next);
    setActiveSimulation(label);
    setStatusNotice(null);
  }

  function handleRecordSample(label: 0 | 1) {
    if (samples.length < 8) {
      setStatusNotice('Move across the telemetry canvas (at least 8 events) before saving a labeled sample.');
      return;
    }
    const entry: LabeledMouseSample = {
      id: `custom_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      label,
      archetype: label === 1 ? 'custom_suspicious' : 'custom_normal',
      features: features.values,
    };
    setCustomSamples((prev) => [...prev, entry]);
    setStatusNotice(
      `Saved ${label === 1 ? 'Suspicious (1)' : 'Normal (0)'} window (${samples.length} events). Click "Retrain Model" to incorporate custom samples.`,
    );
  }

  function handleRetrainModel() {
    const baseline = generateSyntheticMouseDataset(20260417, 1500);
    // Replicate custom samples slightly so interactive recordings noticeably calibrate weights
    const weightedCustom: LabeledMouseSample[] = [];
    for (const item of customSamples) {
      for (let k = 0; k < 12; k += 1) {
        weightedCustom.push({...item, id: `${item.id}_${k}`});
      }
    }
    const combined = [...baseline, ...weightedCustom];
    const safeEpochs = parseFiniteIntInRange(epochsInput, 320, 80, 1000);
    setEpochsInput(safeEpochs);
    const retrained = trainMouseBehaviorModel(combined, {
      epochs: safeEpochs,
      threshold: Math.max(0.5, Math.min(0.95, Number(thresholdInput) || 0.76)),
      modelVersion: customSamples.length > 0 ? 'mouse-mlp-custom' : 'mouse-mlp-v2',
      seed: 42 + customSamples.length,
    });
    saveCustomMouseBehaviorModel(retrained);
    setModel(retrained);
    setThresholdInput(retrained.threshold);
    setStatusNotice(
      `Trained ${retrained.architecture} on ${combined.length} windows (${retrained.metrics.trainCount} train / ${retrained.metrics.valCount} val) · Val Accuracy ${(retrained.metrics.accuracy * 100).toFixed(1)}% · ROC-AUC ${retrained.metrics.rocAuc.toFixed(4)}.`,
    );
  }

  function handleResetBaseline() {
    const base = resetCustomMouseBehaviorModel();
    setModel(base);
    setThresholdInput(base.threshold);
    setEpochsInput(base.metrics.epochs);
    setCustomSamples([]);
    setStatusNotice(`Restored verified baseline neural model (${base.modelVersion}).`);
  }

  const sortedWeights = useMemo(() => {
    const maxAbsWeight = Math.max(0.1, ...model.weights.map((w) => Math.abs(w)));
    return MOUSE_FEATURE_NAMES.map((name, idx) => ({
      name,
      label: MOUSE_FEATURE_LABELS[name],
      weight: model.weights[idx] ?? 0,
      mean: model.featureMeans[idx] ?? 0,
      std: model.featureStds[idx] ?? 1,
      relPct: Math.round((Math.abs(model.weights[idx] ?? 0) / maxAbsWeight) * 100),
    })).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
  }, [model]);

  const cm = model.metrics.confusionMatrix;
  const customNormalCount = customSamples.filter((s) => s.label === 0).length;
  const customAnomalyCount = customSamples.filter((s) => s.label === 1).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Mouse Behavior Anomaly Model
          </h1>
          <p className="text-sm text-slate-600 mt-0.5 max-w-2xl">
            Silent {model.architecture} classifier trained on 3,000 behavioral windows (13 human &amp;
            bot archetypes). Runs covertly during exams—hidden from students, logged only to
            teacher Cheat Reports.{' '}
            <span className="text-slate-500">
              {userRole === 'admin'
                ? 'Local calibration saves in this browser; server-wide policies live in Server Management.'
                : 'Local sandbox calibration saves in this browser for testing.'}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleResetBaseline}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Reset Baseline</span>
          </button>
          <button
            type="button"
            data-testid="retrain-mouse-model-btn"
            onClick={handleRetrainModel}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 whitespace-nowrap"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Retrain Model</span>
          </button>
        </div>
      </div>

      {statusNotice && (
        <div
          role="status"
          className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-950 font-medium"
        >
          {statusNotice}
        </div>
      )}

      {/* Key Metrics Strip */}
      <section
        aria-label="Trained model evaluation metrics"
        className="border border-slate-200 rounded-xl grid grid-cols-2 md:grid-cols-5 gap-px bg-slate-200 overflow-hidden"
      >
        <div className="bg-white px-4 py-3.5">
          <p className="text-xs text-slate-500">Model Build</p>
          <p className="font-mono text-sm font-bold text-slate-900 mt-1 truncate">
            {model.modelVersion}
          </p>
        </div>
        <div className="bg-white px-4 py-3.5">
          <p className="text-xs text-slate-500">Validation Accuracy</p>
          <p
            data-testid="model-val-accuracy"
            className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5"
          >
            {(model.metrics.accuracy * 100).toFixed(1)}%
          </p>
        </div>
        <div className="bg-white px-4 py-3.5">
          <p className="text-xs text-slate-500">F1 Score</p>
          <p className="font-mono text-xl font-bold text-slate-900 tabular-nums mt-0.5">
            {(model.metrics.f1 * 100).toFixed(1)}%
          </p>
        </div>
        <div className="bg-white px-4 py-3.5">
          <p className="text-xs text-slate-500">Validation ROC-AUC</p>
          <p className="font-mono text-xl font-bold text-blue-700 tabular-nums mt-0.5">
            {model.metrics.rocAuc.toFixed(4)}
          </p>
        </div>
        <div className="bg-white px-4 py-3.5 col-span-2 md:col-span-1">
          <p className="text-xs text-slate-500">Training / Val Split</p>
          <p className="font-mono text-sm font-semibold text-slate-900 tabular-nums mt-1">
            {model.metrics.trainCount} / {model.metrics.valCount}
          </p>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Interactive Sandbox & Calibration */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <MousePointer2 className="h-4 w-4 text-blue-700 shrink-0" aria-hidden="true" />
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Live Telemetry Sandbox &amp; Simulator
                </h2>
                <p className="text-xs text-slate-500">
                  Move cursor inside canvas or load a simulated trajectory · Active trace:{' '}
                  <span className="font-medium text-slate-700">{activeSimulation}</span>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                samplesRef.current = [];
                setSamples([]);
                setActiveSimulation('Cleared canvas');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear</span>
            </button>
          </div>

          <canvas
            ref={canvasRef}
            width={SANDBOX_BOUNDS.width}
            height={SANDBOX_BOUNDS.height}
            data-testid="mouse-sandbox-canvas"
            aria-label="Interactive mouse trajectory capture canvas"
            onMouseMove={(e) => {
              const now = Date.now();
              if (now - lastMoveCaptureRef.current < 24) return;
              lastMoveCaptureRef.current = now;
              const {x, y} = getCanvasCoords(e.clientX, e.clientY);
              setActiveSimulation('Live cursor capture');
              scheduleAppendSample({t: now, x, y, kind: 'move'});
            }}
            onMouseDown={(e) => {
              const {x, y} = getCanvasCoords(e.clientX, e.clientY);
              scheduleAppendSample({t: Date.now(), x, y, kind: 'click'});
            }}
            onMouseLeave={(e) => {
              const {x, y} = getCanvasCoords(e.clientX, e.clientY);
              scheduleAppendSample({t: Date.now(), x, y, kind: 'leave'});
            }}
            onWheel={(e) => {
              const {x, y} = getCanvasCoords(e.clientX, e.clientY);
              scheduleAppendSample({t: Date.now(), x, y, kind: 'scroll', deltaY: e.deltaY});
            }}
            className="w-full h-56 sm:h-64 rounded-lg border border-slate-200 cursor-crosshair block"
          />

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500 mr-1">Simulate:</span>
            <button
              type="button"
              onClick={() => handleRunSimulation('reading_mcq', 'Sample: Natural Human Reading')}
              className="px-2.5 py-1.5 font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200"
            >
              Human Reading
            </button>
            <button
              type="button"
              onClick={() => handleRunSimulation('trackpad_flick', 'Sample: Fast Trackpad Flick')}
              className="px-2.5 py-1.5 font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200"
            >
              Trackpad Flick
            </button>
            <button
              type="button"
              onClick={() => handleRunSimulation('bot_bezier_constant', 'Simulated: Constant-Speed Bézier Bot')}
              className="px-2.5 py-1.5 font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200"
            >
              Bézier Bot
            </button>
            <button
              type="button"
              onClick={() => handleRunSimulation('stealth_slow_macro', 'Simulated: Stealth Slow Macro')}
              className="px-2.5 py-1.5 font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200"
            >
              Stealth Macro
            </button>
            <button
              type="button"
              data-testid="simulate-teleport-btn"
              onClick={() => handleRunSimulation('teleport_macro', 'Simulated: Teleport Macro')}
              className="px-2.5 py-1.5 font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200"
            >
              Teleport Macro
            </button>
            <button
              type="button"
              onClick={() => handleRunSimulation('edge_exit_loop', 'Simulated: Edge-Exit Loop')}
              className="px-2.5 py-1.5 font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200"
            >
              Edge-Exit Loop
            </button>
          </div>

          {/* Live Inference Result */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs text-slate-500">Live Model Inference</p>
                <p
                  data-testid="sandbox-verdict-text"
                  className={`text-sm font-semibold mt-0.5 ${
                    prediction?.flagged ? 'text-red-700' : 'text-emerald-700'
                  }`}
                >
                  {prediction === null
                    ? 'Waiting for at least 4 mouse events...'
                    : prediction.flagged
                      ? `Anomaly Flagged (≥ ${Math.round(thresholdInput * 100)}% threshold)`
                      : 'Normal Human Kinematics'}
                </p>
              </div>
              <div className="text-right">
                <p className="text-xs text-slate-500">Anomaly Probability</p>
                <p
                  data-testid="sandbox-probability"
                  className={`font-mono text-2xl font-bold tabular-nums ${
                    prediction?.flagged ? 'text-red-700' : 'text-slate-900'
                  }`}
                >
                  {prediction ? `${(prediction.probability * 100).toFixed(1)}%` : '—'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-200 text-xs">
              <div>
                <span className="text-slate-500 block">Events / Path</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {features.sampleCount} · {Math.round(features.totalPathPx)}px
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Mean Speed</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {Math.round(features.values.mean_speed_px_s)} px/s
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Teleport Jumps</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {features.values.teleport_jump_count}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Edge Exits</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {features.values.edge_exit_count}
                </span>
              </div>
            </div>

            {prediction && (
              <p className="text-[11px] text-slate-600 pt-1 border-t border-slate-200">
                Top drivers:{' '}
                <span className="font-mono text-slate-800">{prediction.summary}</span>
              </p>
            )}
          </div>

          {/* Interactive Dataset Labeling & Hyperparameters */}
          <div className="border-t border-slate-200 pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                <span>Calibration &amp; Custom Training Samples</span>
              </div>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                Custom labeled: {customNormalCount} normal · {customAnomalyCount} suspicious
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleRecordSample(0)}
                className="px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100"
              >
                + Save Trace as Normal (0)
              </button>
              <button
                type="button"
                onClick={() => handleRecordSample(1)}
                className="px-3 py-1.5 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100"
              >
                + Save Trace as Suspicious (1)
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label
                  htmlFor="mouse-threshold-input"
                  className="flex items-center justify-between text-xs text-slate-700 mb-1"
                >
                  <span>Anomaly Threshold</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {Math.round(thresholdInput * 100)}%
                  </span>
                </label>
                <input
                  id="mouse-threshold-input"
                  type="range"
                  min={0.5}
                  max={0.95}
                  step={0.01}
                  value={thresholdInput}
                  onChange={(e) => setThresholdInput(Number(e.target.value))}
                  className="w-full accent-blue-700"
                />
              </div>
              <div>
                <label
                  htmlFor="mouse-epochs-input"
                  className="block text-xs text-slate-700 mb-1"
                >
                  Training Epochs (Adam Neural MLP 14→24→1)
                </label>
                <input
                  id="mouse-epochs-input"
                  type="number"
                  min={80}
                  max={1000}
                  step={40}
                  value={Number.isFinite(epochsInput) ? epochsInput : ''}
                  onChange={(e) =>
                    setEpochsInput(e.target.value === '' ? Number.NaN : Number(e.target.value))
                  }
                  onBlur={() => setEpochsInput((prev) => parseFiniteIntInRange(prev, 320, 80, 1000))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono tabular-nums focus:border-blue-700 focus:outline-none"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Right: Feature Sensitivity & Confusion Matrix */}
        <div className="lg:col-span-5 space-y-6">
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-blue-700 shrink-0" aria-hidden="true" />
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Learned Feature Sensitivity
                </h2>
              </div>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                Bias {model.bias >= 0 ? '+' : ''}
                {model.bias.toFixed(3)}
              </span>
            </div>

            <ul className="space-y-2.5">
              {sortedWeights.map((item: {
                name: MouseFeatureName;
                label: string;
                weight: number;
                mean: number;
                std: number;
                relPct: number;
              }) => {
                const positiveRisk = item.weight >= 0;
                return (
                  <li key={item.name} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-800 truncate">{item.label}</span>
                      <span
                        className={`font-mono font-semibold tabular-nums shrink-0 ${
                          positiveRisk ? 'text-red-700' : 'text-blue-700'
                        }`}
                      >
                        {item.weight >= 0 ? '+' : ''}
                        {item.weight.toFixed(3)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          positiveRisk ? 'bg-red-600' : 'bg-blue-700'
                        }`}
                        style={{width: `${Math.max(4, item.relPct)}%`}}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
            <p className="text-[11px] text-slate-500 pt-1">
              Positive weights increase anomaly probability; negative weights indicate natural human
              motion characteristics (e.g., curved wrist jitter and reading pauses).
            </p>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Validation Confusion Matrix
            </h2>
            <p className="text-xs text-slate-500">
              Holdout 20% evaluation ({model.metrics.valCount} unseen telemetry windows).
            </p>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-slate-500">True Negative (Normal OK)</p>
                <p className="font-mono text-lg font-bold text-emerald-700 tabular-nums mt-0.5">
                  {cm.tn}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-slate-500">False Positive (False Alarm)</p>
                <p className="font-mono text-lg font-bold text-amber-700 tabular-nums mt-0.5">
                  {cm.fp}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-slate-500">False Negative (Missed)</p>
                <p className="font-mono text-lg font-bold text-amber-700 tabular-nums mt-0.5">
                  {cm.fn}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-slate-500">True Positive (Caught Bot)</p>
                <p className="font-mono text-lg font-bold text-blue-700 tabular-nums mt-0.5">
                  {cm.tp}
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
