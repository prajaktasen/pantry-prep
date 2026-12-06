/* PantryPrep server: serves the web app in public/, identifies ingredients in photos with Claude,
   and finds recipes with Spoonacular. Every /api call (except /api/config) requires a signed-in
   Firebase user.

   Run from the project folder:
       npm start
   then open http://localhost:8000

   Settings come from environment variables, or the git-ignored .env file in the project folder:
   - Claude: ANTHROPIC_API_KEY (or, on your own computer, the `ant auth login` sign-in).
   - Spoonacular: SPOONACULAR_API_KEY.
   - Firebase: FIREBASE_API_KEY, FIREBASE_AUTH_DOMAIN, FIREBASE_PROJECT_ID, FIREBASE_APP_ID
     (public web config; user data is protected by the Firestore security rules).
   - Optional: DAILY_SCANS_PER_USER and DAILY_SEARCHES_PER_USER (default 20 each),
     PORT (default 8000), HOST (default 127.0.0.1: only this computer; a host needs 0.0.0.0), and
     PUBLIC_URL (the address the phone QR code uses; set by `npm run start:phone`, normally worked
     out automatically once deployed). */

import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import {createRemoteJWKSet, jwtVerify} from 'jose';
import QRCode from 'qrcode';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  process.loadEnvFile(path.join(ROOT, '.env')); // real environment variables win
} catch {} // no .env file: settings come from the environment

const PORT = Number(process.env.PORT || 8000);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY = 8 * 1024 * 1024; // the browser shrinks photos first, so real uploads are far smaller
// Only these files are served. Everything else in the project (.env, .git, server code) stays private.
const PUBLIC = path.join(ROOT, 'public');
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/phone.js': ['phone.js', 'text/javascript; charset=utf-8'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
  '/phone': ['phone.html', 'text/html; charset=utf-8'] // /phone/<session id>, opened from the QR code
};

/** An error whose message is safe and useful to show in the app. */
class UserFacingError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

/* ---------------------------------------------------------------- Firebase: who is signed in */

const FIREBASE_CONFIG = {
  apiKey: process.env.FIREBASE_API_KEY || '',
  authDomain: process.env.FIREBASE_AUTH_DOMAIN || '',
  projectId: process.env.FIREBASE_PROJECT_ID || '',
  appId: process.env.FIREBASE_APP_ID || ''
};
// Google's public keys for checking Firebase sign-in tokens (fetched and cached by jose). No secret key is needed.
const FIREBASE_KEYS = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));

/** Check the Firebase ID token sent by the browser; return the user's id (uid). */
async function verifyUser(authorization) {
  const project = FIREBASE_CONFIG.projectId;
  if (!project) throw new UserFacingError('Sign-in is not set up on the server (FIREBASE_PROJECT_ID is missing).', 503);
  if (!authorization?.startsWith('Bearer ')) throw new UserFacingError('Please sign in.', 401);
  let payload;
  try {
    ({payload} = await jwtVerify(authorization.slice('Bearer '.length), FIREBASE_KEYS, {
      issuer: `https://securetoken.google.com/${project}`, audience: project, algorithms: ['RS256'], clockTolerance: 10
    }));
  } catch (e) {
    if (!e.code || e.code === 'ERR_JWKS_TIMEOUT') // couldn't download Google's keys
      throw new UserFacingError('Could not check your sign-in. Please retry.', 503);
    throw new UserFacingError('Your sign-in has expired. Please sign in again.', 401); // bad signature, expired, wrong project
  }
  if (!payload.sub) throw new UserFacingError('Your sign-in is not valid. Please sign in again.', 401);
  return payload.sub;
}

// Per-user daily limits, so one account can't use up the Claude credit or the Spoonacular quota.
// Counts are kept in memory and reset when the server restarts.
const DAILY_LIMITS = {
  scan: [Number(process.env.DAILY_SCANS_PER_USER || 20), 'photo scans'],
  search: [Number(process.env.DAILY_SEARCHES_PER_USER || 20), 'recipe searches']
};
const usage = new Map();

