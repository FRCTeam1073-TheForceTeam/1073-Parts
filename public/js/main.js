// Entry point: login / first-run setup, tabs, and boot.
import {
  h, api, toast, prefs, state, ROLE_LABEL, registerView, refresh, render, field,
  setUnauthorizedHandler, closeModal, brandName, menuButton, isFilterShortcut, isNewTaskShortcut, openOnSubgroup,
  initials, setTabMoreOpen, newShortcutAction,
} from './core.js';
import { renderOrders } from './orders.js';
import { renderInventory } from './inventory.js';
import { renderBoard } from './board.js';
import { renderMyTasks } from './tasks.js';
import { renderCarts } from './carts.js';
import { renderBudget } from './budget.js';
import { renderSettings } from './settings.js';
import { renderSoftwareBoard, renderSoftwareMyTasks, renderBugs, renderFeatureRequests } from './software.js';
import { installUndo } from './undo.js';

registerView('orders', renderOrders);
registerView('board', renderBoard);
registerView('tasks', renderMyTasks);
registerView('inventory', renderInventory);
registerView('carts', renderCarts);
registerView('budget', renderBudget);
registerView('settings', renderSettings);
// The software side of a project: its own Board and My tasks, plus Bugs and Feature Requests.
registerView('sw-board', renderSoftwareBoard);
registerView('sw-tasks', renderSoftwareMyTasks);
registerView('bugs', renderBugs);
registerView('requests', renderFeatureRequests);

const topbar = document.querySelector('.topbar');
const tabs = document.getElementById('tabs');
const userBox = document.getElementById('user-box');

// The top-left name text node sits after the "1073" logo span.
function setBrandName(name) {
  topbar.querySelector('.brand-name').textContent = name;
}

function showSignedOut() {
  closeModal();
  topbar.classList.add('signed-out');
  document.body.classList.remove('login-screen', 'fading');
  setBrandName('Parts');
  userBox.replaceChildren();
}

function authScreen(title, subtitle, fields, submitLabel, onSubmit, { brandName = 'Parts', onSuccess } = {}) {
  showSignedOut();
  const error = h('div', { class: 'auth-error', role: 'alert' });
  const button = h('button', { class: 'btn primary', type: 'submit' }, submitLabel);
  const form = h('form', { class: 'auth-card', onsubmit: async (e) => {
    e.preventDefault();
    error.textContent = '';
    button.disabled = true;
    try {
      await onSubmit();
      if (onSuccess) await onSuccess();
      boot();
    } catch (err) {
      error.textContent = err.message;
      button.disabled = false;
    }
  } },
  h('div', { class: 'brand big' }, h('span', { class: 'logo' }, '1073'), ` ${brandName}`),
  h('h2', {}, title),
  subtitle ? h('p', { class: 'note' }, subtitle) : null,
  fields, error, button);
  document.getElementById('view').replaceChildren(h('div', { class: 'auth-wrap' }, form));
  form.querySelector('input')?.focus();
}

// After a successful sign-in: swap the card for the message, fade the message and the moon out, then continue.
function celebrateLogin() {
  document.querySelector('#view .auth-wrap').replaceChildren(h('div', { class: 'no-moon', role: 'status' }, "That's no moon!"));
  document.body.classList.add('fading');
  return new Promise((resolve) => setTimeout(resolve, 3000));
}

function showLogin() {
  const username = h('input', { type: 'text', spellcheck: false, autocomplete: 'username', required: true });
  const password = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  authScreen('Sign in', 'Ask a mentor or admin if you need an account.',
    [field('Username', username), field('Password', password)], 'Sign in',
    () => api('POST', '/api/login', { username: username.value.trim(), password: password.value }),
    { brandName: 'The Moon', onSuccess: celebrateLogin });
  document.body.classList.add('login-screen');
  setBrandName('The Moon');
}

