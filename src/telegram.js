// Minimal Telegram Bot API client (uses Node's built-in fetch — no dependencies).

class Telegram {
  constructor(botToken, chatId, log = console.log) {
    this.base = `https://api.telegram.org/bot${botToken}`;
    this.chatId = chatId;
    this.log = log;
  }

  async _call(method, body) {
    const res = await fetch(`${this.base}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) throw new Error(`Telegram ${method} failed: ${data.description || res.status}`);
    return data.result;
  }

  // chatId defaults to the configured channel; pass an explicit id to reply elsewhere.
  async sendMessage(text, opts = {}) {
    const { chatId, ...rest } = opts;
    return this._call('sendMessage', {
      chat_id: chatId || this.chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...rest,
    });
  }

  // Long-poll for incoming updates. Returns an array of update objects.
  async getUpdates(offset, timeoutSec = 25) {
    return this._call('getUpdates', { offset, timeout: timeoutSec, allowed_updates: ['message', 'edited_message', 'channel_post'] });
  }

  // Verify the token is valid. Returns the bot username.
  async verify() {
    const me = await this._call('getMe', {});
    return me.username;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { Telegram, sleep };
