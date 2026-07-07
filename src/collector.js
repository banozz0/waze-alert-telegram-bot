// Headful Playwright collector. Keeps one warm browser; each poll navigates the
// configured frames and captures Waze's own (anti-bot-signed) georss responses.
// Detects per-frame reCAPTCHA 403s and retries/re-warms so a blocked frame doesn't
// silently drop its alerts.
const { chromium } = require('playwright');
const path = require('path');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const PROFILE_DIR = path.join(__dirname, '..', '.chrome-profile');

class Collector {
  constructor(config, log = console.log) {
    this.config = config;
    this.log = log;
    this.ctx = null;
    this.page = null;
    this._buffer = new Map(); // id -> alert, filled by the response listener during a poll
    this._ok = 0;             // georss 200s seen in the current frame
    this._blocked = 0;        // georss 403s seen in the current frame
    this._sawBlocked = false; // any 403 during the current collect()
    this.blocked = false;     // true if the last collect() got NO data and was blocked (vs genuinely empty)
  }

  async start() {
    if (this.ctx) return;
    this.ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: this.config.headful === false,
      viewport: { width: 1440, height: 900 },
      userAgent: UA,
      locale: 'en-US',
      timezoneId: 'Europe/Malta',
      geolocation: { latitude: 35.9, longitude: 14.44 },
      permissions: ['geolocation'],
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-sandbox',
        '--window-position=2400,2400',
        '--window-size=1440,900',
        '--mute-audio',
      ],
    });
    await this.ctx.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
      window.chrome = window.chrome || { runtime: {} };
    });
    this.page = this.ctx.pages()[0] || (await this.ctx.newPage());
    this.page.on('response', async (res) => {
      if (!res.url().includes('/api/georss')) return;
      if (res.status() !== 200) { this._blocked++; this._sawBlocked = true; return; }
      this._ok++;
      try {
        const j = await res.json();
        for (const a of j.alerts || []) if (a.id) this._buffer.set(a.id, a);
      } catch (_) {}
    });

    await this.page.goto('https://www.waze.com/live-map', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await this._dismissConsent();
    this.log('[collector] browser ready');
  }

  async _dismissConsent() {
    for (const sel of ['#onetrust-reject-all-handler', '#onetrust-accept-btn-handler']) {
      try {
        const b = this.page.locator(sel).first();
        if (await b.isVisible({ timeout: 2500 })) { await b.click(); return; }
      } catch (_) {}
    }
  }

  async _reWarm() {
    try {
      await this.page.goto('https://www.waze.com/live-map', { waitUntil: 'domcontentloaded', timeout: 45000 });
      await this._dismissConsent();
      await this.page.waitForTimeout(2500);
    } catch (_) {}
  }

  // Light human-like activity to improve the reCAPTCHA interaction score.
  async _humanize() {
    try {
      for (let i = 0; i < 3; i++) {
        await this.page.mouse.move(250 + Math.random() * 900, 180 + Math.random() * 500, { steps: 6 });
        await this.page.waitForTimeout(300 + Math.random() * 500);
      }
      await this.page.mouse.wheel(0, 150 + Math.random() * 300);
    } catch (_) {}
  }

  async _loadFrame(f, idx) {
    const url = `https://www.waze.com/live-map/directions?from=ll.${f.from[0]}%2C${f.from[1]}&to=ll.${f.to[0]}%2C${f.to[1]}`;
    this._ok = 0; this._blocked = 0;
    const before = this._buffer.size;
    try {
      await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await this.page.waitForTimeout(1500); // let the app boot before interacting
      await this._humanize();               // move the mouse / scroll like a person
      await this.page.waitForTimeout(5000); // dwell for the app to fire its georss
    } catch (e) { this.log(`[collector] frame ${idx} nav: ${e.message}`); }
    const added = this._buffer.size - before;
    this.log(`[collector] frame ${idx}: +${added} alerts (200=${this._ok} 403=${this._blocked})`);
  }

  async _collectOnce() {
    this._buffer = new Map();
    this._sawBlocked = false;
    const frames = this.config.area.frames;
    for (let i = 0; i < frames.length; i++) {
      await this._loadFrame(frames[i], i + 1);
      if (i === 0 && this._buffer.size === 0 && this._sawBlocked) {
        this.log('[collector] first frame blocked — backing off, skipping remaining frames');
        break;
      }
    }
    this.blocked = this._buffer.size === 0 && this._sawBlocked;
  }

  // Run a collection pass; if it gets blocked, quietly retry once (blocks are often
  // transient per-request — a fresh attempt frequently passes).
  async collect() {
    if (!this.ctx) await this.start();
    await this._collectOnce();
    if (this.blocked) {
      await this.page.waitForTimeout(4000 + Math.floor(Math.random() * 4000));
      await this._reWarm();
      this.log('[collector] retrying after block…');
      await this._collectOnce();
    }
    this.log(`[collector] collected ${this._buffer.size} unique alerts${this.blocked ? ' (BLOCKED by reCAPTCHA)' : ''}`);
    return [...this._buffer.values()];
  }

  async stop() {
    if (this.ctx) { await this.ctx.close().catch(() => {}); this.ctx = null; this.page = null; }
  }
}

module.exports = { Collector };
