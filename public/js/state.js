/* All the app's data lives in `state`. Actions change it and render() redraws the page.

   Pantry items are {n: name, src: 'photo' or 'manual', d: date added}. Don't rename these, old saves use them.
   Plans are saved by week: plans["2026-12-07"]["2026-12-09|dinner"] = recipe id. */
import {mondayOf, normalizeName, formatDate, pantryHas} from './helpers.js';

// The starting state (also used after sign-out)
export const freshState = () => ({
  // phase: boot -> out (sign-in page) or loading -> in, or error
  phase: 'boot', user: null, bootErr: null,
  auth: {mode: 'signin', email: '', name: '', busy: false, err: null, info: null}, // sign-in form
  // page
  tab: 'scan', msg: null, err: null, busy: false, menuShut: false,
  prompt: null, // the "unsaved changes" bar
  // scan
  device: localStorage.getItem('pp-device'), // 'phone' or 'laptop'
  handoff: null, // the QR code session
  file: null, imgUrl: null, loading: false,
  detected: null, // ingredients found in the photo: [{n, confidence}]
  editing: null, // which one is being renamed
  // pantry (saved) and draft (being edited)
  pantry: [], draft: [], selected: new Set(),
  // recipes
  maxTime: '', diets: [], avoid: [],
  adding: null, addErr: null, // the "+" box
  results: null, openId: null, opening: null,
  recipes: {}, // every recipe you've opened, by id
  // household
  people: null, meals: null,
  // weekly plan
  plans: {}, planDraft: {}, week: mondayOf(new Date()),
  placing: null, // recipe waiting for a slot
  moving: null, // slot of the meal being moved
  picker: null // slot whose recipe list is open
});

export const state = freshState();

/* ---- Checks ---- */

// Unsaved changes?
const namesKey = list => list.map(item => item.n).sort().join('|');
export const pantryDirty = () => namesKey(state.draft) !== namesKey(state.pantry);
export const planDirty = () =>
  JSON.stringify(Object.entries(state.planDraft).sort()) !== JSON.stringify(Object.entries(state.plans[state.week] || {}).sort());
export const pantrySet = () => new Set(state.pantry.map(item => item.n));
export const recipeById = id => state.recipes[id];

// What a saved recipe still needs from the store
export const missingIngredients = (recipe, pantryNames) =>
  [...(recipe.missing || []), ...(recipe.matched || [])].filter(name => !pantryHas(name, pantryNames));

// Adds an ingredient to a list if it's not there yet
export function addToList(list, name, source) {
  name = normalizeName(name);
  if (!name) return false;
  if (!list.some(item => item.n === name)) list.push({n: name, src: source, d: formatDate(new Date(), {month: 'short', day: 'numeric'})});
  return true;
}
