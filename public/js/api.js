/* Calls to our server. The server has the API keys and talks to Claude and Spoonacular,
   so the keys never reach the browser. */
import {FB} from './firebase.js';
import {normalizeName} from './helpers.js';

// An error with a message for the user
export const userError = message => Object.assign(new Error(message), {userMsg: message});

export const START_SERVER = 'In the project folder run "npm start", then open http://localhost:8000.';
// On localhost, say how to start the server. On the live site, keep it simple.
const IS_LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const UNREACHABLE = IS_LOCAL
  ? 'Could not reach the PantryPrep server. ' + START_SERVER
  : 'Could not reach PantryPrep. Check your internet connection and try again.';

// Calls the server and returns the JSON, or throws a friendly error
export async function api(path, options = {}) {
  if (location.protocol === 'file:') throw userError('This needs the PantryPrep server. ' + START_SERVER);
  let res;
  try {
    const headers = {...options.headers}, user = FB && FB.auth.currentUser;
    if (user) headers.Authorization = 'Bearer ' + await user.getIdToken(); // so the server knows who's asking
    res = await fetch(path, {...options, headers});
  } catch {
    throw userError(UNREACHABLE);
  }
  const body = await res.json().catch(() => ({}));
  if ((res.status === 404 || res.status === 501) && !body.error) // not our server
    throw userError(IS_LOCAL ? 'This needs the PantryPrep server, not a plain file server. ' + START_SERVER : 'PantryPrep is not available right now. Please try again later.');
  if (!res.ok) throw Object.assign(userError(body.error || 'Something went wrong. Please retry.'), {status: res.status});
  return body;
}

// POST some JSON
export const postJson = (path, data) => api(path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)});

/* ---- Photo -> ingredients ---- */

// Claude's confidence words -> numbers (under 0.5 shows "please verify")
const CONFIDENCE = {high: 0.95, medium: 0.75, low: 0.4};

// Shrinks a photo to 1568px JPEG so it uploads faster (Claude doesn't need more)
export async function shrinkPhoto(file, maxSide = 1568) {
  const bitmap = await createImageBitmap(file);
  const ratio = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * ratio);
  canvas.height = Math.round(bitmap.height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // white background for transparent PNGs
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return {type: 'image/jpeg', data: url.slice(url.indexOf(',') + 1)};
}

// Photo -> list of ingredients
export async function detectIngredients(file) {
  const photo = await shrinkPhoto(file).catch(() => {
    throw userError("Couldn't read this photo. Try a JPG or PNG.");
  });
  const body = await postJson('/api/detect', {media_type: photo.type, image: photo.data});
  const found = new Map();
  for (const item of body.ingredients || []) {
    const name = normalizeName(item.name);
    if (name && !found.has(name)) found.set(name, {n: name, confidence: CONFIDENCE[item.confidence] ?? 0.4});
  }
  return [...found.values()];
}

/* ---- Recipes ---- */

// Returns {canMake, almost}
export const searchRecipes = (ingredients, maxMinutes, diets, avoid) => postJson('/api/recipes', {ingredients, maxMinutes, diets, avoid});

// One full recipe
export const fetchRecipe = id => api('/api/recipes/' + encodeURIComponent(id));
