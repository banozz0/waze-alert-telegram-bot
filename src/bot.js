// Traffic Alert — ON-DEMAND Telegram command bot (police, in your configured area).
// Commands:
//   /police (/check, /p)  -> current police snapshot
//   /accidents /closures  -> current accidents / road closures
//   /jams (/traffic, /j)  -> current jams, worst delay first
//   /hotspots (/traps)    -> places police keep turning up (local memory, no API call)
//   /route <place>        -> share location, get police on your driving route
//   /eta <place> [at HH:MM] -> share location, get the drive time WITH traffic + leave-by
//   live location         -> warns you about police ahead as you drive (liveWarnRadiusKm)
//   /stop                 -> end live mode / cancel
//   /help
// Run:  node src/bot.js   (or: npm start)
const http = require('http');
const config = require('./config');
const wazeApi = require('./waze-api');
const { Telegram, sleep } = require('./telegram');
const geocode = require('./geocode');
const routing = require('./routing');
const sharedrive = require('./sharedrive');
const geo = require('./geo');
const waze = require('./waze');
const eta = require('./eta');
const usage = require('./usage');
const hotspots = require('./hotspots');
const jamlog = require('./jamlog');
const nl = require('./nl');

const NEAR_RADIUS_M = 3000;
const POLICE_CACHE_MS = 180000;
const AHEAD_CONE_DEG = 110; // warn only if a trap is within this angle of your heading
const MIN_MOVE_M = 40;      // movement needed to trust a fresh heading

function log(...a) { console.log(new Date().toISOString().replace('T', ' ').slice(0, 19), ...a); }

// never let a stray rejection take the long-running bot down
process.on('unhandledRejection', (e) => log('unhandledRejection:', (e && e.message) || e));

const LOC_KEYBOARD = { keyboard: [[{ text: '📍 Share my location', request_location: true }]], resize_keyboard: true, one_time_keyboard: true };
const REMOVE_KEYBOARD = { remove_keyboard: true };

