"""PantryPrep local server: serves the web app, identifies ingredients in photos with Claude,
and finds recipes with Spoonacular.

Run from the repo root:
    .venv/bin/python server/app.py
then open http://localhost:8000/pantry-prep.html

Credentials:
- Claude: the Anthropic SDK finds them itself, from `ant auth login` (recommended) or ANTHROPIC_API_KEY.
- Spoonacular: SPOONACULAR_API_KEY, read from the git-ignored .env file in the repo root.
"""

import base64
import binascii
import json
import os
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import urlopen

import anthropic

REPO = Path(__file__).resolve().parent.parent


def load_env(path=REPO / ".env"):
    """Read KEY=value lines from .env into the environment (real environment variables win)."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip("\"'"))


load_env()

PORT = int(os.environ.get("PORT", "8000"))
MAX_BODY = 8 * 1024 * 1024  # the browser shrinks photos first, so real uploads are far smaller
# Only these files are served. Everything else in the folder (.env, .git, server code) stays private.
STATIC_FILES = {"/": "pantry-prep.html", "/pantry-prep.html": "pantry-prep.html"}


class UserFacingError(Exception):
    """An error whose message is safe and useful to show in the app."""

    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


# ---------------------------------------------------------------- Claude: photo -> ingredients

MODEL = "claude-opus-5-5"
MEDIA_TYPES = {"image/jpeg", "image/png", "image/webp"}

SYSTEM_PROMPT = """You identify groceries in photos for a pantry app. The app matches the ingredient \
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
If the photo shows no food, return an empty list."""

OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "ingredients": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
                },
                "required": ["name", "confidence"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["ingredients"],
    "additionalProperties": False,
}

client = anthropic.Anthropic()  # resolves credentials from `ant auth login` or ANTHROPIC_API_KEY


def identify_ingredients(image_b64, media_type):
    try:
        response = client.beta.messages.create(
            model=MODEL,
            max_tokens=16000,
            system=SYSTEM_PROMPT,
            # Low effort: noticeably faster than medium, with the same ingredients found in testing.
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": OUTPUT_SCHEMA}},
            # If Claude Opus 5.5 declines, the API retries on a suitable fallback model in the same call.
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            messages=[{
                "role": "user",
                "content": [
                    {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": image_b64}},
                    {"type": "text", "text": "What groceries are in this photo?"},
                ],
            }],
        )
    except anthropic.AuthenticationError:
        raise UserFacingError("The server is not signed in to the Claude API. Run `ant auth login` and restart the server.")
    except anthropic.PermissionDeniedError:
        raise UserFacingError("This Claude API account is not allowed to use this model.")
    except anthropic.RateLimitError:
        raise UserFacingError("Too many requests to the Claude API. Wait a moment and retry.", status=429)
    except anthropic.BadRequestError as e:
        print(f"Claude API rejected the request: {e.message}", flush=True)
        raise UserFacingError("The Claude API rejected this photo. Try a different photo.", status=400)
    except anthropic.APIStatusError as e:
        print(f"Claude API error {e.status_code}: {e.message}", flush=True)
        raise UserFacingError("The Claude API had a problem. Please retry.")
    except anthropic.APIConnectionError:
        raise UserFacingError("Could not reach the Claude API. Check the server's internet connection.")

    if response.stop_reason == "refusal":
        raise UserFacingError("Claude could not analyze this photo. Try a different photo.", status=422)
    if response.stop_reason == "max_tokens":
        raise UserFacingError("The ingredient list was too long to finish. Try a photo with fewer items.")
    text = next((b.text for b in response.content if b.type == "text"), None)
    if text is None:
        raise UserFacingError("Claude returned no ingredient list. Please retry.")
    usage = response.usage
    print(f"Identified ingredients with {response.model}: {usage.input_tokens} input / {usage.output_tokens} output tokens", flush=True)
    return json.loads(text)["ingredients"]


# ---------------------------------------------------------------- Spoonacular: pantry -> recipes
# The free plan allows 50 points a day. A search costs about 2 points, opening a recipe 1, and
# looking up cooking times about 0.5 per recipe, so results are cached for as long as the server runs.

SPOONACULAR = "https://api.spoonacular.com"
SEARCH_SIZE = 60   # recipes Spoonacular ranks per search (costs 0.01 point each)
MAX_ALMOST = 12    # near-miss recipes shown in the "missing 1-2 ingredients" section
_search_cache = {}  # sorted ingredient tuple -> Spoonacular findByIngredients results
_recipe_cache = {}  # recipe id -> recipe details in the app's shape


def spoonacular(path, **params):
    key = os.environ.get("SPOONACULAR_API_KEY")
    if not key:
        raise UserFacingError("No Spoonacular API key. Add SPOONACULAR_API_KEY to the .env file and restart the server.", 503)
    try:
        with urlopen(f"{SPOONACULAR}{path}?{urlencode({**params, 'apiKey': key})}", timeout=20) as r:
            print(f"Spoonacular {path}: {r.headers.get('X-API-Quota-Request')} points, "
                  f"{r.headers.get('X-API-Quota-Left')} left today", flush=True)
            return json.load(r)
    except HTTPError as e:  # never print e itself: its URL contains the API key
        if e.code == 401:
            raise UserFacingError("Spoonacular rejected the API key. Check SPOONACULAR_API_KEY in .env and restart the server.")
        if e.code == 402:
            raise UserFacingError("Today's Spoonacular limit is used up. It resets at midnight UTC.", 429)
        if e.code == 404:
            raise UserFacingError("That recipe was not found.", 404)
        print(f"Spoonacular error {e.code} on {path}", flush=True)
        raise UserFacingError("Spoonacular had a problem. Please retry.")
    except (URLError, TimeoutError):
        raise UserFacingError("Could not reach Spoonacular. Check the server's internet connection.")


def recipe_details(info):
    """Spoonacular recipe information -> the shape the app uses."""
    steps = [s["step"] for block in info.get("analyzedInstructions") or [] for s in block.get("steps", [])]
    if not steps and info.get("instructions"):
        steps = [re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", info["instructions"])).strip()]
    return {
        "id": info["id"],
        "title": info["title"],
        "image": info.get("image"),
        "minutes": info.get("readyInMinutes"),
        "servings": info.get("servings"),
        "sourceUrl": info.get("sourceUrl") or info.get("spoonacularSourceUrl"),
        "ingredients": [{"name": i["name"], "text": i["original"]} for i in info.get("extendedIngredients") or []],
        "steps": steps,
    }


def get_recipe(recipe_id):
    if recipe_id not in _recipe_cache:
        _recipe_cache[recipe_id] = recipe_details(spoonacular(f"/recipes/{recipe_id}/information"))
    return _recipe_cache[recipe_id]


def find_recipes(ingredients, max_minutes):
    key = tuple(sorted({i.strip().lower() for i in ingredients if i.strip()}))
    if not key:
        raise UserFacingError("Add ingredients to your pantry first.", 400)
    if key not in _search_cache:
        # ranking=2: fewest missing ingredients first. ignorePantry: assume water, salt, oil, flour and similar.
        _search_cache[key] = spoonacular("/recipes/findByIngredients", ingredients=",".join(key),
                                         number=SEARCH_SIZE, ranking=2, ignorePantry="true")
    found = _search_cache[key]
    can_make = [r for r in found if r["missedIngredientCount"] == 0]
    almost = sorted((r for r in found if 1 <= r["missedIngredientCount"] <= 2), key=lambda r: r["missedIngredientCount"])

    if max_minutes:  # cooking times need recipe details: look up only recipes not already cached
        candidates = can_make + almost[:MAX_ALMOST]
        missing_ids = [r["id"] for r in candidates if r["id"] not in _recipe_cache]
        if missing_ids:
            for info in spoonacular("/recipes/informationBulk", ids=",".join(map(str, missing_ids))):
                _recipe_cache[info["id"]] = recipe_details(info)
        fits = lambda r: (_recipe_cache.get(r["id"], {}).get("minutes") or 10**9) <= max_minutes
        can_make, almost = [r for r in can_make if fits(r)], [r for r in almost if fits(r)]

    def summary(r):
        cached = _recipe_cache.get(r["id"])
        return {"id": r["id"], "title": r["title"], "image": r.get("image"),
                "minutes": cached and cached["minutes"],
                "missing": [m["name"] for m in r["missedIngredients"]]}

    return {"canMake": [summary(r) for r in can_make], "almost": [summary(r) for r in almost[:MAX_ALMOST]]}


# ---------------------------------------------------------------- HTTP

class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?", 1)[0]
        match = re.fullmatch(r"/api/recipes/(\d+)", path)
        if match:
            return self.respond(lambda: get_recipe(int(match.group(1))))
        if path in STATIC_FILES:
            self.path = "/" + STATIC_FILES[path]
            return super().do_GET()
        self.send_json(404, {"error": "Not found"})

    def do_HEAD(self):
        if self.path.split("?", 1)[0] in STATIC_FILES:
            self.path = "/" + STATIC_FILES[self.path.split("?", 1)[0]]
            return super().do_HEAD()
        self.send_error(404)

    def do_POST(self):
        if self.path == "/api/detect":
            return self.respond(self.detect)
        if self.path == "/api/recipes":
            return self.respond(self.recipes)
        self.send_json(404, {"error": "Not found"})

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= MAX_BODY:
            raise UserFacingError("The request is too large.", status=413)
        try:
            return json.loads(self.rfile.read(length))
        except ValueError:
            raise UserFacingError("The request was not valid JSON.", status=400)

    def detect(self):
        body = self.read_json()
        media_type, image_b64 = body.get("media_type"), body.get("image")
        if media_type not in MEDIA_TYPES or not isinstance(image_b64, str):
            raise UserFacingError("Send a JPEG, PNG or WebP image.", status=400)
        try:
            base64.b64decode(image_b64, validate=True)
        except (ValueError, binascii.Error):
            raise UserFacingError("The upload was not a valid image.", status=400)
        return {"ingredients": identify_ingredients(image_b64, media_type)}

    def recipes(self):
        body = self.read_json()
        ingredients = body.get("ingredients")
        if not isinstance(ingredients, list) or not all(isinstance(i, str) for i in ingredients):
            raise UserFacingError("Send a list of ingredient names.", status=400)
        max_minutes = body.get("maxMinutes") or 0
        return find_recipes(ingredients, int(max_minutes) if isinstance(max_minutes, (int, float)) else 0)

    def respond(self, handler):
        try:
            self.send_json(200, handler())
        except UserFacingError as e:
            self.send_json(e.status, {"error": str(e)})

    def send_json(self, status, payload):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), lambda *a: Handler(*a, directory=str(REPO)))
    if not os.environ.get("SPOONACULAR_API_KEY"):
        print("Warning: SPOONACULAR_API_KEY is not set (add it to .env), so recipe search will not work.", flush=True)
    print(f"PantryPrep running at http://localhost:{PORT}/pantry-prep.html  (Ctrl+C to stop)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
