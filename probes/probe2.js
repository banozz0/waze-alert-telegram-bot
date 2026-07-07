// Probe v2: headful + persistent profile + light stealth. Goal: get HTTP 200 from georss.
const { chromium } = require('playwright');
const path = require('path');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const CENTERS = [
  { name: 'central', lat: 35.90, lon: 14.44, zoom: 12 },
];

(async () => {
  const userDataDir = path.join(__dirname, '.chrome-profile');
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: { width: 1440, height: 900 },
    userAgent: UA,
    locale: 'en-US',
    timezoneId: 'Europe/Malta',
    geolocation: { latitude: 35.90, longitude: 14.44 },
    permissions: ['geolocation'],
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--window-position=2400,2400', // shove the window off-screen so it's not in the way
      '--window-size=1440,900',
    ],
  });
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
    window.chrome = window.chrome || { runtime: {} };
  });

  const page = ctx.pages()[0] || await ctx.newPage();
  const seen = new Map();
  const hits = [];
  page.on('response', async (res) => {
    if (!res.url().includes('/api/georss')) return;
    let n = -1;
    try { const j = await res.json(); (j.alerts || []).forEach(a => a.uuid && seen.set(a.uuid, a)); n = (j.alerts || []).length; } catch (_) {}
    const u = new URL(res.url());
    const span = (parseFloat(u.searchParams.get('top')) - parseFloat(u.searchParams.get('bottom'))).toFixed(4);
    hits.push({ status: res.status(), n, latSpan: span });
  });

  async function dismissConsent() {
    for (const sel of ['#onetrust-reject-all-handler', '#onetrust-accept-btn-handler']) {
      try { const b = page.locator(sel).first(); if (await b.isVisible({ timeout: 2000 })) { await b.click(); return sel; } } catch (_) {}
    }
    return null;
  }

  for (const c of CENTERS) {
    try {
      await page.goto(`https://www.waze.com/live-map?lat=${c.lat}&lon=${c.lon}&zoom=${c.zoom}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const consent = await dismissConsent();
      await page.waitForTimeout(10000);
      console.log(`[${c.name}] consent=${consent}`);
    } catch (e) { console.log(`[${c.name}] ${e.message}`); }
  }

  const alerts = [...seen.values()];
  const byType = {};
  for (const a of alerts) { const k = a.type + (a.subtype ? '/' + a.subtype : ''); byType[k] = (byType[k] || 0) + 1; }
  console.log('\n=== georss hits ===');
  hits.forEach(h => console.log(`  HTTP ${h.status}  alerts=${h.n}  latSpan=${h.latSpan}`));
  console.log('\n=== UNIQUE ALERTS:', alerts.length, '===  byType:', JSON.stringify(byType));
  console.log(JSON.stringify(alerts.slice(0, 6).map(a => ({ type: a.type, subtype: a.subtype, street: a.street, city: a.city, loc: a.location, pubMillis: a.pubMillis })), null, 2));
  await ctx.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
