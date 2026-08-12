// Locality lookup via OpenStreetMap Nominatim. Cached to disk so repeat spots cost
// nothing, and rate-limited to respect Nominatim's usage policy (max ~1 req/s).
// Call configure(cfg.area) once at startup to bias searches to your area.
const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(__dirname, '..', 'geocode-cache.json');
const UA = 'traffic-alert-bot/2.0 (github.com/banozz0/waze-alert-telegram-bot)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Area bias for forward geocoding — set from config at startup.
let AREA = { name: null, countryCodes: null, aliases: {} };
function configure(area = {}) {
  AREA = {
    name: area.name || null,
    countryCodes: area.countryCodes || null, // e.g. "mt" — restricts Nominatim hits
    aliases: Object.fromEntries(Object.entries(area.aliases || {}).map(([k, v]) => [k.toLowerCase(), v])),
  };
}

// fetch with a hard timeout so a slow/stalled Nominatim never hangs the bot.
async function fetchT(url, opts = {}, ms = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctrl.signal }); }
  finally { clearTimeout(t); }
}

let cache = null;
function loadCache() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch (_) { cache = {}; }
  return cache;
}
function saveCache() {
  try { fs.writeFileSync(CACHE_FILE, JSON.stringify(cache)); } catch (_) {}
}

// Reverse-geocode one point to a locality name (or null).
async function reverse(lat, lon) {
  if (lat == null || lon == null) return null;
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const c = loadCache();
  if (key in c) return c[key];
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=jsonv2&zoom=14&addressdetails=1`;
    const res = await fetchT(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' } });
    const j = await res.json();
    const a = j.address || {};
    const town = a.village || a.town || a.suburb || a.city || a.municipality || a.county || null;
    c[key] = town;
    saveCache();
    await sleep(1100); // be polite to Nominatim
    return town;
  } catch (_) {
    c[key] = null;
    return null;
  }
}

async function _nominatim(qstr) {
  try {
    const cc = AREA.countryCodes ? `&countrycodes=${encodeURIComponent(AREA.countryCodes)}` : '';
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(qstr)}&format=jsonv2&limit=1${cc}&addressdetails=1`;
    const res = await fetchT(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' } });
    const arr = await res.json().catch(() => []);
    await sleep(1100);
    if (!arr || !arr.length) return null;
    const a = arr[0].address || {};
    const name = a.village || a.town || a.suburb || a.city || a.hamlet || arr[0].name || (arr[0].display_name || '').split(',')[0];
    return { lat: parseFloat(arr[0].lat), lon: parseFloat(arr[0].lon), name };
  } catch (_) { return null; }
}

// Forward-geocode a place name (biased to the configured area) -> { lat, lon, name } or null.
async function forward(query) {
  let q = (query || '').trim();
  if (!q) return null;
  const alias = AREA.aliases[q.toLowerCase()];
  if (alias) q = alias;
  const variants = AREA.name ? [`${q}, ${AREA.name}`, q] : [q];
  for (const variant of variants) {
    const hit = await _nominatim(variant);
    if (hit) return hit;
  }
  return null;
}

// Add `.localityLabel` to each alert (mutates + returns the array).
// Alerts that already carry one (the Waze API supplies the city) are left alone,
// so Nominatim is only hit for the odd alert with no city — keeps replies fast.
async function enrich(alerts) {
  for (const a of alerts) {
    if (a.localityLabel) continue;
    const lat = a.location && a.location.y;
    const lon = a.location && a.location.x;
    a.localityLabel = await reverse(lat, lon);
  }
  return alerts;
}

module.exports = { configure, reverse, forward, enrich };
