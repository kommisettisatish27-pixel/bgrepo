const DEFAULT_ALLOWED_ORIGINS = ['https://bvcbackgroundverifaction.vercel.app'];

export function getAllowedOrigins(env = process.env) {
  const configured = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return new Set(configured.length ? configured : DEFAULT_ALLOWED_ORIGINS);
}

/**
 * Checks whether the request Origin is allowed.
 * Localhost origins are permitted ONLY outside production (VERCEL_ENV !== 'production').
 */
export function isOriginAllowed(origin, reqHost, env = process.env) {
  if (!origin) return true;
  const cleanOrigin = origin.replace(/\/+$/, '');
  const allowed = getAllowedOrigins(env);
  if (allowed.has(cleanOrigin)) return true;

  try {
    const parsed = new URL(cleanOrigin);
    if (reqHost && parsed.host === reqHost) return true;
    const isProd = env.VERCEL_ENV === 'production';
    if (!isProd && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(payload));
}

export function applyCors(req, res, { env = process.env, methods = 'POST, OPTIONS', headers = 'Content-Type' } = {}) {
  const origin = req.headers?.origin || '';
  const reqHost = req.headers?.host || '';

  if (origin && !isOriginAllowed(origin, reqHost, env)) {
    sendJson(res, 403, { ok: false, error: 'Origin not allowed.' });
    return false;
  }

  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', headers);
  }
  return true;
}

/**
 * Parses and bounds a JSON request body, rejecting arrays, null, and oversized payloads
 * (including pre-parsed req.body objects supplied by serverless runtimes).
 */
export function parseJsonBody(req, maxBytes = 4096) {
  if (req.body === undefined || req.body === null || req.body === '') return {};

  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body, 'utf8') > maxBytes) {
      throw new Error('Request body too large.');
    }
    const parsed = JSON.parse(req.body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Request body must be a JSON object.');
    }
    return parsed;
  }

  if (typeof req.body === 'object' && !Array.isArray(req.body)) {
    const serialized = JSON.stringify(req.body);
    if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
      throw new Error('Request body too large.');
    }
    return req.body;
  }

  throw new Error('Invalid request body.');
}

/**
 * Resolves the caller's IP preferring trusted proxy headers set by Vercel.
 */
export function getClientIp(req) {
  const vercelFwd = String(req.headers?.['x-vercel-forwarded-for'] || '').split(',')[0].trim();
  if (vercelFwd) return vercelFwd;
  const realIp = String(req.headers?.['x-real-ip'] || '').trim();
  if (realIp) return realIp;
  const xff = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  if (xff) return xff;
  return req.socket?.remoteAddress || 'unknown';
}

export function createRateLimiter({ windowMs = 60_000, max = 30, maxKeys = 2000 } = {}) {
  const hits = new Map();

  function check(ip) {
    const now = Date.now();
    const entry = hits.get(ip);
    if (!entry || now - entry.windowStart > windowMs) {
      hits.set(ip, { windowStart: now, count: 1 });
      if (hits.size > maxKeys) {
        for (const [k, v] of hits.entries()) {
          if (now - v.windowStart > windowMs) hits.delete(k);
        }
        // Hard bound eviction if map is still saturated
        if (hits.size > maxKeys) {
          const firstKey = hits.keys().next().value;
          if (firstKey !== undefined) hits.delete(firstKey);
        }
      }
      return true;
    }
    entry.count += 1;
    return entry.count <= max;
  }

  function reset() {
    hits.clear();
  }

  return { check, reset };
}

export function sanitizeField(val, maxLen) {
  return String(val ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}
