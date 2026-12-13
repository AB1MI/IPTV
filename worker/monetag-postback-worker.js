/**
 * ADMxTV — Monetag S2S Postback Receiver (Cloudflare Worker)
 * ---------------------------------------------------------------------------
 * Handles Monetag Rewarded Interstitial S2S Postback GET callbacks:
 *   GET https://axtv.xup.workers.dev/ADsWEB/?secret=***&ymid={ymid}&zone_id={zone_id}&sub_zone_id={sub_zone_id}&request_var={request_var}&event_type={event_type}&reward_event_type={reward_event_type}&estimated_price={estimated_price}&telegram_id={telegram_id}
 *
 * Required Cloudflare Worker Secrets (NEVER hardcode secrets in code):
 *   npx wrangler secret put MONETAG_POSTBACK_SECRET
 *   npx wrangler secret put FIREBASE_WEB_API_KEY
 */

const FIREBASE_PROJECT_ID = 'gen-lang-client-0569752142';
const FIRESTORE_DB_ID = 'ai-studio-android-livefyip-9ed7463e-d4ae-44f6-8059-01ca3f252c79';
const DEFAULT_ZONE_ID = '12481441';
const UNLOCK_TTL_MS = 24 * 60 * 60 * 1000;
const YMID_RE = /^ymid_[a-zA-Z0-9_.\-]{5,75}$/;

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Monetag-Secret',
    'Cache-Control': 'no-store',
    ...extra,
  };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
  });
}

function timingSafeEqual(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (s1.length !== s2.length || s1.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i += 1) {
    diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  }
  return diff === 0;
}

function sanitizeText(val, maxLen, fallback = '') {
  const cleaned = String(val || '').trim().replace(/[\r\n\t]+/g, ' ');
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLen);
}

function parsePrice(raw) {
  const n = Number.parseFloat(String(raw || '0'));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(100, Math.round(n * 1000000) / 1000000);
}

async function fetchExistingUnlock(docPath, apiKey) {
  const url = `https://firestore.googleapis.com/v1/${docPath}?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, { method: 'GET' });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore read HTTP ${res.status}: ${errText.slice(0, 180)}`);
  }
  return res.json();
}

