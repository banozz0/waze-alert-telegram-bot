// Probe v4: can the directions from/to "frame" trick control the bbox size?
const { chromium } = require('playwright');
const path = require('path');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const PAIRS = [
  { name: 'A small', from: [35.88, 14.40], to: [35.92, 14.48] },
  { name: 'B medium', from: [35.85, 14.36], to: [35.95, 14.52] },
  { name: 'C all-malta', from: [35.81, 14.20], to: [35.98, 14.56] },
];

(async () => {
  const ctx = await chromium.launchPersistentContext(path.join(__dirname, '.chrome-profile'), {
    headless: false, viewport: { width: 1440, height: 900 }, userAgent: UA, locale: 'en-US', timezoneId: 'Europe/Malta',
    geolocation: { latitude: 35.90, longitude: 14.44 }, permissions: ['geolocation'],
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--window-position=2400,2400', '--window-size=1440,900'],
  });
  await ctx.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); window.chrome = window.chrome || { runtime: {} }; });
  const page = ctx.pages()[0] || await ctx.newPage();

  let bucket = [];
  const allAlerts = new Map();
  page.on('response', async (res) => {
    if (!res.url().includes('/api/georss')) return;
    const u = new URL(res.url());
    let n = -1;
    try { const j = await res.json(); (j.alerts || []).forEach(a => a.uuid && allAlerts.set(a.uuid, a)); n = (j.alerts || []).length; } catch (_) {}
    bucket.push({ status: res.status(), n,
      latSpan: +(parseFloat(u.searchParams.get('top')) - parseFloat(u.searchParams.get('bottom'))).toFixed(4),
      lonSpan: +(parseFloat(u.searchParams.get('right')) - parseFloat(u.searchParams.get('left'))).toFixed(4),
      top: u.searchParams.get('top'), bottom: u.searchParams.get('bottom') });
  });

  await page.goto('https://www.waze.com/live-map', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (const sel of ['#onetrust-reject-all-handler', '#onetrust-accept-btn-handler']) {
    try { const b = page.locator(sel).first(); if (await b.isVisible({ timeout: 2000 })) await b.click(); } catch (_) {}
  }

  for (const p of PAIRS) {
    bucket = [];
    const url = `https://www.waze.com/live-map/directions?from=ll.${p.from[0]}%2C${p.from[1]}&to=ll.${p.to[0]}%2C${p.to[1]}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(7000);
    const ok = bucket.filter(h => h.status === 200);
    const biggest = ok.sort((a, b) => b.latSpan - a.latSpan)[0] || {};
    const statuses = [...new Set(bucket.map(h => h.status))].join(',');
    console.log(`${p.name}: reqs=${bucket.length} status=${statuses} biggestBox lat=${biggest.latSpan} lon=${biggest.lonSpan} alertsInBiggest=${biggest.n}`);
  }
  console.log('\nTOTAL UNIQUE ALERTS:', allAlerts.size);
  const byType = {}; for (const a of allAlerts.values()) { const k = a.type; byType[k] = (byType[k] || 0) + 1; }
  console.log('byType:', JSON.stringify(byType));
  console.log('sample:', JSON.stringify([...allAlerts.values()].slice(0, 5).map(a => ({ type: a.type, sub: a.subtype, street: a.street, city: a.city, loc: a.location })), null, 2));
  await ctx.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
