import {bootstrapHtmlPage} from './site-common.js';

bootstrapHtmlPage().then(({policy}) => {
  const facePolicyEl = document.getElementById('privacy-face-policy');
  const sessionPolicyEl = document.getElementById('privacy-session-policy');
  if (facePolicyEl && policy) {
    facePolicyEl.textContent = policy.require_student_face_verification
      ? 'Optional at sign-up; mandatory before starting camera-enabled exams'
      : 'Optional during sign-up; enabled when camera exams require it';
  }
  if (sessionPolicyEl && policy) {
    sessionPolicyEl.textContent = policy.enforce_single_student_session
      ? 'Single active student session enforced (concurrent logins blocked)'
      : 'Multiple sessions allowed by administrator policy';
  }
});
