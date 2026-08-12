// Driving route between two points via the public OSRM demo server (free, no key).
// Waze's own routing is reCAPTCHA-blocked for us, so we use OSM road data instead.
const UA = 'traffic-alert-bot/2.0 (github.com/banozz0/waze-alert-telegram-bot)';

// origin/dest: {lat, lon}. Returns { coords:[[lon,lat],...], distanceKm, durationMin }.
async function route(origin, dest) {
  const url = `https://router.project-osrm.org/route/v1/driving/` +
    `${origin.lon},${origin.lat};${dest.lon},${dest.lat}?overview=full&geometries=geojson&alternatives=false`;
  const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 12000);
  let res; try { res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal }); } finally { clearTimeout(tm); }
  const j = await res.json();
  if (j.code !== 'Ok' || !j.routes || !j.routes.length) {
    throw new Error(`routing failed (${j.code || res.status})`);
  }
  const r = j.routes[0];
  return { coords: r.geometry.coordinates, distanceKm: r.distance / 1000, durationMin: r.duration / 60 };
}

module.exports = { route };
