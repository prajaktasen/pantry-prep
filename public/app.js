/* ---- Data: common ingredient names, used for autocomplete and to tidy up typed names ---- */
const VOCAB = new Set(['tomato', 'onion', 'garlic', 'potato', 'carrot', 'bell pepper', 'spinach', 'banana', 'apple', 'egg',
  'milk', 'butter', 'cheese', 'cheddar', 'chicken breast', 'ground beef', 'ground turkey', 'rice', 'pasta', 'bread',
  'tortilla', 'flour', 'sugar', 'salt', 'oil', 'olive oil', 'soy sauce']);
const ALIAS = {
  tomatoes: 'tomato',
  onions: 'onion',
  'bell peppers': 'bell pepper',
  peppers: 'bell pepper',
  pepper: 'bell pepper',
  eggs: 'egg',
  potatoes: 'potato',
  carrots: 'carrot',
  bananas: 'banana',
  tortillas: 'tortilla',
  'garlic clove': 'garlic',
  'garlic cloves': 'garlic'
};
const STAPLES = ['salt', 'oil', 'butter', 'garlic', 'flour', 'soy sauce'];
const norm = s => {
  s = String(s).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (ALIAS[s]) return ALIAS[s];
  if (VOCAB.has(s)) return s;
  for (const k of [1, 2])
    if (s.length > k + 2 && VOCAB.has(s.slice(0, -k))) return s.slice(0, -k);
  return s
};
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const pd = s => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d)
};
const mondayOf = d => {
  d = new Date(d);
  d.setDate(d.getDate() - (d.getDay() + 6) % 7);
  return iso(d)
};
const fmt = (d, o) => d.toLocaleDateString('en-US', o);

/* ---- AppState ---- */
// phase: 'boot' (loading sign-in) -> 'out' (sign-in page) or 'loading' (fetching your data) -> 'in', or 'error'
const fresh = () => ({
  phase: 'boot', user: null, bootErr: null, menuShut: false, busy: false, device: localStorage.getItem('pp-device'), handoff: null, auth: {mode: 'signin', email: '', name: '', busy: false, err: null, info: null},
  tab: 'scan', pantry: [], draft: [], sel: new Set(), file: null, imgUrl: null, det: null, editing: null, loading: false, msg: null, err: null,
  maxTime: '', diets: [], avoid: [], people: null, meals: null, adding: null, addErr: null, results: null, openId: null, opening: null, plans: {}, planDraft: {}, week: mondayOf(new Date()), placing: null, moving: null, picker: null, prompt: null,
  recipes: {} // recipe id -> details for recipes you've opened; meal plans refer to these
});
const S = fresh();

/* ---- Account and storage: Firebase Authentication + Firestore ----
   users/{uid}               {pantry, plans, email, name, updatedAt}
   users/{uid}/recipes/{id}  one document per recipe you've opened */
const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/11.10.0/';
let FB = null; // Firebase functions plus FB.auth and FB.db, set by boot()
let pendingName = ''; // name typed at sign-up, used before Firebase reports it back
let saving = Promise.resolve(); // the latest save, so sign-out can wait for it
let notice = ''; // message for the sign-in page, e.g. after deleting an account
const userDoc = () => FB.doc(FB.db, 'users', S.user.uid);
const recipeDoc = id => FB.doc(userDoc(), 'recipes', String(id));
const userData = () => ({pantry: S.pantry, plans: S.plans, diets: S.diets, avoid: S.avoid, people: S.people, meals: S.meals, email: S.user.email, name: S.user.name, updatedAt: FB.serverTimestamp()});
function saveFailed(e) {
  console.error(e);
  S.msg = null;
  S.err = 'Could not save to your account. Check your internet connection and try again.';
  render()
}
function persist() { // saves pantry and meal plans
  return saving = FB.setDoc(userDoc(), userData()).catch(saveFailed)
}
function saveRecipe(id) {
  return saving = FB.setDoc(recipeDoc(id), S.recipes[id]).catch(saveFailed)
}
async function loadData() {
  const snap = await FB.getDoc(userDoc());
  if (snap.exists()) {
    const d = snap.data();
    S.user.name = S.user.name || d.name || '';
    S.pantry = d.pantry || [];
    S.plans = d.plans || {};
    S.diets = d.diets || [];
    S.avoid = d.avoid || [];
    S.people = d.people || null;
    S.meals = d.meals || null;
    (await FB.getDocs(FB.collection(userDoc(), 'recipes'))).forEach(r => S.recipes[r.id] = r.data());
    if (d.name !== S.user.name || d.email !== S.user.email) persist();
  } else { // first sign-in: create the account's data, moving over anything saved in this browser by older versions
    let local = null;
    try {
      local = JSON.parse(localStorage.getItem('pp1') || 'null')
    } catch (e) {}
    if (local) {
      S.pantry = local.pantry || [];
      S.plans = local.plans || {};
      S.recipes = local.recipes || {}
    }
    await Promise.all([FB.setDoc(userDoc(), userData()), ...Object.keys(S.recipes).map(id => FB.setDoc(recipeDoc(id), S.recipes[id]))]);
    if (local) {
      localStorage.removeItem('pp1');
      S.msg = 'The pantry, meal plans and recipes saved in this browser were moved to your account.'
    }
  }
  S.draft = S.pantry.map(x => ({...x}));
  S.planDraft = {...(S.plans[S.week] || {})}
}
async function onUser(user) {
  Object.assign(S, fresh());
  if (!user) {
    S.phase = 'out';
    S.auth.info = notice;
    notice = '';
    return render()
  }
  S.user = {uid: user.uid, email: user.email || '', name: user.displayName || pendingName};
  pendingName = '';
  S.phase = 'loading';
  render();
  try {
    await loadData();
    if (FB.auth.currentUser?.uid !== user.uid) return; // signed out while loading
    S.phase = 'in'
  } catch (e) {
    console.error(e);
    if (FB.auth.currentUser?.uid !== user.uid) return;
    S.phase = 'error';
    S.bootErr = 'Could not load your pantry. Check your internet connection and reload the page.'
  }
  render()
}
async function boot() {
  render();
  try {
    if (location.protocol === 'file:') throw userError('This needs the PantryPrep server. ' + START_SERVER);
    const {firebase} = await api('/api/config');
    const [app, auth, store] = await Promise.all(['firebase-app', 'firebase-auth', 'firebase-firestore'].map(m => import(FIREBASE_SDK + m + '.js')));
    const fbApp = app.initializeApp(firebase);
    FB = {...auth, ...store, auth: auth.getAuth(fbApp), db: store.getFirestore(fbApp)};
    FB.onAuthStateChanged(FB.auth, onUser);
  } catch (e) {
    console.error(e);
    S.phase = 'error';
    S.bootErr = e.userMsg || 'Could not load sign-in. Check your internet connection and reload the page.';
    render()
  }
}
const AUTH_ERRORS = {
  'auth/invalid-credential': 'Wrong email or password.',
  'auth/wrong-password': 'Wrong email or password.',
  'auth/user-not-found': 'Wrong email or password.',
  'auth/email-already-in-use': 'An account with this email already exists. Sign in instead, or reset your password.',
  'auth/weak-password': 'Use a password with at least 6 characters.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/missing-password': 'Enter your password.',
  'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again, or reset your password.',
  'auth/network-request-failed': 'Could not reach the sign-in service. Check your internet connection.',
  'auth/popup-blocked': 'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.',
  'auth/account-exists-with-different-credential': 'This email already has an account with a different sign-in method. Sign in with your email and password.',
  'auth/operation-not-allowed': 'This sign-in method is turned off. Turn it on in Firebase under Authentication → Sign-in method.',
  'auth/unauthorized-domain': 'This website address is not allowed to sign in. Add it in Firebase under Authentication → Settings → Authorized domains.'
};
const hasPassword = () => FB.auth.currentUser.providerData.some(p => p.providerId === 'password');
// Changing the email or password, or deleting the account, needs a fresh sign-in
async function reauth(password) {
  const u = FB.auth.currentUser;
  if (hasPassword()) await FB.reauthenticateWithCredential(u, FB.EmailAuthProvider.credential(u.email, password));
  else await FB.reauthenticateWithPopup(u, new FB.GoogleAuthProvider())
}
const SETTINGS_ERRORS = {
  'auth/invalid-credential': 'Your current password is wrong.',
  'auth/wrong-password': 'Your current password is wrong.',
  'auth/user-mismatch': 'Choose the Google account you are signed in with.',
  'auth/requires-recent-login': 'For your security, sign out, sign in again, then retry.'
};
// Runs a settings change: shows "Please wait", then the result or a friendly error
async function settingsTask(fn, okMsg) {
  if (S.busy) return;
  Object.assign(S, {busy: true, err: null, msg: null});
  render();
  try {
    const msg = await fn();
    if (S.phase !== 'in') return; // the account was deleted
    S.msg = msg || okMsg
  } catch (e) {
    console.error(e);
    S.err = e.userMsg || SETTINGS_ERRORS[e.code] || (e.code ? authError(e) : 'Something went wrong. Please retry.')
  }
  S.busy = false;
  render()
}
const authError = e => ['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(e.code)
  ? null : (AUTH_ERRORS[e.code] || 'Sign-in failed. Please try again.');
const names = a => a.map(x => x.n).sort().join('|');
const pDirty = () => names(S.draft) !== names(S.pantry);
const planDirty = () => JSON.stringify(Object.entries(S.planDraft).sort()) !== JSON.stringify(Object.entries(S.plans[S.week] || {}).sort());
const pset = () => new Set(S.pantry.map(x => x.n));
const byId = id => S.recipes[id];
// Does the pantry cover a recipe ingredient? "cheddar" covers "extra sharp cheddar cheese", "egg" covers "eggs".
const singular = w => w.replace(/ies$/, 'y').replace(/(oes|ches|shes|sses)$/, m => m.slice(0, -2)).replace(/([^s])s$/, '$1');
const words = s => norm(s).split(' ').map(singular);
const hasIng = (name, set) => {
  const w = new Set(words(name));
  return [...set].some(p => words(p).every(x => w.has(x)))
};
// What a saved recipe still needs: what Spoonacular said was missing (unless you've added it since),
// plus anything your pantry covered when you opened it but no longer does.
const needs = (r, set) => [...(r.missing || []), ...(r.matched || [])].filter(n => !hasIng(n, set));

const userError = msg => Object.assign(new Error(msg), {userMsg: msg});
const START_SERVER = 'In the project folder run "npm start", then open http://localhost:8000.';
// Calls an endpoint on server/server.js; failures become errors whose message the app can show.
async function api(path, options = {}) {
  if (location.protocol === 'file:') throw userError('This needs the PantryPrep server. ' + START_SERVER);
  let res;
  try {
    const headers = {...options.headers}, u = FB && FB.auth.currentUser;
    if (u) headers.Authorization = 'Bearer ' + await u.getIdToken(); // the server checks who's asking
    res = await fetch(path, {...options, headers})
  } catch (e) {
    throw userError('Could not reach the PantryPrep server. ' + START_SERVER)
  }
  const body = await res.json().catch(() => ({}));
  if ((res.status === 404 || res.status === 501) && !body.error) // page served by something other than server/server.js
    throw userError('This needs the PantryPrep server, not a plain file server. ' + START_SERVER);
  if (!res.ok) throw Object.assign(userError(body.error || 'Something went wrong. Please retry.'), {status: res.status});
  return body
}
const postJson = (path, data) => api(path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)});

