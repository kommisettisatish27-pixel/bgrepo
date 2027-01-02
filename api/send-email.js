import {
  isAllowlistedAuthorityEmail,
  safeEqual,
  verifyFirebaseIdToken
} from './_lib/auth.js';
import {
  dispatchApplicationEmails,
  getAppsScriptConfig
} from './_lib/email-dispatch.js';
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

const ALLOWED_EMAIL_TYPES = new Set(['received', 'approved', 'rejected']);
const REQUEST_ID_RE = /^[A-Z0-9_-]{4,32}$/;
const TRACKING_CODE_RE = /^[A-Z0-9]{4,64}$/;

// Basic per-instance burst limiter (hard guardrails are auth, trackingCode, dedup, and Gmail quota)
const limiter = createRateLimiter({ windowMs: 60_000, max: 15 });

/**
 * Dependency-injectable handler factory (simplifies unit testing without touching production behavior).
 */
export function createSendEmailHandler({
  fetchImpl = fetch,
  verifyTokenImpl = verifyFirebaseIdToken,
  fetchRequestImpl = fetchVerificationRequest,
  getAccessTokenImpl = getFirestoreAccessToken,
  getEnv = () => process.env
} = {}) {
  return async function handler(req, res) {
    const env = getEnv();
    if (
      !applyCors(req, res, {
        env,
        methods: 'POST, OPTIONS',
        headers: 'Content-Type, Authorization'
      })
    ) {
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

    const appsScriptCfg = getAppsScriptConfig(env);
    if (!appsScriptCfg.ok) {
      console.error(`[send-email] ${appsScriptCfg.error}`);
      return sendJson(res, 503, { ok: false, error: appsScriptCfg.error });
    }

    let body;
    try {
      body = parseJsonBody(req, 2048);
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON request body.' });
    }

    // Strict allowlist of accepted input keys (never accept recipient/html/subject/remark from client)
    const allowedKeys = new Set(['type', 'requestId', 'trackingCode']);
    for (const key of Object.keys(body)) {
      if (!allowedKeys.has(key)) {
        return sendJson(res, 400, { ok: false, error: `Unexpected field: ${key}` });
      }
    }

    const type = typeof body.type === 'string' ? body.type.trim().toLowerCase() : '';
    const requestId = typeof body.requestId === 'string' ? body.requestId.trim().toUpperCase() : '';
    const trackingCode =
      typeof body.trackingCode === 'string'
        ? body.trackingCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
        : '';

    if (!ALLOWED_EMAIL_TYPES.has(type)) {
      return sendJson(res, 400, { ok: false, error: 'Invalid notification type.' });
    }
    if (!REQUEST_ID_RE.test(requestId)) {
      return sendJson(res, 400, { ok: false, error: 'Invalid requestId format.' });
    }

    // Authorization check
    let idToken = null;
    if (type === 'approved' || type === 'rejected') {
      const authHeader = String(req.headers?.authorization || '');
      const match = /^Bearer\s+(.+)$/i.exec(authHeader);
      if (!match) {
        return sendJson(res, 401, { ok: false, error: 'Authority authentication required.' });
      }
      idToken = match[1].trim();
      try {
        const claims = await verifyTokenImpl(idToken, {
          projectId: env.FIREBASE_PROJECT_ID || undefined,
          fetchImpl
        });
        if (claims.email_verified !== true || !isAllowlistedAuthorityEmail(claims.email)) {
          return sendJson(res, 403, { ok: false, error: 'Unauthorized: verified authority email required.' });
        }
      } catch (err) {
        console.warn('[send-email] Token verification failed:', err.message);
        return sendJson(res, 401, { ok: false, error: 'Invalid or expired authentication token.' });
      }
    } else {
      if (!TRACKING_CODE_RE.test(trackingCode)) {
        return sendJson(res, 400, {
          ok: false,
          error: 'Valid trackingCode is required for application confirmation.'
        });
      }
      // After public Firestore reads are closed, use least-privilege service token for 'received' lookups
      if (isServiceAccountConfigured(env)) {
        try {
          const tokenInfo = await getAccessTokenImpl({ env, fetchImpl });
          idToken = tokenInfo.accessToken;
        } catch (err) {
          console.error('[send-email] Service auth unavailable:', err.message);
          return sendJson(res, 503, { ok: false, error: 'Notification service temporarily unavailable.' });
        }
      }
    }

    // Fetch authoritative application data directly from Firestore
    let record;
    try {
      record = await fetchRequestImpl(requestId, {
        projectId: env.FIREBASE_PROJECT_ID || undefined,
        idToken,
        fetchImpl
      });
    } catch (err) {
      console.error('[send-email] Firestore fetch failed:', err.message);
      return sendJson(res, 502, { ok: false, error: 'Failed to load verification record.' });
    }

    if (!record) {
      return sendJson(res, 404, { ok: false, error: 'Verification request not found.' });
    }

    if (type === 'received') {
      if (!safeEqual(String(record.trackingCode || '').toUpperCase(), trackingCode)) {
        return sendJson(res, 403, { ok: false, error: 'Tracking code does not match this request.' });
      }
      if (record.status !== 'pending') {
        return sendJson(res, 409, {
          ok: false,
          error: 'Confirmation email can only be sent for pending applications.'
        });
      }
    } else if (record.status !== type) {
      return sendJson(res, 409, {
        ok: false,
        error: `Request status is '${record.status}', expected '${type}'.`
      });
    }

    try {
      const result = await dispatchApplicationEmails(type, record, { env, fetchImpl });
      return sendJson(res, 200, result);
    } catch (err) {
      if (err.statusCode === 422 || err.statusCode === 503) {
        return sendJson(res, err.statusCode, { ok: false, error: err.message });
      }
      console.error(`[send-email] FAILED key=${requestId}:${type}:`, err.message);
      const status = err.code === 'QUOTA_EXCEEDED' ? 429 : 502;
      return sendJson(res, status, {
        ok: false,
        error: err.code === 'QUOTA_EXCEEDED'
          ? 'Daily email sending limit reached. Please try again tomorrow.'
          : 'Failed to deliver notification email.'
      });
    }
  };
}

export function __resetRateLimitForTests() {
  limiter.reset();
}

export default createSendEmailHandler();