async function main() {
  const cfg = config.load(['telegram', 'apiKey']);
  const area = cfg.area.name;
  const WARN_RADIUS_M = Math.round((cfg.liveWarnRadiusKm || 2) * 1000); // live-mode warning radius
  const tg = new Telegram(cfg.telegram.botToken, cfg.telegram.chatId, log);
  geocode.configure(cfg.area);

  const HELP =
    `🚦 <b>Traffic Alert</b> — on-demand traffic for ${area}.\n\n` +
    `• <b>/police</b> — police active right now\n` +
    `• <b>/jams</b> · <b>/accidents</b> · <b>/closures</b> — what's slowing the roads down\n` +
    `• <b>/hotspots</b> (<b>/traps</b>) — where police usually sit, from what I've seen so far\n` +
    `• <b>/route &lt;place&gt;</b> — e.g. <code>/route Marsaxlokk</code>, then share your location → police on your route\n` +
    `• <b>/eta &lt;place&gt; [at HH:MM]</b> — e.g. <code>/eta Valletta at 18:00</code>: how long it takes right now (traffic included), and when to leave\n` +
    `• <b>Share a Live Location</b> (📎 → Location → Share Live) — warns about police within ~${WARN_RADIUS_M / 1000} km <b>ahead</b> as you drive\n` +
    `• <b>/stop</b> — end live mode / cancel\n\n` +
    `Or just ask in plain words — <i>"any cops toward Mosta?"</i>, <i>"how long to Valletta by 6pm?"</i>\n` +
    `In a group, after /route or /eta just share your location manually (📎 → Location). The one-tap button works if you DM me.`;

  function blockedMsg(err) {
    if (err && err.kind === 'quota') return `⚠️ The Waze API quota for this month is used up. Top up or wait for the reset — see the README's quota section.`;
    if (err && err.kind === 'auth') return `⚠️ The Waze API rejected our key. Whoever runs this bot should check <code>OPENWEBNINJA_API_KEY</code> in .env.`;
    return `⚠️ Couldn't reach the Waze API right now. Try again in a minute. 🙏`;
  }

  // ---- shared, serialized Waze access with caching ----
  // Every fetch spends API quota, so one fetch serves everything (police, accidents,
  // closures, jams): reuse a recent good result for 3 min (covers "check, then route")
  // and never fetch concurrently.
  const CACHE_TTL = 180000;   // reuse a good result for 3 min
  const ERROR_TTL = 60000;    // after a failure, don't re-hit the API for 1 min
  const empty = () => ({ police: [], alerts: [], jams: [] }); // fresh arrays — never hand out a shared one
  let collectLock = Promise.resolve();
  let cache = { at: 0, ...empty(), error: null };

  function collect() {
    const run = collectLock.then(async () => {
      const now = Date.now();
      if (!cache.error && cache.at && now - cache.at < CACHE_TTL) return { ...cache, cached: true };
      if (cache.error && now - cache.at < ERROR_TTL) return { ...empty(), blocked: true, error: cache.error };
      try {
        const { alerts, jams } = await wazeApi.fetchArea(cfg.apiKey, cfg.area.bbox, log);
        const police = waze.filterPolice(alerts, cfg, Date.now());
        await geocode.enrich(police); // fills locality only where the API gave no city
        hotspots.record(alerts); // after enrich, so sightings get the locality label too
        jamlog.record(jams);     // jams are kept too — road-intel sheets aggregate them later
        cache = { at: Date.now(), police, alerts, jams, error: null };
        return { ...cache };
      } catch (e) {
        log('[waze-api]', e.kind || 'error', e.message);
        cache = { at: Date.now(), ...empty(), error: e };
        return { ...empty(), blocked: true, error: e };
      }
    });
    collectLock = run.catch(() => {});
    return run;
  }

  // /accidents and /closures: same fetch, one alert type each.
  const KINDS = {
    accidents: { type: 'ACCIDENT', ack: '🔍 Checking Waze for accidents…', title: `💥 <b>Accidents in ${area}</b>`, empty: `✅ No accidents reported in ${area} right now.` },
    closures: { type: 'ROAD_CLOSED', ack: '🔍 Checking Waze for road closures…', title: `⛔ <b>Road closures in ${area}</b>`, empty: `✅ No road closures reported in ${area} right now.` },
  };

  const routeSessions = new Map(); // chatId -> { stage, mode, targetMs, destName, destCoord }
  const liveSessions = new Map();  // chatId -> { warned:Set, police:[], policeTs, lastPos }

  // ---------- handlers ----------
  // Handlers return false when the user didn't actually get their answer — that's what
  // the usage log records as ok:false.
  async function handlePolice(chatId) {
    await tg.sendMessage('🔍 Checking Waze for police…', { chatId });
    try {
      const { police, blocked, error, at } = await collect();
      if (blocked) { await tg.sendMessage(blockedMsg(error), { chatId }); return false; }
      await tg.sendMessage(waze.formatSnapshot(police, Date.now(), area, at), { chatId });
      log(`/police -> ${police.length} police, replied to ${chatId}`);
    } catch (e) { log('handlePolice', e.message); await tg.sendMessage('⚠️ Error checking Waze. Try again shortly.', { chatId }).catch(() => {}); return false; }
  }

  // /accidents, /closures — same cached fetch as /police, so they cost no extra quota.
  async function handleKind(chatId, kind) {
    const k = KINDS[kind];
    await tg.sendMessage(k.ack, { chatId });
    try {
      const { alerts, blocked, error, at } = await collect();
      if (blocked) { await tg.sendMessage(blockedMsg(error), { chatId }); return false; }
      const picked = alerts.filter((a) => a.type === k.type);
      await tg.sendMessage(waze.formatAlertList(picked, Date.now(), { title: k.title, empty: k.empty, dataAt: at }), { chatId });
      log(`/${kind} -> ${picked.length} of ${alerts.length} alerts, replied to ${chatId}`);
    } catch (e) { log(`handle ${kind}`, e.message); await tg.sendMessage('⚠️ Error checking Waze. Try again shortly.', { chatId }).catch(() => {}); return false; }
  }

  async function handleJams(chatId) {
    await tg.sendMessage('🔍 Checking Waze for traffic…', { chatId });
    try {
      const { jams, blocked, error, at } = await collect();
      if (blocked) { await tg.sendMessage(blockedMsg(error), { chatId }); return false; }
      await tg.sendMessage(waze.formatJams(jams, area, at), { chatId });
      log(`/jams -> ${jams.length} jams, replied to ${chatId}`);
    } catch (e) { log('handleJams', e.message); await tg.sendMessage('⚠️ Error checking Waze. Try again shortly.', { chatId }).catch(() => {}); return false; }
  }

  async function startRoute(chatId, arg, opts = {}) {
    if (arg) return setRouteDest(chatId, arg, opts);
    routeSessions.set(chatId, { stage: 'awaiting_dest', ...opts });
    await tg.sendMessage(`🛣️ Where are you headed? Reply with a place in ${area}.`, { chatId });
  }

  // "/eta Valletta at 18:00" — same location flow as /route, plus a target arrival time.
  async function startEta(chatId, arg) {
    const m = /^(?:(.*?)\s+)?at\s+(.+)$/i.exec(arg);
    let place = arg, targetMs = null;
    if (m) {
      targetMs = eta.parseTime(m[2]);
      if (targetMs) place = (m[1] || '').trim();
      else if (/\d/.test(m[2])) return tg.sendMessage(`I can't read the time “${m[2]}”. Try <code>18:00</code>, <code>1800</code>, <code>6pm</code> or <code>6:30pm</code>.`, { chatId });
    }
    return startRoute(chatId, place, { mode: 'eta', targetMs });
  }

  async function setRouteDest(chatId, destText, opts = {}) {
    if (/https?:\/\//i.test(destText) || destText.length > 60) {
      routeSessions.set(chatId, { stage: 'awaiting_dest', ...opts });
      return tg.sendMessage('That looks like a link, not a place. Just send a place name — e.g. <code>airport</code>, <code>Gudja</code>, or <code>Marsaxlokk</code>.', { chatId });
    }
    await tg.sendMessage(`📍 Looking up “${destText}”…`, { chatId });
    const d = await geocode.forward(destText);
    if (!d) { routeSessions.delete(chatId); return tg.sendMessage(`Couldn't find “${destText}” in ${area}. Try again: /route &lt;place&gt;`, { chatId }); }
    routeSessions.set(chatId, { stage: 'awaiting_location', destName: d.name, destCoord: { lat: d.lat, lon: d.lon }, ...opts });
    // The one-tap request_location button is private-chat only; in groups, ask for a manual share.
    if (chatId > 0) {
      await tg.sendMessage(`Heading to <b>${d.name}</b>. Tap the button to share where you are 👇`, { chatId, reply_markup: LOC_KEYBOARD });
    } else {
      await tg.sendMessage(`Heading to <b>${d.name}</b>. Now share your location: tap 📎 → <b>Location</b> → <b>Send My Current Location</b>.\n<i>(Tip: the one-tap button works if you DM me directly.)</i>`, { chatId });
    }
  }

  async function computeRoute(chatId, origin, session) {
    const isEta = session.mode === 'eta';
    await tg.sendMessage('🔍 Plotting your route and checking Waze…', { chatId, reply_markup: REMOVE_KEYBOARD });
    try {
      const [route, res] = await Promise.all([routing.route(origin, session.destCoord), collect()]);
      if (res.blocked) {
        const km = route.distanceKm.toFixed(1), min = Math.round(route.durationMin);
        await tg.sendMessage(`🛣️ Route to <b>${session.destName}</b> — ${km} km, ~${min} min.\n${blockedMsg(res.error)}`, { chatId });
        return false;
      }
      const matched = geo.matchAlertsToRoute(route.coords, res.police, 180);
      const onRoute = geo.matchJamsToRoute(route.coords, res.jams);
      const delayMin = eta.delayMin(onRoute);
      const msg = isEta
        ? waze.formatEta(matched, session.destName, eta.plan(route.durationMin, delayMin, session.targetMs))
        : waze.formatRoute(matched, route, session.destName, delayMin);
      await tg.sendMessage(msg, { chatId });
      log(`/${isEta ? 'eta' : 'route'} -> ${session.destName}: ${matched.length} on route of ${res.police.length} police, ${onRoute.length} jams (+${delayMin} min)`);
    } catch (e) { log('computeRoute', e.message); await tg.sendMessage(`⚠️ Couldn't plot that route (${e.message}). Try a different destination.`, { chatId }).catch(() => {}); return false; }
  }

  // Paste a Waze share-drive link -> read the REAL Waze route + ETA, list police on it.
  async function handleDrive(chatId, token) {
    await tg.sendMessage('🚗 Reading your Waze drive…', { chatId });
    let info;
    try { info = await sharedrive.getDriverInfo(token); }
    catch (e) { await tg.sendMessage(`Couldn't read that drive (${e.message}). Is it still active?`, { chatId }); return false; }
    const destName = [info.dest.street, info.dest.city].filter(Boolean).join(', ') || 'your destination';
    if (!info.route || info.route.length < 2) { await tg.sendMessage(`🚗 Drive to <b>${destName}</b> — no route yet, try again in a few seconds.`, { chatId }); return false; }
    const { police, jams, blocked, error } = await collect();
    if (blocked) { await tg.sendMessage(blockedMsg(error), { chatId }); return false; }
    const matched = geo.matchAlertsToRoute(info.route, police, 180);
    let m = 0;
    for (let i = 1; i < info.route.length; i++) m += geo.haversine(info.route[i - 1][1], info.route[i - 1][0], info.route[i][1], info.route[i][0]);
    const routeInfo = { distanceKm: m / 1000, durationMin: info.etaSec ? info.etaSec / 60 : (m / 1000) * 1.2 };
    // Waze's own ETA already prices in the traffic, so don't add the jam delay on top here.
    await tg.sendMessage(waze.formatRoute(matched, routeInfo, destName), { chatId });
    log(`/drive -> ${destName}: ${matched.length} on route of ${police.length} police, ${geo.matchJamsToRoute(info.route, jams).length} jams`);
  }

  async function policeNear(chatId, pos, opts = {}) {
    if (opts.ack !== false) await tg.sendMessage('🔍 Checking police near you…', { chatId });
    try {
      const { police, blocked, error, at } = await collect();
      if (blocked) { await tg.sendMessage(blockedMsg(error), { chatId }); return false; }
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
    } catch (e) { log('policeNear', e.message); await tg.sendMessage('⚠️ Error checking Waze. Try again shortly.', { chatId }).catch(() => {}); return false; }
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
        const { police, blocked } = await collect();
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

  // usage.track logs one usage.jsonl line per served command. /route and /eta are logged
  // when the answer lands (after the location share), not when the command is typed.
  async function onText(chatId, text) {
    // a pasted Waze "share drive" link -> follow the real route
    if (/a=share_drive|[?&]sd=/.test(text)) {
      const token = sharedrive.parseToken(text);
      if (token) return void usage.track('drive', 'telegram', () => handleDrive(chatId, token));
    }
    const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@.*$/, '');
    const arg = text.includes(' ') ? text.slice(text.indexOf(' ') + 1).trim() : '';
    if (['/police', '/check', '/p'].includes(cmd)) return void usage.track('police', 'telegram', () => handlePolice(chatId));
    if (['/accidents', '/crashes'].includes(cmd)) return void usage.track('accidents', 'telegram', () => handleKind(chatId, 'accidents'));
    if (['/closures', '/closed'].includes(cmd)) return void usage.track('closures', 'telegram', () => handleKind(chatId, 'closures'));
    if (['/jams', '/traffic', '/j'].includes(cmd)) return void usage.track('jams', 'telegram', () => handleJams(chatId));
    if (['/hotspots', '/traps'].includes(cmd)) return void usage.track('hotspots', 'telegram', async () => {
      try { await tg.sendMessage(hotspots.formatReport(hotspots.report()), { chatId }); } catch (e) { log('handleHotspots', e.message); return false; }
    });
    if (cmd === '/route') return void startRoute(chatId, arg);
    if (cmd === '/eta') return void startEta(chatId, arg);
    if (cmd === '/stop' || cmd === '/cancel') return void usage.track('stop', 'telegram', () => stop(chatId));
    if (['/start', '/help'].includes(cmd)) return void usage.track('help', 'telegram', () => tg.sendMessage(HELP, { chatId, reply_markup: REMOVE_KEYBOARD }));
    if (text.startsWith('/')) return; // unknown command
    const s = routeSessions.get(chatId);
    if (s && s.stage === 'awaiting_dest') return void setRouteDest(chatId, text, { mode: s.mode, targetMs: s.targetMs });
    // Plain English -> the command the user could have typed, dispatched as if they had.
    // Synthesized text always starts with "/", so it can't come back through the parser.
    const synth = nl.toCommand(nl.parse(text));
    if (synth) { log(`nl: "${text}" -> ${synth}`); return void onText(chatId, synth); }
    // Unparsed: stay quiet (groups are full of chatter), except for a private message that
    // was clearly aimed at this bot — those get one nudge rather than silence.
    if (chatId > 0 && nl.mentionsTraffic(text)) await tg.sendMessage("Didn't catch that — try /help.", { chatId });
  }

  async function onLocation(chatId, location, isEdit) {
    const pos = { lat: location.latitude, lon: location.longitude };
    if (location.live_period) return void usage.track('live', 'telegram', () => startLive(chatId, pos)); // user began sharing live location
    if (isEdit && liveSessions.has(chatId)) return void onLiveUpdate(chatId, pos); // live update tick
    const s = routeSessions.get(chatId);
    if (s && s.stage === 'awaiting_location') {
      routeSessions.delete(chatId);
      return void usage.track(s.mode === 'eta' ? 'eta' : 'route', 'telegram', () => computeRoute(chatId, pos, s));
    }
    return void usage.track('near', 'telegram', () => policeNear(chatId, pos)); // bare location share -> police near you
  }

  // ---------- startup ----------
  const botUser = await tg.verify();
  log(`Starting bot @${botUser} for ${area}.`);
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
        usage.track('near', 'webhook', () => policeNear(cfg.telegram.chatId, { lat, lon }, { ack: false }));
      }
    }).listen(wh.port || 8787, () => log(`[webhook] listening on :${wh.port || 8787} — GET /ping?token=…&lat=…&lon=…`));
  } else {
    log('[webhook] disabled (set a real webhook.token in config.json to enable)');
  }

  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { if (stopping) return; stopping = true; log('shutting down…'); process.exit(0); });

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
