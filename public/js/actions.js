/* What each button and form does. Each action changes the state, then calls render(). */
import {state, pantryDirty, planDirty, pantrySet, recipeById, addToList} from './state.js';
import {$, sleep, normalizeName, pantryHas, toDateKey, parseDate} from './helpers.js';
import {MEAL_ROWS, DIET_OPTIONS, AVOID_OPTIONS, EXTRA_DIETS} from './options.js';
import {FB, saving, session, persist, saveRecipe, deleteUserData, authError, reauth, SETTINGS_ERRORS} from './firebase.js';
import {api, postJson, userError, detectIngredients, searchRecipes, fetchRecipe} from './api.js';
import {render, $who} from './views.js';

/* ---- Shared helpers ---- */

// Shows the "unsaved changes: Save / Discard / Cancel" bar
function askToSave(msg, onSave, onDiscard, then) {
  state.prompt = {msg, onSave, onDiscard, then};
  render();
}

// Switches tab
function showTab(tab) {
  state.tab = tab;
  state.moving = null;
  if (tab !== 'scan') state.handoff = null; // stop waiting for the phone
  state.msg = state.err = null;
  if (tab !== 'recipes') state.openId = null;
  render();
}

// Moves a meal to another slot (swaps if that slot has one)
export function moveMeal(from, to) {
  state.moving = null;
  if (from !== to && state.planDraft[from]) {
    const movingMeal = state.planDraft[from], otherMeal = state.planDraft[to];
    state.planDraft[to] = movingMeal;
    if (otherMeal) state.planDraft[from] = otherMeal;
    else delete state.planDraft[from];
  }
  render();
}

// Shows another week
function loadWeek(monday) {
  state.week = monday;
  state.moving = null;
  state.planDraft = {...(state.plans[monday] || {})};
  state.picker = null;
  render();
}

// Remember the cooking time picked so a redraw doesn't reset it
function keepTime() {
  if ($('#maxt')) state.maxTime = $('#maxt').value;
}

function filtersChanged() {
  if (state.results) state.msg = 'Filters changed. Search again to update the results.';
  persist();
  render();
}

// Runs a Settings change and shows the result or an error
async function settingsTask(task, successMsg) {
  if (state.busy) return;
  Object.assign(state, {busy: true, err: null, msg: null});
  render();
  try {
    const msg = await task();
    if (state.phase !== 'in') return; // the account was deleted
    state.msg = msg || successMsg;
  } catch (error) {
    console.error(error);
    state.err = error.userMsg || SETTINGS_ERRORS[error.code] || (error.code ? authError(error) : 'Something went wrong. Please retry.');
  }
  state.busy = false;
  render();
}

/* ---- Photos ---- */

// Shows the chosen photo
export function usePhoto(file) {
  if (!file.type.startsWith('image/') || file.size > 25 * 1024 * 1024) {
    state.err = 'Please choose a photo up to 25 MB.';
    return render();
  }
  state.err = null;
  if (state.imgUrl) URL.revokeObjectURL(state.imgUrl); // free the old preview
  state.file = file;
  state.detected = null;
  state.imgUrl = URL.createObjectURL(file);
  render();
}

// Checks every 1.5s if the phone sent a photo
async function watchHandoff(handoff) {
  let failures = 0;
  while (state.handoff === handoff) {
    await sleep(1500);
    if (state.handoff !== handoff) return; // closed or replaced
    if (Date.now() > handoff.expiresAt) {
      handoff.expired = true;
      return render();
    }
    try {
      const reply = await api(`/api/handoff/${encodeURIComponent(handoff.id)}?since=${handoff.version}`);
      failures = 0;
      if (state.handoff === handoff && reply.image) {
        handoff.version = reply.version;
        const bytes = Uint8Array.from(atob(reply.image.data), c => c.charCodeAt(0));
        usePhoto(new File([bytes], 'phone-photo.jpg', {type: reply.image.media_type}));
      }
    } catch (error) {
      if (state.handoff !== handoff) return;
      if (error.status === 404) handoff.expired = true;
      else if (++failures >= 5) handoff.err = error.userMsg || 'Lost the connection to the server. Please retry.';
      else continue; // small hiccup, keep trying
      return render();
    }
  }
}

/* ---- Actions ---- */

