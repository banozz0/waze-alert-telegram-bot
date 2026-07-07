// Minimal check: is the warm profile hard-blocked (reCAPTCHA) right now?
const { chromium } = require('playwright');
const path = require('path');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

(async () => {
  const ctx = await chromium.launchPersistentContext(path.join(__dirname, '..', '.chrome-profile'), {
    headless: false, viewport: { width: 1440, height: 900 }, userAgent: UA, locale: 'en-US', timezoneId: 'Europe/Malta',
    geolocation: { latitude: 35.9, longitude: 14.44 }, permissions: ['geolocation'],
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--window-position=2400,2400', '--window-size=1440,900'],
  });
  await ctx.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); window.chrome = window.chrome || { runtime: {} }; });
  const page = ctx.pages()[0] || await ctx.newPage();
  let ok = 0, blocked = 0;
  page.on('response', (res) => { if (res.url().includes('/api/georss')) (res.status() === 200 ? ok++ : blocked++); });
  await page.goto('https://www.waze.com/live-map/directions?from=ll.35.88%2C14.42&to=ll.35.92%2C14.46', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  const recaptcha = await page.evaluate(() => ({
    hasRecaptchaIframe: !!document.querySelector('iframe[src*="recaptcha"]'),
    bodyHint: (document.body.innerText || '').slice(0, 200).replace(/\s+/g, ' '),
  }));
  console.log(JSON.stringify({ georss200: ok, georss403: blocked, recaptcha }, null, 2));
  await page.screenshot({ path: '/tmp/waze-livemap.png' }).catch(() => {});
  await ctx.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
