// Sends events to Meta Conversions API. The Access Token only lives here (from .env).
const PIXEL_ID = (process.env.META_PIXEL_ID || '').trim();
const ACCESS_TOKEN = (process.env.META_ACCESS_TOKEN || '').trim();
const TEST_EVENT_CODE = (process.env.META_TEST_EVENT_CODE || '').trim();
const API_VERSION = process.env.META_API_VERSION || 'v21.0';
const GRAPH_BASE = process.env.META_GRAPH_BASE || 'https://graph.facebook.com';

if (!PIXEL_ID) console.warn('[meta] META_PIXEL_ID is not set in .env - tracking is off.');
if (!ACCESS_TOKEN) console.warn('[meta] META_ACCESS_TOKEN is not set in .env - Conversions API is off.');

async function sendCapi({ event_name, event_id, event_source_url, user_data = {}, custom_data }) {
  if (!PIXEL_ID || !ACCESS_TOKEN) return { ok: false, reason: 'not configured' };

  const ud = { ...user_data };
  Object.keys(ud).forEach((k) => (ud[k] === undefined || ud[k] === '') && delete ud[k]);

  const payload = {
    data: [{
      event_name,
      event_time: Math.floor(Date.now() / 1000),
      event_id, // same id as the browser Pixel -> Meta deduplicates
      action_source: 'website',
      event_source_url: typeof event_source_url === 'string' ? event_source_url.slice(0, 500) : undefined,
      user_data: ud,
      custom_data: custom_data && typeof custom_data === 'object' ? custom_data : undefined,
    }],
  };
  if (TEST_EVENT_CODE) payload.test_event_code = TEST_EVENT_CODE;

  try {
    const r = await fetch(
      `${GRAPH_BASE}/${API_VERSION}/${PIXEL_ID}/events?access_token=${encodeURIComponent(ACCESS_TOKEN)}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
    );
    const out = await r.json().catch(() => ({}));
    if (!r.ok) console.error(`[meta] CAPI ${event_name} error:`, JSON.stringify(out.error || out));
    else console.log(`[meta] CAPI ${event_name} sent (id ${event_id})`);
    return { ok: r.ok };
  } catch (err) {
    console.error(`[meta] CAPI ${event_name} request failed:`, err.message);
    return { ok: false };
  }
}

module.exports = { PIXEL_ID, sendCapi };
