import { sanitizeField } from './http.js';

export const DEFAULT_AMOUNT_INR = 500;
export const ORDER_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

export function normalizeBaseUrl(raw) {
  try {
    const parsed = new URL(String(raw || '').trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function resolveAmountInr(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_AMOUNT_INR;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 100000) {
    return null;
  }
  return n;
}

export function redactSecret(text, secret) {
  const safe = String(text || '');
  if (!secret) return safe;
  return safe.split(secret).join('[REDACTED]');
}

export function getGatewayConfig(env = process.env) {
  const apiKey = (env.PAYMENT_GATEWAY_API_KEY || '').trim();
  const baseUrl = normalizeBaseUrl(env.PAYMENT_GATEWAY_BASE_URL || '');
  const amount = resolveAmountInr(env.PAYMENT_AMOUNT_INR);
  return { apiKey, baseUrl, amount };
}

export async function fetchGatewayJson(url, { fetchImpl = fetch, apiKey = '' } = {}) {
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

/**
 * Verifies a payment order directly against the upstream gateway using server-side credentials.
 */
export async function verifyGatewayOrder(orderId, { env = process.env, fetchImpl = fetch } = {}) {
  const { apiKey, baseUrl, amount: expectedAmount } = getGatewayConfig(env);
  if (!apiKey || !baseUrl || expectedAmount === null) {
    const err = new Error('Payment service is not configured yet.');
    err.statusCode = 503;
    throw err;
  }

  const upstreamUrl = new URL(`${baseUrl}/autoverify.php`);
  upstreamUrl.searchParams.set('api_key', apiKey);
  upstreamUrl.searchParams.set('order_id', orderId);

  const json = await fetchGatewayJson(upstreamUrl.toString(), { fetchImpl, apiKey });
  const status = String(json.data?.status || (json.status === true ? 'PAID' : 'PENDING')).toUpperCase();
  const rawAmount = json.data?.amount;
  const hasExplicitAmount =
    rawAmount !== undefined && rawAmount !== null && String(rawAmount).trim() !== '';

  let amount = expectedAmount;
  if (hasExplicitAmount) {
    const parsedAmount = Number(rawAmount);
    // Fail closed if upstream explicitly sends an invalid, zero, or negative amount
    amount = Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount : 0;
  } else if (json.status === true && status === 'PAID') {
    console.warn(`[payment] Upstream verify omitted amount for orderId=${orderId}; assuming expectedAmount.`);
  }

  const isPaid = json.status === true && status === 'PAID';

  return {
    isPaid,
    status,
    utr: sanitizeField(json.data?.utr || '', 60),
    amount,
    expectedAmount
  };
}
