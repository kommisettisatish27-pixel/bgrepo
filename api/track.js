import { safeEqual } from './_lib/auth.js';
import { fetchVerificationRequest } from './_lib/firestore.js';
import {
  applyCors,
  createRateLimiter,
  getClientIp,
  parseJsonBody,
  sendJson
} from './_lib/http.js';
import {
  getFirestoreAccessToken,
  isServiceAccountConfigured
} from './_lib/service-auth.js';

const REQUEST_ID_RE = /^[A-Z0-9_-]{4,32}$/;
const TRACKING_CODE_RE = /^[A-Z0-9]{4,64}$/;

// Strict rate limit to deter tracking-code guessing
const limiter = createRateLimiter({ windowMs: 60_000, max: 20 });

/**
 * Returns ONLY the non-sensitive fields required to display verification status
 * and render the verified PDF certificate. Never leaks HR PII, UTR, or trackingCode.
 */
function toPublicTrackingRecord(record) {
  return {
    id: String(record.id || ''),
    company: String(record.company || ''),
    name: String(record.name || ''),
    roll: String(record.roll || ''),
    branch: String(record.branch || ''),
    year: String(record.year || ''),
    types: Array.isArray(record.types) ? record.types : [],
    status: String(record.status || 'pending'),
    remark: String(record.remark || ''),
    decidedBy: String(record.decidedBy || ''),
    decidedAt: record.decidedAt || null,
    createdAt: record.createdAt || null
  };
}

export function createTrackHandler({
  fetchImpl = fetch,
  getAccessTokenImpl = getFirestoreAccessToken,
  fetchRequestImpl = fetchVerificationRequest,
  getEnv = () => process.env
} = {}) {
  return async function handler(req, res) {
    const env = getEnv();
    if (!applyCors(req, res, { env, methods: 'POST, OPTIONS', headers: 'Content-Type' })) {
      return;
    }

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, OPTIONS');
      return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
    }

    if (!limiter.check(getClientIp(req))) {
      return sendJson(res, 429, { ok: false, error: 'Too many requests. Please try again shortly.' });
    }

    if (!isServiceAccountConfigured(env) && getAccessTokenImpl === getFirestoreAccessToken) {
      console.error('[track] FIREBASE_SERVICE_ACCOUNT_JSON is not configured.');
      return sendJson(res, 503, { ok: false, error: 'Tracking service is not configured yet.' });
    }

    let body;
    try {
      body = parseJsonBody(req, 1024);
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON request body.' });
    }

    const allowedKeys = new Set(['requestId', 'trackingCode']);
    for (const key of Object.keys(body)) {
      if (!allowedKeys.has(key)) {
        return sendJson(res, 400, { ok: false, error: `Unexpected field: ${key}` });
      }
    }

    const requestId = typeof body.requestId === 'string' ? body.requestId.trim().toUpperCase() : '';
    const trackingCode =
      typeof body.trackingCode === 'string'
        ? body.trackingCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
        : '';

    if (!REQUEST_ID_RE.test(requestId) || !TRACKING_CODE_RE.test(trackingCode)) {
      return sendJson(res, 400, { ok: false, error: 'Enter a valid Request ID and Tracking Code.' });
    }

    let tokenInfo;
    try {
      tokenInfo = await getAccessTokenImpl({ env, fetchImpl });
    } catch (err) {
      console.error('[track] Service auth unavailable:', err.message);
      return sendJson(res, 503, { ok: false, error: 'Tracking service temporarily unavailable.' });
    }

    let record;
    try {
      record = await fetchRequestImpl(requestId, {
        projectId: tokenInfo.projectId,
        idToken: tokenInfo.accessToken,
        fetchImpl
      });
    } catch (err) {
      console.error('[track] Firestore lookup failed:', err.message);
      return sendJson(res, 502, { ok: false, error: 'Unable to check status right now.' });
    }

    // Identical error for missing ID and wrong trackingCode prevents Request ID enumeration
    if (
      !record ||
      !safeEqual(String(record.trackingCode || '').toUpperCase(), trackingCode)
    ) {
      return sendJson(res, 404, { ok: false, error: 'Invalid Request ID or Tracking Code.' });
    }

    return sendJson(res, 200, {
      ok: true,
      data: toPublicTrackingRecord(record)
    });
  };
}

export function __resetRateLimitForTests() {
  limiter.reset();
}

export default createTrackHandler();