function countUse(uid, action) {
  const [limit, label] = DAILY_LIMITS[action];
  const today = new Date().toISOString().slice(0, 10); // UTC date
  const key = `${uid}|${action}|${today}`;
  for (const k of usage.keys()) if (!k.endsWith(today)) usage.delete(k); // forget earlier days
  if ((usage.get(key) || 0) >= limit)
    throw new UserFacingError(`You've used today's ${limit} ${label}. The limit resets at midnight UTC.`, 429);
  usage.set(key, (usage.get(key) || 0) + 1);
}

/* ---------------------------------------------------------------- Claude: photo -> ingredients */

const MODEL = 'claude-opus-5-5';
const MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const SYSTEM_PROMPT = `You identify groceries in photos for a pantry app. The app matches the ingredient \
names you return against recipe ingredient lists, so the names matter more than anything else.

List every distinct food or cooking ingredient visible in the photo. Read package labels to identify \
packaged items (a bag printed "potatoes" is potatoes; a can of diced tomatoes is canned tomato).

Name each ingredient the way a recipe would list it: short, lowercase, singular, and as generic as \
possible without changing what it is. Drop brands, sizes, varieties, cuts and forms: "potato" not \
"russet potato", "cheddar" not "shredded cheddar", "bell pepper" for any sweet pepper, "onion" not \
"yellow onion". Keep words that change how it cooks: "ground turkey", "chicken breast", "canned tomato", \
"sweet potato". More examples: "egg", "banana", "black bean", "bread", "milk", "cracker".

Return one entry per ingredient even if there are several of it. Leave out anything that is not food \
(bags, containers, furniture, people). Set confidence to "low" when you are guessing (for example an \
item that is mostly hidden or a label you cannot read), "medium" when fairly sure, "high" when certain. \
If the photo shows no food, return an empty list.`;

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: {type: 'string'},
          confidence: {type: 'string', enum: ['high', 'medium', 'low']}
        },
        required: ['name', 'confidence'],
        additionalProperties: false
      }
    }
  },
  required: ['ingredients'],
  additionalProperties: false
};

const client = new Anthropic(); // credentials from ANTHROPIC_API_KEY or `ant auth login`

async function identifyIngredients(imageBase64, mediaType) {
  let response;
  try {
    response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM_PROMPT,
      // Low effort: noticeably faster than medium, with the same ingredients found in testing.
      output_config: {effort: 'low', format: {type: 'json_schema', schema: OUTPUT_SCHEMA}},
      // If Claude Opus 5.5 declines, the API retries on a suitable fallback model in the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{
        role: 'user',
        content: [
          {type: 'image', source: {type: 'base64', media_type: mediaType, data: imageBase64}},
          {type: 'text', text: 'What groceries are in this photo?'}
        ]
      }]
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError)
      throw new UserFacingError('The server has no valid Claude API key. Check ANTHROPIC_API_KEY in .env and restart the server.');
    if (e instanceof Anthropic.PermissionDeniedError)
      throw new UserFacingError('This Claude API account is not allowed to use this model.');
    if (e instanceof Anthropic.RateLimitError)
      throw new UserFacingError('Too many requests to the Claude API. Wait a moment and retry.', 429);
    if (e instanceof Anthropic.BadRequestError) {
      console.log(`Claude API rejected the request: ${e.message}`);
      throw new UserFacingError('The Claude API rejected this photo. Try a different photo.', 400);
    }
    if (e instanceof Anthropic.APIConnectionError) // check before APIError: it's a subclass
      throw new UserFacingError("Could not reach the Claude API. Check the server's internet connection.");
    if (e instanceof Anthropic.APIError) {
      console.log(`Claude API error ${e.status}: ${e.message}`);
      throw new UserFacingError('The Claude API had a problem. Please retry.');
    }
    throw e;
  }
  if (response.stop_reason === 'refusal')
    throw new UserFacingError('Claude could not analyze this photo. Try a different photo.', 422);
  if (response.stop_reason === 'max_tokens')
    throw new UserFacingError('The ingredient list was too long to finish. Try a photo with fewer items.');
  const text = response.content.find(b => b.type === 'text')?.text;
  if (text == null) throw new UserFacingError('Claude returned no ingredient list. Please retry.');
  console.log(`Identified ingredients with ${response.model}: ${response.usage.input_tokens} input / ${response.usage.output_tokens} output tokens`);
  return JSON.parse(text).ingredients;
}

