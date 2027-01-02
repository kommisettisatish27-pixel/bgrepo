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
 * Encodes a plain JS value into Firestore REST value format.
 */
export function encodeValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(encodeValue) } };
  }
  if (typeof val === 'object') {
    return { mapValue: { fields: encodeFields(val) } };
  }
  return { stringValue: String(val) };
}

export function encodeFields(obj) {
  const fields = {};
  if (!obj || typeof obj !== 'object') return fields;
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = encodeValue(v);
    }
  }
  return fields;
}

/**
 * Fetches an existing verification_requests document from Firestore REST API.
 * Uses the caller's Firebase ID token or a least-privilege service account access token.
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
      throw new Error(`Firestore read failed (HTTP ${res.status}).`);
    }
    const doc = await res.json();
    return decodeFields(doc.fields);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Atomically writes multiple documents in a SINGLE Firestore REST :commit request,
 * each guarded by `currentDocument: { exists: false }`.
 * Either ALL writes succeed together, or NONE are applied (zero partial state,
 * zero unsafe timeout rollback deletes).
 */
export async function commitCreateDocumentsAtomic(
  writesSpec,
  { projectId = getFirebaseProjectId(), accessToken, fetchImpl = fetch } = {}
) {
  if (!accessToken) {
    throw new Error('Service account access token is required for atomic commit.');
  }
  const basePath = `projects/${projectId}/databases/(default)/documents`;
  const url = `https://firestore.googleapis.com/v1/${basePath}:commit`;

  const writes = writesSpec.map(({ collection, documentId, data }) => ({
    update: {
      name: `${basePath}/${collection}/${documentId}`,
      fields: encodeFields(data)
    },
    currentDocument: { exists: false }
  }));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ writes }),
      signal: controller.signal
    });

    if (res.status === 409 || res.status === 400) {
      const errBody = await res.json().catch(() => ({}));
      const errMsg = String(errBody?.error?.message || '');
      const statusText = String(errBody?.error?.status || '');
      if (res.status === 409 || statusText === 'ALREADY_EXISTS' || /already exists/i.test(errMsg)) {
        return { created: false, conflict: true, errorMessage: errMsg };
      }
      throw new Error(`Firestore commit rejected (HTTP ${res.status}).`);
    }

    if (!res.ok) {
      throw new Error(`Firestore commit failed (HTTP ${res.status}).`);
    }
    return { created: true, conflict: false };
  } finally {
    clearTimeout(timer);
  }
}
