import {
  bootstrapHtmlPage,
  resolveDashboardButtonLabel,
  resolveDashboardTargetPath,
} from './site-common.js';

const pathEl = document.getElementById('not-found-path');
if (pathEl) {
  pathEl.textContent = window.location.pathname || '/';
}

bootstrapHtmlPage().then(({sessionHint}) => {
  const returnLink = document.getElementById('not-found-return-link');
  if (returnLink && sessionHint?.signed_in) {
    returnLink.setAttribute('href', resolveDashboardTargetPath(sessionHint));
    returnLink.textContent = resolveDashboardButtonLabel(sessionHint);
  }
});