/* ---------------------------------------------------------------- Spoonacular: pantry -> recipes
   The free plan allows 50 points a day. A search costs about 2 points, opening a recipe 1, and
   looking up cooking times about 0.5 per recipe, so results are cached for as long as the server runs. */

const SPOONACULAR = 'https://api.spoonacular.com';
const SEARCH_SIZE = 60; // recipes Spoonacular ranks per search (costs 0.01 point each)
const MAX_ALMOST = 12; // near-miss recipes shown in the "missing 1-2 ingredients" section
const MAX_CHECKED = 16; // near misses whose details are looked up when filtering, so filters still leave enough to show

/* Diet filters. Spoonacular marks each recipe vegetarian, vegan, gluten-free and dairy-free. Allergens
   have no flag, so they are found by ingredient name; \b keeps "eggplant", "nutmeg" and "coconut" out. */
const DIETS = {
  vegetarian: r => r.diet.vegetarian,
  vegan: r => r.diet.vegan,
  pescatarian: r => r.diet.vegetarian || r.diet.pescatarian,
  glutenFree: r => r.diet.glutenFree,
  dairyFree: r => r.diet.dairyFree,
  // Extra diets people can add with "+": Spoonacular lists these by name in each recipe's diets
  keto: r => r.diet.tags.includes('ketogenic'),
  paleo: r => r.diet.tags.includes('paleolithic'),
  primal: r => r.diet.tags.includes('primal'),
  whole30: r => r.diet.tags.includes('whole 30'),
  lowFodmap: r => r.diet.tags.includes('fodmap friendly')
};
const ALLERGENS = {
  nuts: /\b(nuts?|peanuts?|almonds?|cashews?|walnuts?|pecans?|pistachios?|hazelnuts?|macadamias?|pine nuts?|praline|marzipan|nutella)\b/,
  eggs: /\b(eggs?|egg (whites?|yolks?)|mayonnaise|mayo|meringue)\b/,
  shellfish: /\b(shrimps?|prawns?|crabs?|crabmeat|lobsters?|clams?|mussels?|oysters?|scallops?|crawfish|crayfish|squid|calamari|octopus)\b/,
  soy: /\b(soy|soya|soybeans?|tofu|edamame|tempeh|miso|tamari)\b/
};
/** A food to avoid: one of the allergens above, or any ingredient someone typed in, such as "mushroom". */
function avoidPattern(a) {
  if (Object.hasOwn(ALLERGENS, a)) return ALLERGENS[a];
  if (typeof a !== 'string' || !/^[a-z][a-z '-]{1,39}$/.test(a)) return null;
  const forms = [...new Set([a, a.replace(/s$/, ''), a.replace(/es$/, '')])]; // "olives" -> olive, "tomatoes" -> tomato
  return new RegExp(`\\b(${forms.join('|')})(e?s)?\\b`);
}
const passes = (r, diets, avoid) =>
  diets.every(d => DIETS[d](r)) && avoid.every(re => !r.ingredients.some(i => re.test(i.name.toLowerCase())));
const searchCache = new Map(); // sorted ingredient list -> Spoonacular findByIngredients results
const recipeCache = new Map(); // recipe id -> recipe details in the app's shape

async function spoonacular(apiPath, params) {
  const key = process.env.SPOONACULAR_API_KEY;
  if (!key) throw new UserFacingError('No Spoonacular API key. Add SPOONACULAR_API_KEY to the .env file and restart the server.', 503);
  let r;
  try { // never log the URL: it contains the API key
    r = await fetch(`${SPOONACULAR}${apiPath}?${new URLSearchParams({...params, apiKey: key})}`, {signal: AbortSignal.timeout(20000)});
  } catch {
    throw new UserFacingError("Could not reach Spoonacular. Check the server's internet connection.");
  }
  if (r.status === 401) throw new UserFacingError('Spoonacular rejected the API key. Check SPOONACULAR_API_KEY in .env and restart the server.');
  if (r.status === 402) throw new UserFacingError("Today's Spoonacular limit is used up. It resets at midnight UTC.", 429);
  if (r.status === 404) throw new UserFacingError('That recipe was not found.', 404);
  if (!r.ok) {
    console.log(`Spoonacular error ${r.status} on ${apiPath}`);
    throw new UserFacingError('Spoonacular had a problem. Please retry.');
  }
  console.log(`Spoonacular ${apiPath}: ${r.headers.get('X-API-Quota-Request')} points, ${r.headers.get('X-API-Quota-Left')} left today`);
  return r.json();
}

/** Spoonacular recipe information -> the shape the app uses. */
function recipeDetails(info) {
  let steps = (info.analyzedInstructions || []).flatMap(block => (block.steps || []).map(s => s.step));
  if (!steps.length && info.instructions)
    steps = [info.instructions.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()];
  return {
    id: info.id,
    title: info.title,
    image: info.image ?? null,
    minutes: info.readyInMinutes ?? null,
    servings: info.servings ?? null,
    sourceUrl: info.sourceUrl || info.spoonacularSourceUrl || null,
    ingredients: (info.extendedIngredients || []).map(i => ({name: i.name, text: i.original})),
    steps,
    diet: {
      vegetarian: !!info.vegetarian,
      vegan: !!info.vegan,
      pescatarian: (info.diets || []).includes('pescatarian'),
      tags: info.diets || [],
      glutenFree: !!info.glutenFree,
      dairyFree: !!info.dairyFree
    }
  };
}

async function getRecipe(id) {
  if (!recipeCache.has(id)) recipeCache.set(id, recipeDetails(await spoonacular(`/recipes/${id}/information`, {})));
  return recipeCache.get(id);
}

async function findRecipes(ingredients, maxMinutes, diets = [], avoid = []) {
  const key = [...new Set(ingredients.map(i => i.trim().toLowerCase()).filter(Boolean))].sort().join(',');
  if (!key) throw new UserFacingError('Add ingredients to your pantry first.', 400);
  if (!searchCache.has(key)) // ranking=2: fewest missing ingredients first. ignorePantry: assume water, salt, oil, flour and similar.
    searchCache.set(key, await spoonacular('/recipes/findByIngredients', {ingredients: key, number: SEARCH_SIZE, ranking: 2, ignorePantry: 'true'}));
  const found = searchCache.get(key);
  let canMake = found.filter(r => r.missedIngredientCount === 0);
  let almost = found.filter(r => r.missedIngredientCount >= 1 && r.missedIngredientCount <= 2)
    .sort((a, b) => a.missedIngredientCount - b.missedIngredientCount);

  const filtering = diets.length || avoid.length;
  if (maxMinutes || filtering) { // cooking times and diets need recipe details: look up only recipes not already cached
    almost = almost.slice(0, filtering ? MAX_CHECKED : MAX_ALMOST);
    const missingIds = [...canMake, ...almost].map(r => r.id).filter(id => !recipeCache.get(id)?.diet?.tags);
    if (missingIds.length)
      for (const info of await spoonacular('/recipes/informationBulk', {ids: missingIds.join(',')}))
        recipeCache.set(info.id, recipeDetails(info));
    const fits = r => {
      const d = recipeCache.get(r.id);
      return !!d && (!maxMinutes || (d.minutes || Infinity) <= maxMinutes) && passes(d, diets, avoid);
    };
    canMake = canMake.filter(fits);
    almost = almost.filter(fits);
  }

  const summary = r => ({
    id: r.id, title: r.title, image: r.image ?? null,
    minutes: recipeCache.get(r.id)?.minutes ?? null,
    servings: recipeCache.get(r.id)?.servings ?? null,
    missing: r.missedIngredients.map(m => m.name)
  });
  return {canMake: canMake.map(summary), almost: almost.slice(0, MAX_ALMOST).map(summary)};
}

/* ---------------------------------------------------------------- Phone hand-off
   The laptop asks for a session and shows its link as a QR code. The phone opens the link (no sign-in
   needed: the long random id in the link is the permission), and uploads a photo; the laptop checks for
   it every couple of seconds. Sessions live in memory for 15 minutes, one per user. */

const HANDOFF_MINUTES = 15;
const handoffs = new Map(); // id -> {uid, expires, version, image: {media_type, data} | null, uploads}
const ID_PATTERN = /^[A-Za-z0-9_-]{24}$/;

function sweepHandoffs() {
  for (const [id, h] of handoffs) if (h.expires < Date.now()) handoffs.delete(id);
}

/** The address a phone should open: the public address when deployed, this computer's Wi-Fi address locally. */
function phoneBaseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host);
  if (!local) return `${req.headers['x-forwarded-proto'] || 'http'}://${host}`;
  if (HOST === '127.0.0.1' || HOST === 'localhost')
    throw new UserFacingError('Your phone cannot reach this computer yet. Stop the server and start it with "npm run start:phone" instead of "npm start".', 503);
  const lan = Object.values(os.networkInterfaces()).flat().find(a => a && a.family === 'IPv4' && !a.internal);
  if (!lan) throw new UserFacingError('This computer is not on a network, so your phone cannot reach it. Connect to Wi-Fi and retry.', 503);
  return `http://${lan.address}:${PORT}`;
}

