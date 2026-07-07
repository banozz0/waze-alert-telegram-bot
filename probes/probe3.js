// Probe v3: calibrate zoom -> bbox size, and see how many alerts a wide box returns.
const { chromium } = require('playwright');
const path = require('path');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

(async () => {
  const ctx = await chromium.launchPersistentContext(path.join(__dirname, '.chrome-profile'), {
    headless: false, viewport: { width: 1440, height: 900 }, userAgent: UA,
    locale: 'en-US', timezoneId: 'Europe/Malta',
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
      lonSpan: +(parseFloat(u.searchParams.get('right')) - parseFloat(u.searchParams.get('left'))).toFixed(4) });
  });

  // dismiss consent once
  await page.goto('https://www.waze.com/live-map?lat=35.90&lon=14.44&zoom=11', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (const sel of ['#onetrust-reject-all-handler', '#onetrust-accept-btn-handler']) {
    try { const b = page.locator(sel).first(); if (await b.isVisible({ timeout: 2000 })) await b.click(); } catch (_) {}
  }

  for (const zoom of [13, 12, 11, 10, 9, 8]) {
    bucket = [];
    await page.goto(`https://www.waze.com/live-map?lat=35.90&lon=14.44&zoom=${zoom}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(6000);
    const ok = bucket.filter(h => h.status === 200);
    const maxLat = Math.max(0, ...ok.map(h => h.latSpan));
    const maxLon = Math.max(0, ...ok.map(h => h.lonSpan));
    const statuses = [...new Set(bucket.map(h => h.status))].join(',');
    console.log(`zoom=${zoom}  reqs=${bucket.length} status=${statuses}  maxLatSpan=${maxLat}  maxLonSpan=${maxLon}`);
  }
  console.log('\nTOTAL UNIQUE ALERTS across sweep:', allAlerts.size);
  const byType = {}; for (const a of allAlerts.values()) { const k = a.type; byType[k] = (byType[k] || 0) + 1; }
  console.log('byType:', JSON.stringify(byType));
  await ctx.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
