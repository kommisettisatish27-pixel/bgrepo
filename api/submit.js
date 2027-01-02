import crypto from 'node:crypto';
import { verifyFirebaseIdToken } from './_lib/auth.js';
import { dispatchApplicationEmails } from './_lib/email-dispatch.js';
import { isValidEmailAddress } from './_lib/email-templates.js';
import { commitCreateDocumentsAtomic } from './_lib/firestore.js';
import {
  applyCors,
  createRateLimiter,
  getClientIp,
  parseJsonBody,
  sanitizeField,
  sendJson
} from './_lib/http.js';
import { ORDER_ID_RE, verifyGatewayOrder } from './_lib/payment-verify.js';
import {
  getFirestoreAccessToken,
  isServiceAccountConfigured
} from './_lib/service-auth.js';

const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars (exact divisor of 256 -> zero modulo bias)
const ALLOWED_BRANCHES = new Set([
  'CSE',
  'CSE (AI & ML)',
  'ECE',
  'EEE',
  'MECH',
  'CIVIL',
  'IT'
]);
const ALLOWED_TYPES = new Set(['degree', 'marks', 'backlogs', 'conduct']);
const ROLL_RE = /^[0-9]{2}[0-9A-Z]{8}$/;
const YEAR_RE = /^20[0-9]{2}$/;
const PHONE_RE = /^[6-9]\d{9}$/;

const limiter = createRateLimiter({ windowMs: 60_000, max: 15 });

function randomCode(len) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += ID_ALPHABET.charAt(bytes[i] & 31);
  }
  return out;
}

function validateSubmissionBody(body) {
  const allowedKeys = new Set([
    'orderId',
    'company',
    'hrName',
    'hrEmail',
    'hrPhone',
    'name',
    'roll',
    'branch',
    'year',
    'types'
  ]);
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, error: `Unexpected field: ${key}` };
    }
  }

  const orderId = sanitizeField(body.orderId || '', 64);
  if (!ORDER_ID_RE.test(orderId) || (orderId.startsWith('__') && orderId.endsWith('__'))) {
    return { ok: false, error: 'Invalid payment orderId format.' };
  }

  const company = sanitizeField(body.company || '', 150);
  const hrName = sanitizeField(body.hrName || '', 100);
  const hrEmail = sanitizeField(body.hrEmail || '', 120).toLowerCase();
  const rawPhone = sanitizeField(body.hrPhone || '', 20).replace(/[\s-]/g, '').replace(/^\+91/, '');
  const name = sanitizeField(body.name || '', 100);
  const roll = sanitizeField(body.roll || '', 20).toUpperCase();
  const branch = sanitizeField(body.branch || '', 50);
  const year = sanitizeField(body.year || '', 10);

  if (!company) return { ok: false, error: 'Company name is required.' };
  if (!hrName) return { ok: false, error: 'HR / requester name is required.' };
  if (!isValidEmailAddress(hrEmail)) return { ok: false, error: 'Valid email address is required.' };
  if (rawPhone && !PHONE_RE.test(rawPhone)) return { ok: false, error: 'Invalid 10-digit phone number.' };
  if (!name) return { ok: false, error: 'Student name is required.' };
  if (!ROLL_RE.test(roll)) return { ok: false, error: 'Invalid roll number format.' };
  if (!ALLOWED_BRANCHES.has(branch)) return { ok: false, error: 'Invalid branch selection.' };
  if (!YEAR_RE.test(year)) return { ok: false, error: 'Invalid year of passing.' };

  if (!Array.isArray(body.types) || body.types.length < 1 || body.types.length > 4) {
    return { ok: false, error: 'Select between 1 and 4 verification items.' };
  }
  const uniqueTypes = [];
  for (const t of body.types) {
    const clean = typeof t === 'string' ? t.trim() : '';
    if (!ALLOWED_TYPES.has(clean)) {
      return { ok: false, error: 'Invalid verification scope item.' };
    }
    if (!uniqueTypes.includes(clean)) uniqueTypes.push(clean);
  }

  return {
    ok: true,
    data: {
      orderId,
      company,
      hrName,
      hrEmail,
      hrPhone: rawPhone,
      name,
      roll,
      branch,
      year,
      types: uniqueTypes
    }
  };
}