async function createHandoff(req, uid) {
  sweepHandoffs();
  for (const [id, h] of handoffs) if (h.uid === uid) handoffs.delete(id); // one session per user
  const id = randomBytes(18).toString('base64url');
  const expires = Date.now() + HANDOFF_MINUTES * 60 * 1000;
  handoffs.set(id, {uid, expires, version: 0, image: null, uploads: 0});
  const url = `${phoneBaseUrl(req)}/phone/${id}`;
  const qr = await QRCode.toString(url, {type: 'svg', margin: 2, errorCorrectionLevel: 'M'});
  return {id, url, qr, expiresAt: expires};
}

function getHandoff(id) {
  const h = ID_PATTERN.test(id) && handoffs.get(id);
  if (!h || h.expires < Date.now()) throw new UserFacingError('This link has expired. Make a new QR code on your computer.', 404);
  return h;
}

async function receivePhonePhoto(req, id) {
  const h = getHandoff(id);
  if (h.uploads >= 20) throw new UserFacingError('Too many photos for this QR code. Make a new one on your computer.', 429);
  const {media_type: mediaType, image} = await readJson(req);
  if (!MEDIA_TYPES.has(mediaType) || typeof image !== 'string' || !image || image.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image))
    throw new UserFacingError('The upload was not a valid image.', 400);
  h.uploads += 1;
  h.version += 1;
  h.image = {media_type: mediaType, data: image};
  return {ok: true};
}

