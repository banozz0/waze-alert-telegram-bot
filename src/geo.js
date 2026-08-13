// Small geo helpers: distances and matching alerts to a route polyline.

function haversine(aLat, aLon, bLat, bLon) {
  const R = 6371000, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat), dLon = toRad(bLon - aLon);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

// Compass bearing (degrees, 0=N) from point A to point B.
function bearing(aLat, aLon, bLat, bLon) {
  const toRad = (d) => (d * Math.PI) / 180, toDeg = (r) => (r * 180) / Math.PI;
  const φ1 = toRad(aLat), φ2 = toRad(bLat), Δλ = toRad(bLon - aLon);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

// Smallest absolute difference between two bearings, in [0,180].
function angleDiff(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

// Local equirectangular meters-per-degree at a latitude.
function mPerDeg(lat) {
  return { latM: 111320, lonM: 111320 * Math.cos((lat * Math.PI) / 180) };
}

// Distance (m) from point p to segment a-b. Also returns t (0..1) of the projection.
function pointToSegment(p, a, b) {
  const { latM, lonM } = mPerDeg(p.lat);
  const ax = (a.lon - p.lon) * lonM, ay = (a.lat - p.lat) * latM;
  const bx = (b.lon - p.lon) * lonM, by = (b.lat - p.lat) * latM;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((-ax) * dx + (-ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cy = ay + t * dy;
  return { dist: Math.hypot(cx, cy), t };
}

// Cumulative distance (m) to each vertex of a route ([[lon,lat],...]).
function cumulative(route) {
  const cum = [0];
  for (let i = 1; i < route.length; i++) {
    cum[i] = cum[i - 1] + haversine(route[i - 1][1], route[i - 1][0], route[i][1], route[i][0]);
  }
  return cum;
}

// Closest approach of one point to the route: { dist } in m and { alongM } — how far
// along the route that closest spot sits.
function nearestOnRoute(p, route, cum) {
  let best = Infinity, bestAlong = 0;
  for (let i = 1; i < route.length; i++) {
    const a = { lon: route[i - 1][0], lat: route[i - 1][1] };
    const b = { lon: route[i][0], lat: route[i][1] };
    const { dist, t } = pointToSegment(p, a, b);
    if (dist < best) {
      best = dist;
      bestAlong = cum[i - 1] + t * (cum[i] - cum[i - 1]);
    }
  }
  return { dist: best, alongM: bestAlong };
}

// route = array of [lon, lat] (OSRM/GeoJSON order). Returns matched alerts within
// thresholdM of the route, each tagged with alongKm (how far along the route it sits),
// sorted by alongKm (the order you'll encounter them).
function matchAlertsToRoute(route, alerts, thresholdM = 180) {
  if (!route || route.length < 2) return [];
  const cum = cumulative(route);
  const out = [];
  for (const al of alerts) {
    const p = { lat: al.location && al.location.y, lon: al.location && al.location.x };
    if (p.lat == null) continue;
    const { dist, alongM } = nearestOnRoute(p, route, cum);
    if (dist <= thresholdM) out.push({ ...al, _distM: Math.round(dist), alongKm: alongM / 1000 });
  }
  return out.sort((a, b) => a.alongKm - b.alongKm);
}

// Jams are polylines, not points: line = [{lat,lon},...]. A jam counts once if ANY
// sampled point of its line comes within thresholdM of the route. Sampling every
// `step`-th point (plus always the last) keeps long jam lines cheap without missing one.
function matchJamsToRoute(route, jams, thresholdM = 120, step = 3) {
  if (!route || route.length < 2) return [];
  const cum = cumulative(route);
  const out = [];
  for (const j of jams || []) {
    const line = j.line || [];
    const idx = [];
    for (let k = 0; k < line.length; k += step) idx.push(k);
    if (line.length && idx[idx.length - 1] !== line.length - 1) idx.push(line.length - 1);
    let best = Infinity, bestAlong = 0;
    for (const k of idx) {
      const pt = line[k];
      if (!pt || pt.lat == null) continue;
      const { dist, alongM } = nearestOnRoute({ lat: pt.lat, lon: pt.lon }, route, cum);
      if (dist < best) { best = dist; bestAlong = alongM; }
      if (best <= thresholdM) break; // on the route — where you meet it is what matters
    }
    if (best <= thresholdM) out.push({ ...j, _distM: Math.round(best), alongKm: bestAlong / 1000 });
  }
  return out.sort((a, b) => a.alongKm - b.alongKm);
}

module.exports = { haversine, bearing, angleDiff, pointToSegment, matchAlertsToRoute, matchJamsToRoute };
