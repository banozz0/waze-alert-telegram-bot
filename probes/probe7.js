// Probe v7: find the routing endpoint + inspect reverse-geocoding output.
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

  const urls = [];
  let revgeo = null, routeBody = null, routeUrl = null;
  page.on('response', async (res) => {
    const url = res.url();
    const p = url.replace(/^https?:\/\/[^/]+/, '');
    if (p.startsWith('/live-map') || /rout|api/i.test(p)) urls.push(`${res.status()} ${res.request().method()} ${p.slice(0, 110)}`);
    if (url.includes('reverse-geocoding') && res.status() === 200 && !revgeo) { try { revgeo = await res.json(); } catch (_) {} }
    if (/rout/i.test(url) && res.status() === 200 && !routeBody) { try { routeBody = await res.json(); routeUrl = p; } catch (_) {} }
  });

  await page.goto('https://www.waze.com/live-map', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (const sel of ['#onetrust-reject-all-handler', '#onetrust-accept-btn-handler']) { try { const b = page.locator(sel).first(); if (await b.isVisible({ timeout: 2000 })) await b.click(); } catch (_) {} }
  await page.goto('https://www.waze.com/live-map/directions?from=ll.35.8817%2C14.3983&to=ll.35.8419%2C14.5436', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(10000);

  console.log('=== all live-map / api / rout* requests ===');
  console.log([...new Set(urls)].join('\n'));
  console.log('\n=== reverse-geocoding sample response ===');
  console.log(JSON.stringify(revgeo, null, 2)?.slice(0, 1200));
  console.log('\n=== routing response (url=' + routeUrl + ') keys ===');
  if (routeBody) console.log(Object.keys(routeBody).join(','), '\n', JSON.stringify(routeBody).slice(0, 800));
  else console.log('none captured');
  await ctx.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