/** The laptop checks for a new photo. `since` is the last version it received. */
function checkHandoff(id, uid, since) {
  const h = getHandoff(id);
  if (h.uid !== uid) throw new UserFacingError('This QR code belongs to a different account.', 403);
  return h.version > since && h.image ? {version: h.version, image: h.image} : {version: h.version};
}

/* ---------------------------------------------------------------- HTTP */

function sendJson(res, status, payload) {
  const data = JSON.stringify(payload);
  res.writeHead(status, {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data)});
  res.end(data);
}

async function readJson(req) {
  const length = Number(req.headers['content-length'] || 0);
  if (!(length > 0 && length <= MAX_BODY)) throw new UserFacingError('The request is too large.', 413);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new UserFacingError('The request is too large.', 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new UserFacingError('The request was not valid JSON.', 400);
  }
}

async function detect(req, uid) {
  const body = await readJson(req);
  const {media_type: mediaType, image} = body;
  if (!MEDIA_TYPES.has(mediaType) || typeof image !== 'string') throw new UserFacingError('Send a JPEG, PNG or WebP image.', 400);
  if (!image || image.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image))
    throw new UserFacingError('The upload was not a valid image.', 400);
  countUse(uid, 'scan');
  return {ingredients: await identifyIngredients(image, mediaType)};
}

async function recipes(req, uid) {
  const body = await readJson(req);
  const {ingredients} = body;
  if (!Array.isArray(ingredients) || !ingredients.every(i => typeof i === 'string'))
    throw new UserFacingError('Send a list of ingredient names.', 400);
  if (ingredients.length > 200) throw new UserFacingError('Too many ingredients in one search.', 400);
  const maxMinutes = typeof body.maxMinutes === 'number' ? Math.floor(body.maxMinutes) : 0;
  const list = x => Array.isArray(x) ? [...new Set(x)].slice(0, 20) : [];
  const diets = list(body.diets).filter(d => typeof d === 'string' && Object.hasOwn(DIETS, d));
  const avoid = list(body.avoid).map(avoidPattern).filter(Boolean);
  countUse(uid, 'search');
  return findRecipes(ingredients, maxMinutes, diets, avoid);
}

