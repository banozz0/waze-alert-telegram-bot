// Waze data via the OpenWeb Ninja Waze API (https://www.openwebninja.com/api/waze).
// Replaces the old headful-browser scraper: one HTTPS call, works from any machine.
// Alerts are normalized to the shape the rest of the code has always used
// (georss-style: id, location:{x,y}, pubMillis, nThumbsUp, ...).

const BASE = 'https://api.openwebninja.com/waze/alerts-and-jams';
const MAX_RECORDS = 300; // the API defaults to 20 per page — always ask for plenty

class WazeApiError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; } // kind: auth | quota | network | server
}

function normalizeAlert(a) {
  return {
    id: a.alert_id,
    type: a.type,
    subtype: a.subtype || null,
    location: { x: a.longitude, y: a.latitude },
    pubMillis: a.publish_datetime_utc ? Date.parse(a.publish_datetime_utc) : null,
    nThumbsUp: a.num_thumbs_up || 0,
    street: a.street || null,
    city: a.city || null,
    nearBy: a.near_by || null,
    reportDescription: a.description || null,
    reportBy: a.reported_by || null,
    reliability: a.alert_reliability,
    localityLabel: a.city || null, // the API gives us the town — no geocoder needed
  };
}

function normalizeJam(j) {
  return {
    id: j.jam_id,
    blockAlertId: j.block_alert_id || null, // set when the "jam" is just the shadow of a road closure
    level: j.level,
    severity: j.severity,
    speedKmh: j.speed_kmh,
    lengthM: j.length_meters,
    delaySec: j.delay_seconds,
    street: j.street || null,
    city: j.city || null,
    line: j.line_coordinates || [],
    pubMillis: j.publish_datetime_utc ? Date.parse(j.publish_datetime_utc) : null,
  };
}

// One API call for the configured bbox -> { alerts, jams } (normalized).
// Throws WazeApiError; callers decide how to phrase it for the user.
async function fetchArea(apiKey, bbox, log = () => {}) {
  const params = new URLSearchParams({
    bottom_left: `${bbox.bottom},${bbox.left}`,
    top_right: `${bbox.top},${bbox.right}`,
    max_alerts: String(MAX_RECORDS),
    max_jams: String(MAX_RECORDS),
  });
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), 15000);
  let res;
  try {
    res = await fetch(`${BASE}?${params}`, { headers: { 'X-API-Key': apiKey }, signal: ctrl.signal });
  } catch (e) {
    throw new WazeApiError('network', `can't reach the Waze API (${e.name === 'AbortError' ? 'timeout' : e.message})`);
  } finally {
    clearTimeout(tm);
  }
  if (res.status === 401 || res.status === 403) throw new WazeApiError('auth', 'API key rejected — check OPENWEBNINJA_API_KEY in .env');
  if (res.status === 402 || res.status === 429) throw new WazeApiError('quota', 'monthly API quota exhausted — check your OpenWeb Ninja dashboard');
  if (!res.ok) throw new WazeApiError('server', `Waze API returned HTTP ${res.status}`);
  const body = await res.json().catch(() => null);
  if (!body || body.status !== 'OK' || !body.data) throw new WazeApiError('server', `unexpected API response (status: ${body && body.status})`);
  const alerts = (body.data.alerts || []).map(normalizeAlert);
  const jams = (body.data.jams || []).map(normalizeJam);
  log(`[waze-api] ${alerts.length} alerts, ${jams.length} jams for ${params.get('bottom_left')} -> ${params.get('top_right')}`);
  return { alerts, jams };
}

module.exports = { fetchArea, normalizeAlert, normalizeJam, WazeApiError, MAX_RECORDS };
