# Traffic Alert 🚦 — Waze alerts for your area, on Telegram and the CLI

Text the bot **`/police`** and it replies with the police reports active in your area
right now — plus jams, accidents and closures, `/route` and `/eta` checks that price in
the traffic on your way, live-location warnings while you drive, and a `waze-alerts` CLI
for your terminal. Self-hostable anywhere Node runs (Mac, Linux, Raspberry Pi, VPS).

```
🚓 Police in Manhattan — 2 now
👮‍♂️ Triq iż-Żahar, Attard · 3m ago 🗺️
👮‍♂️ Triq il-Kbira, Qormi · 22m ago 🗺️
```

## What it does — and doesn't

- **On-demand first**: it acts when you ask; no polling, no spam. (A push-monitor mode
  exists but is off by default — see quota notes below.)
- Police, accidents, road closures, hazards, and traffic jams — filterable.
- **Doesn't** do navigation, and **isn't** an official Waze product in any way.

**Honest status:** the data comes from the [OpenWeb Ninja Waze API](https://www.openwebninja.com/api/waze),
a commercial service that reads Waze's public live map. Waze offers no official public
API and tolerates none of the unofficial routes — this one included. It works well
today; it may break or change any day, and there is nothing this repo can do about
that. Solo project, agents wrote the code, MIT licensed, no support promised.

## Setup (≈5 minutes)

Requires **Node 18+**.

```bash
git clone https://github.com/banozz0/waze-alert-telegram-bot
cd waze-alert-telegram-bot
npm install                      # no dependencies — this just wires up the CLI

cp .env.example .env             # then fill in the 3 values (see below)
cp config.example.json config.json   # example area is Manhattan — edit area.bbox for yours
```

The three values in `.env`:

1. **`OPENWEBNINJA_API_KEY`** — free at [openwebninja.com/api/waze](https://www.openwebninja.com/api/waze)
   → *Try for Free* (no credit card). Free tier: **50–100 requests/month** (the site
   advertises 100; our test account got 50 — your dashboard shows your real number).
2. **`TELEGRAM_BOT_TOKEN`** — message [@BotFather](https://t.me/BotFather) on Telegram,
   `/newbot`, copy the token. *(CLI-only use? Skip the Telegram values.)*
3. **`TELEGRAM_CHAT_ID`** — the group/channel id the bot posts to (add the bot as
   admin there), or your own chat id for DMs.

Your area: `config.json` → `area.bbox` is the map rectangle to watch —
`bottom`/`left` is the south-west corner, `top`/`right` the north-east. Right-click
those two corners in Google Maps → copy coordinates.

Check the wiring:

```bash
node src/cli.js police           # CLI works? (1 API request)
npm run verify                   # Telegram works? (sends a test message)
```

## The Telegram bot

```bash
npm start                        # listens for commands until stopped
```

- **`/police`** (`/check`, `/p`) — police active now: street, town, 👍 confirmations,
  hidden-police flag 🫥, duplicates merged.
- **`/jams`** (`/traffic`, `/j`), **`/accidents`**, **`/closures`** — what's slowing the
  roads down right now: jams worst-delay first with length, speed and delay. These read
  the same fetch as `/police`, so they cost **no extra API requests**.
- **`/hotspots`** (`/traps`) — where police usually sit: the spots seen on the most
  separate days in the last 30, with the hours they tend to show up. Built from the
  fetches you've already paid for, so it costs no API request.
- **`/route <place>`** — e.g. `/route Marsaxlokk`: share your location, get only the
  police **on your driving route**, in order, with distance. The header now says what
  the jams on that route add to your drive time.
- **`/eta <place> [at HH:MM]`** — e.g. `/eta Midtown at 18:00`: share your location and
  it tells you how long the drive takes *right now* (jams on the route added on top),
  when you have to leave to arrive on time, and the police you'll pass. Times can be
  `18:00`, `1800`, `6pm` or `6:30pm`; a time that's already gone means tomorrow.
- **Share a Live Location** (📎 → Location → Share Live) — warns you once per trap
  within ~2.5 km **ahead of you** as you drive. `/stop` ends it.
- **Share a one-off location** — police within 3 km of that point.
- Paste a Waze **share-drive link** — police along that exact drive.
- `/help`, `/stop`.
- Optional: a token-gated local **webhook** (`GET /ping?token=…&lat=…&lon=…`) that
  replies with police near a point — handy for phone Shortcuts. See the `webhook`
  block in `config.example.json`; off by default.

**Just talk to it.** You don't have to remember any of that — plain English works for
the common asks. It's plain pattern matching, no AI and no model calls; nothing about
your message leaves the box.

- `any cops toward Mosta?` → police on that route
- `how long to Midtown by 6pm?` → the ETA check
- `is it bad out?` → traffic

When it isn't sure what you meant it says nothing rather than guessing — a wrong guess
costs an API request. *(Idea, not built: an optional LLM hook behind the same parser
would widen the phrasing it understands, at the cost of the no-dependency promise.)*

Routing uses free OSM services (OSRM; Nominatim for place names, cached). The
location button needs a **direct chat** with the bot; in groups share manually. For
location features, disable the bot's privacy mode: @BotFather → `/setprivacy` →
Disable, then remove & re-add the bot to the group.

## The CLI

```bash
node src/cli.js police                        # or: npm run police
node src/cli.js hotspots                      # usual police spots (local memory, no API request)
node src/cli.js alerts --type ACCIDENT,HAZARD
node src/cli.js jams
node src/cli.js eta "Midtown" --from 40.73,-73.99 --at 18:00   # drive time with traffic
node src/cli.js police --json                 # machine-readable
node src/cli.js police --bbox 45.40,9.04,45.55,9.28   # one-off different area (Milan)
```

`eta` needs `--from lat,lon` — a terminal has nowhere to share a location from. `--at` is
optional and takes the same formats as the bot (`18:00`, `1800`, `6pm`, `6:30pm`).

`npm link` (or a global install) puts `waze-alerts` on your PATH.

## Quota — read this once

Every data fetch = **1 API request**, and the free tier has **50–100/month** (check
your dashboard). One fetch carries police, accidents, closures *and* jams, and the bot
caches it for 3 minutes — so a burst of commands (`/police`, `/jams`, `/eta`, …) costs
one request between them.

- A few on-demand checks a day → free tier is fine.
- Plain-English questions spend requests too — in a busy group where the bot has
  privacy mode off, chatter that parses as a traffic question triggers real fetches
  (the 3-minute cache is the ceiling on how fast).
- More than that → OpenWeb Ninja's pay-as-you-go is $0.005/request (≈$1/month for
  ~200 checks), paid plans from $25/month.
- **`monitor` mode eats quota**: polling every 20 minutes ≈ 2,160 requests/month.
  Don't run it on the free tier; it warns you at startup.

When the quota runs out the bot says so honestly instead of pretending the roads
are clear.

## Keeping it running

The bot must be running to hear commands. Two ways:

**Manual (no autostart):** `./bot start` runs it in the background — it survives
closing the terminal and only runs when you say so. `./bot stop`, `./bot status`,
`./bot log` do what they say.

**Always-on (starts at boot/login):** ready-made service files are in
[`deploy/`](deploy/) — `traffic-alert.launchd.plist` for macOS,
`traffic-alert.service` for Linux/systemd, and `hotspot-seed.launchd.plist` — an
optional twice-daily job that seeds the hotspot memory during rush hours (~60
requests/month, errors to `seed.error.log`). Edit the `/PATH/TO/REPO` placeholders,
then load with `launchctl`/`systemctl` (instructions in each file's comments).

## Repo layout

- `bot` — start/stop/status/log wrapper for the Telegram bot
- `src/bot.js` — Telegram command listener (entrypoint)
- `src/cli.js` — the `waze-alerts` CLI
- `src/waze-api.js` — OpenWeb Ninja API client + alert normalization
- `src/config.js` — config.json + .env loading
- `src/waze.js` — filtering, dedup, message formatting
- `src/hotspots.js` — police sighting memory (`hotspots.jsonl`) behind `/hotspots`
- `src/jamlog.js` — jam retention (`jams.jsonl`), one line per jam per day
- `src/nl.js` — plain-English → command parsing (rules only, no model calls)
- `src/geo.js`, `src/routing.js`, `src/geocode.js` — haversine/route matching, OSRM, Nominatim
- `src/eta.js` — target-time parsing, traffic delay, leave-by arithmetic
- `src/sharedrive.js` — Waze share-drive link reader
- `src/telegram.js`, `src/state.js` — Telegram client, monitor-mode dedup store
- `src/usage.js` — appends one line per served command to `usage.jsonl` (gitignored)
- `test/` — unit tests (`npm test`, no network needed)

## License

MIT. Not affiliated with Waze or Google. Use at your own risk and be sensible —
this exists so you don't get surprised on your commute, not to help anyone evade
consequences.
