// Reads a Waze "share drive" link's live data: current position, the REAL Waze route,
// destination, and ETA. Plain HTTP — this endpoint is NOT reCAPTCHA-gated (unlike georss).
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Pull the share token out of a pasted link / message (e.g. ...&sd=KdlN9AZPok4kqYHQiw-sd...).
function parseToken(text) {
  const m = /[?&]sd=([A-Za-z0-9_-]+)/.exec(text) || /[?&]token=([A-Za-z0-9_-]+)/.exec(text);
  return m ? m[1] : null;
}

// Fetch the live drive info for a token. Returns position, route ([[lon,lat],…]), dest, etaSec.
async function getDriverInfo(token) {
  const url = `https://www.waze.com/row-rtserver/web/PickUpGetDriverInfo?token=${encodeURIComponent(token)}&getUserInfo=true&_=${Date.now()}`;
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), 12000);
  let res;
  try { res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal }); }
  finally { clearTimeout(tm); }
  const j = await res.json();
  if (!j || j.status !== 'ok') throw new Error(`drive not active (${(j && j.status) || res.status})`);
  const flat = j.route || [];
  const route = [];
  for (let i = 0; i + 1 < flat.length; i += 2) route.push([flat[i], flat[i + 1]]); // [lon,lat]
  const d = j.calculatedLocation || {};
  return {
    pos: { lat: j.lat, lon: j.lon },
    route,
    dest: { lat: d.latitude, lon: d.longitude, street: d.street, city: d.city },
    etaSec: j.eta,
    speed: j.speed,
    status: j.status,
  };
}

module.exports = { parseToken, getDriverInfo };
