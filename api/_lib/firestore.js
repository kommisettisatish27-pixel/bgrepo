import { getFirebaseProjectId } from './auth.js';

/**
 * Decodes a single Firestore REST value object into a plain JavaScript value.
 */
function decodeValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return Array.isArray(val.arrayValue?.values)
      ? val.arrayValue.values.map(decodeValue)
      : [];
  }
  if ('mapValue' in val) {
    return decodeFields(val.mapValue?.fields || {});
  }
  return null;
}

export function decodeFields(fields) {
  const out = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeValue(v);
  }
  return out;
}

/**
 * Fetches an existing verification_requests document from Firestore REST API.
 * Uses the caller's Firebase ID token when available (required for authority reads).
 */
export async function fetchVerificationRequest(
  requestId,
  { projectId = getFirebaseProjectId(), idToken = null, fetchImpl = fetch } = {}
) {
  const encodedId = encodeURIComponent(requestId);
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/verification_requests/${encodedId}`;

  const headers = {};
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Firestore read failed (${res.status}): ${errText.slice(0, 200)}`);
    }
    const doc = await res.json();
    return decodeFields(doc.fields);
  } finally {
    clearTimeout(timer);
  }
}
