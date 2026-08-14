// Maps Waze alert objects to human-readable Telegram messages.

const TYPE_LABEL = {
  POLICE: ['👮', 'Police'],
  POLICE_HIDING: ['🫥', 'Police (hidden)'],
  POLICE_VISIBLE: ['👮', 'Police (visible)'],
  ACCIDENT: ['💥', 'Accident'],
  ACCIDENT_MAJOR: ['💥', 'Major accident'],
  ACCIDENT_MINOR: ['🚗', 'Minor accident'],
  ROAD_CLOSED: ['⛔', 'Road closed'],
  JAM: ['🐢', 'Traffic jam'],
  JAM_HEAVY_TRAFFIC: ['🐢', 'Heavy traffic'],
  JAM_STAND_STILL_TRAFFIC: ['🛑', 'Standstill traffic'],
  JAM_MODERATE_TRAFFIC: ['🚙', 'Moderate traffic'],
};

const HAZARD_SUBTYPE = {
  HAZARD_ON_ROAD_POT_HOLE: ['🕳️', 'Pothole'],
  HAZARD_ON_ROAD_CONSTRUCTION: ['🚧', 'Construction'],
  HAZARD_ON_ROAD_LANE_CLOSED: ['🚧', 'Lane closed'],
  HAZARD_ON_ROAD_OBJECT: ['⚠️', 'Object on road'],
  HAZARD_ON_ROAD_CAR_STOPPED: ['🚘', 'Stopped car on road'],
  HAZARD_ON_SHOULDER_CAR_STOPPED: ['🚘', 'Stopped car on shoulder'],
  HAZARD_ON_ROAD_ROADKILL: ['🦌', 'Roadkill'],
  HAZARD_ON_ROAD_ICE: ['🧊', 'Ice on road'],
  HAZARD_ON_ROAD_OIL: ['🛢️', 'Oil on road'],
  HAZARD_WEATHER_FOG: ['🌫️', 'Fog'],
  HAZARD_WEATHER_FLOOD: ['🌊', 'Flooding'],
  HAZARD_WEATHER_HAIL: ['🧊', 'Hail'],
};