async function commitAdUnlock({ ymid, zoneId, requestVar, estimatedPrice, apiKey }) {
  const basePath = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DB_ID}/documents`;
  const docPath = `${basePath}/ad_unlocks/${ymid}`;
  const existing = await fetchExistingUnlock(docPath, apiKey);
  const existingFields = existing && existing.fields ? existing.fields : null;

  // Idempotency: if already valued via postback, extend/keep expiry without duplicating unlockedAt
  const nowMs = Date.now();
  const prevExpiresMs = existingFields && existingFields.expiresAtMs
    ? Number(existingFields.expiresAtMs.integerValue || 0)
    : 0;
  const expiresAtMs = Math.max(prevExpiresMs, nowMs + UNLOCK_TTL_MS);

  const fields = {
    ymid: { stringValue: ymid },
    zoneId: {
      stringValue: existingFields && existingFields.zoneId && existingFields.zoneId.stringValue
        ? existingFields.zoneId.stringValue
        : zoneId,
    },
    requestVar: { stringValue: requestVar },
    mode: { stringValue: 'postback' },
    rewardEventType: { stringValue: 'valued' },
    estimatedPrice: { doubleValue: estimatedPrice },
    expiresAtMs: { integerValue: String(expiresAtMs) },
  };

  if (existingFields && existingFields.unlockedAt) {
    fields.unlockedAt = existingFields.unlockedAt;
  }

  const fieldTransforms = [
    { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
  ];
  if (!existingFields || !existingFields.unlockedAt) {
    fieldTransforms.push({ fieldPath: 'unlockedAt', setToServerValue: 'REQUEST_TIME' });
  }

  const commitUrl = `https://firestore.googleapis.com/v1/${basePath}:commit?key=${encodeURIComponent(apiKey)}`;
  const commitRes = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: docPath,
            fields,
          },
          updateTransforms: fieldTransforms,
        },
      ],
    }),
  });

  if (!commitRes.ok) {
    const errText = await commitRes.text().catch(() => '');
    throw new Error(`Firestore commit HTTP ${commitRes.status}: ${errText.slice(0, 220)}`);
  }

  return {
    existed: Boolean(existingFields),
    alreadyValued: Boolean(
      existingFields &&
      existingFields.rewardEventType &&
      existingFields.rewardEventType.stringValue === 'valued' &&
      existingFields.mode &&
      existingFields.mode.stringValue === 'postback'
    ),
    expiresAtMs,
  };
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const rawPath = url.pathname.replace(/\/+$/, '') || '/';
    const path = rawPath.toLowerCase();

    if (path === '/health' || path === '/adsweb/health') {
      return jsonResponse({
        ok: true,
        service: 'admxtv-monetag-postback',
        endpoint: 'https://axtv.xup.workers.dev/ADsWEB/',
        zoneId: DEFAULT_ZONE_ID,
        configured: Boolean(env && env.MONETAG_POSTBACK_SECRET && env.FIREBASE_WEB_API_KEY),
      });
    }

    const hasPostbackParams =
      url.searchParams.has('ymid') ||
      url.searchParams.has('secret') ||
      url.searchParams.has('reward_event_type') ||
      request.headers.has('x-monetag-secret');

    const isPostbackRoute =
      path === '/adsweb/monetag-postback' ||
      path === '/adsweb/postback' ||
      path === '/monetag-postback' ||
      ((path === '/adsweb' || path === '/') && hasPostbackParams);

    if (!isPostbackRoute) {
      // Preserve reverse-proxy behavior for normal browser page loads on https://axtv.xup.workers.dev/ADsWEB/
      const normalizedUpstreamPath = url.pathname.replace(/^\/IPTV(?=\/|$)/i, '') || '/';
      const upstreamUrl = `https://admshub.github.io/IPTV${normalizedUpstreamPath}${url.search}`;
      const fwdHeaders = new Headers();
      const accept = request.headers.get('accept');
      const acceptLang = request.headers.get('accept-language');
      if (accept) fwdHeaders.set('accept', accept);
      if (acceptLang) fwdHeaders.set('accept-language', acceptLang);
      return fetch(upstreamUrl, {
        method: request.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: fwdHeaders,
        redirect: 'follow',
      });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405);
    }

    const expectedSecret = env && env.MONETAG_POSTBACK_SECRET ? String(env.MONETAG_POSTBACK_SECRET) : '';
    const apiKey = env && env.FIREBASE_WEB_API_KEY ? String(env.FIREBASE_WEB_API_KEY) : '';
    if (!expectedSecret || !apiKey) {
      return jsonResponse({ ok: false, error: 'worker_secrets_not_configured' }, 500);
    }

    const providedSecret = url.searchParams.get('secret') || request.headers.get('x-monetag-secret') || '';
    if (!timingSafeEqual(providedSecret, expectedSecret)) {
      return jsonResponse({ ok: false, error: 'forbidden_invalid_secret' }, 403);
    }

    const ymid = sanitizeText(url.searchParams.get('ymid'), 80);
    if (!YMID_RE.test(ymid)) {
      return jsonResponse({ ok: false, error: 'invalid_ymid' }, 400);
    }

    const zoneId = sanitizeText(url.searchParams.get('zone_id') || url.searchParams.get('zoneId'), 24, DEFAULT_ZONE_ID);
    const requestVar = sanitizeText(url.searchParams.get('request_var') || url.searchParams.get('requestVar'), 64, 'global_pass');
    const eventType = sanitizeText(url.searchParams.get('event_type'), 24, 'impression');
    const rewardEventType = sanitizeText(url.searchParams.get('reward_event_type'), 24, 'non_valued').toLowerCase();
    const estimatedPrice = parsePrice(url.searchParams.get('estimated_price'));

    // Only credit 24h unlock when Monetag confirms reward_event_type=valued; still return HTTP 200 OK
    if (rewardEventType !== 'valued') {
      return jsonResponse({
        ok: true,
        credited: false,
        reason: 'non_valued_event',
        ymid,
        zoneId,
        eventType,
        rewardEventType,
      });
    }

    try {
      const result = await commitAdUnlock({
        ymid,
        zoneId,
        requestVar,
        estimatedPrice,
        apiKey,
      });
      return jsonResponse({
        ok: true,
        credited: true,
        ymid,
        zoneId,
        requestVar,
        eventType,
        rewardEventType: 'valued',
        estimatedPrice,
        idempotentReplay: result.alreadyValued,
        expiresAtMs: result.expiresAtMs,
      });
    } catch (err) {
      return jsonResponse({
        ok: false,
        error: 'firestore_write_failed',
        message: err && err.message ? err.message : 'Unknown error',
      }, 500);
    }
  },
};