export const actions = {
  /* Sign-in */
  authMode({mode}) {
    Object.assign(state.auth, {mode, err: null, info: null});
    render();
  },
  // Google pop-up sign-in
  async googleSignIn() {
    const form = state.auth;
    if (form.busy) return;
    Object.assign(form, {busy: true, err: null, info: null});
    render();
    try {
      await FB.signInWithPopup(FB.auth, new FB.GoogleAuthProvider());
    } catch (error) {
      form.err = authError(error);
    }
    form.busy = false;
    render();
  },
  // Sign in, sign up or send a reset link
  async submitAuth(fields) {
    const form = state.auth;
    if (form.busy) return;
    Object.assign(form, {busy: true, err: null, info: null, email: fields.email.trim()});
    if (fields.name != null) form.name = fields.name.trim();
    render();
    try {
      if (form.mode === 'reset') {
        await FB.sendPasswordResetEmail(FB.auth, form.email);
        Object.assign(form, {mode: 'signin', info: 'If there is an account for that email, a reset link is on its way. Check your inbox and spam folder.'});
      } else if (form.mode === 'signup') {
        session.pendingName = form.name;
        const credential = await FB.createUserWithEmailAndPassword(FB.auth, form.email, fields.password);
        await FB.updateProfile(credential.user, {displayName: form.name});
      } else await FB.signInWithEmailAndPassword(FB.auth, form.email, fields.password);
    } catch (error) {
      console.error(error);
      form.err = authError(error);
    }
    form.busy = false;
    render();
  },
  // Sign out (asks first if there are unsaved changes)
  signOut() {
    const signOutNow = async () => {
      state.prompt = null;
      await saving; // let any save finish first
      await FB.signOut(FB.auth);
    };
    if (pantryDirty() || planDirty()) return askToSave('You have unsaved changes.',
      () => {
        if (pantryDirty()) actions.savePantry();
        if (planDirty()) actions.savePlan();
      },
      () => {},
      signOutNow);
    signOutNow();
  },
  reload() {
    location.reload();
  },

  /* Account menu and Settings */
  toggleMenu() { // tapping your name (hover works on a computer)
    state.menuShut = false;
    $who.querySelector('.menu')?.classList.toggle('open');
  },
  // Household questions (first sign-in and Settings)
  async saveHousehold(fields) {
    const people = Math.round(+fields.people), meals = +fields.meals;
    if (!(people >= 1 && people <= 20) || !MEAL_ROWS[meals]) {
      state.msg = null;
      state.err = 'Enter how many people you cook for (1 to 20), and choose how many meals a day.';
      return render();
    }
    const firstTime = !state.people;
    Object.assign(state, {people, meals, busy: true, err: null});
    render();
    await persist();
    state.busy = false;
    if (!state.err) state.msg = firstTime ? 'All set. Start by scanning your groceries.' : 'Household saved.';
    render();
  },
  saveProfile(fields) {
    settingsTask(async () => {
      const name = fields.name.trim();
      if (!name) throw userError('Enter a name.');
      await FB.updateProfile(FB.auth.currentUser, {displayName: name});
      state.user.name = name;
      await persist();
    }, 'Name saved.');
  },
  changeEmail(fields) {
    settingsTask(async () => {
      const email = fields.email.trim();
      await reauth(fields.password);
      await FB.verifyBeforeUpdateEmail(FB.auth.currentUser, email);
      return `We sent a confirmation link to ${email}. Your email changes when you click it.`;
    });
  },
  changePassword(fields) {
    settingsTask(async () => {
      await reauth(fields.password);
      await FB.updatePassword(FB.auth.currentUser, fields.newpassword);
    }, 'Password changed.');
  },
  // Deletes the account and all its data
  deleteAccount(fields) {
    if (fields.confirm.trim().toUpperCase() !== 'DELETE') {
      state.msg = null;
      state.err = 'Type DELETE to confirm.';
      return render();
    }
    settingsTask(async () => {
      await reauth(fields.password); // Firebase needs a recent sign-in
      await deleteUserData();
    });
  },

  /* Navigation */
  // Change tab (asks first if there are unsaved changes)
  goTo({tab}) {
    const leaveTab = () => {
      state.prompt = null;
      showTab(tab);
    };
    if (state.tab === 'pantry' && pantryDirty()) return askToSave('You have unsaved pantry changes.',
      () => actions.savePantry(),
      () => {
        state.draft = state.pantry.map(item => ({...item}));
        state.selected.clear();
      },
      leaveTab);
    if (state.tab === 'plan' && planDirty()) return askToSave('You have an unsaved meal plan.',
      () => actions.savePlan(),
      () => {
        state.planDraft = {...(state.plans[state.week] || {})};
      },
      leaveTab);
    showTab(tab);
  },
  findRecipes() {
    actions.goTo({tab: 'recipes'});
  },
  promptSave() {
    const prompt = state.prompt;
    prompt.onSave();
    prompt.then();
  },
  promptDiscard() {
    const prompt = state.prompt;
    prompt.onDiscard();
    prompt.then();
  },
  promptCancel() {
    state.prompt = null;
    render();
  },

  /* Scan groceries */
  chooseDevice({device}) {
    state.device = device;
    localStorage.setItem('pp-device', device);
    if (device === 'phone') state.handoff = null;
    render();
  },
  // "Use my phone": make a QR code and wait for the photo
  async startHandoff() {
    const handoff = {loading: true, version: 0};
    state.handoff = handoff;
    state.err = null;
    render();
    try {
      Object.assign(handoff, await postJson('/api/handoff', {}), {loading: false});
    } catch (error) {
      console.error(error);
      if (state.handoff !== handoff) return;
      Object.assign(handoff, {loading: false, err: error.userMsg || 'Could not make a QR code. Please retry.'});
      return render();
    }
    if (state.handoff !== handoff) return;
    render();
    watchHandoff(handoff);
  },
  stopHandoff() {
    state.handoff = null;
    render();
  },
  // Send the photo to be scanned
  async detect() {
    if (state.loading || !state.file) return;
    state.loading = true;
    state.err = null;
    render();
    try {
      state.detected = await detectIngredients(state.file);
    } catch (error) {
      console.error(error);
      state.err = error.userMsg || 'Detection failed. Retry or enter ingredients manually.';
    }
    state.loading = false;
    render();
  },
  editDetected({index}) {
    state.editing = +index;
    render();
  },
  saveDetected({index}) {
    const name = normalizeName($('#ed').value);
    if (name) state.detected[index].n = name;
    state.editing = null;
    render();
  },
  removeDetected({index}) {
    state.detected.splice(index, 1);
    state.editing = null;
    render();
  },
  addDetected() {
    const name = normalizeName($('#miss').value);
    if (!name) {
      state.err = 'Enter an ingredient name first.';
      return render();
    }
    state.err = null;
    if (!state.detected) state.detected = [];
    if (!state.detected.some(item => item.n === name)) state.detected.push({n: name, confidence: 1});
    render();
  },
  // Save the scanned ingredients to the pantry
  confirmDetected() {
    // add to both lists so unsaved pantry edits aren't lost
    const keptEdits = pantryDirty();
    state.detected.forEach(item => {
      addToList(state.pantry, item.n, 'photo');
      addToList(state.draft, item.n, 'photo');
    });
    persist();
    state.detected = null;
    state.file = state.imgUrl = null;
    state.results = null;
    showTab('pantry');
    state.msg = 'Pantry saved. Duplicate ingredients were merged.' + (keptEdits ? ' Your other unsaved changes are still here: select Save changes to keep them.' : '');
    render();
  },

  /* My pantry */
  addIngredient() {
    const input = $('#newing');
    if (!normalizeName(input.value)) {
      state.err = 'Ingredient names cannot be empty.';
      return render();
    }
    state.err = null;
    addToList(state.draft, input.value, 'manual');
    render();
  },
  addStaple({name}) {
    addToList(state.draft, name, 'manual');
    render();
  },
  toggleSelect({name}) {
    state.selected.has(name) ? state.selected.delete(name) : state.selected.add(name);
    render();
  },
  removeSelected() {
    state.draft = state.draft.filter(item => !state.selected.has(item.n));
    state.selected.clear();
    render();
  },
  // Save My pantry changes
  savePantry() {
    state.pantry = state.draft.map(item => ({...item}));
    state.results = null;
    persist();
    state.msg = 'Pantry changes saved.';
    render();
  },

  /* Recipe filters */
  // Turn a filter chip on or off
  toggleFilter({group, value}) {
    keepTime();
    state[group] = state[group].includes(value) ? state[group].filter(v => v !== value) : [...state[group], value];
    filtersChanged();
  },
  startAddingFilter({group}) {
    keepTime();
    Object.assign(state, {adding: group, addErr: null});
    render();
    $('#filterform input').focus();
  },
  cancelAddingFilter() {
    keepTime();
    Object.assign(state, {adding: null, addErr: null});
    render();
  },
  // Add a diet or food typed in the "+" box
  saveCustomFilter({value}) {
    const group = state.adding, typed = value.trim().toLowerCase().replace(/\s+/g, ' ');
    keepTime();
    let key;
    if (group === 'diets') { // only diets Spoonacular knows
      const allDiets = [...DIET_OPTIONS, ...EXTRA_DIETS], lettersOnly = text => text.toLowerCase().replace(/[^a-z0-9]/g, '');
      key = allDiets.find(option => option.some(name => lettersOnly(name) === lettersOnly(typed))
        || (typed.length > 3 && lettersOnly(option[2] || option[1]).startsWith(lettersOnly(typed))))?.[0];
      if (!key) {
        state.addErr = `Recipes can be filtered for these diets: ${allDiets.map(([, label]) => label).join(', ')}.`;
        return render();
      }
    } else { // any food
      key = AVOID_OPTIONS.find(([option, label]) => [option, label.toLowerCase(), option.replace(/s$/, '')].includes(typed))?.[0] || typed;
      if (!/^[a-z][a-z '-]{1,39}$/.test(key)) {
        state.addErr = 'Type a food name using letters only, for example "mushrooms".';
        return render();
      }
    }
    if (!state[group].includes(key)) state[group] = [...state[group], key];
    Object.assign(state, {adding: null, addErr: null});
    filtersChanged();
  },

  /* Recipe search */
  // Search recipes with the pantry and filters
  async search() {
    if (state.loading) return;
    state.adding = null;
    state.maxTime = $('#maxt').value;
    state.loading = true;
    state.err = null;
    render();
    try {
      state.results = await searchRecipes(state.pantry.map(item => item.n), +state.maxTime || 0, state.diets, state.avoid);
    } catch (error) {
      console.error(error);
      state.err = error.userMsg || 'Search failed. Please try again.';
    }
    state.loading = false;
    render();
  },
  // Open a recipe
  async openRecipe({id}) {
    id = +id;
    if (state.opening) return;
    if (!recipeById(id)) { // first time: fetch it and save it
      state.opening = id;
      state.err = null;
      render();
      try {
        const recipe = await fetchRecipe(id), pantryNames = pantrySet();
        const result = state.results && [...state.results.canMake, ...state.results.almost].find(r => r.id === id);
        const names = recipe.ingredients.map(i => i.name);
        const missing = result ? result.missing : names.filter(name => !pantryHas(name, pantryNames));
        state.recipes[id] = {...recipe, missing, matched: names.filter(name => pantryHas(name, pantryNames))};
        saveRecipe(id);
      } catch (error) {
        console.error(error);
        state.err = error.userMsg || 'Could not load the recipe. Please retry.';
      }
      state.opening = null;
      if (!recipeById(id)) return render();
    }
    state.openId = id;
    render();
  },
  backToResults() {
    state.openId = null;
    render();
  },
  // "Add to meal plan": go to the plan and pick a slot
  addToPlan({id}) {
    state.placing = +id;
    state.openId = null;
    showTab('plan');
  },

  /* Weekly plan */
  // Previous / next week
  changeWeek({days}) {
    const monday = parseDate(state.week);
    monday.setDate(monday.getDate() + +days);
    const newWeek = toDateKey(monday);
    if (planDirty()) return askToSave('Save changes to this week before switching?',
      () => actions.savePlan(),
      () => {},
      () => {
        state.prompt = null;
        loadWeek(newWeek);
      });
    loadWeek(newWeek);
  },
  // Click a box in the plan
  clickSlot({slot}) {
    if (state.moving) return moveMeal(state.moving, slot);
    if (state.placing) { // put the waiting recipe here
      state.planDraft[slot] = state.placing;
      state.placing = null;
    } else state.picker = slot; // or open the recipe list
    render();
  },
  startMove({slot}) {
    state.moving = state.moving === slot ? null : slot; // clicking ⇄ again cancels
    state.placing = state.picker = null;
    render();
  },
  cancelMove() {
    state.moving = null;
    render();
  },
  clearSlot({slot}) {
    delete state.planDraft[slot];
    render();
  },
  pickRecipe({id}) {
    state.planDraft[state.picker] = +id;
    state.picker = null;
    render();
  },
  closePicker() {
    state.picker = null;
    render();
  },
  // Save the weekly plan
  savePlan() {
    state.plans[state.week] = {...state.planDraft};
    persist();
    state.msg = 'Weekly plan saved.';
    render();
  }
};
