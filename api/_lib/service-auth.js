import crypto from 'node:crypto';
import { getFirebaseProjectId } from './auth.js';

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
// Least-privilege OAuth scope: Firestore documents ONLY (no Auth Admin, Storage, IAM, or Billing)
const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

let tokenCache = {
  cacheKey: null,
  accessToken: null,
  expiresAtSec: 0
};

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Redacts sensitive service-account / token strings from error messages before logging or returning.
 */
export function redactSecrets(text, secrets = []) {
  let safe = String(text || '');
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= 6) {
      safe = safe.split(s).join('[REDACTED]');
    }
  }
  return safe;
}

/**
 * Parses and strictly validates FIREBASE_SERVICE_ACCOUNT_JSON from server-side env.
 * Never logs raw credentials or private keys.
 */
export function parseServiceAccount(env = process.env) {
  const raw = String(env?.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Service account configuration is not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Service account configuration must be a JSON object.');
  }
  if (parsed.type !== 'service_account') {
    throw new Error('Invalid credential type: expected service_account.');
  }

  const expectedProjectId = (env.FIREBASE_PROJECT_ID || getFirebaseProjectId()).trim();
  const projectId = typeof parsed.project_id === 'string' ? parsed.project_id.trim() : '';
  if (!projectId || projectId !== expectedProjectId) {
    throw new Error('Service account project_id mismatch.');
  }

  const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email.trim() : '';
  if (!/^[^@\s]+@[^@\s]+\.gserviceaccount\.com$/i.test(clientEmail)) {
    throw new Error('Service account client_email is invalid.');
  }

  // Normalize escaped newlines sometimes introduced when pasting JSON into env dashboards
  const privateKey =
    typeof parsed.private_key === 'string' ? parsed.private_key.replace(/\\n/g, '\n').trim() : '';
  if (
    !privateKey.startsWith('-----BEGIN PRIVATE KEY-----') ||
    !privateKey.includes('-----END PRIVATE KEY-----')
  ) {
    throw new Error('Service account private_key format is invalid.');
  }

  // SSRF guard: only allow Google's official OAuth2 token endpoint
  const tokenUri = typeof parsed.token_uri === 'string' && parsed.token_uri.trim()
    ? parsed.token_uri.trim()
    : GOOGLE_OAUTH_TOKEN_URL;
  if (tokenUri !== GOOGLE_OAUTH_TOKEN_URL) {
    throw new Error('Service account token_uri is not allowed.');
  }

  return {
    projectId,
    clientEmail,
    privateKey,
    tokenUri,
    privateKeyId: typeof parsed.private_key_id === 'string' ? parsed.private_key_id.trim() : ''
  };
}

export function isServiceAccountConfigured(env = process.env) {
  return Boolean(String(env?.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim());
}

/**
 * Signs a short-lived RS256 JWT assertion for Google OAuth2 using Node's built-in crypto.
 * Scoped strictly to Cloud Datastore/Firestore (least privilege).
 */
export function buildServiceAccountJwt(sa, nowSec = Math.floor(Date.now() / 1000)) {
  const header = {
    alg: 'RS256',
    typ: 'JWT',
    ...(sa.privateKeyId ? { kid: sa.privateKeyId } : {})
  };
  const payload = {
    iss: sa.clientEmail,
    scope: FIRESTORE_SCOPE,
    aud: GOOGLE_OAUTH_TOKEN_URL,
    iat: nowSec,
    exp: nowSec + 3600
  };

  const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;
  const signature = crypto
    .createSign('RSA-SHA256')
    .update(signingInput)
    .end()
    .sign(sa.privateKey);

  return `${signingInput}.${base64UrlEncode(signature)}`;
}

/**
 * Obtains (and caches) a short-lived OAuth2 access token scoped strictly to Firestore.
 * Zero external dependencies, works on Firebase Spark (₹0) plan.
 */
export async function getFirestoreAccessToken({
  env = process.env,
  fetchImpl = fetch,
  nowSec = Math.floor(Date.now() / 1000),
  forceRefresh = false
} = {}) {
  const sa = parseServiceAccount(env);
  if (!sa) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not configured.');
  }

  const cacheKey = `${sa.projectId}:${sa.clientEmail}`;
  if (
    !forceRefresh &&
    tokenCache.cacheKey === cacheKey &&
    tokenCache.accessToken &&
    tokenCache.expiresAtSec > nowSec + 120
  ) {
    return { accessToken: tokenCache.accessToken, projectId: sa.projectId };
  }

  const assertion = buildServiceAccountJwt(sa, nowSec);
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion
  }).toString();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetchImpl(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: controller.signal
    });

    if (!res.ok) {
      throw new Error(`Google OAuth token exchange failed (HTTP ${res.status}).`);
    }

    const data = await res.json().catch(() => ({}));
    if (!data.access_token || typeof data.access_token !== 'string') {
      throw new Error('Google OAuth response did not include an access token.');
    }

    const expiresIn = Number(data.expires_in) > 0 ? Math.min(Number(data.expires_in), 3600) : 3600;
    tokenCache = {
      cacheKey,
      accessToken: data.access_token,
      expiresAtSec: nowSec + expiresIn
    };

    return { accessToken: data.access_token, projectId: sa.projectId };
  } catch (err) {
    throw new Error(
      redactSecrets(err?.message || 'Service account token exchange failed.', [
        sa.privateKey,
        sa.clientEmail,
        assertion
      ])
    );
  } finally {
    clearTimeout(timer);
  }
}

export function __resetServiceTokenCacheForTests() {
  tokenCache = { cacheKey: null, accessToken: null, expiresAtSec: 0 };
}
