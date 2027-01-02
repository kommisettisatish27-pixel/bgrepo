// UPI Payment Gateway & Submission Client for BVC Verify
// Calls the secure server-side /api/payment and /api/submit proxies.
// ZERO API keys or gateway credentials are stored in frontend code.

const PAYMENT_API_ENDPOINT = '/api/payment';
const SUBMIT_API_ENDPOINT = '/api/submit';
const CHECKOUT_SCRIPT_URL = 'https://gateway.anujbots.in/checkout.js';

export const GRAM_GATEWAY_CONFIG = {
  amount: 500, // Fixed 500 INR display amount (authoritative value enforced server-side)
  payeeName: "BVC Engineering College"
};

let checkoutScriptPromise = null;

const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

/**
 * Validates that a URL uses one of the allowed schemes.
 * When 'data-image:' is allowed, restricts data URIs strictly to base64 raster images.
 */
export function isAllowedUrl(raw, allowedSchemes = ['https:']) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const trimmed = raw.trim();
  if (/^data:/i.test(trimmed)) {
    return allowedSchemes.includes('data-image:') && DATA_IMAGE_RE.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    return allowedSchemes.includes(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Lazy-loads the checkout popup script ONLY when a user reaches the payment step
 * (keeps third-party payment JS completely off the privileged /hod portal).
 */
export function ensureCheckoutScriptLoaded() {
  if (window.GramCheckout && typeof window.GramCheckout.open === 'function') {
    return Promise.resolve(true);
  }
  if (checkoutScriptPromise) return checkoutScriptPromise;

  checkoutScriptPromise = new Promise(resolve => {
    const script = document.createElement('script');
    script.src = CHECKOUT_SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve(Boolean(window.GramCheckout && typeof window.GramCheckout.open === 'function'));
    script.onerror = () => {
      checkoutScriptPromise = null;
      resolve(false);
    };
    document.head.appendChild(script);
  });

  return checkoutScriptPromise;
}

/**
 * Creates a new payment order and dynamic UPI QR code via the server-side proxy
 */
export async function createGramPaymentOrder({ customerName, customerPhone, roll, note }) {
  const res = await fetch(PAYMENT_API_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'create',
      customerName: customerName || 'BVC Candidate',
      customerPhone: customerPhone || '',
      roll: roll || '',
      note: note || `Verification Fee - Roll ${roll || ''}`
    })
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok || !json.data) {
    throw new Error(json.error || `Payment service error (${res.status}): Please try again later.`);
  }

  return json.data;
}

/**
 * Checks verification status of a payment order via the server-side proxy
 */
export async function verifyGramPaymentOrder(orderId) {
  const res = await fetch(PAYMENT_API_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'verify',
      orderId: String(orderId || '').trim()
    })
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) {
    throw new Error(json.error || `Payment check error (${res.status}).`);
  }

  return {
    isPaid: Boolean(json.isPaid),
    status: json.status || 'PENDING',
    utr: json.utr || '',
    amount: json.amount || GRAM_GATEWAY_CONFIG.amount
  };
}

/**
 * Submits a verification request through the server-side /api/submit endpoint,
 * which authoritatively verifies payment, enforces one-time order use, saves to Firestore,
 * and dispatches confirmation + authority emails.
 */
export async function submitVerifiedOrder(payload, authUser = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (authUser && typeof authUser.getIdToken === 'function') {
    try {
      const idToken = await authUser.getIdToken();
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
    } catch (e) {
      console.warn('Could not attach auth token to submission:', e);
    }
  }

  const res = await fetch(SUBMIT_API_ENDPOINT, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      orderId: payload.orderId,
      company: payload.company,
      hrName: payload.hrName,
      hrEmail: payload.hrEmail,
      hrPhone: payload.hrPhone || '',
      name: payload.name,
      roll: payload.roll,
      branch: payload.branch,
      year: String(payload.year || ''),
      types: payload.types
    })
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) {
    throw new Error(json.error || `Submission service error (${res.status}).`);
  }

  return {
    id: json.id,
    trackingCode: json.trackingCode,
    name: json.name,
    emailSent: Boolean(json.emailSent)
  };
}

/**
 * Opens checkout popup when available, or falls back to opening the validated HTTPS payment URL
 */
export function openGramCheckoutPopup(paymentUrl, callbacks = {}) {
  const { onSuccess, onClose, onExpired } = callbacks;
  if (!isAllowedUrl(paymentUrl, ['https:'])) {
    console.warn('Blocked unsafe payment URL.');
    return false;
  }

  if (window.GramCheckout && typeof window.GramCheckout.open === "function") {
    try {
      window.GramCheckout.open({
        payment_url: paymentUrl,
        onSuccess: function (p) {
          if (onSuccess) onSuccess(p);
        },
        onExpired: function (p) {
          if (onExpired) onExpired(p);
        },
        onClose: function (p) {
          if (onClose) onClose(p);
        }
      });
      return true;
    } catch (e) {
      console.warn("Checkout popup failed, falling back to new tab:", e);
    }
  }

  // Fallback: open in new tab/window with noopener,noreferrer
  const w = window.open(paymentUrl, "_blank", "noopener,noreferrer,width=480,height=680");
  if (!w) {
    location.assign(paymentUrl);
  }
  return false;
}
