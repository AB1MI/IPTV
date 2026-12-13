'use strict';

/**
 * ADMxTV — Monetag S2S Postback Receiver (Firebase Cloud Functions v2)
 * ---------------------------------------------------------------------------
 * Endpoint URL after deployment (`firebase deploy --only functions`):
 *   https://us-central1-gen-lang-client-0569752142.cloudfunctions.net/monetagPostback
 *
 * Configure secret before deploying (NEVER hardcode secret tokens):
 *   firebase functions:secrets:set MONETAG_POSTBACK_SECRET
 */

const crypto = require('crypto');
const { onRequest } = require('firebase-functions/v2/https');
const { initializeApp, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

const FIRESTORE_DB_ID = 'ai-studio-android-livefyip-9ed7463e-d4ae-44f6-8059-01ca3f252c79';
const DEFAULT_ZONE_ID = '12481441';
const UNLOCK_TTL_MS = 24 * 60 * 60 * 1000;
const YMID_RE = /^ymid_[a-zA-Z0-9_.\-]{5,75}$/;

const app = getApps().length ? getApps()[0] : initializeApp();
const db = getFirestore(app, FIRESTORE_DB_ID);

function timingSafeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sanitizeText(val, maxLen, fallback = '') {
  const cleaned = String(val || '').trim().replace(/[\r\n\t]+/g, ' ');
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function parsePrice(raw) {
  const n = Number.parseFloat(String(raw || '0'));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(100, Math.round(n * 1000000) / 1000000);
}

exports.monetagPostback = onRequest(
  {
    region: 'us-central1',
    cors: true,
    secrets: ['MONETAG_POSTBACK_SECRET'],
  },
  async (req, res) => {
    res.set('Cache-Control', 'no-store');

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.status(405).json({ ok: false, error: 'method_not_allowed' });
      return;
    }

    const expectedSecret = process.env.MONETAG_POSTBACK_SECRET || '';
    if (!expectedSecret) {
      res.status(500).json({ ok: false, error: 'postback_secret_not_configured' });
      return;
    }

    const providedSecret = req.query.secret || req.get('x-monetag-secret') || '';
    if (!timingSafeEqual(providedSecret, expectedSecret)) {
      res.status(403).json({ ok: false, error: 'forbidden_invalid_secret' });
      return;
    }

    const ymid = sanitizeText(req.query.ymid, 80);
    if (!YMID_RE.test(ymid)) {
      res.status(400).json({ ok: false, error: 'invalid_ymid' });
      return;
    }

    const zoneId = sanitizeText(req.query.zone_id || req.query.zoneId, 24, DEFAULT_ZONE_ID);
    const requestVar = sanitizeText(req.query.request_var || req.query.requestVar, 64, 'global_pass');
    const eventType = sanitizeText(req.query.event_type, 24, 'impression');
    const rewardEventType = sanitizeText(req.query.reward_event_type, 24, 'non_valued').toLowerCase();
    const estimatedPrice = parsePrice(req.query.estimated_price);

    if (rewardEventType !== 'valued') {
      res.status(200).json({
        ok: true,
        credited: false,
        reason: 'non_valued_event',
        ymid,
        zoneId,
        eventType,
        rewardEventType,
      });
      return;
    }

    try {
      const docRef = db.collection('ad_unlocks').doc(ymid);
      const txResult = await db.runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        const nowMs = Date.now();
        const prev = snap.exists ? snap.data() || {} : null;
        const expiresAtMs = Math.max(Number(prev && prev.expiresAtMs) || 0, nowMs + UNLOCK_TTL_MS);

        if (!snap.exists) {
          tx.set(docRef, {
            ymid,
            zoneId,
            requestVar,
            mode: 'postback',
            rewardEventType: 'valued',
            estimatedPrice,
            unlockedAt: FieldValue.serverTimestamp(),
            expiresAtMs,
            updatedAt: FieldValue.serverTimestamp(),
          });
          return { idempotentReplay: false, expiresAtMs };
        }

        const alreadyValued = prev.rewardEventType === 'valued' && prev.mode === 'postback';
        tx.update(docRef, {
          requestVar,
          mode: 'postback',
          rewardEventType: 'valued',
          estimatedPrice,
          expiresAtMs,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return { idempotentReplay: alreadyValued, expiresAtMs };
      });

      res.status(200).json({
        ok: true,
        credited: true,
        ymid,
        zoneId,
        requestVar,
        eventType,
        rewardEventType: 'valued',
        estimatedPrice,
        idempotentReplay: txResult.idempotentReplay,
        expiresAtMs: txResult.expiresAtMs,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'firestore_write_failed',
        message: err && err.message ? err.message : 'Unknown error',
      });
    }
  }
);
