# PantryPrep

Take a photo of your groceries, keep track of your pantry, find recipes you can make, and plan your meals for the week.

Live site: https://pantry-prep.onrender.com

## What's in it

- Scan groceries from a photo (uses Claude)
- Pantry list you can edit
- Recipe search with diet and allergy filters (uses Spoonacular)
- Weekly meal plan, scaled to how many people you cook for
- Sign in with Google or email, data saved with Firebase
- Send a photo from your phone using a QR code

| Path | What it is |
|---|---|
| `public/index.html` | The page |
| `public/styles.css` | Styles |
| `public/js/` | The app code |
| `public/phone.html`, `public/phone.js` | Phone page opened from the QR code |
| `server/server.js` | Node server that serves the app and calls Claude and Spoonacular |
| `server/start-with-phone.js` | Starts the server with a public link so a phone can connect |

## Install

1. Install [Node.js](https://nodejs.org) 22 or later:
   ```bash
   brew install node
   ```
2. Install the packages:
   ```bash
   npm install
   ```
3. Copy the sample settings file and fill in your keys:
   ```bash
   cp .env.example .env
   ```
   - `ANTHROPIC_API_KEY`: from console.anthropic.com
   - `SPOONACULAR_API_KEY`: free at spoonacular.com/food-api
   - `FIREBASE_*`: Firebase console → Project settings → Your apps → Config

### Firebase setup

- Turn on **Google** and **Email/Password** sign-in.
- Add `localhost` and your site's domain under Authentication → Settings → Authorized domains.
- Create a Firestore database with these rules:
  ```
  rules_version = '2';
  service cloud.firestore {
    match /databases/{database}/documents {
      match /users/{userId}/{document=**} {
        allow read, write: if request.auth != null && request.auth.uid == userId;
      }
    }
  }
  ```

## Run

```bash
npm start
```

Open http://localhost:8000. Stop with Ctrl+C.

To use your phone for photos while running locally:

```bash
brew install cloudflared
npm run start:phone
```

## Limits

- Each account gets 20 scans and 20 recipe searches a day. You can change this in `.env` with `DAILY_SCANS_PER_USER` and `DAILY_SEARCHES_PER_USER`.
- Spoonacular's free plan allows 50 points a day for everyone combined.

## Deploying

Set the `.env` values as environment variables on your host, plus `HOST=0.0.0.0`. Add the site's domain to Firebase's authorized domains.
