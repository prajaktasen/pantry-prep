/* Views turn the state into HTML. render() redraws the page.
   Buttons have data-action="name", and main.js runs that action when they're clicked. */
import {state, pantrySet, recipeById, missingIngredients, pantryDirty, planDirty} from './state.js';
import {$, esc, capitalize, VOCAB, STAPLES, toDateKey, parseDate, formatDate} from './helpers.js';
import {MEAL_ROWS, MEAL_CHOICES, DIET_OPTIONS, AVOID_OPTIONS, EXTRA_DIETS, TIME_OPTIONS} from './options.js';
import {FB, hasPassword} from './firebase.js';

export const $nav = $('#nav'), $app = $('#app'), $who = $('#who');

/* ---- Household ---- */

const timesText = x => x === 1.5 ? '1½ times' : x === 2 ? 'twice' : Number.isInteger(x) ? `${x} times` : `${Math.floor(x)}½ times`;

// How many times to make a recipe for the household (rounded up to the nearest half)
export const scaleFor = servings => servings && state.people > servings ? Math.ceil(state.people / servings * 2) / 2 : 1;

// Like "Serves 1. You cook for 2 people, so make twice the recipe."
function portionNote(servings) {
  if (!servings || !state.people) return '';
  const people = state.people, who = people === 1 ? 'just you' : `${people} people`, scale = scaleFor(servings);
  if (scale > 1) return `Serves ${servings}. You cook for ${who}, so make <b>${timesText(scale)}</b> the recipe.`;
  if (servings === people) return `Serves ${servings}, just right for ${who}.`;
  return `Serves ${servings}. You cook for ${who}, so you'll have leftovers${servings >= 2 * people ? ', or make half' : ''}.`;
}

// Meal rows for the plan (plus any row that already has a meal, so nothing gets hidden)
const mealRows = () => ['breakfast', 'lunch', 'dinner'].filter(meal =>
  MEAL_ROWS[state.meals || 2].includes(meal) || Object.keys(state.planDraft).some(slot => slot.endsWith('|' + meal)));

// The two household questions (first sign-in and Settings)
const householdFields = () => `<label>How many people do you cook for?<input class="narrow" type="number" name="people" min="1" max="20" step="1" value="${state.people || 1}" required></label>
    <fieldset class="meals"><legend>How many meals a day do you want to plan?</legend>${MEAL_CHOICES.map(([count, title, detail]) =>
      `<label class="choice"><input type="radio" name="meals" value="${count}" ${(state.meals || 2) === count ? 'checked' : ''} required><span><b>${title}</b><small>${detail}</small></span></label>`).join('')}</fieldset>`;

// Filters added with "+"
const customFilters = group => state[group]
  .filter(value => !(group === 'diets' ? DIET_OPTIONS : AVOID_OPTIONS).some(([key]) => key === value))
  .map(value => [value, group === 'diets' ? EXTRA_DIETS.find(([key]) => key === value)?.[1] || value : capitalize(value)]);

/* ---- Pages ---- */

