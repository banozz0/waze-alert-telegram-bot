// Probe v8: (1) can we call reverse-geocoding directly in-page for arbitrary alert coords?
//           (2) does the user-drive POST response contain route geometry we can match alerts to?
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

  let userDrive = null;
  page.on('response', async (res) => {
    if (res.url().includes('/api/user-drive') && !userDrive) { try { userDrive = await res.json(); } catch (e) { userDrive = { _err: e.message }; } }
  });

  await page.goto('https://www.waze.com/live-map', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (const sel of ['#onetrust-reject-all-handler', '#onetrust-accept-btn-handler']) { try { const b = page.locator(sel).first(); if (await b.isVisible({ timeout: 2000 })) await b.click(); } catch (_) {} }

  // (1) direct in-page reverse-geocoding for a police coord (the Airport one)
  const rg = await page.evaluate(async () => {
    try {
      const r = await fetch('/live-map/api/reverse-geocoding?lat=35.851691&lng=14.493636&geoEnv=row&radius=10');
      return { status: r.status, body: r.ok ? await r.json() : (await r.text()).slice(0, 120) };
    } catch (e) { return { err: e.message }; }
  });
  console.log('=== in-page reverse-geocoding (arbitrary coord) ===');
  console.log('status:', rg.status, ' err:', rg.err || '-');
  if (Array.isArray(rg.body)) console.log('  ->', rg.body.slice(0, 2).map(s => ({ street: s.street, city: s.city, country: s.country })));
  else console.log('  body:', JSON.stringify(rg.body).slice(0, 200));

  // (2) trigger a route and capture user-drive
  await page.goto('https://www.waze.com/live-map/directions?from=ll.35.8817%2C14.3983&to=ll.35.8419%2C14.5436', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(9000);
  console.log('\n=== user-drive response ===');
  if (userDrive) {
    console.log('top keys:', Object.keys(userDrive).join(','));
    const s = JSON.stringify(userDrive);
    console.log('size:', s.length, 'bytes');
    // look for coordinate-ish arrays
    console.log('has "coords":', s.includes('coords'), ' has "x":', s.includes('"x"'), ' has "response":', s.includes('response'));
    console.log('head:', s.slice(0, 700));
  } else console.log('not captured');
  await ctx.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
