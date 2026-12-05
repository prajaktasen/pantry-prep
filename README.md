# pantry-prep

PantryPrep is a single-page web app. Scan a photo of your groceries, confirm what's in your pantry, find recipes you can make, and plan the week.

People sign in with Google or with an email and password. Each person's pantry, meal plans and opened recipes are saved to their account in Firebase, so they're available on any device.

The app is plain HTML, CSS and JavaScript:

| Path | What it is |
|---|---|
| `public/index.html` | The page |
| `public/styles.css` | Styles |
| `public/app.js` | The app: screens, sign-in, saving to Firebase |
| `public/phone.html`, `public/phone.js` | The page a phone opens from the QR code, to send a photo to the computer |
| `server/server.js` | A small Node.js server that serves `public/` and calls Claude and Spoonacular, so the API keys never reach the browser |

The server does the work:
- **Ingredient detection:** Claude (`claude-opus-5-5`) reads the photo, including package labels, so it recognizes bagged, canned and boxed groceries, not just loose produce.
- **Recipes:** [Spoonacular](https://spoonacular.com/food-api). Results show in two groups: recipes you can make with what you have, and recipes missing 1–2 ingredients, with the missing ones named. Staples like salt, oil, water and flour are assumed.

## One-time setup

1. Install [Node.js](https://nodejs.org) 22 or later (`brew install node`), then install the server's packages from the project folder:
   ```bash
   npm install
   ```
2. Create a file named `.env` in the project folder with the API keys and the Firebase web app settings:
   ```
   ANTHROPIC_API_KEY=sk-ant-...
   SPOONACULAR_API_KEY=your-key-here
   FIREBASE_API_KEY=AIza...
   FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
   FIREBASE_PROJECT_ID=your-project
   FIREBASE_APP_ID=1:...:web:...
   ```
   - Claude API key: Claude Console (console.anthropic.com) → API keys → Create key. Instead of a key, you can also run `ant auth login` on your own computer and leave this line out.
   - Spoonacular key: free at spoonacular.com/food-api (Profile → API Key).
   - Firebase values: Firebase console → Project settings (gear icon) → General → Your apps → the web app → SDK setup and configuration → Config.

   `.env` is git-ignored, so it never gets committed. Share it with teammates privately, never through the repo.

### Firebase project settings

These are set once in the Firebase console and are already done for the team project:
- **Authentication → Sign-in method:** Google and Email/Password enabled.
- **Authentication → Settings → Authorized domains:** `localhost`, plus the domain the app is deployed to.
- **Firestore Database** in production mode, with these rules (Firestore → Rules), so each person can only read and write their own data:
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

Data layout: `users/{uid}` holds the pantry and meal plans; `users/{uid}/recipes/{id}` holds each recipe the person opened.

## Run the app

From the project folder:

```bash
npm start
```

Then open http://localhost:8000 and sign in. Stop the server with Ctrl+C.

The first time someone signs in in a browser that has data from an older version of the app (saved before accounts existed), that data is moved into their account.

`server/server.js` serves the page and handles the API. Every `/api` call except `/api/config` needs a signed-in user: the page sends a Firebase ID token and the server verifies it. `POST /api/detect` sends the photo to Claude. The browser shrinks photos to at most 1568 px before uploading. Each scan takes about 5 to 10 seconds and costs about 2 cents.

If the app says the server has no valid Claude API key, check `ANTHROPIC_API_KEY` in `.env` and restart the server.

### Taking the photo with your phone

On the Scan groceries page, people choose whether they're on their phone or their laptop:
- **Phone:** buttons to take a picture or upload one from their photos.
- **Laptop:** upload a photo from the computer, or choose **Use my phone** to get a QR code. Scanning it with the phone opens a page where they take a picture or pick one from their photos, and it appears on the laptop within a couple of seconds.

The phone page needs no sign-in. The QR link contains a long random code that expires after 15 minutes.

When running locally, your phone usually can't reach your laptop directly: school and office Wi-Fi block it, and so do firewalls such as McAfee. To test with a phone, start the app this way instead of `npm start`:

```bash
brew install cloudflared    # once
npm run start:phone
```

This opens a free, temporary Cloudflare tunnel: a public https address that forwards to the server on your laptop, so the phone can reach it from any network. Keep using http://localhost:8000 on the laptop; only the QR code uses the tunnel address. The address changes every time and stops working when you press Ctrl+C. While it runs, anyone with the address can open the app's page, but everything else still needs a sign-in.

Once deployed, the QR code uses the site's public address, so any phone works.

### Spoonacular's daily limit

The free Spoonacular plan allows 50 points a day, and the limit resets at midnight UTC. The server prints how many points are left after every call. Approximate costs:

| Action | Points |
|---|---|
| Search recipes | about 2 |
| Open a recipe for the first time | 1 |
| Search with a max cooking time | about 2, plus about 0.5 per recipe whose cooking time isn't known yet (up to about 7) |

The server caches results while it runs, so repeating a search or reopening a recipe is free. Opened recipes are also saved to the person's account, so meal plans keep working after a restart.

### Per-person daily limits

To keep costs predictable, each account gets 20 photo scans and 20 recipe searches a day (resets at midnight UTC). Change them in `.env` with `DAILY_SCANS_PER_USER` and `DAILY_SEARCHES_PER_USER`. The counts are kept in memory, so they reset when the server restarts.

The server serves only the files in `public/`. Other files in the folder (`.env`, server code, `node_modules`, `.git`) are not reachable from the browser.

## Before deploying publicly

- **Secrets:** set the `.env` values as environment variables or secrets on the hosting service. Don't upload `.env`.
- **Spoonacular plan:** the free 50 points a day covers about 20 searches in total, shared by everyone. A public app needs a paid plan.
- **Authorized domain:** add the deployed domain in Firebase under Authentication → Settings → Authorized domains, or sign-in will fail there.
- **Server address:** the server accepts connections only from the computer it runs on by default. On a host, set `HOST=0.0.0.0` and `PORT` to the port the host assigns, and serve the app over HTTPS. If the QR code shows the wrong address, set `PUBLIC_URL` to the site's address (for example `https://pantryprep.example.com`).
- **Phone hand-off sessions** are kept in the server's memory, so run a single server instance (or move them to a shared store).