/** Run an /api handler for the signed-in user and send its result as JSON. */
async function respond(req, res, handler) {
  try {
    const uid = await verifyUser(req.headers.authorization);
    sendJson(res, 200, await handler(uid));
  } catch (e) {
    if (e instanceof UserFacingError) return sendJson(res, e.status, {error: e.message});
    console.error(e);
    sendJson(res, 500, {error: 'Something went wrong on the server. Please retry.'});
  }
}

/** For /api calls that don't need a sign-in (the phone page). */
async function respondPublic(res, handler) {
  try {
    sendJson(res, 200, await handler());
  } catch (e) {
    if (e instanceof UserFacingError) return sendJson(res, e.status, {error: e.message});
    console.error(e);
    sendJson(res, 500, {error: 'Something went wrong on the server. Please retry.'});
  }
}

async function serveStatic(res, urlPath, headOnly) {
  const [file, type] = STATIC_FILES[urlPath];
  const data = await fs.readFile(path.join(PUBLIC, file));
  res.writeHead(200, {'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-cache'});
  res.end(headOnly ? undefined : data);
}

const server = http.createServer(async (req, res) => {
  const urlPath = new URL(req.url, 'http://localhost').pathname;
  try {
    if (req.method === 'GET' && urlPath === '/api/config') { // public Firebase web config, needed before anyone signs in
      if (!Object.values(FIREBASE_CONFIG).every(Boolean))
        return sendJson(res, 503, {error: 'Sign-in is not set up on the server. Add the FIREBASE_* settings to .env.'});
      return sendJson(res, 200, {firebase: FIREBASE_CONFIG});
    }
    const recipe = urlPath.match(/^\/api\/recipes\/(\d+)$/);
    if (req.method === 'GET' && recipe) return respond(req, res, () => getRecipe(Number(recipe[1])));
    if (req.method === 'POST' && urlPath === '/api/detect') return respond(req, res, uid => detect(req, uid));
    if (req.method === 'POST' && urlPath === '/api/recipes') return respond(req, res, uid => recipes(req, uid));
    if (req.method === 'POST' && urlPath === '/api/handoff') return respond(req, res, uid => createHandoff(req, uid));
    const handoff = urlPath.match(/^\/api\/handoff\/([^/]+)(\/photo|\/check)?$/);
    if (handoff && req.method === 'GET' && !handoff[2]) {
      const since = Number(new URL(req.url, 'http://localhost').searchParams.get('since')) || 0;
      return respond(req, res, uid => checkHandoff(handoff[1], uid, since));
    }
    if (handoff && req.method === 'GET' && handoff[2] === '/check') return respondPublic(res, () => (getHandoff(handoff[1]), {ok: true}));
    if (handoff && req.method === 'POST' && handoff[2] === '/photo') return respondPublic(res, () => receivePhonePhoto(req, handoff[1]));
    const page = /^\/phone\/[A-Za-z0-9_-]+$/.test(urlPath) ? '/phone' : urlPath;
    if ((req.method === 'GET' || req.method === 'HEAD') && STATIC_FILES[page] && urlPath !== '/phone') return serveStatic(res, page, req.method === 'HEAD');
    sendJson(res, 404, {error: 'Not found'});
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, 500, {error: 'Something went wrong on the server.'});
  }
});

if (!process.env.SPOONACULAR_API_KEY) console.log('Warning: SPOONACULAR_API_KEY is not set (add it to .env), so recipe search will not work.');
if (!Object.values(FIREBASE_CONFIG).every(Boolean)) console.log('Warning: FIREBASE_* settings are missing from .env, so nobody can sign in.');
server.listen(PORT, HOST, () => console.log(`PantryPrep running at http://localhost:${PORT}  (Ctrl+C to stop)`));
