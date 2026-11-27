# TEAM VIVEK landing page - Meta Pixel + Conversions API

## Setup
    npm install
    cp .env.example .env     # then fill in META_PIXEL_ID and META_ACCESS_TOKEN
    npm start                # http://localhost:3000

## Where things live
- `.env`              -> Pixel ID + Access Token (the token stays on the server)
- `public/index.html` -> your page (design unchanged)
- `server.js`         -> serves the page and sends events to the Conversions API

## Tracking
- PageView on every visit (browser + server)
- Lead when the Join button is clicked (browser + server)
- Both sides share one event_id, so Meta counts each event once.
- To track another button, add `data-track="Contact"` (or any standard event) to it.

Needs Node 18+. Deploy on any Node host (Render, Railway, a VPS...) and set the
same variables in the host's environment settings instead of uploading .env.

## Telegram join confirmation (optional)
When the bot is set up, each visitor who taps Join gets a personal Telegram
"Request to Join" link. When they actually join, the server sends Meta a
**Subscribe** event (Conversions API) matched to that visitor's ad click.

1. Telegram -> @BotFather -> /newbot -> copy the token.
2. Add the bot to your channel as **Admin** with "Invite users via link" (and
   "Add members" if you want auto-approve).
3. Fill TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_CHANNEL_URL in .env.
4. Live server: set PUBLIC_URL to your https address. Local test: leave it empty.

Files: `telegram.js` (bot), `meta.js` (Conversions API), `data/visitors.json`
(visitor <-> invite link, auto-created, cleaned after 30 days).
Note: on hosts with a temporary disk, `data/` resets on redeploy; links made
before that are then no longer matched.
