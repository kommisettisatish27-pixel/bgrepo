const DEFAULT_ALLOWED_ORIGINS = ['https://bvcbackgroundverifaction.vercel.app'];
const DEFAULT_AMOUNT_INR = 500;
const ORDER_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

// Best-effort per-instance limiter (sized generously to allow 3s payment status polling)
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 60;
const ipHits = new Map();

function getAllowedOrigins(env) {
  const configured = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return new Set(configured.length ? configured : DEFAULT_ALLOWED_ORIGINS);
}

function isOriginAllowed(origin, reqHost, env) {
  if (!origin) return true;
  const cleanOrigin = origin.replace(/\/+$/, '');
  const allowed = getAllowedOrigins(env);
  if (allowed.has(cleanOrigin)) return true;

  try {
    const parsed = new URL(cleanOrigin);
    if (reqHost && parsed.host === reqHost) return true;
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

function normalizeBaseUrl(raw) {
  try {
    const parsed = new URL(String(raw || '').trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function resolveAmountInr(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_AMOUNT_INR;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 100000) {
    return null;
  }
  return n;
}

function sanitizeField(val, maxLen) {
  return String(val ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function redactSecret(text, secret) {
  const safe = String(text || '');
  if (!secret) return safe;
  return safe.split(secret).join('[REDACTED]');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function fetchGatewayJson(url, { fetchImpl, apiKey }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`Payment service returned HTTP ${response.status}.`);
    }
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('Payment service returned an invalid response.');
    }
  } catch (err) {
    throw new Error(redactSecret(err?.message || 'Payment request failed.', apiKey));
  } finally {
    clearTimeout(timer);
  }
}

export function createPaymentHandler({
  fetchImpl = fetch,
  getEnv = () => process.env
} = {}) {
  return async function handler(req, res) {
    const env = getEnv();
    const origin = req.headers?.origin || '';
    const reqHost = req.headers?.host || '';

    if (origin && !isOriginAllowed(origin, reqHost, env)) {
      return sendJson(res, 403, { ok: false, error: 'Origin not allowed.' });
    }

    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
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

    const apiKey = (env.PAYMENT_GATEWAY_API_KEY || '').trim();
    const baseUrl = normalizeBaseUrl(env.PAYMENT_GATEWAY_BASE_URL || '');
    const amount = resolveAmountInr(env.PAYMENT_AMOUNT_INR);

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
      body = parseJsonBody(req);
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
          const safeMsg = redactSecret(json.message || 'Failed to initiate UPI payment session.', apiKey);
          return sendJson(res, 502, { ok: false, error: safeMsg });
        }
        return sendJson(res, 200, {
          ok: true,
          data: {
            ...json.data,
            amount: json.data.amount || amount
          }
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

      const upstreamUrl = new URL(`${baseUrl}/autoverify.php`);
      upstreamUrl.searchParams.set('api_key', apiKey);
      upstreamUrl.searchParams.set('order_id', orderId);

      try {
        const json = await fetchGatewayJson(upstreamUrl.toString(), { fetchImpl, apiKey });
        const status = String(json.data?.status || (json.status === true ? 'PAID' : 'PENDING')).toUpperCase();
        const isPaid = json.status === true && status === 'PAID';
        return sendJson(res, 200, {
          ok: true,
          isPaid,
          status,
          utr: sanitizeField(json.data?.utr || '', 60),
          amount: Number(json.data?.amount) || amount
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
  ipHits.clear();
}

export default createPaymentHandler();
