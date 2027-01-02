import {
  applyCors,
  createRateLimiter,
  getClientIp,
  parseJsonBody,
  sanitizeField,
  sendJson
} from './_lib/http.js';
import {
  ORDER_ID_RE,
  fetchGatewayJson,
  getGatewayConfig,
  redactSecret,
  verifyGatewayOrder
} from './_lib/payment-verify.js';

// Best-effort per-instance limiter (sized generously to allow 3s payment status polling)
const limiter = createRateLimiter({ windowMs: 60_000, max: 60 });

const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

function safeUrl(raw, allowedSchemes) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const trimmed = raw.trim();
  if (/^data:/i.test(trimmed)) {
    return allowedSchemes.includes('data-image:') && DATA_IMAGE_RE.test(trimmed) ? trimmed : '';
  }
  try {
    const parsed = new URL(trimmed);
    if (allowedSchemes.includes(parsed.protocol.toLowerCase())) {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function sanitizeCreateResponse(raw, fallbackAmount) {
  const safeIntent = {};
  if (raw.intent && typeof raw.intent === 'object') {
    const deepSchemes = ['https:', 'upi:', 'phonepe:', 'paytmmp:', 'tez:', 'gpay:'];
    for (const k of ['phonepe', 'paytm', 'gpay']) {
      const cleaned = safeUrl(raw.intent[k], deepSchemes);
      if (cleaned) safeIntent[k] = cleaned;
    }
  }

  const validSecondsNum = Number(raw.valid_seconds);
  const validSeconds =
    Number.isFinite(validSecondsNum) && validSecondsNum > 0
      ? Math.min(Math.floor(validSecondsNum), 3600)
      : 300;

  return {
    order_id: sanitizeField(raw.order_id || '', 64),
    payment_url: safeUrl(raw.payment_url, ['https:']),
    qr_url: safeUrl(raw.qr_url, ['https:', 'data-image:']),
    upi_id: sanitizeField(raw.upi_id || '', 120),
    intent: safeIntent,
    valid_seconds: validSeconds,
    amount: fallbackAmount
  };
}

export function createPaymentHandler({
  fetchImpl = fetch,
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

    const { apiKey, baseUrl, amount } = getGatewayConfig(env);
    if (!apiKey || !baseUrl) {
      console.error('[payment] Missing or invalid PAYMENT_GATEWAY_API_KEY / PAYMENT_GATEWAY_BASE_URL.');
      return sendJson(res, 503, {
        ok: false,
        error: 'Payment service is not configured yet.'
      });
    }
    if (amount === null) {
      console.error('[payment] Invalid PAYMENT_AMOUNT_INR configuration.');
      return sendJson(res, 503, {
        ok: false,
        error: 'Payment amount configuration is invalid.'
      });
    }

    let body;
    try {
      body = parseJsonBody(req, 2048);
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON request body.' });
    }

    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';

    if (action === 'create') {
      const allowedKeys = new Set(['action', 'customerName', 'customerPhone', 'roll', 'note']);
      for (const k of Object.keys(body)) {
        if (!allowedKeys.has(k)) {
          return sendJson(res, 400, { ok: false, error: `Unexpected field: ${k}` });
        }
      }

      const customerName = sanitizeField(body.customerName || 'BVC Candidate', 100);
      const customerPhone = sanitizeField(body.customerPhone || '', 20).replace(/[^0-9+\-\s]/g, '');
      const roll = sanitizeField(body.roll || '', 20).toUpperCase();
      const note = sanitizeField(body.note || `Verification Fee - Roll ${roll}`, 120);

      const upstreamUrl = new URL(`${baseUrl}/autoqr.php`);
      upstreamUrl.searchParams.set('api_key', apiKey);
      upstreamUrl.searchParams.set('amount', String(amount));
      upstreamUrl.searchParams.set('customer_name', customerName);
      upstreamUrl.searchParams.set('customer_phone', customerPhone);
      upstreamUrl.searchParams.set('note', note);

      try {
        const json = await fetchGatewayJson(upstreamUrl.toString(), { fetchImpl, apiKey });
        if (json.status !== 'success' || !json.data) {
          const safeMsg = redactSecret(
            String(json.message || 'Failed to initiate UPI payment session.').slice(0, 160),
            apiKey
          );
          return sendJson(res, 502, { ok: false, error: safeMsg });
        }
        return sendJson(res, 200, {
          ok: true,
          data: sanitizeCreateResponse(json.data, amount)
        });
      } catch (err) {
        console.error('[payment] Order creation failed:', redactSecret(err.message, apiKey));
        return sendJson(res, 502, {
          ok: false,
          error: 'Unable to initiate UPI payment right now. Please try again.'
        });
      }
    }

    if (action === 'verify') {
      const allowedKeys = new Set(['action', 'orderId']);
      for (const k of Object.keys(body)) {
        if (!allowedKeys.has(k)) {
          return sendJson(res, 400, { ok: false, error: `Unexpected field: ${k}` });
        }
      }

      const orderId = sanitizeField(body.orderId || '', 64);
      if (!ORDER_ID_RE.test(orderId)) {
        return sendJson(res, 400, { ok: false, error: 'Invalid orderId format.' });
      }

      try {
        const result = await verifyGatewayOrder(orderId, { env, fetchImpl });
        return sendJson(res, 200, {
          ok: true,
          isPaid: result.isPaid,
          status: result.status,
          utr: result.utr,
          amount: result.amount
        });
      } catch (err) {
        console.error('[payment] Order verification failed:', redactSecret(err.message, apiKey));
        return sendJson(res, 502, {
          ok: false,
          error: 'Unable to verify payment status right now.'
        });
      }
    }

    return sendJson(res, 400, { ok: false, error: 'Invalid payment action.' });
  };
}

export function __resetRateLimitForTests() {
  limiter.reset();
}

export default createPaymentHandler();
