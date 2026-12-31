import crypto from 'node:crypto';

const DEFAULT_PROJECT_ID = 'bvccollege-odalarevu';
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

export const PRINCIPAL_EMAIL = 'principal@bvcgroup.in';
export const PLACEMENT_EMAIL = 'tpo.bvce@bvcgroup.in';
export const PLACEMENT_HEAD_EMAIL = 'head_cra@bvcgroup.in';
export const EXAM_CELL_EMAIL = 'ce.bvce@bvcgroup.in';

// Additional notification-only recipients (receive the same new-submission alerts, NO /hod login rights)
export const NOTIFICATION_COPY_RECIPIENTS = Object.freeze([
  { key: 'coordinator', role: 'Portal Coordinator', email: 'vkola306@gmail.com' }
]);

export const HOD_EMAIL_BY_BRANCH = Object.freeze({
  'CSE': 'hodcse.bvce@bvcgroup.in',
  'CSE (AI & ML)': 'hod.aiml@bvcgroup.in',
  'ECE': 'hod.ece@bvcgroup.in',
  'EEE': 'hod.eee@bvcgroup.in',
  'MECH': 'hod.mech@bvcgroup.in',
  'CIVIL': 'hod.civil@bvcgroup.in',
  'IT': 'hod.it@bvcgroup.in'
});

// Strict allowlist of official college authority emails (must match firestore.rules & js/firebase.js)
export const AUTHORITY_EMAILS = Object.freeze(
  new Set([
    PRINCIPAL_EMAIL,
    PLACEMENT_EMAIL,
    PLACEMENT_HEAD_EMAIL,
    EXAM_CELL_EMAIL,
    ...Object.values(HOD_EMAIL_BY_BRANCH)
  ])
);

/**
 * Returns the server-side recipients notified on every new paid submission:
 *   1. Department HOD (for the candidate's branch; defaults to CSE HOD if branch is unlisted)
 *   2. Principal
 *   3. Placement Cell (TPO & CRA Head)
 *   4. Examination Cell (CoE)
 *   5. Additional notification-only copy recipients (e.g. coordinator)
 */
export function getAuthorityRecipientsForBranch(branch) {
  const cleanBranch = typeof branch === 'string' && branch.trim() ? branch.trim() : 'CSE';
  const hodEmail = HOD_EMAIL_BY_BRANCH[cleanBranch] || HOD_EMAIL_BY_BRANCH['CSE'];
  return [
    { key: 'hod', role: `HOD (${cleanBranch})`, email: hodEmail },
    { key: 'principal', role: 'Principal', email: PRINCIPAL_EMAIL },
    { key: 'placement', role: 'Placement Cell (TPO)', email: PLACEMENT_EMAIL },
    { key: 'placement_head', role: 'Placement Cell (CRA Head)', email: PLACEMENT_HEAD_EMAIL },
    { key: 'exam_cell', role: 'Examination Cell (CoE)', email: EXAM_CELL_EMAIL },
    ...NOTIFICATION_COPY_RECIPIENTS
  ];
}

let certCache = {
  certs: null,
  expiresAt: 0
};

export function getFirebaseProjectId() {
  return (process.env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID).trim();
}

export function isAllowlistedAuthorityEmail(email) {
  if (typeof email !== 'string') return false;
  return AUTHORITY_EMAILS.has(email.trim().toLowerCase());
}

/**
 * Constant-time string comparison to avoid timing attacks on secrets/tracking codes.
 */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

function parseMaxAgeSeconds(cacheControlHeader) {
  if (!cacheControlHeader) return 3600;
  const match = /max-age=(\d+)/i.exec(cacheControlHeader);
  return match ? Math.max(60, Number(match[1])) : 3600;
}

async function fetchGoogleCerts({ forceRefresh = false, fetchImpl = fetch } = {}) {
  const now = Date.now();
  if (!forceRefresh && certCache.certs && certCache.expiresAt > now) {
    return certCache.certs;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchImpl(GOOGLE_CERTS_URL, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Failed to fetch Firebase public certificates (${res.status})`);
    }
    const certs = await res.json();
    const maxAgeSec = parseMaxAgeSeconds(res.headers.get('cache-control'));
    certCache = {
      certs,
      expiresAt: now + maxAgeSec * 1000
    };
    return certs;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verifies a Firebase Auth ID token cryptographically using Google's x509 public certs.
 * Zero external dependencies and requires no Firebase Admin SDK / service account key.
 */
export async function verifyFirebaseIdToken(
  token,
  { projectId = getFirebaseProjectId(), fetchImpl = fetch, certsOverride = null, nowSec = Math.floor(Date.now() / 1000) } = {}
) {
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('Missing Firebase ID token.');
  }
  const parts = token.trim().split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
  } catch {
    throw new Error('Invalid Firebase ID token encoding.');
  }

  if (header?.alg !== 'RS256' || typeof header?.kid !== 'string' || !header.kid) {
    throw new Error('Unsupported Firebase ID token algorithm or key.');
  }

  let certPem;
  if (certsOverride) {
    certPem = certsOverride[header.kid];
  } else {
    let certs = await fetchGoogleCerts({ fetchImpl });
    certPem = certs[header.kid];
    if (!certPem) {
      certs = await fetchGoogleCerts({ forceRefresh: true, fetchImpl });
      certPem = certs[header.kid];
    }
  }

  if (!certPem) {
    throw new Error('Firebase signing certificate not found for token.');
  }

  const signedContent = `${headerB64}.${payloadB64}`;
  const signature = base64UrlDecode(sigB64);
  const isValidSignature = crypto
    .createVerify('RSA-SHA256')
    .update(signedContent)
    .end()
    .verify(certPem, signature);

  if (!isValidSignature) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (payload.aud !== projectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (typeof payload.sub !== 'string' || !payload.sub) {
    throw new Error('Firebase ID token missing subject.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 60) {
    throw new Error('Firebase ID token issued-at time is invalid.');
  }
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 60) {
    throw new Error('Firebase ID token auth_time is invalid.');
  }

  return payload;
}

export function __resetCertCacheForTests() {
  certCache = { certs: null, expiresAt: 0 };
}
