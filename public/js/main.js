/* Starts the app and hooks up clicks, forms, keys and drag and drop. */
import {state, freshState} from './state.js';
import {initFirebase, loadData, session, FB} from './firebase.js';
import {api, userError, START_SERVER} from './api.js';
import {render, views, $who} from './views.js';
import {actions, usePhoto, moveMeal} from './actions.js';
import {$} from './helpers.js';

/* ---- Start-up ---- */

// Runs whenever someone signs in or out
async function onUserChange(user) {
  Object.assign(state, freshState());
  if (!user) {
    state.phase = 'out';
    state.auth.info = session.notice;
    session.notice = '';
    return render();
  }
  state.user = {uid: user.uid, email: user.email || '', name: user.displayName || session.pendingName};
  session.pendingName = '';
  state.phase = 'loading';
  render();
  try {
    await loadData();
    if (FB.auth.currentUser?.uid !== user.uid) return; // signed out while loading
    state.phase = 'in';
  } catch (error) {
    console.error(error);
    if (FB.auth.currentUser?.uid !== user.uid) return;
    state.phase = 'error';
    state.bootErr = 'Could not load your pantry. Check your internet connection and reload the page.';
  }
  render();
}

// Loads Firebase, then waits for sign-in
async function boot() {
  render();
  try {
    if (location.protocol === 'file:') throw userError('This needs the PantryPrep server. ' + START_SERVER);
    const {firebase} = await api('/api/config'); // Firebase settings come from the server
    await initFirebase(firebase, onUserChange);
  } catch (error) {
    console.error(error);
    state.phase = 'error';
    state.bootErr = error.userMsg || 'Could not load sign-in. Check your internet connection and reload the page.';
    render();
  }
}

/* ---- Clicks, typing and forms ---- */

// One click listener for the page: data-action="goTo" data-tab="plan" runs actions.goTo({tab: 'plan'})
document.addEventListener('click', event => {
  const el = event.target.closest('[data-action]');
  if (!el || el.disabled || el.type === 'checkbox') return; // checkboxes are handled below
  if (el.closest('.menu-list')) state.menuShut = true; // close the menu after picking
  actions[el.dataset.action]?.(el.dataset);
});

document.addEventListener('change', event => {
  const el = event.target;
  if (el.dataset?.action === 'toggleSelect') return actions.toggleSelect(el.dataset);
  if (el.matches('input[data-photo]')) { // photo picked
    const file = el.files[0];
    el.value = ''; // lets you pick the same photo again
    if (file) usePhoto(file);
  }
});

// Pantry search: only redraw the list so the box keeps focus
document.addEventListener('input', event => {
  if (event.target.id === 'psearch') $('#plist').innerHTML = views.pantryList(event.target.value);
});

// Form id -> action
const FORMS = {
  authform: 'submitAuth', setupform: 'saveHousehold', householdform: 'saveHousehold', filterform: 'saveCustomFilter',
  profileform: 'saveProfile', emailform: 'changeEmail', pwform: 'changePassword', deleteform: 'deleteAccount'
};
document.addEventListener('submit', event => {
  const action = FORMS[event.target.id];
  if (!action) return;
  event.preventDefault();
  actions[action](Object.fromEntries(new FormData(event.target)));
});

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (state.moving) actions.cancelMove();
  else if (state.adding) actions.cancelAddingFilter();
});

/* ---- Drag and drop (weekly plan) ---- */

let dragFrom = null; // slot being dragged
document.addEventListener('dragstart', event => {
  const el = event.target.closest?.('[data-drag]');
  if (!el) return;
  dragFrom = el.dataset.drag;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', dragFrom);
  el.classList.add('moving');
});
document.addEventListener('dragend', () => {
  dragFrom = null;
  document.querySelectorAll('.drop-over, .slot.moving').forEach(el => el.classList.remove('drop-over', 'moving'));
});
document.addEventListener('dragover', event => {
  const el = dragFrom && event.target.closest?.('[data-drop]');
  if (!el) return;
  event.preventDefault(); // allow drop
  document.querySelectorAll('.drop-over').forEach(other => other !== el && other.classList.remove('drop-over'));
  el.classList.add('drop-over');
});
document.addEventListener('drop', event => {
  const el = dragFrom && event.target.closest?.('[data-drop]');
  if (!el) return;
  event.preventDefault();
  const from = dragFrom;
  dragFrom = null;
  moveMeal(from, el.dataset.drop);
});

/* ---- Account menu ---- */

// Close the menu when the mouse leaves or you tap elsewhere
$who.addEventListener('mouseleave', () => {
  state.menuShut = false;
  $who.querySelector('.menu')?.classList.remove('shut', 'open');
});
document.addEventListener('click', event => {
  if (!event.target.closest('.menu')) $who.querySelector('.menu')?.classList.remove('open');
}, true);

boot();
