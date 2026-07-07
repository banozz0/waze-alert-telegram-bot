// Probe v6: (1) do police alerts carry a city/locality field?  (2) can we capture the route geometry?
const { chromium } = require('playwright');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

(async () => {
  const ctx = await chromium.launchPersistentContext('/tmp/wz-probe-profile', {
    headless: false, viewport: { width: 1440, height: 900 }, userAgent: UA, locale: 'en-US', timezoneId: 'Europe/Malta',
    geolocation: { latitude: 35.9, longitude: 14.44 }, permissions: ['geolocation'],
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--window-position=2400,2400', '--window-size=1440,900'],
  });
  await ctx.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); window.chrome = window.chrome || { runtime: {} }; });
  const page = ctx.pages()[0] || await ctx.newPage();

  let policeSample = null;
  const routeResponses = [];
  page.on('response', async (res) => {
    const url = res.url();
    if (url.includes('/api/georss') && res.status() === 200) {
      try { const j = await res.json(); const p = (j.alerts || []).find(a => a.type === 'POLICE'); if (p && !policeSample) policeSample = p; } catch (_) {}
    }
    if (/routing|\/api\/routes|\/api\/directions|getRoute|RoutingManager/i.test(url) && res.status() === 200) {
      try { const j = await res.json(); routeResponses.push({ url: url.replace(/^https?:\/\/[^/]+/, '').slice(0, 80), topKeys: Object.keys(j) , body: j }); } catch (_) {}
    }
  });

  await page.goto('https://www.waze.com/live-map', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (const sel of ['#onetrust-reject-all-handler', '#onetrust-accept-btn-handler']) { try { const b = page.locator(sel).first(); if (await b.isVisible({ timeout: 2000 })) await b.click(); } catch (_) {} }

  // Drive a real route: Rabat -> Marsaxlokk (the user's example corridor)
  await page.goto('https://www.waze.com/live-map/directions?from=ll.35.8817%2C14.3983&to=ll.35.8419%2C14.5436', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(9000);

  console.log('=== POLICE ALERT full object (to check for city/country) ===');
  console.log(JSON.stringify(policeSample, null, 2));
  console.log('\n=== ROUTING responses captured:', routeResponses.length, '===');
  for (const r of routeResponses.slice(0, 3)) {
    console.log('URL:', r.url, ' keys:', r.topKeys.join(','));
    // try to find a coordinate list anywhere shallow
    const probe = JSON.stringify(r.body).slice(0, 600);
    console.log('  body head:', probe);
  }
  await ctx.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
