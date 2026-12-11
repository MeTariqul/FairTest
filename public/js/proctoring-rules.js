import {bootstrapHtmlPage} from './site-common.js';

const WEIGHTS = {
  tab_switch: 3,
  exit_fullscreen: 3,
  copy_paste: 1,
  no_face: 2,
  multiple_faces: 4,
  face_mismatch: 4,
  mouse_anomaly: 2,
  network_io: 3,
};

function setupRiskSimulator() {
  const form = document.getElementById('risk-simulator-form');
  const scoreEl = document.getElementById('sim-total-score');
  const levelEl = document.getElementById('sim-risk-level');
  const noteEl = document.getElementById('sim-risk-note');
  const lowInput = document.getElementById('sim-low-max');
  const medInput = document.getElementById('sim-med-max');
  const resetBtn = document.getElementById('sim-reset-btn');
  if (!form || !scoreEl || !levelEl || !noteEl || !lowInput || !medInput) return;

  const recalculate = () => {
    let total = 0;
    let activeCount = 0;
    form.querySelectorAll('input[type="checkbox"][data-weight-key]').forEach((cb) => {
      if (cb instanceof HTMLInputElement && cb.checked) {
        const key = cb.dataset.weightKey;
        total += Number(WEIGHTS[key] || 0);
        activeCount += 1;
      }
    });

    const lowRaw = lowInput.value.trim();
    const parsedLow = lowRaw === '' ? 5 : Number(lowRaw);
    const lowMax = Math.max(0, Math.min(50, Number.isFinite(parsedLow) ? Math.round(parsedLow) : 5));

    const medRaw = medInput.value.trim();
    const parsedMed = medRaw === '' ? 12 : Number(medRaw);
    const medCandidate = Number.isFinite(parsedMed) ? Math.round(parsedMed) : 12;
    const medMax = Math.max(lowMax + 1, Math.min(100, medCandidate));

    scoreEl.textContent = `${total} pts`;

    levelEl.classList.remove('ft-callout-ok', 'ft-callout-warn', 'ft-callout-danger');
    if (total <= lowMax) {
      levelEl.textContent = 'Low Risk';
      levelEl.classList.add('ft-callout-ok');
      noteEl.textContent = `${activeCount} signal(s) selected · Within 0–${lowMax} pt baseline.`;
    } else if (total <= medMax) {
      levelEl.textContent = 'Medium Risk';
      levelEl.classList.add('ft-callout-warn');
      noteEl.textContent = `${activeCount} signal(s) selected · Flagged for instructor timeline review (${lowMax + 1}–${medMax} pts).`;
    } else {
      levelEl.textContent = 'High Risk';
      levelEl.classList.add('ft-callout-danger');
      noteEl.textContent = `${activeCount} signal(s) selected · Escalated for high-priority cheat report inspection (>${medMax} pts).`;
    }
  };

  form.addEventListener('change', recalculate);
  lowInput.addEventListener('input', recalculate);
  medInput.addEventListener('input', recalculate);
  resetBtn?.addEventListener('click', () => {
    form.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      if (cb instanceof HTMLInputElement) cb.checked = false;
    });
    lowInput.value = '5';
    medInput.value = '12';
    recalculate();
  });

  recalculate();
}

bootstrapHtmlPage().then(({policy}) => {
  const ioEl = document.getElementById('policy-io-lockdown');
  const sessEl = document.getElementById('policy-single-session');
  if (ioEl && policy) {
    ioEl.textContent = policy.enforce_exam_io_lockdown
      ? 'Strict Exam I/O & Connection Lockdown Enforced'
      : 'Standard Browser Proctoring (Strict I/O Optional)';
  }
  if (sessEl && policy) {
    sessEl.textContent = policy.enforce_single_student_session
      ? 'Single Active Session Enforced (409 on Second Login)'
      : 'Multiple Sessions Permitted';
  }
});

setupRiskSimulator();
