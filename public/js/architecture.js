import {bootstrapHtmlPage} from './site-common.js';

function setupRoleMatrixFilter() {
  const tabs = document.querySelectorAll('[data-role-filter]');
  const rows = document.querySelectorAll('[data-matrix-role]');
  if (!tabs.length || !rows.length) return;

  tabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const selected = btn.getAttribute('data-role-filter') || 'all';
      tabs.forEach((t) => {
        t.setAttribute('aria-selected', t === btn ? 'true' : 'false');
      });
      rows.forEach((row) => {
        const rowRole = row.getAttribute('data-matrix-role') || 'all';
        if (selected === 'all' || rowRole === selected) {
          row.classList.remove('ft-hidden');
        } else {
          row.classList.add('ft-hidden');
        }
      });
    });
  });
}

bootstrapHtmlPage();
setupRoleMatrixFilter();