function titleCase(s) {
  return s.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// Returns [emoji, label] for an alert.
function describe(alert) {
  const { type, subtype } = alert;
  if (type === 'HAZARD') {
    if (subtype && HAZARD_SUBTYPE[subtype]) return HAZARD_SUBTYPE[subtype];
    if (subtype) return ['⚠️', titleCase(subtype.replace(/^HAZARD_(ON_ROAD_|ON_SHOULDER_|WEATHER_)?/, ''))];
    return ['⚠️', 'Hazard'];
  }
  if (subtype && TYPE_LABEL[subtype]) return TYPE_LABEL[subtype];
  if (TYPE_LABEL[type]) return TYPE_LABEL[type];
  return ['📍', titleCase(type || 'Alert')];
}

function ageString(pubMillis, now) {
  if (!pubMillis) return null;
  const mins = Math.max(0, Math.round((now - pubMillis) / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

function latLon(alert) {
  // Waze location is {x: lon, y: lat}
  const lat = alert.location && alert.location.y;
  const lon = alert.location && alert.location.x;
  return { lat, lon };
}

function wazeLink(lat, lon) {
  return `https://waze.com/ul?ll=${lat}%2C${lon}&navigate=yes`;
}
function mapsLink(lat, lon) {
  return `https://www.google.com/maps?q=${lat},${lon}`;
}

function esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Build the HTML message for one alert.
function formatMessage(alert, now) {
  const [emoji, label] = describe(alert);
  const { lat, lon } = latLon(alert);
  const lines = [`${emoji} <b>${esc(label)}</b>`];

  const where = alert.street || alert.city || alert.nearBy || 'Location on map';
  lines.push(`📍 ${esc(where)}${alert.city && alert.street ? ', ' + esc(alert.city) : ''}`);

  if (alert.reportDescription) lines.push(`💬 ${esc(alert.reportDescription)}`);

  const meta = [];
  const age = ageString(alert.pubMillis, now);
  if (age) meta.push(`🕒 ${age}`);
  if (alert.nThumbsUp) meta.push(`👍 ${alert.nThumbsUp}`);
  if (alert.reportBy) meta.push(`by ${esc(alert.reportBy)}`);
  if (meta.length) lines.push(meta.join(' · '));

  if (lat != null && lon != null) {
    lines.push(`<a href="${wazeLink(lat, lon)}">Open in Waze</a> · <a href="${mapsLink(lat, lon)}">Google Maps</a>`);
  }
  return lines.join('\n');
}

function metersBetween(aLat, aLon, bLat, bLon) {
  const R = 6371000, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat), dLon = toRad(bLon - aLon);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

const CLUSTER_M = 150; // same-type reports within this radius are the same incident (Waze shows them as one)

// Collapse multiple reports of the same incident (one cop reported several times)
// into a single entry: keep the first as anchor, take the highest 👍, freshest time,
// flag hidden if ANY report was hidden, and count how many were merged.
function dedupeByLocation(alerts) {
  const clusters = [];
  for (const a of alerts) {
    const { lat, lon } = latLon(a);
    let c = null;
    if (lat != null) {
      for (const cl of clusters) {
        if (cl.type === a.type && cl._lat != null && metersBetween(cl._lat, cl._lon, lat, lon) <= CLUSTER_M) { c = cl; break; }
      }
    }
    if (!c) {
      clusters.push({ ...a, _count: 1, _lat: lat, _lon: lon });
    } else {
      c._count++;
      c.nThumbsUp = Math.max(c.nThumbsUp || 0, a.nThumbsUp || 0);
      if ((a.pubMillis || 0) > (c.pubMillis || 0)) c.pubMillis = a.pubMillis;
      if (a.subtype === 'POLICE_HIDING') c.subtype = 'POLICE_HIDING';
    }
  }
  return clusters;
}

// Leading marker for a police alert: hidden vs visible.
function policeIcon(a) {
  return a.subtype === 'POLICE_HIDING' ? '🫥' : '👮‍♂️';
}

// "<b>Street</b>, Town" (street bold; town only if it adds info).
function whereLabel(a) {
  if (a.street) {
    let w = `<b>${esc(a.street)}</b>`;
    if (a.localityLabel && a.localityLabel.toLowerCase() !== a.street.toLowerCase()) w += `, ${esc(a.localityLabel)}`;
    return w;
  }
  return a.localityLabel ? `<b>${esc(a.localityLabel)}</b>` : 'Location on map';
}

// "fresh" = reported in the last 3 min (most likely still there).
function isFresh(a, now) { return !!a.pubMillis && now - a.pubMillis < 180000; }

function hhmm(ms) {
  // System timezone — self-hosters run the bot in (or set TZ to) their area's zone.
  return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

// Build a single consolidated "what's out right now" message for on-demand replies.
// dataAt = when the data was actually collected (for the "as of" line); defaults to now.
function formatSnapshot(alerts, now, areaName, dataAt) {
  if (!alerts.length) {
    return `🚓 No police reported in ${esc(areaName)} right now. Drive easy. ✅`;
  }
  // hidden police first (you can't see them on the map), then freshest
  const merged = dedupeByLocation(alerts).sort((a, b) => {
    const ah = a.subtype === 'POLICE_HIDING' ? 1 : 0, bh = b.subtype === 'POLICE_HIDING' ? 1 : 0;
    return bh - ah || (b.pubMillis || 0) - (a.pubMillis || 0);
  });
  const hidden = merged.filter((a) => a.subtype === 'POLICE_HIDING').length;
  const header = `🚓 <b>Police in ${esc(areaName)} — ${merged.length} now</b>` + (hidden ? ` (${hidden} hidden 🫥)` : '');
  const lines = [header, `<i>as of ${hhmm(dataAt || now)}</i>`, ''];
  for (const a of merged.slice(0, 20)) {
    const { lat, lon } = latLon(a);
    const bits = [];
    const age = ageString(a.pubMillis, now);
    if (age) bits.push(isFresh(a, now) ? `🆕 ${age}` : age);
    if (a.nThumbsUp) bits.push(`👍${a.nThumbsUp}`);
    if (a._count > 1) bits.push(`${a._count} reports`);
    const meta = bits.length ? ` · ${bits.join(' · ')}` : '';
    const link = lat != null ? ` <a href="${wazeLink(lat, lon)}">🗺️</a>` : '';
    lines.push(`${policeIcon(a)} ${whereLabel(a)}${meta}${link}`);
  }
  if (merged.length > 20) lines.push(`…and ${merged.length - 20} more`);
  return lines.join('\n');
}

// Generic list for one kind of alert (/accidents, /closures): freshest first, duplicates
// merged. `empty` is sent verbatim when there's nothing — say so, don't fake a list.
function formatAlertList(alerts, now, { title, empty, dataAt, limit = 10 }) {
  if (!alerts.length) return empty;
  const merged = dedupeByLocation(alerts).sort((a, b) => (b.pubMillis || 0) - (a.pubMillis || 0));
  const lines = [`${title} — ${merged.length} now`, `<i>as of ${hhmm(dataAt || now)}</i>`, ''];
  for (const a of merged.slice(0, limit)) {
    const [emoji, label] = describe(a);
    const { lat, lon } = latLon(a);
    const bits = [];
    const age = ageString(a.pubMillis, now);
    if (age) bits.push(isFresh(a, now) ? `🆕 ${age}` : age);
    if (a.nThumbsUp) bits.push(`👍${a.nThumbsUp}`);
    if (a._count > 1) bits.push(`${a._count} reports`);
    const meta = bits.length ? ` · ${bits.join(' · ')}` : '';
    const link = lat != null ? ` <a href="${wazeLink(lat, lon)}">🗺️</a>` : '';
    // the subtype is the only thing the emoji doesn't already say (major vs minor, etc.)
    lines.push(`${emoji} ${a.subtype ? `${esc(label)} · ` : ''}${whereLabel(a)}${meta}${link}`);
  }
  if (merged.length > limit) lines.push(`…and ${merged.length - limit} more`);
  return lines.join('\n');
}

// One jam: "🐢 <b>Street</b>, Town — 1.2 km at 8 km/h (+5 min)".
function formatJamLine(j) {
  const parts = [j.street, j.city].filter(Boolean);
  const where = parts.length ? `<b>${esc(parts[0])}</b>${parts[1] ? `, ${esc(parts[1])}` : ''}` : 'unnamed road';
  // Waze reports no delay number for standstills (delaySec -1) — say what the speed shows.
  const delay = j.delaySec > 0 ? `+${Math.max(1, Math.round(j.delaySec / 60))} min` : j.speedKmh > 0 ? 'crawling' : 'standstill';
  return `🐢 ${where} — ${((j.lengthM || 0) / 1000).toFixed(1)} km at ${Math.round(j.speedKmh || 0)} km/h (${delay})`;
}

// Message for /jams: worst delay first. Segments that are just the shadow of a road
// closure (blockAlertId set) aren't traffic — they get one summary line, not the list.
function formatJams(jams, areaName, dataAt, limit = 10) {
  const real = jams.filter((j) => !j.blockAlertId);
  const shadows = jams.length - real.length;
  const closureLine = shadows ? `⛔ ${shadows} road segment${shadows === 1 ? '' : 's'} blocked by closures — see /closures` : null;
  if (!real.length) {
    return `✅ No traffic jams in ${esc(areaName)} right now. Roads are moving.` + (closureLine ? `\n${closureLine}` : '');
  }
  const sorted = [...real].sort((a, b) => (b.delaySec || 0) - (a.delaySec || 0));
  const lines = [
    `🐢 <b>Traffic in ${esc(areaName)} — ${sorted.length} jam${sorted.length === 1 ? '' : 's'}</b>`,
    `<i>as of ${hhmm(dataAt || Date.now())}</i>`,
    '',
  ];
  for (const j of sorted.slice(0, limit)) lines.push(formatJamLine(j));
  if (sorted.length > limit) lines.push(`…and ${sorted.length - limit} more`);
  if (closureLine) lines.push(closureLine);
  return lines.join('\n');
}

// The "police on your way" block — shared by /route and /eta so they can't drift apart.
function policeLines(matched) {
  if (!matched.length) return ['', '✅ No police on your route. Clear run!'];
  const merged = dedupeByLocation(matched).sort((a, b) => a.alongKm - b.alongKm);
  const lines = ['', `⚠️ <b>${merged.length} police on your way:</b>`];
  merged.forEach((a, i) => {
    const { lat, lon } = latLon(a);
    const bits = [`in ~${a.alongKm.toFixed(1)} km`];
    if (a.nThumbsUp) bits.push(`👍${a.nThumbsUp}`);
    if (isFresh(a, Date.now())) bits.push('🆕');
    const link = lat != null ? ` <a href="${wazeLink(lat, lon)}">🗺️</a>` : '';
    lines.push(`${i + 1}. ${policeIcon(a)} ${whereLabel(a)} · ${bits.join(' · ')}${link}`);
  });
  return lines;
}

// Message for /route: police that sit on the driving route, in encounter order.
// delayMin (jams on the route) is folded into the header when there is any.
function formatRoute(matched, routeInfo, destName, delayMin = 0) {
  const base = Math.round(routeInfo.durationMin);
  const time = delayMin >= 1 ? `~${base + delayMin} min (${base} + ${delayMin} min traffic)` : `~${base} min`;
  const head = `🛣️ <b>Route to ${esc(destName)}</b> — ${routeInfo.distanceKm.toFixed(1)} km, ${time}`;
  return [head, ...policeLines(matched)].join('\n');
}

// Message for /eta: how long it takes right now, and when to leave to land on time.
function formatEta(matched, destName, plan) {
  const lines = [`🛣️ <b>To ${esc(destName)}</b> — ≈${plan.totalMin} min right now (${plan.baseMin} min + ${plan.delayMin} min traffic)`];
  if (plan.targetMs) {
    // a target that rolled past midnight reads ambiguously without saying so
    const tomorrow = new Date(plan.targetMs).getDate() !== new Date().getDate() ? ' tomorrow' : '';
    lines.push(plan.late
      ? `⏰ You're already late — leaving now gets you there ~${hhmm(plan.arriveMs)}`
      : `⏰ Leave by ${hhmm(plan.leaveByMs)} to arrive by ${hhmm(plan.targetMs)}${tomorrow}`);
  }
  return [...lines, ...policeLines(matched)].join('\n');
}

// Message for a live proximity warning (single nearby alert).
function formatProximity(a) {
  const { lat, lon } = latLon(a);
  const kind = a.subtype === 'POLICE_HIDING' ? 'Hidden police' : 'Police';
  const dist = a._distM >= 1000 ? `${(a._distM / 1000).toFixed(1)} km` : `${a._distM} m`;
  const link = lat != null ? ` <a href="${wazeLink(lat, lon)}">🗺️</a>` : '';
  return `🚨 ${policeIcon(a)} <b>${kind} ~${dist} ahead</b>\n${whereLabel(a)}${a.nThumbsUp ? ` · 👍${a.nThumbsUp}` : ''}${link}`;
}

// Should this alert be notified, per config filters?
function passesFilter(alert, config, now) {
  const t = alert.type;
  const isJam = t === 'JAM';
  if (isJam) {
    if (!config.includeJams) return false;
  } else if (!config.alertTypes.includes(t)) {
    return false;
  }
  if (config.minThumbsUp && (alert.nThumbsUp || 0) < config.minThumbsUp) return false;
  if (config.ignoreOlderThanMinutes != null && alert.pubMillis) {
    if ((now - alert.pubMillis) / 60000 > config.ignoreOlderThanMinutes) return false;
  }
  return true;
}

// Police features are always police-only, whatever cfg.alertTypes says (that key is
// a monitor-mode knob). minThumbsUp / ignoreOlderThanMinutes still apply.
function filterPolice(alerts, config, now) {
  const policeCfg = { ...config, alertTypes: ['POLICE'], includeJams: false };
  return alerts.filter((a) => passesFilter(a, policeCfg, now));
}

module.exports = { describe, formatMessage, formatSnapshot, formatAlertList, formatJamLine, formatJams, formatRoute, formatEta, formatProximity, policeIcon, whereLabel, isFresh, hhmm, dedupeByLocation, passesFilter, filterPolice, latLon, ageString };
