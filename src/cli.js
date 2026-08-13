#!/usr/bin/env node
// waze-alerts — CLI for the same data the Telegram bot serves.
// Commands:
//   police                current police in your area (default command)
//   hotspots              places police keep turning up (local memory, no API call)
//   alerts [--type X,Y]   all alerts, optionally filtered by type
//   jams                  current traffic jams, worst first
//   check                 post the police snapshot to your Telegram channel
//   verify                send a Telegram test message
//   monitor               continuous push loop (only NEW alerts) — watch your quota
// Flags:
//   --json                machine-readable output (raw normalized objects)
//   --bbox b,l,t,r        override the configured area for this run
const config = require('./config');
const wazeApi = require('./waze-api');
const waze = require('./waze');
const geocode = require('./geocode');
const hotspots = require('./hotspots');

function log(...a) { console.log(new Date().toISOString().replace('T', ' ').slice(0, 19), ...a); }
const stripHtml = (s) => s.replace(/<[^>]+>/g, '');

function parseArgs(argv) {
  const args = { cmd: 'police', flags: {} };
  const rest = [];
  const takeValue = (argv, i, flag) => {
    const v = argv[i];
    if (v == null || v.startsWith('--')) { console.error(`${flag} needs a value`); process.exit(2); }
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') args.flags.json = true;
    else if (a === '--bbox') args.flags.bbox = takeValue(argv, ++i, a);
    else if (a === '--type') args.flags.type = takeValue(argv, ++i, a);
    else if (a.startsWith('--')) { console.error(`Unknown flag ${a}`); process.exit(2); }
    else rest.push(a);
  }
  if (rest.length) args.cmd = rest[0];
  return args;
}

const HELP = `waze-alerts — live Waze alerts for your area (via the OpenWeb Ninja Waze API)

Usage: waze-alerts [command] [flags]

Commands:
  police     current police reports (default)
  hotspots   where police usually sit, from what's been seen so far (no API request)
  alerts     all alerts (--type POLICE,ACCIDENT,HAZARD,ROAD_CLOSED,JAM to filter)
  jams       current traffic jams, worst first
  check      post the police snapshot to your Telegram channel
  verify     send a Telegram test message
  monitor    push loop: only NEW alerts to Telegram (interval: pollIntervalMinutes)
  help       this text

Flags:
  --json            print raw JSON instead of formatted text
  --bbox b,l,t,r    override the configured bounding box (bottom,left,top,right)

Every police/alerts/jams/check run costs 1 API request (free tier: ~50-100/month).`;

async function fetchWithFlags(cfg, flags) {
  const bbox = flags.bbox ? config.parseBbox(flags.bbox) : cfg.area.bbox;
  return wazeApi.fetchArea(cfg.apiKey, bbox, () => {});
}