export const views = {
  // Sign-in, sign-up and reset password
  auth() {
    const form = state.auth, mode = form.mode;
    const link = (to, text) => `<button class="link" data-action="authMode" data-mode="${to}">${text}</button>`;
    return `<div class="card auth"><h2>${{signin: 'Sign in', signup: 'Create your account', reset: 'Reset your password'}[mode]}</h2>
  <p class="sub">${mode === 'reset' ? 'Enter your email and we will send you a link to choose a new password.' : 'Your pantry and meal plans are saved to your account, so they are there on any device.'}</p>
  ${form.err ? `<div class="bar err" role="alert">${esc(form.err)}</div>` : ''}${form.info ? `<div class="bar" role="status">${esc(form.info)}</div>` : ''}
  ${mode !== 'reset' ? `<button class="b btn google" data-action="googleSignIn" ${form.busy ? 'disabled' : ''}>Continue with Google</button><div class="or">or use your email</div>` : ''}
  <form id="authform">
  ${mode === 'signup' ? `<label>Name<input type="text" name="name" autocomplete="name" value="${esc(form.name)}" required></label>` : ''}
  <label>Email<input type="email" name="email" autocomplete="email" value="${esc(form.email)}" required></label>
  ${mode !== 'reset' ? `<label>Password${mode === 'signup' ? ' (at least 6 characters)' : ''}<input type="password" name="password" autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" minlength="6" required></label>` : ''}
  <button class="b pri btn full mt-8" ${form.busy ? 'disabled' : ''}>${form.busy ? '<span class="spin"></span>Please wait…' : {signin: 'Sign in', signup: 'Create account', reset: 'Send reset link'}[mode]}</button></form>
  <div class="auth-links">${{
      signin: link('reset', 'Forgot password?') + `<span>New here? ${link('signup', 'Create an account')}</span>`,
      signup: `<span>Already have an account? ${link('signin', 'Sign in')}</span>`,
      reset: link('signin', '← Back to sign in')}[mode]}</div></div>`;
  },

  // The QR code box for sending a photo from your phone
  handoff(session) {
    if (session.loading) return '<div class="card qrcard"><span class="spin"></span>Making a QR code…</div>';
    if (session.err) return `<div class="bar err" role="alert">${esc(session.err)}</div>`;
    if (session.expired) return `<div class="card qrcard"><p class="sub tight">This QR code has expired.</p><button class="b btn" data-action="startHandoff">Make a new QR code</button></div>`;
    return `<div class="card qrcard"><div class="qr">${session.qr}</div><div>
    <b>Scan with your phone's camera</b>
    <ol class="sub"><li>Open the link that appears.</li><li>Take a picture or choose one from your photos.</li><li>It shows up here automatically.</li></ol>
    <p class="sub tight">${session.version ? '✓ Photo received from your phone. Send another to replace it.' : '<span class="spin"></span>Waiting for your phone…'}</p>
    <button class="b" data-action="stopHandoff">Close</button></div></div>`;
  },

  // First sign-in: the household questions
  setup() {
    return `<div class="card setup"><h2>Welcome${state.user.name ? ', ' + esc(state.user.name.split(' ')[0]) : ''}!</h2>
  <p class="sub">Two quick questions so recipes and your meal plan fit your household. You can change these later in Settings.</p>
  <form id="setupform" class="form">${householdFields()}
    <button class="b pri btn" ${state.busy ? 'disabled' : ''}>Continue</button></form></div>`;
  },

  // Settings: name, household, email, password, delete account
  settings() {
    const user = FB.auth.currentUser, usesPassword = hasPassword(), disabled = state.busy ? 'disabled' : '';
    const currentPassword = `<label>Current password<input type="password" name="password" autocomplete="current-password" required></label>`;
    return `<h2>Settings</h2><div class="settings">
  <div class="card"><h3>Profile</h3><form id="profileform" class="form">
    <label>Name<input type="text" name="name" autocomplete="name" maxlength="80" value="${esc(state.user.name)}" required></label>
    <p class="sub">Email: ${esc(user.email || '')}</p>
    <button class="b pri btn" ${disabled}>Save name</button></form></div>
  <div class="card"><h3>Household</h3><form id="householdform" class="form">${householdFields()}
    <button class="b pri btn" ${disabled}>Save household</button></form></div>
  ${usesPassword ? `<div class="card"><h3>Change email</h3><form id="emailform" class="form">
    <label>New email<input type="email" name="email" autocomplete="email" required></label>${currentPassword}
    <p class="sub">We'll email a link to the new address. Your email changes when you click it, and you'll then sign in again with the new email.</p>
    <button class="b pri btn" ${disabled}>Send confirmation link</button></form></div>
  <div class="card"><h3>Change password</h3><form id="pwform" class="form">${currentPassword}
    <label>New password (at least 6 characters)<input type="password" name="newpassword" autocomplete="new-password" minlength="6" required></label>
    <button class="b pri btn" ${disabled}>Change password</button></form></div>`
    : `<div class="card"><h3>Email and password</h3><p class="sub flush">You sign in with Google, so your email and password are managed in your Google account.</p></div>`}
  <div class="card danger"><h3>Delete account</h3>
    <p class="sub">Permanently deletes your account and everything saved in it: your pantry, meal plans and saved recipes. This can't be undone.</p>
    <form id="deleteform" class="form"><label>Type DELETE to confirm<input type="text" name="confirm" autocomplete="off" required></label>
    ${usesPassword ? currentPassword : '<p class="sub">You\'ll be asked to confirm with Google.</p>'}
    <button class="b btn danger" ${disabled}>Delete my account</button></form></div></div>`;
  },

  // Scan groceries: pick a photo, detect, fix the list, confirm
  scan() {
    const detected = state.detected, device = state.device, session = state.handoff;
    if (!device) return `<h2>Scan your groceries</h2><p class="sub">Which device are you using right now?</p>
  <div class="pick big"><button class="b btn" data-action="chooseDevice" data-device="phone">📱 I'm on my phone</button><button class="b btn" data-action="chooseDevice" data-device="laptop">💻 I'm on my laptop</button></div>`;
    const photoInput = useCamera => `<input type="file" data-photo accept="image/*" ${useCamera ? 'capture="environment"' : ''} hidden>`;
    const choosePhoto = device === 'phone'
      ? `<div class="pick"><label class="b pri btn">📷 Take a picture${photoInput(true)}</label><label class="b btn">🖼️ Upload from photos${photoInput(false)}</label></div>`
      : `<div class="pick"><label class="b btn">💻 Upload from this computer${photoInput(false)}</label><button class="b btn" data-action="startHandoff" ${session && !session.expired && !session.err ? 'disabled' : ''}>📱 Use my phone</button></div>${session ? views.handoff(session) : ''}`;
    const deviceChip = (value, label) =>
      `<button class="chip ${device === value ? 'on' : ''}" data-action="chooseDevice" data-device="${value}" aria-pressed="${device === value}">${label}</button>`;
    const detectedRow = (item, index) => `<div class="item"><span class="n">${state.editing === index
        ? `<input type="text" id="ed" value="${esc(item.n)}">`
        : `<b>${esc(item.n)}</b> <small>${Math.round(item.confidence * 100)}% confident</small>${item.confidence < .5 ? ' <span class="low">suggestion, please verify</span>' : ''}`}</span>
    ${state.editing === index
        ? `<button class="ic" data-action="saveDetected" data-index="${index}" data-tip="Save name" aria-label="Save name">✓</button>`
        : `<button class="ic" data-action="editDetected" data-index="${index}" data-tip="Rename" aria-label="Rename">✎</button>`}<button class="ic tip-end" data-action="removeDetected" data-index="${index}" data-tip="Remove from list" aria-label="Remove from list">×</button></div>`;
    return `<div class="row spread top"><div><h2>Scan your groceries</h2><p class="sub">Nothing is saved until you confirm.</p></div>
  <div class="device" role="group" aria-label="Which device are you using?">${deviceChip('phone', '📱 Phone')}${deviceChip('laptop', '💻 Laptop')}</div></div>
  <div class="grid"><div>${choosePhoto}
  <div class="prev">${state.imgUrl ? `<img src="${state.imgUrl}" alt="Grocery photo preview">` : 'Photo preview appears here'}</div>
  <button class="b pri btn" data-action="detect" ${!state.imgUrl || state.loading ? 'disabled' : ''}>${state.loading ? '<span class="spin"></span>Detecting…' : 'Detect ingredients'}</button></div>
  <div class="card"><h3>Detected ingredients</h3>${detected === null
      ? '<div class="empty">Choose a photo and select Detect ingredients.</div>'
      : detected.length ? detected.map(detectedRow).join('')
        : '<div class="empty">No supported groceries found. Retry with another photo or add ingredients below.</div>'}
   <div class="row add-row"><input type="text" id="miss" placeholder="Ingredient the scanner missed…"><button class="b" data-action="addDetected">Add missing ingredient</button></div>
   <button class="b pri btn full" data-action="confirmDetected" ${detected && detected.length ? '' : 'disabled'}>Confirm and save pantry</button></div></div>`;
  },

  // My pantry
  pantry() {
    const count = state.draft.length;
    return `<h2>My pantry <small class="sub">(${count} ingredient${count === 1 ? '' : 's'})</small></h2>
  <div class="row spread toolbar"><span class="sub flush">Staples such as salt, oil, water and flour are assumed when finding recipes.</span><button class="b pri btn" data-action="findRecipes">Find recipes →</button></div>
  <div class="grid"><div><input type="text" id="psearch" class="search-box" placeholder="Search pantry…"><div class="card" id="plist">${views.pantryList('')}</div>
  <button class="b mt-10" data-action="removeSelected" ${state.selected.size ? '' : 'disabled'}>Remove selected ingredient</button></div>
  <div><div class="card"><h3>Add an ingredient</h3><div class="row"><input type="text" id="newing" placeholder="e.g. Garlic" list="vocab"><button class="b" data-action="addIngredient">Add ingredient</button></div>
  <datalist id="vocab">${[...VOCAB].map(name => `<option value="${name}">`).join('')}</datalist>
  <div class="chips">${STAPLES.map(name => `<button class="chip" data-action="addStaple" data-name="${name}">+ ${name}</button>`).join('')}</div>
  <p class="sub flush">Empty names are rejected and duplicates are merged.</p></div>
  <div class="card mt-14"><p class="sub">${pantryDirty() ? 'You have unsaved changes.' : 'All changes saved.'}</p><button class="b pri btn full" data-action="savePantry" ${pantryDirty() ? '' : 'disabled'}>Save changes</button></div></div></div>
  ${count === 0 ? '<div class="empty">Your pantry is empty. <button class="b" data-action="goTo" data-tab="scan">Scan groceries</button> or add ingredients manually.</div>' : ''}`;
  },

  // The pantry list (redrawn on its own while you search)
  pantryList(query) {
    query = query.toLowerCase();
    const matches = state.draft.filter(item => item.n.includes(query));
    return matches.length
      ? matches.map(item => `<label class="item ${state.selected.has(item.n) ? 'sel' : ''}"><input type="checkbox" data-action="toggleSelect" data-name="${esc(item.n)}" ${state.selected.has(item.n) ? 'checked' : ''}><span class="n"><b>${esc(item.n)}</b></span><small>${item.src === 'photo' ? 'from photo' : 'added manually'} · ${esc(item.d)}</small></label>`).join('')
      : '<div class="empty">No matching ingredients.</div>';
  },

  // Find recipes: filters, search and results
  recipes() {
    if (state.openId && recipeById(state.openId)) return views.recipeDetail(recipeById(state.openId));
    const results = state.results;
    const card = recipe => `<div class="card rc">${recipe.image ? `<img src="${esc(recipe.image)}" alt="" loading="lazy">` : ''}<b>${esc(recipe.title)}</b>
      <div class="sub card-meta">${recipe.minutes != null ? recipe.minutes + ' min · ' : ''}${recipe.servings ? `Serves ${recipe.servings}${scaleFor(recipe.servings) > 1 ? ` (make ${scaleFor(recipe.servings)}×)` : ''} · ` : ''}${recipe.missing.length
        ? `<span class="low">Missing: ${recipe.missing.map(esc).join(', ')}</span>` : 'You have everything'}</div>
      <button class="b" data-action="openRecipe" data-id="${recipe.id}" ${state.opening ? 'disabled' : ''}>${state.opening === recipe.id ? '<span class="spin"></span>Loading…' : 'View recipe'}</button></div>`;
    const section = (title, list, emptyText) => `<h3 class="section-title">${title} (${list.length})</h3>${list.length
      ? `<div class="cards mt-8">${list.map(card).join('')}</div>` : `<div class="empty">${emptyText}</div>`}`;
    return `<h2>Find recipes</h2><p class="sub">Using your confirmed pantry:</p><div class="chips">${state.pantry.length
      ? state.pantry.map(item => `<span class="chip">${esc(item.n)}</span>`).join('')
      : '<span class="sub">No ingredients yet.</span>'}</div>
  ${views.filters()}
  <div class="row"><select id="maxt" aria-label="Maximum cooking time">${TIME_OPTIONS.map(([minutes, label]) => `<option value="${minutes}" ${String(state.maxTime) === String(minutes) ? 'selected' : ''}>${label}</option>`).join('')}</select>
  <button class="b pri btn" data-action="search" ${state.loading || !state.pantry.length ? 'disabled' : ''}>${state.loading ? '<span class="spin"></span>Searching…' : 'Search recipes'}</button></div>
  ${!state.pantry.length ? '<div class="empty">Add ingredients first. <button class="b" data-action="goTo" data-tab="scan">Scan groceries</button> <button class="b" data-action="goTo" data-tab="pantry">Edit pantry</button></div>' : ''}
  ${results ? section('You can make these', results.canMake, 'No recipe uses only what you have yet. Check the near misses below, or add more ingredients.')
      + section('Missing 1–2 ingredients', results.almost, 'No near misses either. Try adding more ingredients to your pantry.')
      + '<p class="sub mt-14">Recipes from Spoonacular. Salt, oil, water, flour and similar staples are assumed.</p>' : ''}`;
  },

  // Diet and avoid chips, with "+" for your own
  filters() {
    const chip = group => ([value, label]) => {
      const on = state[group].includes(value);
      return `<button class="chip ${on ? 'on' : ''}" data-action="toggleFilter" data-group="${group}" data-value="${esc(value)}" aria-pressed="${on}">${esc(label)}</button>`;
    };
    const custom = group => customFilters(group).map(([value, label]) =>
      `<button class="chip on" data-action="toggleFilter" data-group="${group}" data-value="${esc(value)}" data-tip="Remove" aria-label="Remove ${esc(label)}">${esc(label)} ×</button>`).join('');
    const addButton = (group, label) => state.adding === group
      ? `<form id="filterform" class="diet-add"><input name="value" type="text" required maxlength="40" aria-label="${label}" placeholder="${group === 'diets' ? 'e.g. Keto' : 'e.g. mushrooms'}" ${group === 'diets' ? 'list="extra-diets"' : ''} autocomplete="off">
        <button class="b pri">Add</button><button type="button" class="b" data-action="cancelAddingFilter">Cancel</button></form>`
      : `<button class="chip add" data-action="startAddingFilter" data-group="${group}" data-tip="${label}" aria-label="${label}">+</button>`;
    const row = (title, group, options, addLabel) =>
      `<div class="diet" role="group" aria-label="${title}"><span class="sub">${title}</span>${options.map(chip(group)).join('')}${custom(group)}${addButton(group, addLabel)}</div>`;
    return `<div class="card diets">${row('Diet', 'diets', DIET_OPTIONS, 'Add another diet')}${row('Avoid', 'avoid', AVOID_OPTIONS, 'Add a food to avoid')}
    <datalist id="extra-diets">${EXTRA_DIETS.map(([, label]) => `<option value="${label}">`).join('')}</datalist>
    ${state.addErr ? `<div class="low mt-4" role="alert">${esc(state.addErr)}</div>` : ''}
    <p class="sub filter-note">Saved to your account. Allergens are checked by ingredient name, so always read the recipe before cooking for someone with an allergy.</p></div>`;
  },

  // One recipe
  recipeDetail(recipe) {
    const missing = new Set(recipe.missing || []), scale = scaleFor(recipe.servings);
    const dietTags = recipe.diet ? [...DIET_OPTIONS.filter(([key]) => recipe.diet[key]), ...EXTRA_DIETS.filter(([, , tag]) => recipe.diet.tags?.includes(tag))] : [];
    return `<button class="b" data-action="backToResults">← Back to results</button><div class="card mt-12"><h2>${esc(recipe.title)}</h2>
  ${recipe.diet ? `<div class="chips">${dietTags.map(([, label]) => `<span class="chip">${label}</span>`).join('')}</div>` : ''}
  <p class="sub">Cooking time: ${recipe.minutes != null ? recipe.minutes + ' min' : 'not listed'}${recipe.sourceUrl ? ` · <a href="${esc(recipe.sourceUrl)}" target="_blank" rel="noopener">Original recipe</a>` : ''}</p>
  ${recipe.image ? `<img class="hero" src="${esc(recipe.image)}" alt="">` : ''}
  ${recipe.servings ? `<div class="bar portion">🍽️ ${portionNote(recipe.servings)}</div>` : ''}
  <h3>Ingredients</h3><ul>${recipe.ingredients.map(i => `<li>${esc(i.text)}${missing.has(i.name) ? ' <span class="low">not in your pantry</span>' : ''}</li>`).join('')}</ul>
  <p class="sub">${scale > 1 ? `Amounts are for ${recipe.servings} serving${recipe.servings > 1 ? 's' : ''}. Multiply them by ${scale} for your household.` : 'Compare your amounts with the recipe.'}</p>
  <h3>Instructions</h3>${recipe.steps.length ? `<ol>${recipe.steps.map(step => `<li>${esc(step)}</li>`).join('')}</ol>` : '<p class="sub">No instructions listed. See the original recipe.</p>'}
  <button class="b pri btn" data-action="addToPlan" data-id="${recipe.id}">Add to meal plan</button></div>`;
  },

  // Weekly plan grid
  plan() {
    const monday = parseDate(state.week), pantryNames = pantrySet(), moving = state.moving;
    const days = [...Array(7)].map((_, i) => {
      const day = new Date(monday);
      day.setDate(day.getDate() + i);
      return day;
    });
    // one box in the grid; its key looks like "2026-12-09|dinner"
    const slot = (day, meal) => {
      const slotKey = toDateKey(day) + '|' + meal, recipe = recipeById(state.planDraft[slotKey]);
      if (!recipe) return `<button class="slot ${moving ? 'target' : ''}" data-action="clickSlot" data-slot="${slotKey}" data-drop="${slotKey}">${moving ? 'Move here' : '+ Add'}</button>`;
      const needs = missingIngredients(recipe, pantryNames), needsMore = needs.length > 0;
      if (moving && moving !== slotKey) // while moving, other meals become swap targets
        return `<button class="slot f target ${needsMore ? 'rv' : ''}" data-action="clickSlot" data-slot="${slotKey}" data-drop="${slotKey}"><b>${esc(recipe.title)}</b><div class="sub slot-note">Swap here</div></button>`;
      return `<div class="slot f ${needsMore ? 'rv' : ''} ${moving === slotKey ? 'moving' : ''}" draggable="true" data-drag="${slotKey}" data-drop="${slotKey}"><b>${esc(recipe.title)}</b>${scaleFor(recipe.servings) > 1 ? `<div class="sub slot-scale">Make ${scaleFor(recipe.servings)}×</div>` : ''}${needsMore ? `<div class="low">Needs: ${needs.map(esc).join(', ')}</div>` : ''}
        <div class="row slot-actions"><button class="ic" data-action="startMove" data-slot="${slotKey}" data-tip="Move to another day" aria-label="Move to another day">⇄</button><button class="ic tip-end" data-action="clearSlot" data-slot="${slotKey}" data-tip="Remove from plan" aria-label="Remove from plan">×</button></div></div>`;
    };
    const pickerSlot = state.picker;
    const choices = Object.values(state.recipes).sort((a, b) => missingIngredients(a, pantryNames).length - missingIngredients(b, pantryNames).length);
    const choiceRow = recipe => {
      const needs = missingIngredients(recipe, pantryNames);
      return `<div class="item"><span class="n"><b>${esc(recipe.title)}</b> <small>${recipe.minutes != null ? recipe.minutes + ' min' : 'time not listed'}</small>${needs.length ? ` <span class="low">needs ${needs.map(esc).join(', ')}</span>` : ''}</span><button class="b" data-action="pickRecipe" data-id="${recipe.id}">Choose</button></div>`;
    };
    const movingRecipe = moving && recipeById(state.planDraft[moving]);
    return `<h2>Weekly plan</h2>
  <div class="row week-bar"><button class="b" data-action="changeWeek" data-days="-7" aria-label="Previous week">◀</button><b>Week of ${formatDate(monday, {month: 'short', day: 'numeric', year: 'numeric'})}</b><button class="b" data-action="changeWeek" data-days="7" aria-label="Next week">▶</button>
  <button class="b pri btn push-right" data-action="savePlan" ${planDirty() ? '' : 'disabled'}>Save weekly plan</button></div>
  ${state.placing && recipeById(state.placing) ? `<div class="bar">Choose a day and meal slot for <b>${esc(recipeById(state.placing).title)}</b>.</div>` : ''}
  ${movingRecipe ? `<div class="bar" role="status">Moving <b>${esc(movingRecipe.title)}</b>: click an empty slot to move it there, or another meal to swap them. <button class="b ml-6" data-action="cancelMove">Cancel</button></div>`
      : '<p class="sub plan-tip">Tip: drag a meal to another day to move it, or onto another meal to swap them.</p>'}
  <div class="wrap"><div class="plan"><div></div>${days.map(day => `<b>${formatDate(day, {weekday: 'short'})}</b>`).join('')}
  ${mealRows().map(meal => `<b>${capitalize(meal)}</b>${days.map(day => slot(day, meal)).join('')}`).join('')}</div></div>
  <p class="sub mt-10">Planning an ingredient across several meals does not reserve or deduct quantities.</p>
  ${pickerSlot ? `<div class="card mt-14"><h3>Choose a recipe · ${formatDate(parseDate(pickerSlot.split('|')[0]), {weekday: 'short'})} ${pickerSlot.split('|')[1]}</h3>
   ${choices.length ? choices.map(choiceRow).join('') : '<div class="empty">No saved recipes yet. Open a recipe in Find recipes and it will be listed here.</div>'}
   <button class="b mt-8" data-action="closePicker">Cancel</button></div>` : ''}`;
  }
};

/* ---- Drawing the page ---- */

const NAV_TABS = [['scan', 'Scan groceries'], ['pantry', 'My pantry'], ['recipes', 'Find recipes'], ['plan', 'Weekly plan']];

// Redraws the whole page. Called after every change.
export function render() {
  $who.innerHTML = state.user ? `<div class="menu ${state.menuShut ? 'shut' : ''}"><button class="menu-btn" data-action="toggleMenu" aria-haspopup="true">${esc(state.user.name || state.user.email)} ▾</button>
    <div class="menu-list"><div>${state.phase === 'in' ? '<button data-action="goTo" data-tab="settings">Settings</button>' : ''}<button data-action="signOut">Sign out</button></div></div></div>` : '';
  if (state.phase !== 'in') {
    $nav.innerHTML = '';
    $app.innerHTML = state.phase === 'out' ? views.auth()
      : state.phase === 'error' ? `<div class="bar err" role="alert">${esc(state.bootErr)}</div><button class="b" data-action="reload">Reload</button>`
      : '<div class="empty"><span class="spin"></span>Loading…</div>';
    return;
  }
  if (!state.people || !state.meals) { // first sign-in: ask the household questions first
    $nav.innerHTML = '';
    $app.innerHTML = (state.err ? `<div class="bar err" role="alert">${esc(state.err)}</div>` : '') + views.setup();
    return;
  }
  $nav.innerHTML = NAV_TABS.map(([tab, label]) => `<button data-action="goTo" data-tab="${tab}" class="${state.tab === tab ? 'on' : ''}">${label}</button>`).join('');
  const prompt = state.prompt;
  $app.innerHTML = (prompt ? `<div class="bar" role="alert">${esc(prompt.msg)} <span class="row prompt-actions"><button class="b pri btn" data-action="promptSave">Save</button><button class="b" data-action="promptDiscard">Discard</button><button class="b" data-action="promptCancel">Cancel</button></span></div>` : '')
    + (state.msg ? `<div class="bar" role="status">${esc(state.msg)}</div>` : '')
    + (state.err ? `<div class="bar err" role="alert">${esc(state.err)}</div>` : '')
    + views[state.tab]();
}
