import {bootstrapHtmlPage} from './site-common.js';

function setupHelpInteractions() {
  const roleTabs = document.querySelectorAll('[data-help-role]');
  const rolePanels = document.querySelectorAll('[data-help-panel]');
  const searchInput = document.getElementById('help-faq-search');
  const faqItems = document.querySelectorAll('.ft-faq-item');
  const emptyNotice = document.getElementById('help-faq-empty');

  roleTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.getAttribute('data-help-role');
      roleTabs.forEach((t) => t.setAttribute('aria-selected', t === tab ? 'true' : 'false'));
      rolePanels.forEach((panel) => {
        if (panel.getAttribute('data-help-panel') === target) {
          panel.classList.remove('ft-hidden');
        } else {
          panel.classList.add('ft-hidden');
        }
      });
    });
  });

  faqItems.forEach((item) => {
    const btn = item.querySelector('.ft-faq-btn');
    const body = item.querySelector('.ft-faq-body');
    if (!btn || !body) return;
    btn.addEventListener('click', () => {
      const expanded = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', expanded ? 'false' : 'true');
      body.classList.toggle('ft-hidden', expanded);
    });
  });

  searchInput?.addEventListener('input', () => {
    const q = (searchInput instanceof HTMLInputElement ? searchInput.value : '').trim().toLowerCase();
    let visibleCount = 0;
    faqItems.forEach((item) => {
      const text = (item.textContent || '').toLowerCase();
      const match = !q || text.includes(q);
      item.classList.toggle('ft-hidden', !match);
      if (match) visibleCount += 1;
    });
    emptyNotice?.classList.toggle('ft-hidden', visibleCount > 0);
  });
}

bootstrapHtmlPage();
setupHelpInteractions();