function fmtJam(j) {
  const where = [j.street, j.city].filter(Boolean).join(', ') || 'unnamed road';
  const delay = j.delaySec > 0 ? `+${Math.max(1, Math.round(j.delaySec / 60))} min` : 'blocked';
  return `🐢 ${where} — ${(j.lengthM / 1000).toFixed(1)} km at ${Math.round(j.speedKmh)} km/h (${delay})`;
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));

  if (cmd === 'help' || cmd === '--help') return void console.log(HELP);

  if (cmd === 'hotspots') return void console.log(stripHtml(hotspots.formatReport(hotspots.report())));

  if (['police', 'alerts', 'jams'].includes(cmd)) {
    const cfg = config.load(['apiKey']);
    geocode.configure(cfg.area);
    const { alerts, jams } = await fetchWithFlags(cfg, flags);
    if (cmd === 'jams') {
      const sorted = [...jams].sort((a, b) => (b.delaySec || 0) - (a.delaySec || 0));
      if (flags.json) return void console.log(JSON.stringify(sorted, null, 2));
      if (!sorted.length) return void console.log(`✅ No jams in ${cfg.area.name} right now.`);
      console.log(`🚗 ${sorted.length} jams in ${cfg.area.name}:\n`);
      for (const j of sorted.slice(0, 25)) console.log(fmtJam(j));
      return;
    }
    if (cmd === 'police') {
      hotspots.record(alerts); // remember where police turn up, for the hotspots command
      const picked = waze.filterPolice(alerts, cfg, Date.now());
      if (flags.json) return void console.log(JSON.stringify(picked, null, 2));
      await geocode.enrich(picked);
      return void console.log(stripHtml(waze.formatSnapshot(picked, Date.now(), cfg.area.name)));
    }
    const types = flags.type ? flags.type.split(',').map((s) => s.trim().toUpperCase()) : null;
    const picked = types ? alerts.filter((a) => types.includes(a.type)) : alerts;
    if (flags.json) return void console.log(JSON.stringify(picked, null, 2));
    if (!picked.length) return void console.log(`✅ No matching alerts in ${cfg.area.name} right now.`);
    console.log(`📍 ${picked.length} alerts in ${cfg.area.name}:\n`);
    for (const a of picked) console.log(stripHtml(waze.formatMessage(a, Date.now())).replace(/\n/g, ' · '));
    return;
  }

  // Telegram-touching commands share the old index.js behavior.
  const { Telegram, sleep } = require('./telegram');
  const state = require('./state');
  const cfg = config.load(['telegram', 'apiKey']);
  geocode.configure(cfg.area);
  const tg = new Telegram(cfg.telegram.botToken, cfg.telegram.chatId, log);

  if (cmd === 'verify') {
    const user = await tg.verify();
    await tg.sendMessage(`✅ <b>${cfg.botName || 'Traffic Alert'}</b> test message — Telegram wiring works.`);
    return void log(`Verified @${user}; test message sent to ${cfg.telegram.chatId}.`);
  }

  if (cmd === 'check') {
    const { alerts } = await fetchWithFlags(cfg, flags);
    hotspots.record(alerts); // remember where police turn up, for the hotspots command
    const police = waze.filterPolice(alerts, cfg, Date.now());
    await geocode.enrich(police);
    await tg.sendMessage(waze.formatSnapshot(police, Date.now(), cfg.area.name));
    return void log(`[check] posted ${police.length} police of ${alerts.length} alerts.`);
  }

  if (cmd === 'monitor') {
    const mins = cfg.pollIntervalMinutes || 20;
    const perMonth = Math.round((30 * 24 * 60) / mins);
    log(`[monitor] every ${mins} min ≈ ${perMonth} API requests/month — mind your plan's quota.`);
    let stopping = false;
    let strikes = 0; // consecutive failures — fail loud instead of looping broken forever
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopping = true; process.exit(0); });
    while (!stopping) {
      try {
        const now = Date.now();
        const { alerts } = await fetchWithFlags(cfg, flags);
        const wanted = alerts.filter((a) => waze.passesFilter(a, cfg, now));
        const st = state.load();
        const first = !st.seeded;
        const fresh = wanted.filter((a) => !(a.id in st.seen));
        for (const a of wanted) st.seen[a.id] = now;
        log(`[monitor] ${alerts.length} total · ${wanted.length} matching · ${fresh.length} new${first ? ' · FIRST RUN (seeding)' : ''}`);
        if (first && !cfg.notifyOnFirstRun) {
          await tg.sendMessage(`🚦 <b>${cfg.botName || 'Traffic Alert'}</b> online — watching <b>${cfg.area.name}</b>. ${wanted.length} active now; you'll get new ones from here.`);
        } else {
          await geocode.enrich(fresh);
          for (const a of fresh) { try { await tg.sendMessage(waze.formatMessage(a, now)); await sleep(1500); } catch (e) { log('[telegram]', e.message); } }
        }
        st.seeded = true; state.prune(st, now); state.save(st);
        strikes = 0;
      } catch (e) {
        log('[monitor] error:', e.message);
        if (e.kind === 'auth') { log('[monitor] API key rejected — stopping.'); process.exit(1); }
        if (++strikes >= 5) { log('[monitor] 5 consecutive failures — stopping.'); process.exit(1); }
      }
      await sleep(mins * 60 * 1000);
    }
    return;
  }

  console.error(`Unknown command "${cmd}".\n`);
  console.log(HELP);
  process.exit(2);
}

main().catch((e) => { console.error('Error:', e.message); process.exit(1); });
