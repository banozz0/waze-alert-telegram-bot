// Probe v5: dump the RAW structure of a georss response so we know the real fields.
const { chromium } = require('playwright');
const path = require('path');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

(async () => {
  const ctx = await chromium.launchPersistentContext(path.join(__dirname, '.chrome-profile'), {
    headless: false, viewport: { width: 1440, height: 900 }, userAgent: UA, locale: 'en-US', timezoneId: 'Europe/Malta',
    geolocation: { latitude: 35.90, longitude: 14.44 }, permissions: ['geolocation'],
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--window-position=2400,2400', '--window-size=1440,900'],
  });
  await ctx.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); window.chrome = window.chrome || { runtime: {} }; });
  const page = ctx.pages()[0] || await ctx.newPage();

  let raw = null, rawUrl = null;
  page.on('response', async (res) => {
    if (!res.url().includes('/api/georss') || res.status() !== 200) return;
    try { const j = await res.json(); if ((j.alerts && j.alerts.length) && !raw) { raw = j; rawUrl = res.url(); } } catch (_) {}
  });

  await page.goto('https://www.waze.com/live-map', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (const sel of ['#onetrust-reject-all-handler', '#onetrust-accept-btn-handler']) {
    try { const b = page.locator(sel).first(); if (await b.isVisible({ timeout: 2000 })) await b.click(); } catch (_) {}
  }
  await page.goto('https://www.waze.com/live-map/directions?from=ll.35.88%2C14.40&to=ll.35.92%2C14.48', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);

  if (!raw) { console.log('No alert-bearing response captured'); await ctx.close(); return; }
  const u = new URL(rawUrl);
  console.log('BOX top/bottom/left/right:', u.searchParams.get('top'), u.searchParams.get('bottom'), u.searchParams.get('left'), u.searchParams.get('right'));
  console.log('top-level keys:', Object.keys(raw));
  console.log('alerts:', (raw.alerts || []).length, ' jams:', (raw.jams || []).length, ' users:', (raw.users || []).length);
  console.log('alert[0] keys:', Object.keys(raw.alerts[0] || {}));
  console.log('\n=== 3 FULL alert objects ===');
  console.log(JSON.stringify((raw.alerts || []).slice(0, 3), null, 2));
  // count by type/subtype for the whole box
  const byType = {};
  for (const a of raw.alerts) { const k = a.type + (a.subtype ? '/' + a.subtype : ''); byType[k] = (byType[k] || 0) + 1; }
  console.log('\nbyType (full box):', JSON.stringify(byType, null, 2));
  await ctx.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
