// Coverage diagnostic: compare the configured 2 frames vs a denser grid, separate profile.
const { chromium } = require('playwright');
const cfg = require('../config.json');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function pairUrl(f) { return `https://www.waze.com/live-map/directions?from=ll.${f.from[0]}%2C${f.from[1]}&to=ll.${f.to[0]}%2C${f.to[1]}`; }
const tiny = (lat, lon) => ({ from: [lat - 0.01, lon - 0.01], to: [lat + 0.01, lon + 0.01] });
const DENSE = [
  tiny(35.95, 14.35), tiny(35.95, 14.42), tiny(35.93, 14.49),
  tiny(35.90, 14.42), tiny(35.89, 14.49), tiny(35.86, 14.44),
  tiny(35.85, 14.50), tiny(35.84, 14.55), tiny(35.82, 14.46),
];

(async () => {
  const ctx = await chromium.launchPersistentContext('/tmp/wz-diag-profile', {
    headless: false, viewport: { width: 1440, height: 900 }, userAgent: UA, locale: 'en-US', timezoneId: 'Europe/Malta',
    geolocation: { latitude: 35.9, longitude: 14.44 }, permissions: ['geolocation'],
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--window-position=2400,2400', '--window-size=1440,900'],
  });
  await ctx.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); window.chrome = window.chrome || { runtime: {} }; });
  const page = ctx.pages()[0] || await ctx.newPage();

  const police = new Map();
  let georssOk = 0, georss403 = 0, totalAlerts = new Set();
  page.on('response', async (res) => {
    if (!res.url().includes('/api/georss')) return;
    if (res.status() !== 200) { georss403++; return; }
    georssOk++;
    try { const j = await res.json(); for (const a of j.alerts || []) { totalAlerts.add(a.id); if (a.type === 'POLICE') police.set(a.id, a); } } catch (_) {}
  });

  await page.goto('https://www.waze.com/live-map', { waitUntil: 'domcontentloaded', timeout: 45000 });
  for (const sel of ['#onetrust-reject-all-handler', '#onetrust-accept-btn-handler']) { try { const b = page.locator(sel).first(); if (await b.isVisible({ timeout: 2000 })) await b.click(); } catch (_) {} }

  async function sweep(frames, label) {
    police.clear(); totalAlerts.clear(); georssOk = 0; georss403 = 0;
    for (const f of frames) { try { await page.goto(pairUrl(f), { waitUntil: 'domcontentloaded', timeout: 45000 }); await page.waitForTimeout(5000); } catch (_) {} }
    console.log(`\n[${label}] frames=${frames.length} georss200=${georssOk} georss403=${georss403} totalAlerts=${totalAlerts.size} POLICE=${police.size}`);
    for (const p of police.values()) console.log(`   👮 ${p.subtype || 'POLICE'} — ${p.street || '?'}  (${p.location.y.toFixed(4)},${p.location.x.toFixed(4)})`);
  }

  await sweep(cfg.area.frames, 'CONFIGURED 2 frames');
  await sweep(DENSE, 'DENSE 9-frame grid');
  await ctx.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
