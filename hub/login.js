// The admin login form. It posts to auth/login (auth/hubauth.py), which comes
// back here with ?error=failed or ?error=locked, or goes on to ?next=.

import { adminUser, applyStatic, switchLanguage, t } from './lang.js';

const params = new URLSearchParams(location.search);
const ERRORS = { failed: 'login.failed', locked: 'login.locked' };
let user = null;

function draw() {
  applyStatic();
  document.title = `Hub // ${t('login.title').toLowerCase()}`;
  const message = document.getElementById('message');
  const error = ERRORS[params.get('error')];
  message.hidden = !error;
  if (error) message.textContent = t(error);
  const already = document.getElementById('already');
  already.hidden = !user;
  if (user) already.textContent = t('login.already', { user });
}

document.getElementById('next').value = params.get('next') || '/';
document.getElementById('lang').addEventListener('click', () => {
  switchLanguage();
  draw();
});
draw();
adminUser().then((name) => {
  user = name ?? null;
  draw();
});
