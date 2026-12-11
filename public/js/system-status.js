import {bootstrapHtmlPage} from './site-common.js';

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

async function refreshSystemStatus() {
  const refreshBtn = document.getElementById('status-refresh-btn');
  const banner = document.getElementById('status-health-banner');
  if (refreshBtn instanceof HTMLButtonElement) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = 'Checking...';
  }

  const startedAt = performance.now();
  try {
    const [healthRes, policyRes] = await Promise.all([
      fetch('/api/health', {cache: 'no-store'}),
      fetch('/api/server/public-status', {cache: 'no-store'}),
    ]);
    const latency = Math.max(1, Math.round(performance.now() - startedAt));
    const health = healthRes.ok ? await healthRes.json() : null;
    const policy = policyRes.ok ? await policyRes.json() : null;

    setText('stat-api-latency', `${latency} ms`);
    setText('stat-service-state', health?.ok ? 'Operational' : 'Degraded');
    setText(
      'stat-db-schema',
      health?.supabase_configured
        ? health.supabase_schema_ready
          ? 'Connected & Ready'
          : 'Migration Pending'
        : 'Not Configured',
    );
    setText('stat-accent-theme', policy?.accent_theme ? String(policy.accent_theme) : 'blue');

    if (policy) {
      setText('pol-maintenance', policy.maintenance_mode ? 'Maintenance Active' : 'Normal Operation');
      setText('pol-registration', policy.allow_public_registration ? 'Open' : 'Paused');
      setText('pol-teacher-req', policy.allow_teacher_requests ? 'Enabled' : 'Admin Only');
      setText('pol-single-session', policy.enforce_single_student_session ? 'Enforced' : 'Disabled');
      setText('pol-io-lockdown', policy.enforce_exam_io_lockdown ? 'Enforced' : 'Optional');
      setText('pol-face-verify', policy.require_student_face_verification ? 'Required' : 'Optional');
      setText('pol-max-duration', `${policy.max_exam_duration_minutes} minutes`);
      setText('pol-default-pass', `${policy.default_passing_percentage}%`);
      setText('pol-idle-timeout', `${policy.idle_timeout_minutes} minutes`);
      setText('pol-retention', `${policy.evidence_retention_days} days`);
    }

    setText('status-last-checked', new Date().toLocaleTimeString());

    if (banner) {
      banner.classList.remove('ft-callout-warn', 'ft-callout-danger', 'ft-callout-ok');
      if (policy?.maintenance_mode) {
        banner.classList.add('ft-callout-warn');
        banner.textContent = policy.maintenance_message || 'Scheduled maintenance mode is active.';
      } else if (health?.ok) {
        banner.classList.add('ft-callout-ok');
        banner.textContent = `All FairTest web and API endpoints responded normally in ${latency} ms.`;
      } else {
        banner.classList.add('ft-callout-danger');
        banner.textContent = 'Health probe returned a degraded status. Retry in a few seconds.';
      }
    }
  } catch {
    if (banner) {
      banner.classList.remove('ft-callout-ok', 'ft-callout-warn');
      banner.classList.add('ft-callout-danger');
      banner.textContent = 'Unable to reach FairTest server endpoints. Check your network connection.';
    }
    setText('stat-service-state', 'Unreachable');
  } finally {
    if (refreshBtn instanceof HTMLButtonElement) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = 'Refresh Live Status';
    }
  }
}

bootstrapHtmlPage();
document.getElementById('status-refresh-btn')?.addEventListener('click', refreshSystemStatus);
refreshSystemStatus();