/* ---- ClaudeDetector: sends the photo to server/server.js, which asks Claude to list the ingredients ---- */
const CONFIDENCE = {high: 0.95, medium: 0.75, low: 0.4}; // below 0.5 shows "please verify"
async function shrinkPhoto(file, maxSide = 1568) {
  // Claude downsizes anything larger anyway, so shrinking first makes uploads faster and cheaper
  const img = await createImageBitmap(file);
  const r = Math.min(1, maxSide / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * r);
  canvas.height = Math.round(img.height * r);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // transparent PNG areas would otherwise turn black in the JPEG
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close();
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return {type: 'image/jpeg', data: url.slice(url.indexOf(',') + 1)};
}
const ClaudeDetector = {
  async detect(file) {
    if (location.protocol === 'file:') throw userError('Detection needs the PantryPrep server. ' + START_SERVER);
    const photo = await shrinkPhoto(file).catch(() => {
      throw userError("Couldn't read this photo. Try a JPG or PNG.")
    });
    const body = await postJson('/api/detect', {media_type: photo.type, image: photo.data});
    const found = new Map(); // one entry per ingredient; Claude gives a list, not boxes
    for (const item of body.ingredients || []) {
      const n = norm(item.name);
      if (n && !found.has(n)) found.set(n, {n, c: CONFIDENCE[item.confidence] ?? 0.4});
    }
    return [...found.values()];
  }
};

