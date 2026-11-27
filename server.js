// Small server: serves the landing page, forwards events to Meta Conversions API,
// and (optionally) runs the Telegram bot that confirms real channel joins.
// All secrets are read from .env and never sent to the browser.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const fs = require('fs');
const { PIXEL_ID, sendCapi } = require('./meta');
const telegram = require('./telegram');

const PORT = process.env.PORT || 3000;
// Where the Join button goes if the bot is off or a personal link can't be made.
const ORIGINAL_JOIN_URL = 'https://t.me/+CDjSLLWhWjIzNjQ1';
const JOIN_URL = /^https:\/\//.test((process.env.TELEGRAM_CHANNEL_URL || '').trim())
  ? process.env.TELEGRAM_CHANNEL_URL.trim() : ORIGINAL_JOIN_URL;

// Only these events are accepted from the browser.
const ALLOWED_EVENTS = new Set([
  'PageView', 'ViewContent', 'Lead', 'Contact', 'CompleteRegistration',
  'Subscribe', 'InitiateCheckout', 'Purchase', 'Schedule', 'SubmitApplication',
]);

const app = express();
app.set('trust proxy', true); // so req.ip is the real visitor IP behind a host/proxy
app.use(express.json({ limit: '10kb' }));
app.use(express.text({ type: 'text/plain', limit: '10kb' })); // sendBeacon may send text/plain

const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// Serve index.html with the public settings filled in (no secrets).
const publicDir = path.join(__dirname, 'public');
function sendIndex(req, res) {
  const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8')
    .replace(/__META_PIXEL_ID__/g, PIXEL_ID.replace(/[^0-9]/g, ''))
    .replace(/__JOIN_URL__/g, escAttr(JOIN_URL))
    .replace(/__TG_ENABLED__/g, telegram.enabled ? 'true' : 'false');
  res.set('Cache-Control', 'no-cache').type('html').send(html);
}
app.get(['/', '/index.html'], sendIndex);
app.use(express.static(publicDir, { maxAge: '7d', index: false }));

function readCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : undefined;
}
function parseBody(req) {
  if (typeof req.body !== 'string') return req.body || {};
  try { return JSON.parse(req.body); } catch { return {}; }
}

// Browser -> Conversions API (same event_id as the Pixel).
app.post('/api/event', async (req, res) => {
  const body = parseBody(req);
  const { event_name, event_id, event_source_url, custom_data } = body;
  if (!ALLOWED_EVENTS.has(event_name) || typeof event_id !== 'string' || event_id.length > 100) {
    return res.status(400).json({ ok: false, error: 'invalid event' });
  }
  const result = await sendCapi({
    event_name, event_id, event_source_url, custom_data,
    user_data: {
      client_ip_address: req.ip,
      client_user_agent: req.get('user-agent'),
      fbp: readCookie(req, '_fbp'),
      fbc: readCookie(req, '_fbc') || body.fbc,
    },
  });
  res.status(result.ok ? 200 : result.reason === 'not configured' ? 202 : 502).json({ ok: result.ok });
});

// Join button -> personal Telegram invite link for this visitor.
const joinHits = new Map(); // ip -> { n, reset }  (simple abuse limit)
app.post('/api/join', async (req, res) => {
  if (!telegram.enabled) return res.status(404).json({ ok: false });

  const hit = joinHits.get(req.ip) || { n: 0, reset: Date.now() + 3600e3 };
  if (Date.now() > hit.reset) { hit.n = 0; hit.reset = Date.now() + 3600e3; }
  if (++hit.n > 20) return res.status(429).json({ ok: false });
  joinHits.set(req.ip, hit);

  const body = parseBody(req);
  try {
    const { visitorId, url } = await telegram.getJoinLink(readCookie(req, 'tv_vid'), {
      ip: req.ip,
      ua: req.get('user-agent'),
      fbp: readCookie(req, '_fbp'),
      fbc: readCookie(req, '_fbc') || (typeof body.fbc === 'string' ? body.fbc.slice(0, 300) : undefined),
      url: typeof body.event_source_url === 'string' ? body.event_source_url.slice(0, 500) : undefined,
    });
    res.cookie('tv_vid', visitorId, { maxAge: 30 * 24 * 3600e3, httpOnly: true, sameSite: 'lax', secure: req.secure });
    res.json({ ok: true, url });
  } catch (e) {
    console.error('[telegram] could not create invite link:', e.message);
    res.status(502).json({ ok: false });
  }
});
setInterval(() => { const t = Date.now(); for (const [ip, h] of joinHits) if (t > h.reset) joinHits.delete(ip); }, 600e3).unref();

telegram.start(app);

app.listen(PORT, () => console.log(`Landing page running at http://localhost:${PORT}`));
