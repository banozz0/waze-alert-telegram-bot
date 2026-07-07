// Probe: open a Waze "share drive" link and capture whatever data it loads,
// to see if we can extract the live position + route + ETA.
// Usage: node probes/sharedrive.js "<share_drive_url>"
// (run with the bot stopped — it uses the logged-in .chrome-profile)
const { chromium } = require('playwright');
const path = require('path');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const target = process.argv[2];
if (!target) { console.error('usage: node probes/sharedrive.js "<share_drive_url>"'); process.exit(1); }

(async () => {
  const ctx = await chromium.launchPersistentContext(path.join(__dirname, '..', '.chrome-profile'), {
    headless: false, viewport: { width: 1440, height: 900 }, userAgent: UA, locale: 'en-US', timezoneId: 'Europe/Malta',
    geolocation: { latitude: 35.9, longitude: 14.44 }, permissions: ['geolocation'],
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--window-position=2400,2400', '--window-size=1440,900'],
  });
  await ctx.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); window.chrome = window.chrome || { runtime: {} }; });
  const page = ctx.pages()[0] || await ctx.newPage();

  const hits = [];
  page.on('response', async (res) => {
    const url = res.url();
    if (!/\/api\/|rout|drive|share|trip|eta|geo/i.test(url)) return;
    let body = null;
    try { body = await res.json(); } catch (_) {}
    hits.push({ status: res.status(), url: url.replace(/^https?:\/\/[^/]+/, '').slice(0, 130), keys: body ? Object.keys(body) : null, snippet: body ? JSON.stringify(body).slice(0, 600) : null });
  });

  console.log('Opening share-drive link…');
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => console.log('nav:', e.message));
  for (const sel of ['#onetrust-reject-all-handler', '#onetrust-accept-btn-handler']) { try { const b = page.locator(sel).first(); if (await b.isVisible({ timeout: 2000 })) await b.click(); } catch (_) {} }
  await page.waitForTimeout(11000);

  console.log(`\n=== ${hits.length} candidate responses ===`);
  for (const h of hits) {
    console.log(`\nHTTP ${h.status}  ${h.url}`);
    if (h.keys) console.log('  keys:', h.keys.join(','));
    if (h.snippet) console.log('  body:', h.snippet);
  }
  if (!hits.length) console.log('none captured');
  await ctx.close();
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
