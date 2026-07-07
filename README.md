# Traffic Alert 🚦 — on-demand Waze police check for Malta (via Telegram)

Text the bot **`/police`** and it checks Waze and replies with the police reports
active in Malta right now. **On-demand only** — no timer, no spam; it acts only when
you ask. (A continuous push mode and more alert types are available but off by default.)

Bot: **@bottalerttbot**

## How it works (and why)

Waze's live-map data (`/live-map/api/georss`) sits behind an anti-bot wall. Plain HTTP,
TLS-impersonation, in-page `fetch()`, and even *headless* browsers all get **403** —
only a **real, headful browser** running Waze's own (anti-bot-signed) requests works.
So Traffic Alert drives a headful Chromium (Playwright), parked off-screen, loads the
live map for a couple of "frames" covering Malta, captures the app's `georss` responses,
filters to police, and replies on Telegram.

The unique alert key is `id`; location is `{x: lon, y: lat}`. Two `from`/`to` frames
cover the Malta main island.

## Setup (first time)

Requires **Node 18+** and a Mac that stays logged into a GUI session (headful browser).

```bash
npm install
npx playwright install chromium        # the headful browser the bot drives

cp config.example.json config.json     # then edit config.json:
#   telegram.botToken  → from @BotFather
#   telegram.chatId    → your channel/group id (or @username)

npm run login                          # ← IMPORTANT: beats Waze's anti-bot wall (see below)
```

**`npm run login`** opens the bot's persistent browser profile with two tabs — **Google**
and **Waze**. Sign into a Google account in tab 1 (this is the big one) and into Waze in
tab 2, then press **Ctrl+C** to save. That signed-in session lives in `.chrome-profile/`
and is what lets data collection through — see [reCAPTCHA](#if-it-stops-returning-data-recaptcha).

> ⚠️ Use a **burner Google account**, not a personal one — the session cookie sits
> unencrypted on disk in `.chrome-profile/` (which is git-ignored, so it never leaves
> the machine).

### Telegram bot setup
1. Create the bot with **@BotFather** → get the token.
2. Add the bot to your channel/group as an **admin**.
3. For `/route` + live-location features you must use a **group** (channels don't have the
   location button) **and** disable the bot's privacy mode: @BotFather → `/setprivacy` →
   **Disable**, then remove & re-add the bot so it receives location/edited-message updates.

## Run the on-demand bot

```bash
npm start          # warms a browser, then listens for /police commands
```
Then in Telegram:
- DM **@bottalerttbot** → Start → `/police`, **or**
- post `/police` in your channel (the bot is admin and replies there).

### Commands
- **`/police`** (`/check`, `/p`) — police active right now, with locality, 👍 confidence,
  hidden-police flag (🫥), and duplicate reports merged.
- **`/route <place>`** — e.g. `/route Marsaxlokk`; the bot asks you to share your location,
  then lists only the police **on your driving route**, in order, with distance (“in ~7 km”).
- **Share a Live Location** (📎 → Location → *Share Live Location*) — the bot warns you about
  police within `liveWarnRadiusKm` (default 2.5 km) **ahead of you** as you drive, once per
  spot. It learns your heading from movement and skips traps behind you. `/stop` to end.
- **Share a one-off location** — lists police within 3 km of that point.
- `/help`, `/stop`.

> `/route` and live location use Telegram's location button, which only works in a
> **direct chat** with the bot (not in the channel).

Routing uses free OSM data (OSRM); locality names use OpenStreetMap (Nominatim, cached).

## Other one-shot commands

```bash
npm run check      # post a CURRENT police snapshot to your channel, then exit
npm run dry        # print current police to the console (no Telegram)
npm run verify     # send a Telegram test message
npm run monitor    # OPTIONAL: continuous push loop, only NEW alerts (not on-demand)
```

## Keep it always reachable (so you can text it from the car)

The on-demand bot must be running to hear you. To keep the listener alive 24/7:

```bash
cp com.qawwi.traffic-alert.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.qawwi.traffic-alert.plist
tail -f bot.log
# stop:
launchctl unload ~/Library/LaunchAgents/com.qawwi.traffic-alert.plist
```
It wraps node in `caffeinate -i` so the Mac won't idle-sleep, and auto-restarts on crash.

## Config (`config.json`)

```jsonc
{
  "telegram": { "botToken": "…", "chatId": "-100XXXXXXXXXX" },
  "botName": "Traffic Alert",
  "area": { "name": "Malta", "frames": [ … ] },
  "alertTypes": ["POLICE"],     // add "ACCIDENT","ROAD_CLOSED","HAZARD" later
  "includeJams": false,
  "minThumbsUp": 0,             // require N 👍 confirmations before showing
  "headful": true              // must stay true (headless gets blocked)
}
```

## Caveats

- **Headful is required** → a Chromium window runs off-screen; the Mac must stay logged
  into a GUI session.
- **Unofficial endpoint** — reads Waze's public live-map feed like a browser. Each
  `/police` does one lookup; that's gentle.
- **Each check takes ~15–20s** (it drives a real browser). The bot sends a "checking…"
  ack so you know it's working.

## If it stops returning data (reCAPTCHA)

Waze's `georss` feed is gated by invisible **reCAPTCHA Enterprise** scoring. When the
score tanks, the map still renders but every data call returns **403** — so the bot can
suddenly see "no police" even when there are some.

- **Root cause is the automation fingerprint, not just IP volume.** Resting alone may not
  clear it.
- **The fix that works: stay signed into Google (+ Waze) in the bot's profile** — run
  `npm run login` again. reCAPTCHA is Google's, so a signed-in Google session scores high
  enough to pass (collection jumps from ~40 alerts with frequent blocks to 150+ with zero
  403s). The bot must be **stopped** first — it and `login` share the one profile lock.
- **Don't hammer it.** Running many browser instances or dense multi-frame diagnostics in
  a short window will get you blocked for hours. This scraper is **best-effort**, fine for
  light on-demand use.
- The collector detects per-frame 403s, retries/re-warms once, and reports *"couldn't
  reach Waze, rate-limited"* rather than a false "no police" when it's blocked.

## Repo layout

- `src/` — the bot. `bot.js` (Telegram listener, entrypoint), `index.js` (one-shot CLI
  modes), `collector.js` + `waze.js` (headful Playwright + georss capture), `telegram.js`,
  `geocode.js` (Nominatim, cached), `routing.js` (OSRM), `geo.js` (haversine/route match),
  `sharedrive.js` (Waze share-drive link reader), `login.js`, `state.js`.
- `probes/` — throwaway diagnostic scripts from working out the reCAPTCHA/403 wall. Not
  needed to run the bot; kept for reference.
- `com.qawwi.traffic-alert.plist` — the launchd LaunchAgent for always-on mode.
- `config.example.json` — copy to `config.json` (git-ignored) and fill in.

## Expanding later

- More alert types: add to `alertTypes` and add `/accidents`, `/closures` commands.
- "Ask Traffic Alert" natural-language mode (e.g. "any police toward the airport?") —
  the collector/parser are decoupled from Telegram, so this drops in cleanly.
