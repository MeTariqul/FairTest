import {bootstrapHtmlPage} from './site-common.js';

let secondsLeft = 10;

async function checkServerOnline() {
  const statusBox = document.getElementById('offline-probe-status');
  const resumeBtn = document.getElementById('offline-resume-btn');
  try {
    const res = await fetch('/api/health', {cache: 'no-store'});
    if (res.ok) {
      if (statusBox) {
        statusBox.className = 'ft-callout ft-callout-ok';
        statusBox.textContent = 'Connection restored. Your active exam session timer remains synced on the server.';
      }
      resumeBtn?.classList.remove('ft-hidden');
      return true;
    }
  } catch {
    // Still offline
  }
  resumeBtn?.classList.add('ft-hidden');
  if (statusBox) {
    statusBox.className = 'ft-callout ft-callout-warn';
    statusBox.textContent = `Server unreachable. Automatic check retrying in ${secondsLeft}s...`;
  }
  return false;
}

bootstrapHtmlPage();
document.getElementById('offline-retry-btn')?.addEventListener('click', () => {
  secondsLeft = 10;
  void checkServerOnline();
});

window.setInterval(() => {
  secondsLeft -= 1;
  if (secondsLeft <= 0) {
    secondsLeft = 10;
    void checkServerOnline();
  } else {
    const statusBox = document.getElementById('offline-probe-status');
    if (statusBox && statusBox.classList.contains('ft-callout-warn')) {
      statusBox.textContent = `Server unreachable. Automatic check retrying in ${secondsLeft}s...`;
    }
  }
}, 1000);

void checkServerOnline();
