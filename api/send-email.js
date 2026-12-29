import {
  getAuthorityRecipientsForBranch,
  isAllowlistedAuthorityEmail,
  safeEqual,
  verifyFirebaseIdToken
} from './_lib/auth.js';
import { fetchVerificationRequest } from './_lib/firestore.js';
import {
  buildAuthorityAlertEmail,
  buildNotificationEmail,
  isValidEmailAddress
} from './_lib/email-templates.js';

const ALLOWED_EMAIL_TYPES = new Set(['received', 'approved', 'rejected']);
const REQUEST_ID_RE = /^[A-Z0-9_-]{4,32}$/;
const TRACKING_CODE_RE = /^[A-Z0-9]{4,64}$/;
const DEFAULT_ALLOWED_ORIGINS = ['https://bvcbackgroundverifaction.vercel.app'];

// Basic per-instance burst limiter (best-effort on serverless; hard guardrails are auth, trackingCode, dedup, and Gmail quota)
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 15;
const ipHits = new Map();

function getAllowedOrigins() {
  const configured = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return new Set(configured.length ? configured : DEFAULT_ALLOWED_ORIGINS);
}

function isOriginAllowed(origin, reqHost) {
  if (!origin) return true; // Non-browser / same-origin requests without Origin header
  const cleanOrigin = origin.replace(/\/+$/, '');
  const allowed = getAllowedOrigins();
  if (allowed.has(cleanOrigin)) return true;

  try {
    const parsed = new URL(cleanOrigin);
    // Allow exact same host (supports Vercel preview deployments on *.vercel.app)
    if (reqHost && parsed.host === reqHost) return true;
    // Allow localhost for local testing
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
  } catch {
    return false;
  }
  return false;
}

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = ipHits.get(ip);
  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    ipHits.set(ip, { windowStart: now, count: 1 });
    if (ipHits.size > 1000) {
      for (const [k, v] of ipHits.entries()) {
        if (now - v.windowStart > RATE_WINDOW_MS) ipHits.delete(k);
      }
    }
    return true;
  }
  entry.count += 1;
  return entry.count <= RATE_MAX_REQUESTS;
}

function parseJsonBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    if (req.body.length > 2048) throw new Error('Request body too large.');
    return JSON.parse(req.body);
  }
  throw new Error('Invalid request body.');
}

