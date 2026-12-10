/* Sign-in and saving with Firebase.
   Data is saved in users/{uid}, and opened recipes in users/{uid}/recipes. */
import {state} from './state.js';
import {render} from './views.js';

const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/11.10.0/';

export let FB = null; // Firebase functions, plus FB.auth and FB.db
export let saving = Promise.resolve(); // the last save, so sign-out can wait for it
// Survives sign-in and sign-out
export const session = {
  pendingName: '', // name typed at sign-up
  notice: '' // message for the sign-in page
};

// Loads Firebase with our project's settings
export async function initFirebase(config, onUserChange) {
  const [app, auth, store] = await Promise.all(['firebase-app', 'firebase-auth', 'firebase-firestore'].map(m => import(FIREBASE_SDK + m + '.js')));
  const firebaseApp = app.initializeApp(config);
  FB = {...auth, ...store, auth: auth.getAuth(firebaseApp), db: store.getFirestore(firebaseApp)};
  FB.onAuthStateChanged(FB.auth, onUserChange);
}

/* ---- Saving and loading ---- */

const userDoc = () => FB.doc(FB.db, 'users', state.user.uid);
const recipeDoc = id => FB.doc(userDoc(), 'recipes', String(id));
const userData = () => ({
  pantry: state.pantry, plans: state.plans, diets: state.diets, avoid: state.avoid, people: state.people, meals: state.meals,
  email: state.user.email, name: state.user.name, updatedAt: FB.serverTimestamp()
});

// Shown when a save doesn't go through
function saveFailed(error) {
  console.error(error);
  state.msg = null;
  state.err = 'Could not save to your account. Check your internet connection and try again.';
  render();
}

// Saves everything except recipes
export function persist() {
  return saving = FB.setDoc(userDoc(), userData()).catch(saveFailed);
}

// Saves an opened recipe so it can be reopened for free
export function saveRecipe(id) {
  return saving = FB.setDoc(recipeDoc(id), state.recipes[id]).catch(saveFailed);
}

// Loads the user's saved data
export async function loadData() {
  const snapshot = await FB.getDoc(userDoc());
  if (snapshot.exists()) {
    const data = snapshot.data();
    state.user.name = state.user.name || data.name || '';
    state.pantry = data.pantry || [];
    state.plans = data.plans || {};
    state.diets = data.diets || [];
    state.avoid = data.avoid || [];
    state.people = data.people || null;
    state.meals = data.meals || null;
    (await FB.getDocs(FB.collection(userDoc(), 'recipes'))).forEach(recipe => state.recipes[recipe.id] = recipe.data());
    if (data.name !== state.user.name || data.email !== state.user.email) persist(); // update name and email
  } else { // first sign-in: create their data (and move over old browser data)
    let local = null;
    try {
      local = JSON.parse(localStorage.getItem('pp1') || 'null');
    } catch {} // ignore broken old data
    if (local) {
      state.pantry = local.pantry || [];
      state.plans = local.plans || {};
      state.recipes = local.recipes || {};
    }
    await Promise.all([FB.setDoc(userDoc(), userData()), ...Object.keys(state.recipes).map(id => FB.setDoc(recipeDoc(id), state.recipes[id]))]);
    if (local) {
      localStorage.removeItem('pp1');
      state.msg = 'The pantry, meal plans and recipes saved in this browser were moved to your account.';
    }
  }
  state.draft = state.pantry.map(item => ({...item}));
  state.planDraft = {...(state.plans[state.week] || {})};
}

// Deletes all the user's data, then the account (this signs them out)
export async function deleteUserData() {
  await saving;
  const recipes = await FB.getDocs(FB.collection(userDoc(), 'recipes'));
  await Promise.all(recipes.docs.map(doc => FB.deleteDoc(doc.ref)));
  await FB.deleteDoc(userDoc());
  session.notice = 'Your account and all its data were deleted.';
  await FB.deleteUser(FB.auth.currentUser);
}

/* ---- Sign-in errors ---- */

// Firebase error codes -> friendly messages
export const AUTH_ERRORS = {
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
// Messages for the Settings page
export const SETTINGS_ERRORS = {
  'auth/invalid-credential': 'Your current password is wrong.',
  'auth/wrong-password': 'Your current password is wrong.',
  'auth/user-mismatch': 'Choose the Google account you are signed in with.',
  'auth/requires-recent-login': 'For your security, sign out, sign in again, then retry.'
};

// Error -> message (nothing if they just closed the Google window)
export const authError = error => ['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(error.code)
  ? null : (AUTH_ERRORS[error.code] || 'Sign-in failed. Please try again.');

// Does this account have a password (not just Google)?
export const hasPassword = () => FB.auth.currentUser.providerData.some(provider => provider.providerId === 'password');

// Sign in again (Firebase needs this before changing email/password or deleting)
export async function reauth(password) {
  const user = FB.auth.currentUser;
  if (hasPassword()) await FB.reauthenticateWithCredential(user, FB.EmailAuthProvider.credential(user.email, password));
  else await FB.reauthenticateWithPopup(user, new FB.GoogleAuthProvider());
}