/* ---- Photos: chosen on this device, or sent from a phone by scanning the QR code ---- */
function usePhoto(f) {
  if (!f.type.startsWith('image/') || f.size > 25 * 1024 * 1024) {
    S.err = 'Please choose a photo up to 25 MB.';
    return render()
  }
  S.err = null;
  if (S.imgUrl) URL.revokeObjectURL(S.imgUrl);
  S.file = f;
  S.det = null;
  S.imgUrl = URL.createObjectURL(f);
  render()
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Checks every 1.5 seconds whether the phone has sent a photo, until the panel is closed or the code expires
async function watchHandoff(h) {
  let fails = 0;
  while (S.handoff === h) {
    await sleep(1500);
    if (S.handoff !== h) return;
    if (Date.now() > h.expiresAt) {
      h.expired = true;
      return render()
    }
    try {
      const r = await api(`/api/handoff/${encodeURIComponent(h.id)}?since=${h.version}`);
      fails = 0;
      if (S.handoff === h && r.image) {
        h.version = r.version;
        const bytes = Uint8Array.from(atob(r.image.data), c => c.charCodeAt(0));
        usePhoto(new File([bytes], 'phone-photo.jpg', {type: r.image.media_type}))
      }
    } catch (e) {
      if (S.handoff !== h) return;
      if (e.status === 404) h.expired = true;
      else if (++fails >= 5) h.err = e.userMsg || 'Lost the connection to the server. Please retry.';
      else continue;
      return render()
    }
  }
}

/* ---- ApiClient: everything goes through server/server.js (Claude for photos, Spoonacular for recipes) ---- */
const ApiClient = {
  detect: file => ClaudeDetector.detect(file),
  // -> {canMake: [...], almost: [...]}, each {id, title, image, minutes, missing: [names]}
  search: (ingredients, maxMinutes, diets, avoid) => postJson('/api/recipes', {ingredients, maxMinutes, diets, avoid}),
  // -> {id, title, image, minutes, servings, sourceUrl, ingredients: [{name, text}], steps: [...]}
  recipe: id => api('/api/recipes/' + encodeURIComponent(id))
};

/* ---- Views ---- */
/* ---- Household: how many people you cook for and how many meals a day ---- */
const MEAL_ROWS = {1: ['dinner'], 2: ['lunch', 'dinner'], 3: ['breakfast', 'lunch', 'dinner']};
const MEAL_CHOICES = [[1, '1 meal', 'Dinner'], [2, '2 meals', 'Lunch and dinner'], [3, '3 meals', 'Breakfast, lunch and dinner']];
const times = x => x === 1.5 ? '1½ times' : x === 2 ? 'twice' : Number.isInteger(x) ? `${x} times` : `${Math.floor(x)}½ times`;
/** How much of a recipe to make for the household, rounded up to the nearest half: 2 for "make twice the recipe". */
const scaleFor = servings => servings && S.people > servings ? Math.ceil(S.people / servings * 2) / 2 : 1;
function portionNote(servings) {
  if (!servings || !S.people) return '';
  const p = S.people, who = p === 1 ? 'just you' : `${p} people`, x = scaleFor(servings);
  if (x > 1) return `Serves ${servings}. You cook for ${who}, so make <b>${times(x)}</b> the recipe.`;
  if (servings === p) return `Serves ${servings}, just right for ${who}.`;
  return `Serves ${servings}. You cook for ${who}, so you'll have leftovers${servings >= 2 * p ? ', or make half' : ''}.`
}
const householdFields = () => `<label>How many people do you cook for?<input type="number" name="people" min="1" max="20" step="1" value="${S.people || 1}" required style="max-width:120px"></label>
    <fieldset class="meals"><legend>How many meals a day do you want to plan?</legend>${MEAL_CHOICES.map(([n, t, d]) =>
      `<label class="choice"><input type="radio" name="meals" value="${n}" ${(S.meals || 2) === n ? 'checked' : ''} required><span><b>${t}</b><small>${d}</small></span></label>`).join('')}</fieldset>`;

function keepTime() { // keep the cooking time picked but not searched yet when the page redraws
  if ($('#maxt')) S.maxTime = $('#maxt').value
}
function filtersChanged() {
  if (S.results) S.msg = 'Filters changed. Search again to update the results.';
  persist();
  render()
}
// Must match DIETS and ALLERGENS in server/server.js
const DIET_OPTIONS = [['vegetarian', 'Vegetarian'], ['vegan', 'Vegan'], ['pescatarian', 'Pescatarian'], ['glutenFree', 'Gluten-free'], ['dairyFree', 'Dairy-free']];
const AVOID_OPTIONS = [['nuts', 'Nuts'], ['eggs', 'Eggs'], ['shellfish', 'Shellfish'], ['soy', 'Soy']];
// Diets added with "+": [key, label, Spoonacular's name for it]
const EXTRA_DIETS = [['keto', 'Keto', 'ketogenic'], ['paleo', 'Paleo', 'paleolithic'], ['primal', 'Primal', 'primal'], ['whole30', 'Whole30', 'whole 30'], ['lowFodmap', 'Low FODMAP', 'fodmap friendly']];
// Meal rows for the plan: the household's meals, plus any other meal already planned this week so nothing is hidden
const mealRows = () => ['breakfast', 'lunch', 'dinner'].filter(m =>
  MEAL_ROWS[S.meals || 2].includes(m) || Object.keys(S.planDraft).some(k => k.endsWith('|' + m)));
const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
// Custom entries are shown after the standard chips: extra diets by their label, foods to avoid as typed
const customChips = g => S[g].filter(v => !(g === 'diets' ? DIET_OPTIONS : AVOID_OPTIONS).some(o => o[0] === v))
  .map(v => [v, g === 'diets' ? EXTRA_DIETS.find(o => o[0] === v)?.[1] || v : cap(v)]);

const V = {
  auth() {
    const a = S.auth, m = a.mode;
    const link = (mode, text) => `<button class="link" data-a="amode" data-m="${mode}">${text}</button>`;
    return `<div class="card auth"><h2>${{signin: 'Sign in', signup: 'Create your account', reset: 'Reset your password'}[m]}</h2>
  <p class="sub">${m === 'reset' ? 'Enter your email and we will send you a link to choose a new password.' : 'Your pantry and meal plans are saved to your account, so they are there on any device.'}</p>
  ${a.err ? `<div class="bar err" role="alert">${esc(a.err)}</div>` : ''}${a.info ? `<div class="bar" role="status">${esc(a.info)}</div>` : ''}
  ${m !== 'reset' ? `<button class="b btn google" data-a="google" ${a.busy ? 'disabled' : ''}>Continue with Google</button><div class="or">or use your email</div>` : ''}
  <form id="authform">
  ${m === 'signup' ? `<label>Name<input type="text" name="name" autocomplete="name" value="${esc(a.name)}" required></label>` : ''}
  <label>Email<input type="email" name="email" autocomplete="email" value="${esc(a.email)}" required></label>
  ${m !== 'reset' ? `<label>Password${m === 'signup' ? ' (at least 6 characters)' : ''}<input type="password" name="password" autocomplete="${m === 'signup' ? 'new-password' : 'current-password'}" minlength="6" required></label>` : ''}
  <button class="b pri btn" style="width:100%;margin-top:8px" ${a.busy ? 'disabled' : ''}>${a.busy ? '<span class="spin"></span>Please wait…' : {signin: 'Sign in', signup: 'Create account', reset: 'Send reset link'}[m]}</button></form>
  <div class="auth-links">${{
      signin: link('reset', 'Forgot password?') + `<span>New here? ${link('signup', 'Create an account')}</span>`,
      signup: `<span>Already have an account? ${link('signin', 'Sign in')}</span>`,
      reset: link('signin', '← Back to sign in')}[m]}</div></div>`
  },

  handoff(h) { // QR code panel for sending a photo from the phone
    if (h.loading) return '<div class="card qrcard"><span class="spin"></span>Making a QR code…</div>';
    if (h.err) return `<div class="bar err" role="alert">${esc(h.err)}</div>`;
    if (h.expired) return `<div class="card qrcard"><p class="sub" style="margin:0 0 10px">This QR code has expired.</p><button class="b btn" data-a="handoff">Make a new QR code</button></div>`;
    return `<div class="card qrcard"><div class="qr">${h.qr}</div><div>
    <b>Scan with your phone's camera</b>
    <ol class="sub"><li>Open the link that appears.</li><li>Take a picture or choose one from your photos.</li><li>It shows up here automatically.</li></ol>
    <p class="sub" style="margin:0 0 10px">${h.version ? '✓ Photo received from your phone. Send another to replace it.' : '<span class="spin"></span>Waiting for your phone…'}</p>
    <button class="b" data-a="handoffstop">Close</button></div></div>`
  },

  setup() {
    return `<div class="card setup"><h2>Welcome${S.user.name ? ', ' + esc(S.user.name.split(' ')[0]) : ''}!</h2>
  <p class="sub">Two quick questions so recipes and your meal plan fit your household. You can change these later in Settings.</p>
  <form id="setupform" class="form">${householdFields()}
    <button class="b pri btn" ${S.busy ? 'disabled' : ''}>Continue</button></form></div>`
  },

  settings() {
    const u = FB.auth.currentUser, pw = hasPassword(), dis = S.busy ? 'disabled' : '';
    const current = `<label>Current password<input type="password" name="password" autocomplete="current-password" required></label>`;
    return `<h2>Settings</h2><div class="settings">
  <div class="card"><h3>Profile</h3><form id="profileform" class="form">
    <label>Name<input type="text" name="name" autocomplete="name" maxlength="80" value="${esc(S.user.name)}" required></label>
    <p class="sub">Email: ${esc(u.email || '')}</p>
    <button class="b pri btn" ${dis}>Save name</button></form></div>
  <div class="card"><h3>Household</h3><form id="householdform" class="form">${householdFields()}
    <button class="b pri btn" ${dis}>Save household</button></form></div>
  ${pw ? `<div class="card"><h3>Change email</h3><form id="emailform" class="form">
    <label>New email<input type="email" name="email" autocomplete="email" required></label>${current}
    <p class="sub">We'll email a link to the new address. Your email changes when you click it, and you'll then sign in again with the new email.</p>
    <button class="b pri btn" ${dis}>Send confirmation link</button></form></div>
  <div class="card"><h3>Change password</h3><form id="pwform" class="form">${current}
    <label>New password (at least 6 characters)<input type="password" name="newpassword" autocomplete="new-password" minlength="6" required></label>
    <button class="b pri btn" ${dis}>Change password</button></form></div>`
    : `<div class="card"><h3>Email and password</h3><p class="sub" style="margin:0">You sign in with Google, so your email and password are managed in your Google account.</p></div>`}
  <div class="card danger"><h3>Delete account</h3>
    <p class="sub">Permanently deletes your account and everything saved in it: your pantry, meal plans and saved recipes. This can't be undone.</p>
    <form id="deleteform" class="form"><label>Type DELETE to confirm<input type="text" name="confirm" autocomplete="off" required></label>
    ${pw ? current : '<p class="sub">You\'ll be asked to confirm with Google.</p>'}
    <button class="b btn danger" ${dis}>Delete my account</button></form></div></div>`
  },

  scan() {
    const d = S.det, dev = S.device, h = S.handoff;
    if (!dev) return `<h2>Scan your groceries</h2><p class="sub">Which device are you using right now?</p>
  <div class="pick big"><button class="b btn" data-a="device" data-d="phone">📱 I'm on my phone</button><button class="b btn" data-a="device" data-d="laptop">💻 I'm on my laptop</button></div>`;
    const photoInput = capture => `<input type="file" data-photo accept="image/*" ${capture ? 'capture="environment"' : ''} hidden>`;
    const pick = dev === 'phone'
      ? `<div class="pick"><label class="b pri btn">📷 Take a picture${photoInput(true)}</label><label class="b btn">🖼️ Upload from photos${photoInput(false)}</label></div>`
      : `<div class="pick"><label class="b btn">💻 Upload from this computer${photoInput(false)}</label><button class="b btn" data-a="handoff" ${h && !h.expired && !h.err ? 'disabled' : ''}>📱 Use my phone</button></div>${h ? V.handoff(h) : ''}`;
    return `<div class="row" style="justify-content:space-between;align-items:flex-start"><div><h2>Scan your groceries</h2><p class="sub">Nothing is saved until you confirm.</p></div>
  <div class="device" role="group" aria-label="Which device are you using?"><button class="chip ${dev === 'phone' ? 'on' : ''}" data-a="device" data-d="phone" aria-pressed="${dev === 'phone'}">📱 Phone</button><button class="chip ${dev === 'laptop' ? 'on' : ''}" data-a="device" data-d="laptop" aria-pressed="${dev === 'laptop'}">💻 Laptop</button></div></div>
  <div class="grid"><div>${pick}
  <div class="prev">${S.imgUrl
      ? `<img src="${S.imgUrl}" alt="Grocery photo preview">`
      : 'Photo preview appears here'}</div>
  <button class="b pri btn" data-a="detect" ${!S.imgUrl || S.loading ? 'disabled' : ''}>${S.loading ? '<span class="spin"></span>Detecting…' : 'Detect ingredients'}</button></div>
  <div class="card"><h3>Detected ingredients</h3>${d === null
      ? '<div class="empty">Choose a photo and select Detect ingredients.</div>'
      : (d.length
        ? d.map((x, i) => `<div class="item"><span class="n">${S.editing === i
            ? `<input type="text" id="ed" value="${esc(x.n)}">`
            : `<b>${esc(x.n)}</b> <small>${Math.round(x.c * 100)}% confident</small>${x.c < .5 ? ' <span class="low">suggestion, please verify</span>' : ''}`}</span>
    ${S.editing === i
            ? `<button class="ic" data-a="savedet" data-i="${i}" data-tip="Save name" aria-label="Save name">✓</button>`
            : `<button class="ic" data-a="editdet" data-i="${i}" data-tip="Rename" aria-label="Rename">✎</button>`}<button class="ic tip-end" data-a="deldet" data-i="${i}" data-tip="Remove from list" aria-label="Remove from list">×</button></div>`).join('')
        : '<div class="empty">No supported groceries found. Retry with another photo or add ingredients below.</div>')}
   <div class="row" style="margin:12px 0"><input type="text" id="miss" placeholder="Ingredient the scanner missed…"><button class="b" data-a="adddet">Add missing ingredient</button></div>
   <button class="b pri btn" style="width:100%" data-a="confirm" ${d && d.length ? '' : 'disabled'}>Confirm and save pantry</button></div></div>`
  },

  pantry() {
    const st = S.draft.length === 0;
    return `<h2>My pantry <small class="sub">(${S.draft.length} ingredient${S.draft.length == 1 ? '' : 's'})</small></h2>
  <div class="row" style="justify-content:space-between;margin-bottom:12px"><span class="sub" style="margin:0">Staples such as salt, oil, water and flour are assumed when finding recipes.</span><button class="b pri btn" data-a="find">Find recipes →</button></div>
  <div class="grid"><div><input type="text" id="psearch" placeholder="Search pantry…" style="width:100%;margin-bottom:8px"><div class="card" id="plist">${V.plist('')}</div>
  <button class="b" style="margin-top:10px" data-a="prem" ${S.sel.size ? '' : 'disabled'}>Remove selected ingredient</button></div>
  <div><div class="card"><h3>Add an ingredient</h3><div class="row"><input type="text" id="newing" placeholder="e.g. Garlic" list="vocab"><button class="b" data-a="padd">Add ingredient</button></div>
  <datalist id="vocab">${[...VOCAB].map(v => `<option value="${v}">`).join('')}</datalist>
  <div class="chips">${STAPLES.map(s => `<button class="chip" data-a="quick" data-n="${s}">+ ${s}</button>`).join('')}</div>
  <p class="sub" style="margin:0">Empty names are rejected and duplicates are merged.</p></div>
  <div class="card" style="margin-top:14px"><p class="sub">${pDirty() ? 'You have unsaved changes.' : 'All changes saved.'}</p><button class="b pri btn" style="width:100%" data-a="psave" ${pDirty() ? '' : 'disabled'}>Save changes</button></div></div></div>
  ${st ? '<div class="empty">Your pantry is empty. <button class="b" data-a="go" data-t="scan">Scan groceries</button> or add ingredients manually.</div>' : ''}`
  },

  plist(q) {
    q = q.toLowerCase();
    const l = S.draft.filter(x => x.n.includes(q));
    return l.length
      ? l.map(x => `<label class="item ${S.sel.has(x.n) ? 'sel' : ''}"><input type="checkbox" data-a="tog" data-n="${esc(x.n)}" ${S.sel.has(x.n) ? 'checked' : ''}><span class="n"><b>${esc(x.n)}</b></span><small>${x.src === 'photo' ? 'from photo' : 'added manually'} · ${esc(x.d)}</small></label>`).join('')
      : '<div class="empty">No matching ingredients.</div>'
  },

  recipes() {
    if (S.openId && byId(S.openId)) return V.detail(byId(S.openId));
    const res = S.results;
    const card = r => `<div class="card rc">${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy">` : ''}<b>${esc(r.title)}</b>
      <div class="sub" style="margin:4px 0 10px">${r.minutes != null ? r.minutes + ' min · ' : ''}${r.servings ? `Serves ${r.servings}${scaleFor(r.servings) > 1 ? ` (make ${scaleFor(r.servings)}×)` : ''} · ` : ''}${r.missing.length
        ? `<span class="low">Missing: ${r.missing.map(esc).join(', ')}</span>` : 'You have everything'}</div>
      <button class="b" data-a="open" data-id="${r.id}" ${S.opening ? 'disabled' : ''}>${S.opening === r.id ? '<span class="spin"></span>Loading…' : 'View recipe'}</button></div>`;
    const section = (title, list, empty) => `<h3 style="margin-top:22px">${title} (${list.length})</h3>${list.length
      ? `<div class="cards" style="margin-top:8px">${list.map(card).join('')}</div>` : `<div class="empty">${empty}</div>`}`;
    return `<h2>Find recipes</h2><p class="sub">Using your confirmed pantry:</p><div class="chips">${S.pantry.length
      ? S.pantry.map(x => `<span class="chip">${esc(x.n)}</span>`).join('')
      : '<span class="sub">No ingredients yet.</span>'}</div>
  ${V.dietFilters()}
  <div class="row"><select id="maxt" aria-label="Maximum cooking time">${[['', 'Any cooking time'], [15, 'Max 15 min'], [30, 'Max 30 min'], [45, 'Max 45 min'], [60, 'Max 60 min']].map(o => `<option value="${o[0]}" ${String(S.maxTime) === String(o[0]) ? 'selected' : ''}>${o[1]}</option>`).join('')}</select>
  <button class="b pri btn" data-a="search" ${S.loading || !S.pantry.length ? 'disabled' : ''}>${S.loading ? '<span class="spin"></span>Searching…' : 'Search recipes'}</button></div>
  ${!S.pantry.length ? '<div class="empty">Add ingredients first. <button class="b" data-a="go" data-t="scan">Scan groceries</button> <button class="b" data-a="go" data-t="pantry">Edit pantry</button></div>' : ''}
  ${res ? section('You can make these', res.canMake, 'No recipe uses only what you have yet. Check the near misses below, or add more ingredients.')
      + section('Missing 1–2 ingredients', res.almost, 'No near misses either. Try adding more ingredients to your pantry.')
      + '<p class="sub" style="margin-top:14px">Recipes from Spoonacular. Salt, oil, water, flour and similar staples are assumed.</p>' : ''}`
  },

  dietFilters() {
    const chip = g => ([v, t]) => {
      const on = S[g].includes(v);
      return `<button class="chip ${on ? 'on' : ''}" data-a="diet" data-g="${g}" data-v="${esc(v)}" aria-pressed="${on}">${esc(t)}</button>`
    };
    const custom = g => customChips(g).map(([v, t]) =>
      `<button class="chip on" data-a="diet" data-g="${g}" data-v="${esc(v)}" data-tip="Remove" aria-label="Remove ${esc(t)}">${esc(t)} ×</button>`).join('');
    const add = (g, what) => S.adding === g
      ? `<form id="dietform" class="diet-add"><input name="v" type="text" required maxlength="40" aria-label="${what}" placeholder="${g === 'diets' ? 'e.g. Keto' : 'e.g. mushrooms'}" ${g === 'diets' ? 'list="extra-diets"' : ''} autocomplete="off">
        <button class="b pri">Add</button><button type="button" class="b" data-a="dietcancel">Cancel</button></form>`
      : `<button class="chip add" data-a="dietadd" data-g="${g}" data-tip="${what}" aria-label="${what}">+</button>`;
    const group = (label, g, opts, what) => `<div class="diet" role="group" aria-label="${label}"><span class="sub">${label}</span>${opts.map(chip(g)).join('')}${custom(g)}${add(g, what)}</div>`;
    return `<div class="card diets">${group('Diet', 'diets', DIET_OPTIONS, 'Add another diet')}${group('Avoid', 'avoid', AVOID_OPTIONS, 'Add a food to avoid')}
    <datalist id="extra-diets">${EXTRA_DIETS.map(o => `<option value="${o[1]}">`).join('')}</datalist>
    ${S.addErr ? `<div class="low" role="alert" style="margin-top:4px">${esc(S.addErr)}</div>` : ''}
    <p class="sub" style="margin:6px 0 0">Saved to your account. Allergens are checked by ingredient name, so always read the recipe before cooking for someone with an allergy.</p></div>`
  },

  detail(r) {
    const miss = new Set(r.missing || []);
    return `<button class="b" data-a="back">← Back to results</button><div class="card" style="margin-top:12px"><h2>${esc(r.title)}</h2>
  ${r.diet ? `<div class="chips">${[...DIET_OPTIONS.filter(([v]) => r.diet[v]), ...EXTRA_DIETS.filter(o => r.diet.tags?.includes(o[2]))].map(o => `<span class="chip">${o[1]}</span>`).join('')}</div>` : ''}
  <p class="sub">Cooking time: ${r.minutes != null ? r.minutes + ' min' : 'not listed'}${r.sourceUrl ? ` · <a href="${esc(r.sourceUrl)}" target="_blank" rel="noopener">Original recipe</a>` : ''}</p>
  ${r.image ? `<img class="hero" src="${esc(r.image)}" alt="">` : ''}
  ${r.servings ? `<div class="bar portion">🍽️ ${portionNote(r.servings)}</div>` : ''}
  <h3>Ingredients</h3><ul>${r.ingredients.map(i => `<li>${esc(i.text)}${miss.has(i.name) ? ' <span class="low">not in your pantry</span>' : ''}</li>`).join('')}</ul>
  <p class="sub">${scaleFor(r.servings) > 1 ? `Amounts are for ${r.servings} serving${r.servings > 1 ? 's' : ''}. Multiply them by ${scaleFor(r.servings)} for your household.` : 'Compare your amounts with the recipe.'}</p>
  <h3>Instructions</h3>${r.steps.length ? `<ol>${r.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol>` : '<p class="sub">No instructions listed. See the original recipe.</p>'}
  <button class="b pri btn" data-a="addplan" data-id="${r.id}">Add to meal plan</button></div>`
  },

  plan() {
    const w = pd(S.week),
      days = [...Array(7)].map((_, i) => {
        const d = new Date(w);
        d.setDate(d.getDate() + i);
        return d
      }),
      set = pset();
    const mv = S.moving;
    const cell = (d, m) => {
      const k = iso(d) + '|' + m, id = S.planDraft[k], r = id && byId(id);
      if (!r) return `<button class="slot ${mv ? 'target' : ''}" data-a="slot" data-k="${k}" data-drop="${k}">${mv ? 'Move here' : '+ Add'}</button>`;
      const n = needs(r, set), rv = n.length > 0;
      if (mv && mv !== k) // while moving a meal, other meals are swap targets
        return `<button class="slot f target ${rv ? 'rv' : ''}" data-a="slot" data-k="${k}" data-drop="${k}"><b>${esc(r.title)}</b><div class="sub" style="margin:4px 0 0">Swap here</div></button>`;
      return `<div class="slot f ${rv ? 'rv' : ''} ${mv === k ? 'moving' : ''}" draggable="true" data-drag="${k}" data-drop="${k}"><b>${esc(r.title)}</b>${scaleFor(r.servings) > 1 ? `<div class="sub" style="margin:2px 0 0">Make ${scaleFor(r.servings)}×</div>` : ''}${rv ? `<div class="low">Needs: ${n.map(esc).join(', ')}</div>` : ''}
        <div class="row" style="gap:4px;margin-top:4px"><button class="ic" data-a="move" data-k="${k}" data-tip="Move to another day" aria-label="Move to another day">⇄</button><button class="ic tip-end" data-a="clr" data-k="${k}" data-tip="Remove from plan" aria-label="Remove from plan">×</button></div></div>`
    };
    const pk = S.picker, opts = Object.values(S.recipes).sort((a, b) => needs(a, set).length - needs(b, set).length);
    return `<h2>Weekly plan</h2>
  <div class="row" style="margin:8px 0 14px"><button class="b" data-a="week" data-d="-7" aria-label="Previous week">◀</button><b>Week of ${fmt(w, {month: 'short', day: 'numeric', year: 'numeric'})}</b><button class="b" data-a="week" data-d="7" aria-label="Next week">▶</button>
  <button class="b pri btn" data-a="savep" ${planDirty() ? '' : 'disabled'} style="margin-left:auto">Save weekly plan</button></div>
  ${S.placing && byId(S.placing) ? `<div class="bar">Choose a day and meal slot for <b>${esc(byId(S.placing).title)}</b>.</div>` : ''}
  ${mv && byId(S.planDraft[mv]) ? `<div class="bar" role="status">Moving <b>${esc(byId(S.planDraft[mv]).title)}</b>: click an empty slot to move it there, or another meal to swap them. <button class="b" data-a="movecancel" style="margin-left:6px">Cancel</button></div>`
      : '<p class="sub" style="margin:-6px 0 10px">Tip: drag a meal to another day to move it, or onto another meal to swap them.</p>'}
  <div class="wrap"><div class="plan"><div></div>${days.map(d => `<b>${fmt(d, {weekday: 'short'})}</b>`).join('')}
  ${mealRows().map(m => `<b>${cap(m)}</b>${days.map(d => cell(d, m)).join('')}`).join('')}</div></div>
  <p class="sub" style="margin-top:10px">Planning an ingredient across several meals does not reserve or deduct quantities.</p>
  ${pk ? `<div class="card" style="margin-top:14px"><h3>Choose a recipe · ${fmt(pd(pk.split('|')[0]), {weekday: 'short'})} ${pk.split('|')[1]}</h3>
   ${opts.length
      ? opts.map(r => {
          const n = needs(r, set);
          return `<div class="item"><span class="n"><b>${esc(r.title)}</b> <small>${r.minutes != null ? r.minutes + ' min' : 'time not listed'}</small>${n.length ? ` <span class="low">needs ${n.map(esc).join(', ')}</span>` : ''}</span><button class="b" data-a="pick" data-id="${r.id}">Choose</button></div>`
        }).join('')
      : '<div class="empty">No saved recipes yet. Open a recipe in Find recipes and it will be listed here.</div>'}
   <button class="b" data-a="pclose" style="margin-top:8px">Cancel</button></div>` : ''}`
  }
};

/* ---- AppController ---- */
function render() {
  $who.innerHTML = S.user ? `<div class="menu ${S.menuShut ? 'shut' : ''}"><button class="menu-btn" data-a="menu" aria-haspopup="true">${esc(S.user.name || S.user.email)} ▾</button>
    <div class="menu-list"><div>${S.phase === 'in' ? '<button data-a="go" data-t="settings">Settings</button>' : ''}<button data-a="signout">Sign out</button></div></div></div>` : '';
  if (S.phase !== 'in') {
    $nav.innerHTML = '';
    $app.innerHTML = S.phase === 'out' ? V.auth()
      : S.phase === 'error' ? `<div class="bar err" role="alert">${esc(S.bootErr)}</div><button class="b" data-a="reload">Reload</button>`
      : '<div class="empty"><span class="spin"></span>Loading…</div>';
    return
  }
  if (!S.people || !S.meals) { // first sign-in: ask about the household before anything else
    $nav.innerHTML = '';
    $app.innerHTML = (S.err ? `<div class="bar err" role="alert">${S.err}</div>` : '') + V.setup();
    return
  }
  $nav.innerHTML = [['scan', 'Scan groceries'], ['pantry', 'My pantry'], ['recipes', 'Find recipes'], ['plan', 'Weekly plan']]
    .map(t => `<button data-a="go" data-t="${t[0]}" class="${S.tab === t[0] ? 'on' : ''}">${t[1]}</button>`).join('');
  const p = S.prompt;
  $app.innerHTML = (p ? `<div class="bar" role="alert">${p.msg} <span class="row" style="display:inline-flex;margin-left:8px"><button class="b pri btn" data-a="psv">Save</button><button class="b" data-a="pdc">Discard</button><button class="b" data-a="pcl">Cancel</button></span></div>` : '')
    + (S.msg ? `<div class="bar" role="status">${S.msg}</div>` : '')
    + (S.err ? `<div class="bar err" role="alert">${S.err}</div>` : '')
    + V[S.tab]();
}
function guard(msg, sv, dc, next) {
  S.prompt = {msg, sv, dc, next};
  render()
}
function nav(t) {
  S.tab = t;
  S.moving = null;
  if (t !== 'scan') S.handoff = null; // stop waiting for the phone
  S.msg = S.err = null;
  if (t !== 'recipes') S.openId = null;
  render()
}
// Move a meal to another slot; if that slot has a meal, the two swap. Saved with "Save weekly plan".
function moveMeal(from, to) {
  S.moving = null;
  if (from !== to && S.planDraft[from]) {
    const a = S.planDraft[from], b = S.planDraft[to];
    S.planDraft[to] = a;
    if (b) S.planDraft[from] = b;
    else delete S.planDraft[from];
  }
  render()
}
function loadWeek(w) {
  S.week = w;
  S.moving = null;
  S.planDraft = {...(S.plans[w] || {})};
  S.picker = null;
  render()
}
function mergeInto(list, n, src) {
  n = norm(n);
  if (!n) return false;
  if (!list.some(x => x.n === n)) list.push({n, src, d: fmt(new Date(), {month: 'short', day: 'numeric'})});
  return true
}
const A = {
  amode({m}) {
    Object.assign(S.auth, {mode: m, err: null, info: null});
    render()
  },
  async google() {
    const a = S.auth;
    if (a.busy) return;
    Object.assign(a, {busy: true, err: null, info: null});
    render();
    try {
      await FB.signInWithPopup(FB.auth, new FB.GoogleAuthProvider())
    } catch (e) {
      a.err = authError(e)
    }
    a.busy = false;
    render()
  },
  async authsubmit(f) {
    const a = S.auth;
    if (a.busy) return;
    Object.assign(a, {busy: true, err: null, info: null, email: f.email.trim()});
    if (f.name != null) a.name = f.name.trim();
    render();
    try {
      if (a.mode === 'reset') {
        await FB.sendPasswordResetEmail(FB.auth, a.email);
        Object.assign(a, {mode: 'signin', info: 'If there is an account for that email, a reset link is on its way. Check your inbox and spam folder.'})
      } else if (a.mode === 'signup') {
        pendingName = a.name;
        const c = await FB.createUserWithEmailAndPassword(FB.auth, a.email, f.password);
        await FB.updateProfile(c.user, {displayName: a.name})
      } else await FB.signInWithEmailAndPassword(FB.auth, a.email, f.password)
    } catch (e) {
      console.error(e);
      a.err = authError(e)
    }
    a.busy = false;
    render()
  },
  signout() {
    const out = async () => {
      S.prompt = null;
      await saving;
      await FB.signOut(FB.auth)
    };
    if (pDirty() || planDirty()) return guard('You have unsaved changes.',
      () => {
        if (pDirty()) A.psave();
        if (planDirty()) A.savep()
      },
      () => {},
      out);
    out()
  },
  reload() {
    location.reload()
  },
  device({d}) {
    S.device = d;
    localStorage.setItem('pp-device', d);
    if (d === 'phone') S.handoff = null;
    render()
  },
  async handoff() {
    const h = {loading: true, version: 0};
    S.handoff = h;
    S.err = null;
    render();
    try {
      Object.assign(h, await postJson('/api/handoff', {}), {loading: false})
    } catch (e) {
      console.error(e);
      if (S.handoff !== h) return;
      Object.assign(h, {loading: false, err: e.userMsg || 'Could not make a QR code. Please retry.'});
      return render()
    }
    if (S.handoff !== h) return;
    render();
    watchHandoff(h)
  },
  handoffstop() {
    S.handoff = null;
    render()
  },
  menu() { // tap on the name: toggle the menu (on a computer, hovering opens it)
    S.menuShut = false;
    $who.querySelector('.menu')?.classList.toggle('open')
  },
  async savesetup(f) {
    const people = Math.round(+f.people), meals = +f.meals;
    if (!(people >= 1 && people <= 20) || !MEAL_ROWS[meals]) return;
    const first = !S.people;
    Object.assign(S, {people, meals, busy: true, err: null});
    render();
    await persist();
    S.busy = false;
    if (first && !S.err) S.msg = 'All set. Start by scanning your groceries.';
    else if (!S.err) S.msg = 'Household saved.';
    render()
  },
  saveprofile(f) {
    settingsTask(async () => {
      const name = f.name.trim();
      if (!name) throw userError('Enter a name.');
      await FB.updateProfile(FB.auth.currentUser, {displayName: name});
      S.user.name = name;
      await persist()
    }, 'Name saved.')
  },
  changeemail(f) {
    settingsTask(async () => {
      const email = f.email.trim();
      await reauth(f.password);
      await FB.verifyBeforeUpdateEmail(FB.auth.currentUser, email);
      return `We sent a confirmation link to ${email}. Your email changes when you click it.`
    })
  },
  changepw(f) {
    settingsTask(async () => {
      await reauth(f.password);
      await FB.updatePassword(FB.auth.currentUser, f.newpassword)
    }, 'Password changed.')
  },
  deleteaccount(f) {
    if (f.confirm.trim().toUpperCase() !== 'DELETE') {
      S.msg = null;
      S.err = 'Type DELETE to confirm.';
      return render()
    }
    settingsTask(async () => {
      await reauth(f.password); // Firebase only deletes accounts that signed in recently
      await saving;
      const recipes = await FB.getDocs(FB.collection(userDoc(), 'recipes'));
      await Promise.all(recipes.docs.map(d => FB.deleteDoc(d.ref)));
      await FB.deleteDoc(userDoc());
      notice = 'Your account and all its data were deleted.';
      await FB.deleteUser(FB.auth.currentUser) // signs out and shows the sign-in page
    })
  },
  go({t}) {
    const left = S.tab === 'pantry' && pDirty(), leftP = S.tab === 'plan' && planDirty();
    if (left) return guard('You have unsaved pantry changes.',
      () => A.psave(),
      () => {
        S.draft = S.pantry.map(x => ({...x}));
        S.sel.clear()
      },
      () => {
        S.prompt = null;
        nav(t)
      });
    if (leftP) return guard('You have an unsaved meal plan.',
      () => A.savep(),
      () => {
        S.planDraft = {...(S.plans[S.week] || {})}
      },
      () => {
        S.prompt = null;
        nav(t)
      });
    nav(t)
  },
  find() {
    A.go({t: 'recipes'})
  },
  async detect() {
    if (S.loading || !S.file) return;
    S.loading = true;
    S.err = null;
    render();
    try {
      S.det = await ApiClient.detect(S.file)
    } catch (e) {
      console.error(e);
      S.err = e.userMsg || 'Detection failed. Retry or enter ingredients manually.'
    }
    S.loading = false;
    render()
  },
  editdet({i}) {
    S.editing = +i;
    render()
  },
  savedet({i}) {
    const v = norm($('#ed').value);
    if (v) S.det[i].n = v;
    S.editing = null;
    render()
  },
  deldet({i}) {
    S.det.splice(i, 1);
    S.editing = null;
    render()
  },
  adddet() {
    const v = norm($('#miss').value);
    if (!v) {
      S.err = 'Enter an ingredient name first.';
      return render()
    }
    S.err = null;
    if (!S.det) S.det = [];
    if (!S.det.some(x => x.n === v)) S.det.push({n: v, c: 1});
    render()
  },
  confirm() {
    S.det.forEach(x => mergeInto(S.pantry, x.n, 'photo'));
    S.draft = S.pantry.map(x => ({...x}));
    persist();
    S.det = null;
    S.file = S.imgUrl = null;
    S.results = null;
    nav('pantry');
    S.msg = 'Pantry saved. Duplicate ingredients were merged.';
    render()
  },
  padd() {
    const el = $('#newing');
    if (!norm(el.value)) {
      S.err = 'Ingredient names cannot be empty.';
      return render()
    }
    S.err = null;
    mergeInto(S.draft, el.value, 'manual');
    render()
  },
  quick({n}) {
    mergeInto(S.draft, n, 'manual');
    render()
  },
  tog({n}) {
    S.sel.has(n) ? S.sel.delete(n) : S.sel.add(n);
    render()
  },
  prem() {
    S.draft = S.draft.filter(x => !S.sel.has(x.n));
    S.sel.clear();
    render()
  },
  psave() {
    S.pantry = S.draft.map(x => ({...x}));
    S.results = null;
    persist();
    S.msg = 'Pantry changes saved.';
    render()
  },
  diet({g, v}) {
    keepTime();
    S[g] = S[g].includes(v) ? S[g].filter(x => x !== v) : [...S[g], v];
    filtersChanged()
  },
  dietadd({g}) {
    keepTime();
    Object.assign(S, {adding: g, addErr: null});
    render();
    $('#dietform input').focus()
  },
  dietcancel() {
    keepTime();
    Object.assign(S, {adding: null, addErr: null});
    render()
  },
  dietsave({v}) {
    const g = S.adding, t = v.trim().toLowerCase().replace(/\s+/g, ' ');
    keepTime();
    let key;
    if (g === 'diets') {
      const all = [...DIET_OPTIONS, ...EXTRA_DIETS], plain = x => x.toLowerCase().replace(/[^a-z0-9]/g, '');
      key = all.find(o => o.some(name => plain(name) === plain(t)) || (t.length > 3 && plain(o[2] || o[1]).startsWith(plain(t))))?.[0];
      if (!key) return Object.assign(S, {addErr: `Recipes can be filtered for these diets: ${[...DIET_OPTIONS, ...EXTRA_DIETS].map(o => o[1]).join(', ')}.`}), render();
    } else {
      key = AVOID_OPTIONS.find(([k, label]) => [k, label.toLowerCase(), k.replace(/s$/, '')].includes(t))?.[0] || t;
      if (!/^[a-z][a-z '-]{1,39}$/.test(key)) return Object.assign(S, {addErr: 'Type a food name using letters only, for example "mushrooms".'}), render();
    }
    if (!S[g].includes(key)) S[g] = [...S[g], key];
    Object.assign(S, {adding: null, addErr: null});
    filtersChanged()
  },
  async search() {
    if (S.loading) return;
    S.adding = null;
    S.maxTime = $('#maxt').value;
    S.loading = true;
    S.err = null;
    render();
    try {
      S.results = await ApiClient.search(S.pantry.map(x => x.n), +S.maxTime || 0, S.diets, S.avoid)
    } catch (e) {
      console.error(e);
      S.err = e.userMsg || 'Search failed. Please try again.'
    }
    S.loading = false;
    render()
  },
  async open({id}) {
    id = +id;
    if (S.opening) return;
    if (!byId(id)) { // first time: fetch the full recipe (costs 1 Spoonacular point; cached afterwards)
      S.opening = id;
      S.err = null;
      render();
      try {
        const r = await ApiClient.recipe(id), set = pset();
        const found = S.results && [...S.results.canMake, ...S.results.almost].find(x => x.id === id);
        const missing = found ? found.missing : r.ingredients.map(i => i.name).filter(n => !hasIng(n, set));
        S.recipes[id] = {...r, missing, matched: r.ingredients.map(i => i.name).filter(n => hasIng(n, set))};
        saveRecipe(id)
      } catch (e) {
        console.error(e);
        S.err = e.userMsg || 'Could not load the recipe. Please retry.'
      }
      S.opening = null;
      if (!byId(id)) return render()
    }
    S.openId = id;
    render()
  },
  back() {
    S.openId = null;
    render()
  },
  addplan({id}) {
    S.placing = +id;
    S.openId = null;
    nav('plan')
  },
  week({d}) {
    const w = pd(S.week);
    w.setDate(w.getDate() + +d);
    const nw = iso(w);
    if (planDirty()) return guard('Save changes to this week before switching?',
      () => A.savep(),
      () => {},
      () => {
        S.prompt = null;
        loadWeek(nw)
      });
    loadWeek(nw)
  },
  slot({k}) {
    if (S.moving) return moveMeal(S.moving, k);
    if (S.placing) {
      S.planDraft[k] = S.placing;
      S.placing = null;
      render()
    } else {
      S.picker = k;
      render()
    }
  },
  move({k}) {
    S.moving = S.moving === k ? null : k; // clicking ⇄ again cancels
    S.placing = S.picker = null;
    render()
  },
  movecancel() {
    S.moving = null;
    render()
  },
  clr({k}) {
    delete S.planDraft[k];
    render()
  },
  pick({id}) {
    S.planDraft[S.picker] = +id;
    S.picker = null;
    render()
  },
  pclose() {
    S.picker = null;
    render()
  },
  savep() {
    S.plans[S.week] = {...S.planDraft};
    persist();
    S.msg = 'Weekly plan saved.';
    render()
  },
  psv() {
    const p = S.prompt;
    p.sv();
    p.next()
  },
  pdc() {
    const p = S.prompt;
    p.dc();
    p.next()
  },
  pcl() {
    S.prompt = null;
    render()
  }
};
const $ = s => document.querySelector(s), $nav = $('#nav'), $app = $('#app'), $who = $('#who');
document.addEventListener('click', e => {
  const el = e.target.closest('[data-a]');
  if (!el || el.disabled || el.type === 'checkbox') return;
  if (el.closest('.menu-list')) S.menuShut = true;
  A[el.dataset.a]?.(el.dataset)
});
document.addEventListener('change', e => {
  const el = e.target;
  if (el.dataset && el.dataset.a === 'tog') return A.tog(el.dataset);
  if (el.matches('input[data-photo]')) {
    const f = el.files[0];
    el.value = '';
    if (f) usePhoto(f)
  }
});
document.addEventListener('input', e => {
  if (e.target.id === 'psearch') $('#plist').innerHTML = V.plist(e.target.value)
});
// Drag and drop in the weekly plan
let dragFrom = null;
document.addEventListener('dragstart', e => {
  const el = e.target.closest?.('[data-drag]');
  if (!el) return;
  dragFrom = el.dataset.drag;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', dragFrom);
  el.classList.add('moving')
});
document.addEventListener('dragend', () => {
  dragFrom = null;
  document.querySelectorAll('.drop-over, .slot.moving').forEach(el => el.classList.remove('drop-over', 'moving'))
});
document.addEventListener('dragover', e => {
  const el = dragFrom && e.target.closest?.('[data-drop]');
  if (!el) return;
  e.preventDefault(); // allow dropping here
  document.querySelectorAll('.drop-over').forEach(x => x !== el && x.classList.remove('drop-over'));
  el.classList.add('drop-over')
});
document.addEventListener('drop', e => {
  const el = dragFrom && e.target.closest?.('[data-drop]');
  if (!el) return;
  e.preventDefault();
  const from = dragFrom;
  dragFrom = null;
  moveMeal(from, el.dataset.drop)
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && S.moving) A.movecancel();
  else if (e.key === 'Escape' && S.adding) A.dietcancel()
});

const FORMS = {setupform: 'savesetup', householdform: 'savesetup', dietform: 'dietsave', authform: 'authsubmit', profileform: 'saveprofile', emailform: 'changeemail', pwform: 'changepw', deleteform: 'deleteaccount'};
document.addEventListener('submit', e => {
  const action = FORMS[e.target.id];
  if (!action) return;
  e.preventDefault(); // the browser has already checked required fields and the email format
  A[action](Object.fromEntries(new FormData(e.target)))
});
// Close the account menu after choosing an item, until the pointer leaves it; close it on taps elsewhere
$who.addEventListener('mouseleave', () => {
  S.menuShut = false;
  $who.querySelector('.menu')?.classList.remove('shut', 'open')
});
document.addEventListener('click', e => {
  if (!e.target.closest('.menu')) $who.querySelector('.menu')?.classList.remove('open')
}, true);
boot();
