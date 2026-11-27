// Telegram bot: gives every visitor a personal "Request to Join" link, then confirms
// who actually joined the channel and sends a "Subscribe" event to Meta for them.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sendCapi } = require('./meta');

const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();
const AUTO_APPROVE = /^(1|true|yes)$/i.test((process.env.TELEGRAM_AUTO_APPROVE || '').trim());
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const API_BASE = process.env.TELEGRAM_API_BASE || 'https://api.telegram.org';

const enabled = Boolean(TOKEN && CHAT_ID);
const LINK_TTL = 7 * 24 * 3600;     // personal invite links expire after 7 days
const KEEP_SECONDS = 30 * 24 * 3600; // forget visitors after 30 days
const ALLOWED_UPDATES = ['chat_join_request', 'chat_member', 'my_chat_member'];
const WEBHOOK_PATH = '/telegram/webhook';
const WEBHOOK_SECRET = crypto.createHash('sha256').update('wh:' + TOKEN).digest('hex').slice(0, 40);

const now = () => Math.floor(Date.now() / 1000);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---- tiny storage: data/visitors.json -------------------------------------
const DATA_FILE = path.join(__dirname, 'data', 'visitors.json');
let visitors = {};
try { visitors = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { visitors = {}; }
for (const [id, v] of Object.entries(visitors)) if (!v.created || v.created < now() - KEEP_SECONDS) delete visitors[id];

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(visitors));
      fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
    } catch (e) { console.error('[telegram] could not save visitors:', e.message); }
  }, 500);
}

// ---- Telegram API ----------------------------------------------------------
async function tg(method, params = {}) {
  const r = await fetch(`${API_BASE}/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`${method}: ${j.description || r.status}`);
  return j.result;
}

function isOurChat(chat) {
  if (!chat) return false;
  if (CHAT_ID.startsWith('@')) return chat.username && '@' + chat.username.toLowerCase() === CHAT_ID.toLowerCase();
  return String(chat.id) === CHAT_ID;
}

// ---- personal invite link per visitor -------------------------------------
const VALID_ID = /^[A-Za-z0-9_-]{12}$/;

async function getJoinLink(visitorId, info) {
  let v = VALID_ID.test(visitorId || '') ? visitors[visitorId] : undefined;
  if (!v) {
    visitorId = crypto.randomBytes(9).toString('base64url'); // 12 chars
    v = visitors[visitorId] = { created: now() };
  }
  for (const [k, val] of Object.entries(info)) if (val) v[k] = val; // keep latest ip/ua/fbp/fbc

  if (!v.link || v.linkExpires - 3600 < now()) {
    const link = await tg('createChatInviteLink', {
      chat_id: CHAT_ID,
      name: 'v_' + visitorId,
      creates_join_request: true,
      expire_date: now() + LINK_TTL,
    });
    v.link = link.invite_link;
    v.linkExpires = now() + LINK_TTL;
  }
  save();
  return { visitorId, url: v.link };
}

// ---- confirm a join -> Meta "Subscribe" -----------------------------------
async function confirmJoin(linkName, user, how) {
  if (!linkName || !linkName.startsWith('v_') || !user) return;
  const id = linkName.slice(2);
  const v = visitors[id];
  if (!v) return console.log(`[telegram] join via unknown link "${linkName}" - not tracked`);
  if (v.joinedAt) return; // already counted
  v.joinedAt = now();
  v.telegramUserId = user.id;
  save();
  console.log(`[telegram] ✅ member joined (${how}): visitor ${id}, telegram user ${user.id}`);

  await sendCapi({
    event_name: 'Subscribe',
    event_id: 'Subscribe.' + id, // one per visitor, so repeats are deduplicated
    event_source_url: v.url,
    user_data: {
      client_ip_address: v.ip,
      client_user_agent: v.ua,
      fbp: v.fbp,
      fbc: v.fbc,
      external_id: sha256(String(user.id)),
    },
    custom_data: { content_name: 'Telegram Channel Join' },
  });
}

async function handleUpdate(u) {
  const mine = u.my_chat_member; // the bot was added / its rights changed somewhere
  if (mine && mine.chat && mine.chat.type !== 'private') {
    const m = mine.new_chat_member || {};
    console.log(`[telegram] bot is now "${m.status}" in "${mine.chat.title}" (TELEGRAM_CHAT_ID=${mine.chat.id})` +
      ` | invite via link: ${m.can_invite_users ? 'ON ✅' : 'OFF ❌'}` + (isOurChat(mine.chat) ? '' : ' | not the channel in .env'));
  }

  const req = u.chat_join_request;
  if (req && isOurChat(req.chat)) {
    const name = req.invite_link && req.invite_link.name;
    if (AUTO_APPROVE) {
      await tg('approveChatJoinRequest', { chat_id: req.chat.id, user_id: req.from.id });
      await confirmJoin(name, req.from, 'auto-approved');
    } else {
      console.log(`[telegram] join request from user ${req.from.id} - waiting for admin approval`);
    }
  }

  const cm = u.chat_member;
  if (cm && isOurChat(cm.chat)) {
    const was = cm.old_chat_member && cm.old_chat_member.status;
    const is = cm.new_chat_member && cm.new_chat_member.status;
    if ((was === 'left' || was === 'kicked') && is === 'member') {
      await confirmJoin(cm.invite_link && cm.invite_link.name, cm.new_chat_member.user, 'approved');
    }
  }
}

// ---- receive updates: webhook (live server) or polling (your computer) ----
async function poll() {
  let offset = 0;
  await tg('deleteWebhook', {}).catch(() => {});
  for (;;) {
    try {
      const updates = await tg('getUpdates', { offset, timeout: 30, allowed_updates: ALLOWED_UPDATES });
      for (const u of updates) {
        offset = u.update_id + 1;
        await handleUpdate(u).catch((e) => console.error('[telegram] update failed:', e.message));
      }
    } catch (e) {
      console.error('[telegram] polling error:', e.message);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

function start(app) {
  if (!enabled) {
    console.log('[telegram] TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set - join confirmation is off.');
    return;
  }

  app.post(WEBHOOK_PATH, (req, res) => {
    if (req.get('x-telegram-bot-api-secret-token') !== WEBHOOK_SECRET) return res.sendStatus(401);
    res.sendStatus(200);
    handleUpdate(req.body || {}).catch((e) => console.error('[telegram] update failed:', e.message));
  });

  (async () => {
    try {
      const me = await tg('getMe');
      const chat = await tg('getChat', { chat_id: CHAT_ID });
      const member = await tg('getChatMember', { chat_id: chat.id, user_id: me.id });
      if (member.status !== 'administrator' || member.can_invite_users === false) {
        console.warn(`[telegram] ⚠️  @${me.username} must be an ADMIN of "${chat.title}" with "Invite users via link" permission.`);
      }
      if (PUBLIC_URL) {
        await tg('setWebhook', { url: PUBLIC_URL + WEBHOOK_PATH, secret_token: WEBHOOK_SECRET, allowed_updates: ALLOWED_UPDATES });
        console.log(`[telegram] @${me.username} watching "${chat.title}" (webhook, auto-approve: ${AUTO_APPROVE})`);
      } else {
        console.log(`[telegram] @${me.username} watching "${chat.title}" (polling, auto-approve: ${AUTO_APPROVE})`);
        poll();
      }
    } catch (e) {
      console.error('[telegram] setup failed - check TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID:', e.message);
    }
  })();
}

module.exports = { enabled, start, getJoinLink };