function isValidAppsScriptUrl(raw) {
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'script.google.com' &&
      parsed.pathname.startsWith('/macros/s/') &&
      parsed.pathname.endsWith('/exec')
    );
  } catch {
    return false;
  }
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function callAppsScriptRelay(webhookUrl, payload, { fetchImpl = fetch } = {}) {
  let lastError = null;

  // Retry once on transient network / 5xx errors; Apps Script deduplicates safely via idempotencyKey
  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetchImpl(webhookUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`Email relay HTTP ${response.status}: ${text.slice(0, 150)}`);
      }

      const text = await response.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('Email relay returned invalid JSON response.');
      }

      if (!data.ok) {
        const err = new Error(data.error || 'Email relay rejected request.');
        err.code = data.code || 'RELAY_ERROR';
        err.permanent = data.code === 'QUOTA_EXCEEDED' || data.code === 'UNAUTHORIZED' || data.code === 'BAD_REQUEST';
        throw err;
      }

      return data;
    } catch (err) {
      lastError = err;
      if (err.permanent || attempt === 2) {
        throw err;
      }
      await new Promise(r => setTimeout(r, 400));
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

/**
 * Dependency-injectable handler factory (simplifies unit testing without touching production behavior).
 */
export function createSendEmailHandler({
  fetchImpl = fetch,
  verifyTokenImpl = verifyFirebaseIdToken,
  fetchRequestImpl = fetchVerificationRequest,
  getEnv = () => process.env
} = {}) {
  return async function handler(req, res) {
    const env = getEnv();
    const origin = req.headers?.origin || '';
    const reqHost = req.headers?.host || '';

    if (origin && !isOriginAllowed(origin, reqHost)) {
      return sendJson(res, 403, { ok: false, error: 'Origin not allowed.' });
    }

    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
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

    const clientIp =
      String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim() ||
      req.socket?.remoteAddress ||
      'unknown';
    if (!checkRateLimit(clientIp)) {
      return sendJson(res, 429, { ok: false, error: 'Too many requests. Please try again shortly.' });
    }

    const webhookUrl = (env.APPS_SCRIPT_WEBHOOK_URL || '').trim();
    const webhookSecret = (env.EMAIL_WEBHOOK_SECRET || '').trim();
    if (!webhookUrl || !webhookSecret || webhookSecret.length < 24) {
      console.error('[send-email] Missing or weak APPS_SCRIPT_WEBHOOK_URL / EMAIL_WEBHOOK_SECRET.');
      return sendJson(res, 503, {
        ok: false,
        error: 'Email notification service is not configured yet.'
      });
    }
    if (!isValidAppsScriptUrl(webhookUrl)) {
      console.error('[send-email] Invalid APPS_SCRIPT_WEBHOOK_URL.');
      return sendJson(res, 503, {
        ok: false,
        error: 'Email notification service URL is invalid.'
      });
    }

    let body;
    try {
      body = parseJsonBody(req);
    } catch (err) {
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
    } else if (!TRACKING_CODE_RE.test(trackingCode)) {
      return sendJson(res, 400, { ok: false, error: 'Valid trackingCode is required for application confirmation.' });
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
        return sendJson(res, 409, { ok: false, error: 'Confirmation email can only be sent for pending applications.' });
      }
    } else if (record.status !== type) {
      return sendJson(res, 409, {
        ok: false,
        error: `Request status is '${record.status}', expected '${type}'.`
      });
    }

    if (!isValidEmailAddress(record.hrEmail)) {
      return sendJson(res, 422, { ok: false, error: 'Application has an invalid HR email address.' });
    }

    // Build branded HTML + plain-text email strictly from Firestore data
    let email;
    try {
      email = buildNotificationEmail(type, record, { siteUrl: env.SITE_URL });
    } catch (err) {
      return sendJson(res, 422, { ok: false, error: err.message });
    }

    const idempotencyKey = `${requestId}:${type}`;

    try {
      const relayRes = await callAppsScriptRelay(
        webhookUrl,
        {
          secret: webhookSecret,
          idempotencyKey,
          requestId,
          type,
          to: email.to,
          subject: email.subject,
          htmlBody: email.htmlBody,
          textBody: email.textBody,
          meta: {
            roll: String(record.roll || ''),
            company: String(record.company || ''),
            decidedBy: String(record.decidedBy || '')
          }
        },
        { fetchImpl }
      );

      console.info(
        `[send-email] ${relayRes.duplicate ? 'DUPLICATE_SKIPPED' : 'SENT'} key=${idempotencyKey}`
      );

      // For new paid applications, also notify Department HOD, Principal, and Placement Cell sequentially
      // (sequential calls avoid LockService contention in Apps Script and log/dedup each recipient cleanly)
      let authorities = null;
      if (type === 'received') {
        const recipients = getAuthorityRecipientsForBranch(record.branch);
        authorities = { sent: 0, duplicates: 0, failed: 0 };
        const submitterLower = email.to.toLowerCase();

        for (const recipient of recipients) {
          if (recipient.email.toLowerCase() === submitterLower) {
            authorities.duplicates += 1;
            continue;
          }
          const authKey = `${requestId}:received:authority:${recipient.key}`;
          try {
            const authEmail = buildAuthorityAlertEmail(record, recipient, { siteUrl: env.SITE_URL });
            const authRelayRes = await callAppsScriptRelay(
              webhookUrl,
              {
                secret: webhookSecret,
                idempotencyKey: authKey,
                requestId,
                type: 'received',
                to: authEmail.to,
                subject: authEmail.subject,
                htmlBody: authEmail.htmlBody,
                textBody: authEmail.textBody,
                meta: {
                  roll: String(record.roll || ''),
                  company: String(record.company || ''),
                  decidedBy: recipient.role
                }
              },
              { fetchImpl }
            );
            if (authRelayRes.duplicate) {
              authorities.duplicates += 1;
              console.info(`[send-email] DUPLICATE_SKIPPED key=${authKey}`);
            } else {
              authorities.sent += 1;
              console.info(`[send-email] SENT key=${authKey}`);
            }
          } catch (authErr) {
            authorities.failed += 1;
            console.error(`[send-email] FAILED key=${authKey}:`, authErr.message);
          }
        }
      }

      return sendJson(res, 200, {
        ok: true,
        duplicate: Boolean(relayRes.duplicate),
        idempotencyKey,
        ...(authorities ? { authorities } : {})
      });
    } catch (err) {
      console.error(`[send-email] FAILED key=${idempotencyKey}:`, err.message);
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
  ipHits.clear();
}

export default createSendEmailHandler();