export function createSubmitHandler({
  fetchImpl = fetch,
  verifyGatewayOrderImpl = verifyGatewayOrder,
  getAccessTokenImpl = getFirestoreAccessToken,
  commitCreateImpl = commitCreateDocumentsAtomic,
  verifyTokenImpl = verifyFirebaseIdToken,
  dispatchEmailsImpl = dispatchApplicationEmails,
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

    if (!isServiceAccountConfigured(env) && getAccessTokenImpl === getFirestoreAccessToken) {
      console.error('[submit] FIREBASE_SERVICE_ACCOUNT_JSON is not configured.');
      return sendJson(res, 503, { ok: false, error: 'Submission service is not configured yet.' });
    }

    let body;
    try {
      body = parseJsonBody(req, 4096);
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON request body.' });
    }

    const validated = validateSubmissionBody(body);
    if (!validated.ok) {
      return sendJson(res, 400, { ok: false, error: validated.error });
    }
    const input = validated.data;

    // Optional Firebase Auth binding (never trust a client-supplied UID)
    let createdByUid = '';
    const authHeader = String(req.headers?.authorization || '');
    if (authHeader) {
      const match = /^Bearer\s+(.+)$/i.exec(authHeader);
      if (!match) {
        return sendJson(res, 401, { ok: false, error: 'Invalid Authorization header.' });
      }
      try {
        const claims = await verifyTokenImpl(match[1].trim(), {
          projectId: env.FIREBASE_PROJECT_ID || undefined,
          fetchImpl
        });
        createdByUid = String(claims.sub || '');
      } catch {
        return sendJson(res, 401, { ok: false, error: 'Invalid or expired authentication token.' });
      }
    }

    // 1. Authoritative server-side payment verification
    let payment;
    try {
      payment = await verifyGatewayOrderImpl(input.orderId, { env, fetchImpl });
    } catch (err) {
      console.error('[submit] Payment verification failed:', err.message);
      return sendJson(res, err.statusCode === 503 ? 503 : 502, {
        ok: false,
        error: err.statusCode === 503
          ? 'Payment verification service is not configured yet.'
          : 'Unable to verify payment status right now.'
      });
    }

    if (!payment.isPaid || payment.amount < payment.expectedAmount) {
      return sendJson(res, 402, {
        ok: false,
        error: 'Payment has not been confirmed for this order.'
      });
    }

    // 2. Acquire least-privilege Firestore access token
    let tokenInfo;
    try {
      tokenInfo = await getAccessTokenImpl({ env, fetchImpl });
    } catch (err) {
      console.error('[submit] Service auth unavailable:', err.message);
      return sendJson(res, 503, { ok: false, error: 'Submission service temporarily unavailable.' });
    }

    const trackingCode = randomCode(10);
    const now = new Date();
    const utr = sanitizeField(payment.utr || input.orderId, 60).toUpperCase();

    // 3. Atomically commit paid_orders/{orderId} AND verification_requests/{requestId} together.
    // Zero partial state and zero unsafe timeout rollback deletes.
    let finalRequestId = null;
    let savedRecord = null;
    let commitConflict = null;

    for (let attempt = 1; attempt <= 3; attempt++) {
      const candidateId = `BVC-${randomCode(6)}`;
      const record = {
        id: candidateId,
        trackingCode,
        company: input.company,
        hrName: input.hrName,
        hrEmail: input.hrEmail,
        hrPhone: input.hrPhone,
        name: input.name,
        roll: input.roll,
        branch: input.branch,
        year: input.year,
        types: input.types,
        status: 'pending',
        utr,
        amount: payment.expectedAmount,
        paymentOrderId: input.orderId,
        createdAt: now,
        ...(createdByUid ? { createdByUid } : {})
      };

      const orderLock = {
        orderId: input.orderId,
        requestId: candidateId,
        amount: payment.expectedAmount,
        utr,
        claimedAt: now
      };

      try {
        const resCommit = await commitCreateImpl(
          [
            { collection: 'paid_orders', documentId: input.orderId, data: orderLock },
            { collection: 'verification_requests', documentId: candidateId, data: record }
          ],
          {
            projectId: tokenInfo.projectId,
            accessToken: tokenInfo.accessToken,
            fetchImpl
          }
        );

        if (resCommit.created) {
          finalRequestId = candidateId;
          savedRecord = { ...record, createdAt: now.toISOString() };
          break;
        }

        if (resCommit.conflict) {
          // If the payment order lock already exists (or message doesn't name verification_requests), stop immediately
          const msg = String(resCommit.errorMessage || '');
          if (msg.includes('verification_requests') && !msg.includes('paid_orders')) {
            commitConflict = 'request_id';
            continue;
          }
          commitConflict = 'paid_order';
          break;
        }
      } catch (err) {
        console.error('[submit] Atomic Firestore commit failed:', err.message);
        return sendJson(res, 502, {
          ok: false,
          error: 'Could not confirm saving your request right now. Please check your payment status before retrying.'
        });
      }
    }

    if (commitConflict === 'paid_order') {
      return sendJson(res, 409, {
        ok: false,
        error: 'This payment order has already been used for a verification request.'
      });
    }

    if (!savedRecord) {
      return sendJson(res, 502, {
        ok: false,
        error: 'Unable to save verification request right now. Please try again.'
      });
    }

    // 5. Server-side confirmation + authority alerts (never fails a saved paid submission)
    let emailSent = false;
    try {
      await dispatchEmailsImpl('received', savedRecord, { env, fetchImpl });
      emailSent = true;
    } catch (emailErr) {
      console.error(`[submit] Notification dispatch failed for ${finalRequestId}:`, emailErr.message);
    }

    return sendJson(res, 200, {
      ok: true,
      id: finalRequestId,
      trackingCode,
      name: savedRecord.name,
      emailSent
    });
  };
}

export function __resetRateLimitForTests() {
  limiter.reset();
}

export default createSubmitHandler();
