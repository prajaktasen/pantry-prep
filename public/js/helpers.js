/* Small helpers used all over the app. */

/* ---- Ingredient names ---- */

// Common ingredients, used for suggestions and to clean up names
export const VOCAB = new Set(['tomato', 'onion', 'garlic', 'potato', 'carrot', 'bell pepper', 'spinach', 'banana', 'apple', 'egg',
  'milk', 'butter', 'cheese', 'cheddar', 'chicken breast', 'ground beef', 'ground turkey', 'rice', 'pasta', 'bread',
  'tortilla', 'flour', 'sugar', 'salt', 'oil', 'olive oil', 'soy sauce']);

// Other spellings -> the name we use
const ALIASES = {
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

// Quick-add buttons on My pantry
export const STAPLES = ['salt', 'oil', 'butter', 'garlic', 'flour', 'soy sauce'];

// Cleans up a name: "Tomatoes!" -> "tomato"
export function normalizeName(text) {
  const name = String(text).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (ALIASES[name]) return ALIASES[name];
  if (VOCAB.has(name)) return name;
  for (const cut of [1, 2]) // drop a plural ending
    if (name.length > cut + 2 && VOCAB.has(name.slice(0, -cut))) return name.slice(0, -cut);
  return name;
}

// Match word by word, so "cheddar" counts for "sharp cheddar cheese"
const singular = word => word.replace(/ies$/, 'y').replace(/(oes|ches|shes|sses)$/, end => end.slice(0, -2)).replace(/([^s])s$/, '$1');
const wordsOf = text => normalizeName(text).split(' ').map(singular);

// Is this recipe ingredient in the pantry?
export function pantryHas(ingredient, pantryNames) {
  const words = new Set(wordsOf(ingredient));
  return [...pantryNames].some(name => wordsOf(name).every(word => words.has(word)));
}

/* ---- Dates ---- */

// Date -> "2026-12-07"
export const toDateKey = date =>
  date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');

// "2026-12-07" -> Date
export function parseDate(key) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
}

// The Monday of that week (plans are saved by week)
export function mondayOf(date) {
  const monday = new Date(date);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  return toDateKey(monday);
}

export const formatDate = (date, options) => date.toLocaleDateString('en-US', options);

/* ---- Text and page ---- */

// Makes text safe to put in HTML (stops typed text from running as code)
export const esc = text => String(text).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));

export const capitalize = text => text.charAt(0).toUpperCase() + text.slice(1);

export const $ = selector => document.querySelector(selector);

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
