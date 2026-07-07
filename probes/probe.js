// One-off probe: can a headless Chromium pull Waze alerts for Malta?
const { chromium } = require('playwright');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// A few map centers whose viewports together blanket the Malta main island.
const CENTERS = [
  { name: 'north', lat: 35.93, lon: 14.40, zoom: 12 },
  { name: 'south', lat: 35.85, lon: 14.48, zoom: 12 },
];

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
  });
  const ctx = await browser.newContext({
    userAgent: UA,
    locale: 'en-US',
    viewport: { width: 1280, height: 800 },
    timezoneId: 'Europe/Malta',
  });
  const page = await ctx.newPage();

  const seen = new Map();          // uuid -> alert
  const georssHits = [];           // {url, status, n}
  page.on('response', async (res) => {
    const url = res.url();
    if (!url.includes('/api/georss')) return;
    let n = -1;
    try {
      const j = await res.json();
      const alerts = j.alerts || [];
      n = alerts.length;
      for (const a of alerts) if (a.uuid) seen.set(a.uuid, a);
    } catch (_) {}
    georssHits.push({ status: res.status(), n, url: url.replace(/^https:\/\/www\.waze\.com/, '') });
  });

  async function dismissConsent() {
    for (const sel of ['#onetrust-reject-all-handler', '#onetrust-accept-btn-handler', 'button:has-text("Reject")', 'button:has-text("Accept")']) {
      try { const b = page.locator(sel).first(); if (await b.isVisible({ timeout: 1500 })) { await b.click(); return sel; } } catch (_) {}
    }
    return null;
  }

  for (const c of CENTERS) {
    const u = `https://www.waze.com/live-map?lat=${c.lat}&lon=${c.lon}&zoom=${c.zoom}`;
    try {
      await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const consent = await dismissConsent();
      // give the app time to init the anti-bot SDK and fire georss
      await page.waitForTimeout(9000);
      console.log(`[${c.name}] loaded (consent=${consent})`);
    } catch (e) {
      console.log(`[${c.name}] nav error: ${e.message}`);
    }
  }

  const alerts = [...seen.values()];
  const byType = {};
  for (const a of alerts) { const k = a.type + (a.subtype ? '/' + a.subtype : ''); byType[k] = (byType[k] || 0) + 1; }

  console.log('\n=== georss requests observed ===');
  for (const h of georssHits) console.log(`  HTTP ${h.status}  alerts=${h.n}  ${h.url.slice(0, 90)}`);
  console.log('\n=== UNIQUE ALERTS:', alerts.length, '===');
  console.log('byType:', JSON.stringify(byType));
  console.log('samples:', JSON.stringify(alerts.slice(0, 8).map(a => ({
    type: a.type, subtype: a.subtype, street: a.street, city: a.city,
    loc: a.location, reportRating: a.reportRating, pubMillis: a.pubMillis, uuid: (a.uuid || '').slice(0, 8),
  })), null, 2));

  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
