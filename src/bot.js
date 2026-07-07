// Traffic Alert — ON-DEMAND Telegram command bot (police, in Malta).
// Commands:
//   /police (/check, /p)  -> current police snapshot
//   /route <place>        -> share location, get police on your driving route
//   live location         -> warns you about police within ~1.2 km as you drive
//   /stop                 -> end live mode / cancel
//   /help
// Run:  node src/bot.js   (or: npm start)
const fs = require('fs');
const path = require('path');
const http = require('http');
const { Collector } = require('./collector');
const { Telegram, sleep } = require('./telegram');
const geocode = require('./geocode');
const routing = require('./routing');
const sharedrive = require('./sharedrive');
const geo = require('./geo');
const waze = require('./waze');

const NEAR_RADIUS_M = 3000;
const POLICE_CACHE_MS = 180000;
const AHEAD_CONE_DEG = 110; // warn only if a trap is within this angle of your heading
const MIN_MOVE_M = 40;      // movement needed to trust a fresh heading

function log(...a) { console.log(new Date().toISOString().replace('T', ' ').slice(0, 19), ...a); }

// never let a stray rejection take the long-running bot down
process.on('unhandledRejection', (e) => log('unhandledRejection:', (e && e.message) || e));

function loadConfig() {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
  if (!cfg.telegram || /PASTE_/.test(cfg.telegram.botToken)) throw new Error('config.json: fill in telegram.botToken / chatId');
  return cfg;
}

const LOC_KEYBOARD = { keyboard: [[{ text: '📍 Share my location', request_location: true }]], resize_keyboard: true, one_time_keyboard: true };
const REMOVE_KEYBOARD = { remove_keyboard: true };

