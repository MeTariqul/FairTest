import {bootstrapHtmlPage} from './site-common.js';

bootstrapHtmlPage().then(({policy}) => {
  if (policy && policy.allow_public_registration === false) {
    document.querySelectorAll('[data-register-link]').forEach((el) => {
      el.classList.add('ft-hidden');
    });
  }
});
