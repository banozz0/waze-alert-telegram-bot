# Traffic Alert — agent brief

Node.js (CommonJS, zero deps, Node ≥18) Telegram bot + `waze-alerts` CLI for Waze police/accident/closure/jam alerts in a configured bbox. Entry `src/bot.js`, CLI `src/cli.js`.

## Working here
- Test: `npm test` (Node's built-in runner over `test/*.test.js`, fixtures included, no network) → all pass (111 as of 2026-08-24). Every change ships with its test.
- Run: `./bot start|stop|status|log`; deploy units live in `deploy/` (launchd + systemd + the twice-daily `hotspot-seed` job) — each needs its `/PATH/TO/REPO` placeholder edited.

## Runtime data — the one hard rule
`.env`, `config.json`, `geocode-cache.json`, `hotspots.jsonl`, `jams.jsonl`, `bot.log`, `bot.pid`, `usage.jsonl`, `seed.error.log` are gitignored operator data (API key, watched area, sighting history). Never read their contents into a tracked file, commit message, PR, or issue.

## Conventions
- One shared 3-minute fetch cache serves all alert commands; `monitor` logs a requests/month estimate and hard-stops after 5 consecutive fetch failures. 402/429 surface as a quota error, not a crash.
- Jams are retained (90-day prune, fail-silent) in `jams.jsonl` since 2026-08-14 — older docs claiming jams are discarded are wrong.
- Keep the zero-dependency posture: no npm packages without a maintainer decision.
