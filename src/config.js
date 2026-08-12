// Config loader: config.json for settings, .env (or real env vars) for secrets.
// Secrets are env-first so config.json stays safe to share/commit as an example.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// Minimal .env parser (KEY=VALUE lines, # comments). Real env vars win over the file.
function loadDotEnv(file = path.join(ROOT, '.env')) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return; }
  for (const line of raw.split('\n')) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const [, key, val] = m;
    if (!(key in process.env)) process.env[key] = val.replace(/^["']|["']$/g, '');
  }
}

// Parse a bbox given as {bottom,left,top,right} or "bottom,left,top,right".
function parseBbox(v) {
  let b = v;
  if (typeof v === 'string') {
    const parts = v.split(',').map(Number);
    if (parts.length !== 4 || parts.some(Number.isNaN)) throw new Error(`bad bbox "${v}" — expected "bottom,left,top,right"`);
    b = { bottom: parts[0], left: parts[1], top: parts[2], right: parts[3] };
  }
  const { bottom, left, top, right } = b || {};
  for (const [k, n] of Object.entries({ bottom, left, top, right })) {
    if (typeof n !== 'number' || Number.isNaN(n)) throw new Error(`bbox.${k} missing or not a number`);
  }
  if (bottom >= top) throw new Error('bbox: bottom must be south of top');
  if (left >= right) throw new Error('bbox: left must be west of right');
  return { bottom, left, top, right };
}

// Load config.json + .env. `need` lists what must be present: 'telegram', 'apiKey'.
function load(need = ['telegram', 'apiKey']) {
  loadDotEnv();
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') throw new Error('config.json not found — copy config.example.json to config.json first');
    throw new Error(`config.json is not valid JSON: ${e.message}`);
  }

  cfg.area = cfg.area || {};
  cfg.area.name = cfg.area.name || 'your area';
  cfg.area.bbox = parseBbox(cfg.area.bbox);
  cfg.alertTypes = cfg.alertTypes || ['POLICE'];

  cfg.apiKey = process.env.OPENWEBNINJA_API_KEY || cfg.apiKey || null;
  if (need.includes('apiKey') && !cfg.apiKey) {
    throw new Error('No API key. Get a free one at https://www.openwebninja.com/api/waze and put OPENWEBNINJA_API_KEY=... in .env');
  }

  cfg.telegram = cfg.telegram || {};
  cfg.telegram.botToken = process.env.TELEGRAM_BOT_TOKEN || cfg.telegram.botToken || null;
  cfg.telegram.chatId = process.env.TELEGRAM_CHAT_ID || cfg.telegram.chatId || null;
  const tokenMissing = !cfg.telegram.botToken || /PASTE_/.test(cfg.telegram.botToken);
  if (need.includes('telegram') && (tokenMissing || !cfg.telegram.chatId || /PASTE_/.test(String(cfg.telegram.chatId)))) {
    throw new Error('Telegram not configured — set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env (see README)');
  }
  return cfg;
}

module.exports = { load, parseBbox, loadDotEnv };