function showSetup(needsCode) {
  const display = h('input', { type: 'text', autocomplete: 'name', required: true, placeholder: 'e.g. Pat Smith' });
  const username = h('input', { type: 'text', spellcheck: false, autocomplete: 'username', required: true });
  const password = h('input', { type: 'password', autocomplete: 'new-password', required: true, placeholder: 'At least 8 characters' });
  const confirmPw = h('input', { type: 'password', autocomplete: 'new-password', required: true });
  const code = h('input', { type: 'text', spellcheck: false, autocomplete: 'off', required: true, placeholder: 'From the server settings' });
  authScreen('Create the admin account',
    'First time here. This account can add the rest of the team (students, mentors, other admins) from Settings.',
    [needsCode ? field('Setup code', code) : null, field('Your name', display), field('Username', username), field('Password', password), field('Confirm password', confirmPw)],
    'Create account',
    async () => {
      if (password.value !== confirmPw.value) throw new Error('Passwords do not match.');
      await api('POST', '/api/setup', { display_name: display.value.trim(), username: username.value.trim(), password: password.value, setup_code: code.value.trim() });
    });
}

function showUser() {
  topbar.classList.remove('signed-out');
  if (document.body.classList.contains('login-screen')) {
    // Coming straight from the sign-in screen: fade the app in, then clear the class.
    document.body.classList.add('app-fade-in');
    document.body.addEventListener('animationend', () => document.body.classList.remove('app-fade-in'), { once: true });
  }
  document.body.classList.remove('login-screen', 'fading');
  setBrandName(brandName());
  // Your name opens a small menu: account settings and sign out.
  userBox.replaceChildren(menuButton([
    h('span', { class: 'user-name' }, state.user.display_name, ' ', h('span', { class: 'role-tag' }, ROLE_LABEL[state.user.role])),
    // Phones show your initials in place of your name.
    h('span', { class: 'user-initials', 'aria-hidden': 'true' }, initials(state.user.display_name)),
    h('span', { class: 'user-chev', 'aria-hidden': 'true' }),
  ], [
    { label: 'Account settings', onClick: () => {
      prefs.set('settingsSection', 'account');
      state.view = 'settings';
      prefs.set('view', 'settings');
      render();
    } },
    { label: 'Sign out', onClick: async () => {
      await api('POST', '/api/logout').catch(() => {});
      boot();
    } },
  // Its spoken name includes the name and role shown on it, so voice control can find it by them.
  ], { className: 'user-btn', ariaLabel: `Account menu for ${state.user.display_name} ${ROLE_LABEL[state.user.role]}` }));
}

tabs.addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (button?.classList.contains('tab-more')) return setTabMoreOpen(button.getAttribute('aria-expanded') !== 'true');
  const view = button?.dataset.view;
  if (!view) return;
  state.view = view;
  prefs.set('view', view);
  render();
});

// The phone tab bar's More menu closes on a tap anywhere else, or Escape.
document.addEventListener('click', (e) => { if (!e.target.closest('#tabs .tab-more, #tabs .tab-more-menu')) setTabMoreOpen(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setTabMoreOpen(false); });

// "/" jumps to the page's filter box (the key is shown inside the box), unless you're typing or a window is open.
document.addEventListener('keydown', (e) => {
  if (!isFilterShortcut(e, { modalOpen: !!document.querySelector('#modal-root .backdrop:not(.closing)') })) return;
  const box = document.querySelector('#view .filter-input');
  if (!box) return;
  e.preventDefault();
  box.focus();
  box.select();
});

// N, C or T creates something new on any page that has a create button or box (marked with NEW_SHORTCUT). It goes
// through that button, so a new task or part picks up whatever you're filtered to.
document.addEventListener('keydown', (e) => {
  if (!state.user) return;
  if (!isNewTaskShortcut(e, { modalOpen: !!document.querySelector('#modal-root .backdrop:not(.closing)') })) return;
  const control = document.querySelector('#view [data-new-task]');
  const action = newShortcutAction(control, { software: state.ui.workspace === 'software', view: state.view });
  if (!action) return;
  e.preventDefault();
  if (action === 'click') control.click();
  else control.focus();
});

installUndo();
setUnauthorizedHandler(() => boot());

async function boot() {
  try {
    const auth = await fetch('/api/auth').then((r) => r.json());
    if (auth.setup) return showSetup(auth.setupNeedsCode);
    if (!auth.user) return showLogin();
    openOnSubgroup(auth.user);
    await refresh();
    showUser();
  } catch (err) {
    toast(err.message, true);
  }
}

boot();
