// UPI Payment Gateway Client for BVC Verify
// Calls the secure server-side /api/payment proxy.
// ZERO API keys or gateway credentials are stored in frontend code.

const PAYMENT_API_ENDPOINT = '/api/payment';

export const GRAM_GATEWAY_CONFIG = {
  amount: 500, // Fixed 500 INR display amount (authoritative value enforced server-side)
  payeeName: "BVC Engineering College"
};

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
 * Opens checkout popup when available, or falls back to opening the payment URL
 */
export function openGramCheckoutPopup(paymentUrl, callbacks = {}) {
  const { onSuccess, onClose, onExpired } = callbacks;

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

  // Fallback: open in new tab/window
  const w = window.open(paymentUrl, "_blank", "width=480,height=680");
  if (!w) {
    location.href = paymentUrl;
  }
  return false;
}
