// One-time helper: open Waze in a VISIBLE window using the bot's persistent profile,
// so you can log in by hand. Being logged in greatly improves the reCAPTCHA trust
// score, which is what blocks data collection. The session persists in .chrome-profile.
//
// Use:  1) stop the bot   2) npm run login   3) click "Log in" (top-right), sign in
//       4) press Ctrl+C here to save   5) npm start
const { chromium } = require('playwright');
const path = require('path');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

(async () => {
  const ctx = await chromium.launchPersistentContext(path.join(__dirname, '..', '.chrome-profile'), {
    headless: false,
    viewport: null, // real, resizable window
    userAgent: UA,
    locale: 'en-US',
    timezoneId: 'Europe/Malta',
    geolocation: { latitude: 35.9, longitude: 14.44 },
    permissions: ['geolocation'],
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--window-position=60,60', '--window-size=1200,860'],
  });
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    window.chrome = window.chrome || { runtime: {} };
  });
  // Tab 1: Google sign-in (biggest reCAPTCHA-score boost). Tab 2: Waze.
  const gpage = ctx.pages()[0] || (await ctx.newPage());
  await gpage.goto('https://accounts.google.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
  const wpage = await ctx.newPage();
  await wpage.goto('https://www.waze.com/live-map', { waitUntil: 'domcontentloaded' }).catch(() => {});

  console.log('\n==================================================================');
  console.log(' Two tabs opened in the bot\'s browser:');
  console.log('  • Tab 1 (Google): sign into a Google account  <-- the important one');
  console.log('  • Tab 2 (Waze):   click "Log in" if not already signed in');
  console.log(' (Google may ask to verify it\'s you — that\'s fine, complete it.)');
  console.log(' When both show signed-in, press Ctrl+C HERE to save the session.');
  console.log('==================================================================\n');

  await new Promise((resolve) => process.on('SIGINT', resolve));
  console.log('Saving session & closing…');
  await ctx.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
