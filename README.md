# pantry-prep

PantryPrep is a single-page web app. Scan a photo of your groceries, confirm what's in your pantry, find recipes you can make, and plan the week.

A small local Python server (`server/app.py`) does the work:
- **Ingredient detection:** Claude (`claude-opus-5-5`) reads the photo, including package labels, so it recognizes bagged, canned and boxed groceries, not just loose produce.
- **Recipes:** [Spoonacular](https://spoonacular.com/food-api). Results show in two groups: recipes you can make with what you have, and recipes missing 1–2 ingredients, with the missing ones named. Staples like salt, oil, water and flour are assumed.

## One-time setup

1. Install the Anthropic CLI and sign in. This lets the server call the Claude API without an API key stored anywhere in the project:
   ```bash
   brew install anthropics/tap/ant
   ant auth login
   ant auth status    # should show an (active) profile
   ```
2. Add a Spoonacular API key. Get one free at spoonacular.com/food-api (Profile → API Key). Create a file named `.env` in the project folder containing:
   ```
   SPOONACULAR_API_KEY=your-key-here
   ```
   `.env` is git-ignored, so the key never gets committed. Share it with teammates privately, never through the repo.
3. Create the Python environment:
   ```bash
   python3 -m venv .venv
   .venv/bin/pip install -r server/requirements.txt
   ```

## Run the app

From the project folder:

```bash
.venv/bin/python server/app.py
```

Then open http://localhost:8000/pantry-prep.html. Stop the server with Ctrl+C.

`server/app.py` serves the page and handles `POST /api/detect`, which sends the photo to Claude. The browser shrinks photos to at most 1568 px before uploading. Each scan takes about 5 to 10 seconds and costs about 2 cents.

If sign-in expires, the app says the server is not signed in. Run `ant auth login` again and restart the server.

### Spoonacular's daily limit

The free Spoonacular plan allows 50 points a day, and the limit resets at midnight UTC. The server prints how many points are left after every call. Approximate costs:

| Action | Points |
|---|---|
| Search recipes | about 2 |
| Open a recipe for the first time | 1 |
| Search with a max cooking time | about 2, plus about 0.5 per recipe whose cooking time isn't known yet (up to about 7) |

The server caches results while it runs, so repeating a search or reopening a recipe is free. Opened recipes are also saved in the browser, so meal plans keep working after a restart.

The server serves only `pantry-prep.html`. Other files in the folder (`.env`, code, `.git`) are not reachable from the browser.
