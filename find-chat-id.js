// Prints the ID of every channel/group your bot was recently added to.
// Usage: put TELEGRAM_BOT_TOKEN in .env, add the bot to your channel as admin
// (or post something in the channel after adding it), then run:  npm run chat-id
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
if (!TOKEN) {
  console.log('Put TELEGRAM_BOT_TOKEN in .env first.');
  process.exit(1);
}

async function tg(method, params = {}) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(j.description);
  return j.result;
}

(async () => {
  try {
    const me = await tg('getMe');
    await tg('deleteWebhook'); // getUpdates only works without a webhook
    const updates = await tg('getUpdates', {
      allowed_updates: ['my_chat_member', 'channel_post', 'chat_join_request', 'chat_member', 'message'],
    });
    const chats = new Map();
    for (const u of updates) {
      const x = u.my_chat_member || u.channel_post || u.chat_join_request || u.chat_member || u.message;
      if (x && x.chat && x.chat.type !== 'private') chats.set(x.chat.id, x.chat);
    }
    if (!chats.size) {
      console.log(`No channel found yet for @${me.username}.`);
      console.log('1) Add the bot to your channel as Admin  2) Post any message in the channel  3) Run this again.');
      console.log('(Stop "npm start" first if the bot is already running - only one can read updates at a time.)');
      return;
    }
    console.log(`Channels/groups @${me.username} can see:\n`);
    for (const c of chats.values()) console.log(`  ${c.title}  ->  TELEGRAM_CHAT_ID=${c.id}`);
    console.log('\nCopy the matching line into .env');
  } catch (e) {
    console.log('Error:', e.message, '(check TELEGRAM_BOT_TOKEN)');
  }
})();