async function main() {
  const cfg = loadConfig();
  const area = cfg.area.name;
  const WARN_RADIUS_M = Math.round((cfg.liveWarnRadiusKm || 2) * 1000); // live-mode warning radius
  const tg = new Telegram(cfg.telegram.botToken, cfg.telegram.chatId, log);
  const collector = new Collector(cfg, log);

  const HELP =
    `🚦 <b>Traffic Alert</b> — on-demand police for ${area}.\n\n` +
    `• <b>/police</b> — police active right now\n` +
    `• <b>/route &lt;place&gt;</b> — e.g. <code>/route Marsaxlokk</code>, then share your location → police on your route\n` +
    `• <b>Share a Live Location</b> (📎 → Location → Share Live) — warns about police within ~${WARN_RADIUS_M / 1000} km <b>ahead</b> as you drive\n` +
    `• <b>/stop</b> — end live mode / cancel\n\n` +
    `In a group, after /route just share your location manually (📎 → Location). The one-tap button works if you DM me.`;

  function blockedMsg(retryAt) {
    let when = 'in a few minutes';
    if (retryAt) when = 'around ' + new Date(retryAt).toLocaleTimeString('en-GB', { timeZone: 'Europe/Malta', hour: '2-digit', minute: '2-digit' });
    return `⚠️ Waze is rate-limiting us. I'm resting it until <b>${when}</b> so it can recover — retrying before then just keeps it blocked, so sit tight. 🙏`;
  }

  // ---- shared, serialized Waze access with caching + enforced cooldown ----
  // Back-to-back collects trip reCAPTCHA even when logged in. So: reuse a recent good
  // result for 2 min, and after a block STOP touching Waze for 5 min (a real rest is
  // the only thing that recovers the score — retrying just keeps it suppressed).
  const CACHE_TTL = 180000;   // reuse a good result for 3 min (covers "check then route")
  const COOLDOWN_MS = 300000; // 5-min enforced rest after a block
  let collectLock = Promise.resolve();
  let cache = { at: 0, police: [], blocked: false };
  let blockedUntil = 0;

  function collectPolice() {
    const run = collectLock.then(async () => {
      const now = Date.now();
      if (!cache.blocked && cache.police.length && now - cache.at < CACHE_TTL) return { police: cache.police, blocked: false, cached: true, at: cache.at };
      if (now < blockedUntil) return { police: [], blocked: true, retryAt: blockedUntil }; // enforced cooldown: don't touch Waze
      const alerts = await collector.collect();
      if (collector.blocked) {
        blockedUntil = Date.now() + COOLDOWN_MS;
        cache = { at: Date.now(), police: [], blocked: true };
        return { police: [], blocked: true, retryAt: blockedUntil };
      }
      const police = alerts.filter((a) => waze.passesFilter(a, cfg, Date.now()));
      await geocode.enrich(police);
      blockedUntil = 0;
      cache = { at: Date.now(), police, blocked: false };
      return { police, blocked: false, at: cache.at };
    });
    collectLock = run.catch(() => {});
    return run;
  }

  const routeSessions = new Map(); // chatId -> { stage, destName, destCoord }
  const liveSessions = new Map();  // chatId -> { warned:Set, police:[], policeTs, lastPos }

  // ---------- handlers ----------
  async function handlePolice(chatId) {
    await tg.sendMessage('🔍 Checking Waze for police…', { chatId });
    try {
      const { police, blocked, retryAt, at } = await collectPolice();
      if (blocked) return void tg.sendMessage(blockedMsg(retryAt), { chatId });
      await tg.sendMessage(waze.formatSnapshot(police, Date.now(), area, at), { chatId });
      log(`/police -> ${police.length} police, replied to ${chatId}`);
    } catch (e) { log('handlePolice', e.message); await tg.sendMessage('⚠️ Error checking Waze. Try again shortly.', { chatId }).catch(() => {}); }
  }

  async function startRoute(chatId, arg) {
    if (arg) return setRouteDest(chatId, arg);
    routeSessions.set(chatId, { stage: 'awaiting_dest' });
    await tg.sendMessage('🛣️ Where are you headed? Reply with a place in Malta (e.g. <i>Marsaxlokk</i>).', { chatId });
  }

  async function setRouteDest(chatId, destText) {
    if (/https?:\/\//i.test(destText) || destText.length > 60) {
      routeSessions.set(chatId, { stage: 'awaiting_dest' });
      return tg.sendMessage('That looks like a link, not a place. Just send a place name — e.g. <code>airport</code>, <code>Gudja</code>, or <code>Marsaxlokk</code>.', { chatId });
    }
    await tg.sendMessage(`📍 Looking up “${destText}”…`, { chatId });
    const d = await geocode.forward(destText);
    if (!d) { routeSessions.delete(chatId); return tg.sendMessage(`Couldn't find “${destText}” in Malta. Try again: /route &lt;place&gt;`, { chatId }); }
    routeSessions.set(chatId, { stage: 'awaiting_location', destName: d.name, destCoord: { lat: d.lat, lon: d.lon } });
    // The one-tap request_location button is private-chat only; in groups, ask for a manual share.
    if (chatId > 0) {
      await tg.sendMessage(`Heading to <b>${d.name}</b>. Tap the button to share where you are 👇`, { chatId, reply_markup: LOC_KEYBOARD });
    } else {
      await tg.sendMessage(`Heading to <b>${d.name}</b>. Now share your location: tap 📎 → <b>Location</b> → <b>Send My Current Location</b>.\n<i>(Tip: the one-tap button works if you DM me directly.)</i>`, { chatId });
    }
  }

  async function computeRoute(chatId, origin, session) {
    await tg.sendMessage('🔍 Plotting your route and checking Waze…', { chatId, reply_markup: REMOVE_KEYBOARD });
    try {
      const [route, res] = await Promise.all([routing.route(origin, session.destCoord), collectPolice()]);
      if (res.blocked) {
        const km = route.distanceKm.toFixed(1), min = Math.round(route.durationMin);
        return void tg.sendMessage(`🛣️ Route to <b>${session.destName}</b> — ${km} km, ~${min} min.\n${blockedMsg(res.retryAt)}`, { chatId });
      }
      const matched = geo.matchAlertsToRoute(route.coords, res.police, 180);
      await tg.sendMessage(waze.formatRoute(matched, route, session.destName), { chatId });
      log(`/route -> ${session.destName}: ${matched.length} on route of ${res.police.length} police`);
    } catch (e) { log('computeRoute', e.message); await tg.sendMessage(`⚠️ Couldn't plot that route (${e.message}). Try a different destination.`, { chatId }).catch(() => {}); }
  }

  // Paste a Waze share-drive link -> read the REAL Waze route + ETA, list police on it.
  async function handleDrive(chatId, token) {
    await tg.sendMessage('🚗 Reading your Waze drive…', { chatId });
    let info;
    try { info = await sharedrive.getDriverInfo(token); }
    catch (e) { return void tg.sendMessage(`Couldn't read that drive (${e.message}). Is it still active?`, { chatId }); }
    const destName = [info.dest.street, info.dest.city].filter(Boolean).join(', ') || 'your destination';
    if (!info.route || info.route.length < 2) return void tg.sendMessage(`🚗 Drive to <b>${destName}</b> — no route yet, try again in a few seconds.`, { chatId });
    const { police, blocked, retryAt } = await collectPolice();
    if (blocked) return void tg.sendMessage(blockedMsg(retryAt), { chatId });
    const matched = geo.matchAlertsToRoute(info.route, police, 180);
    let m = 0;
    for (let i = 1; i < info.route.length; i++) m += geo.haversine(info.route[i - 1][1], info.route[i - 1][0], info.route[i][1], info.route[i][0]);
    const routeInfo = { distanceKm: m / 1000, durationMin: info.etaSec ? info.etaSec / 60 : (m / 1000) * 1.2 };
    await tg.sendMessage(waze.formatRoute(matched, routeInfo, destName), { chatId });
    log(`/drive -> ${destName}: ${matched.length} on route of ${police.length} police`);
  }

  async function policeNear(chatId, pos, opts = {}) {
    if (opts.ack !== false) await tg.sendMessage('🔍 Checking police near you…', { chatId });
    try {
      const { police, blocked, retryAt, at } = await collectPolice();
      if (blocked) return void tg.sendMessage(blockedMsg(retryAt), { chatId });
      const now = Date.now();
      const near = police
        .map((a) => ({ ...a, _distM: Math.round(geo.haversine(pos.lat, pos.lon, a.location.y, a.location.x)) }))
        .filter((a) => a._distM <= NEAR_RADIUS_M)
        .sort((a, b) => a._distM - b._distM);
      if (!near.length) return tg.sendMessage(`✅ No police within ${NEAR_RADIUS_M / 1000} km of you.`, { chatId });
      const merged = waze.dedupeByLocation(near);
      const lines = [`🚓 <b>Police near you (${merged.length})</b>`, `<i>as of ${waze.hhmm(at || now)}</i>`, ''];
      for (const a of merged.slice(0, 15)) {
        const dist = a._distM >= 1000 ? `${(a._distM / 1000).toFixed(1)} km` : `${a._distM} m`;
        const fresh = waze.isFresh(a, now) ? '🆕 ' : '';
        const extra = a.nThumbsUp ? ` · 👍${a.nThumbsUp}` : '';
        lines.push(`${waze.policeIcon(a)} ${waze.whereLabel(a)} · ${fresh}${dist}${extra} <a href="https://waze.com/ul?ll=${a.location.y}%2C${a.location.x}&navigate=yes">🗺️</a>`);
      }
      await tg.sendMessage(lines.join('\n'), { chatId });
    } catch (e) { log('policeNear', e.message); await tg.sendMessage('⚠️ Error checking Waze. Try again shortly.', { chatId }).catch(() => {}); }
  }

  async function startLive(chatId, pos) {
    liveSessions.set(chatId, { warned: new Set(), police: [], policeTs: 0, lastPos: pos, heading: null });
    await tg.sendMessage(`🟢 <b>Live mode on.</b> I'll warn you about police within ~${WARN_RADIUS_M / 1000} km <b>ahead</b> of you as you drive. Send /stop to end.`, { chatId });
    onLiveUpdate(chatId, pos);
  }

  async function onLiveUpdate(chatId, pos) {
    const sess = liveSessions.get(chatId);
    if (!sess) return;
    // update heading from movement (only when you've moved enough to trust it)
    const prev = sess.lastPos;
    if (prev) {
      const moved = geo.haversine(prev.lat, prev.lon, pos.lat, pos.lon);
      if (moved >= MIN_MOVE_M) sess.heading = geo.bearing(prev.lat, prev.lon, pos.lat, pos.lon);
    }
    sess.lastPos = pos;

    if (Date.now() - sess.policeTs > POLICE_CACHE_MS) {
      sess.policeTs = Date.now(); // optimistic, so overlapping updates don't double-collect
      try {
        const { police, blocked } = await collectPolice();
        if (!blocked) sess.police = police; // on a block, keep the last good set rather than going silent-clear
      } catch (e) { log('live collect', e.message); }
    }
    for (const a of sess.police) {
      if (sess.warned.has(a.id)) continue;
      const d = geo.haversine(pos.lat, pos.lon, a.location.y, a.location.x);
      if (d > WARN_RADIUS_M) continue;
      // ahead-only: if we know your heading, skip traps that are behind you
      if (sess.heading != null) {
        const brg = geo.bearing(pos.lat, pos.lon, a.location.y, a.location.x);
        if (geo.angleDiff(sess.heading, brg) > AHEAD_CONE_DEG) continue;
      }
      sess.warned.add(a.id);
      await tg.sendMessage(waze.formatProximity({ ...a, _distM: Math.round(d) }), { chatId }).catch(() => {});
    }
  }

  async function stop(chatId) {
    const wasLive = liveSessions.delete(chatId);
    routeSessions.delete(chatId);
    await tg.sendMessage(wasLive ? '🔴 Live mode off. Stay safe.' : 'Cancelled.', { chatId, reply_markup: REMOVE_KEYBOARD });
  }

  async function onText(chatId, text) {
    // a pasted Waze "share drive" link -> follow the real route
    if (/a=share_drive|[?&]sd=/.test(text)) {
      const token = sharedrive.parseToken(text);
      if (token) return void handleDrive(chatId, token);
    }
    const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@.*$/, '');
    const arg = text.includes(' ') ? text.slice(text.indexOf(' ') + 1).trim() : '';
    if (['/police', '/check', '/p'].includes(cmd)) return void handlePolice(chatId);
    if (cmd === '/route') return void startRoute(chatId, arg);
    if (cmd === '/stop' || cmd === '/cancel') return void stop(chatId);
    if (['/start', '/help'].includes(cmd)) return void tg.sendMessage(HELP, { chatId, reply_markup: REMOVE_KEYBOARD });
    if (text.startsWith('/')) return; // unknown command
    const s = routeSessions.get(chatId);
    if (s && s.stage === 'awaiting_dest') return void setRouteDest(chatId, text);
  }

  async function onLocation(chatId, location, isEdit) {
    const pos = { lat: location.latitude, lon: location.longitude };
    if (location.live_period) return void startLive(chatId, pos);     // user began sharing live location
    if (isEdit && liveSessions.has(chatId)) return void onLiveUpdate(chatId, pos); // live update tick
    const s = routeSessions.get(chatId);
    if (s && s.stage === 'awaiting_location') { routeSessions.delete(chatId); return void computeRoute(chatId, pos, s); }
    return void policeNear(chatId, pos); // bare location share -> police near you
  }

  // ---------- startup ----------
  const botUser = await tg.verify();
  log(`Starting bot @${botUser} for ${area}. Warming browser…`);
  await collector.start();
  log('Ready. Waiting for commands.');

  // Optional local webhook: a phone Shortcut (over Tailscale) posts your location when you
  // open Waze, and the bot replies with police near you. Token-gated; off until configured.
  const wh = cfg.webhook;
  if (wh && wh.enabled && wh.token && !/CHANGE_ME/.test(wh.token)) {
    http.createServer((req, res) => {
      let u; try { u = new URL(req.url, 'http://local'); } catch { res.writeHead(400); return res.end(); }
      if (u.pathname !== '/ping' || u.searchParams.get('token') !== wh.token) { res.writeHead(403); return res.end('forbidden'); }
      const lat = parseFloat(u.searchParams.get('lat')), lon = parseFloat(u.searchParams.get('lon'));
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok');
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        log(`[webhook] ping ${lat.toFixed(4)},${lon.toFixed(4)}`);
        policeNear(cfg.telegram.chatId, { lat, lon }, { ack: false });
      }
    }).listen(wh.port || 8787, () => log(`[webhook] listening on :${wh.port || 8787} — GET /ping?token=…&lat=…&lon=…`));
  } else {
    log('[webhook] disabled (set a real webhook.token in config.json to enable)');
  }

  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { if (stopping) return; stopping = true; log('shutting down…'); await collector.stop(); process.exit(0); });

  let offset;
  while (!stopping) {
    let updates = [];
    try { updates = await tg.getUpdates(offset, 25); }
    catch (e) { log('getUpdates', e.message); await sleep(3000); continue; }
    for (const u of updates) {
      offset = u.update_id + 1;
      const isEdit = !!u.edited_message;
      const msg = u.message || u.edited_message || u.channel_post;
      if (!msg) continue;
      const chatId = msg.chat.id;
      try {
        if (msg.location) await onLocation(chatId, msg.location, isEdit);
        else if (msg.text) await onText(chatId, msg.text.trim());
      } catch (e) { log('handle', e.message); }
    }
  }
}

main().catch((e) => { log('FATAL', e.message); process.exit(1); });
