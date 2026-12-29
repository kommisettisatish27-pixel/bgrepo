// Client helper for BVC Verify server-side email notifications.
// Contains ZERO secrets, ZERO API keys, and never sends recipient emails or HTML from the browser.

const EMAIL_API_ENDPOINT = '/api/send-email';
const REQUEST_TIMEOUT_MS = 12000;

async function postEmailEvent(payload, idToken = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(EMAIL_API_ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `Notification service returned HTTP ${res.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Triggers "Application Received" email right after a verification request is saved in Firestore.
 */
export async function notifyApplicationReceived(requestId, trackingCode) {
  return postEmailEvent({
    type: 'received',
    requestId,
    trackingCode
  });
}

/**
 * Triggers "Application Approved" or "Application Rejected" email after HOD decision is saved in Firestore.
 * Requires the signed-in verified authority's Firebase ID token.
 */
export async function notifyApplicationDecision(type, requestId, authUser) {
  if (type !== 'approved' && type !== 'rejected') {
    throw new Error('Invalid decision notification type.');
  }
  if (!authUser) {
    throw new Error('Authority sign-in required to send decision notification.');
  }
  const idToken = await authUser.getIdToken();
  return postEmailEvent({ type, requestId }, idToken);
}
