// Traffic Alert — CLI utilities. (The on-demand command bot lives in src/bot.js.)
// Usage:
//   node src/index.js --check     one-shot: post CURRENT police to your channel, then exit
//   node src/index.js --dry       one-shot: print current police to the console (no Telegram)
//   node src/index.js --verify    check Telegram wiring + send a test message
//   node src/index.js --monitor   continuous push loop (only NEW alerts) — optional, not on-demand
const fs = require('fs');
const path = require('path');
const { Collector } = require('./collector');
const { Telegram, sleep } = require('./telegram');
const state = require('./state');
const geocode = require('./geocode');
const waze = require('./waze');

function log(...a) {
  console.log(new Date().toISOString().replace('T', ' ').slice(0, 19), ...a);
}

function loadConfig(requireTelegram = true) {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
  if (requireTelegram && (!cfg.telegram || /PASTE_/.test(cfg.telegram.botToken) || /PASTE_/.test(String(cfg.telegram.chatId)))) {
    throw new Error('config.json: fill in telegram.botToken and telegram.chatId (see README).');
  }
  return cfg;
}

async function snapshot(cfg, collector) {
  const now = Date.now();
  const alerts = await collector.collect();
  const police = alerts.filter((a) => waze.passesFilter(a, cfg, now));
  await geocode.enrich(police); // add locality names (cached)
  return { now, police, total: alerts.length, blocked: collector.blocked };
}

// --monitor only: push just the NEW alerts, seeding silently on first run.
async function monitorOnce(cfg, collector, tg) {
  const { now, police, total } = await snapshot(cfg, collector);
  if (!total) { log('[monitor] 0 alerts returned (transient?) — skipping'); return; }
  const st = state.load();
  const first = !st.seeded;
  const fresh = police.filter((a) => !(a.id in st.seen));
  for (const a of police) st.seen[a.id] = now;
  log(`[monitor] ${total} total · ${police.length} police · ${fresh.length} new${first ? ' · FIRST RUN (seeding)' : ''}`);
  if (first && !cfg.notifyOnFirstRun) {
    st.seeded = true; state.prune(st, now); state.save(st);
    await tg.sendMessage(`🚦 <b>${cfg.botName}</b> online — watching <b>${cfg.area.name}</b> for police. ${police.length} active now; you'll get new ones from here.`);
    return;
  }
  st.seeded = true;
  for (const a of fresh) { try { await tg.sendMessage(waze.formatMessage(a, now)); await sleep(1500); } catch (e) { log('[telegram]', e.message); } }
  state.prune(st, now); state.save(st);
}

async function main() {
  const mode = process.argv[2] || '--help';

  if (mode === '--help') {
    console.log('Usage: node src/index.js [--check | --dry | --verify | --monitor]\n  on-demand command bot:  npm start  (then send /police to the bot)');
    return;
  }

  if (mode === '--dry') {
    const cfg = loadConfig(false);
    const collector = new Collector(cfg, log);
    await collector.start();
    const { now, police, total, blocked } = await snapshot(cfg, collector);
    log(`[dry] ${total} total alerts · ${police.length} police${blocked ? ' · BLOCKED by reCAPTCHA' : ''}`);
    console.log('\n' + (blocked ? "⚠️ Couldn't reach Waze (reCAPTCHA-blocked) — no data." : waze.formatSnapshot(police, now, cfg.area.name).replace(/<[^>]+>/g, '')));
    await collector.stop();
    return;
  }

  const cfg = loadConfig(true);
  const tg = new Telegram(cfg.telegram.botToken, cfg.telegram.chatId, log);

  if (mode === '--verify') {
    const user = await tg.verify();
    await tg.sendMessage(`✅ <b>${cfg.botName}</b> test message — Telegram wiring works.`);
    log(`Verified @${user}; test message sent to ${cfg.telegram.chatId}.`);
    return;
  }

  if (mode === '--check') {
    const collector = new Collector(cfg, log);
    await collector.start();
    const { now, police, total, blocked } = await snapshot(cfg, collector);
    await tg.sendMessage(blocked ? "⚠️ Couldn't reach Waze right now (rate-limited). Try again in a few minutes." : waze.formatSnapshot(police, now, cfg.area.name));
    log(`[check] ${blocked ? 'BLOCKED' : `posted ${police.length} police of ${total}`}.`);
    await collector.stop();
    return;
  }

  if (mode === '--monitor') {
    const collector = new Collector(cfg, log);
    await collector.start();
    log(`[monitor] started, every ${cfg.pollIntervalMinutes} min`);
    let stopping = false;
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { if (stopping) return; stopping = true; await collector.stop(); process.exit(0); });
    while (!stopping) {
      try { await monitorOnce(cfg, collector, tg); } catch (e) { log('[monitor] error:', e.message); }
      await sleep(cfg.pollIntervalMinutes * 60 * 1000);
    }
    return;
  }

  console.log(`Unknown mode "${mode}". Try --check, --dry, --verify, or --monitor.`);
}

main().catch((e) => { log('FATAL', e.message); process.exit(1); });
