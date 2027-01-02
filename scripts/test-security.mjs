import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

import {
  parseServiceAccount,
  buildServiceAccountJwt,
  getFirestoreAccessToken,
  redactSecrets,
  __resetServiceTokenCacheForTests
} from '../api/_lib/service-auth.js';
import { isOriginAllowed, parseJsonBody } from '../api/_lib/http.js';
import { createPaymentHandler, __resetRateLimitForTests as resetPayLimit } from '../api/payment.js';
import { createTrackHandler, __resetRateLimitForTests as resetTrackLimit } from '../api/track.js';
import { createSubmitHandler, __resetRateLimitForTests as resetSubmitLimit } from '../api/submit.js';
import { verifyGatewayOrder } from '../api/_lib/payment-verify.js';
import { commitCreateDocumentsAtomic } from '../api/_lib/firestore.js';
import { isAllowedUrl } from '../js/gateway.js';

function mockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: '',
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    end(chunk = '') {
      this.body = chunk;
    },
    json() {
      return JSON.parse(this.body || '{}');
    }
  };
}

// Generate an ephemeral RSA key pair strictly for local unit testing
const { privateKey: TEST_PRIVATE_KEY } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
});

const TEST_SA = {
  type: 'service_account',
  project_id: 'bvccollege-odalarevu',
  private_key_id: 'test-key-id',
  private_key: TEST_PRIVATE_KEY,
  client_email: 'bvc-verify-api@bvccollege-odalarevu.iam.gserviceaccount.com',
  token_uri: 'https://oauth2.googleapis.com/token'
};

test('service-auth enforces least-privilege scope, project match, and SSRF token_uri guard', async () => {
  __resetServiceTokenCacheForTests();

  // Valid parse + datastore-only scope in JWT assertion
  const env = {
    FIREBASE_PROJECT_ID: 'bvccollege-odalarevu',
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(TEST_SA)
  };
  const sa = parseServiceAccount(env);
  const jwt = buildServiceAccountJwt(sa, 1700000000);
  const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(payload.scope, 'https://www.googleapis.com/auth/datastore');
  assert.equal(payload.exp - payload.iat, 3600);
  assert.equal(payload.aud, 'https://oauth2.googleapis.com/token');

  // Reject wrong project_id
  assert.throws(() =>
    parseServiceAccount({
      FIREBASE_PROJECT_ID: 'bvccollege-odalarevu',
      FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ ...TEST_SA, project_id: 'other-project' })
    })
  );

  // Reject non-Google token_uri (SSRF guard)
  assert.throws(() =>
    parseServiceAccount({
      FIREBASE_PROJECT_ID: 'bvccollege-odalarevu',
      FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ ...TEST_SA, token_uri: 'https://evil.example/token' })
    })
  );

  // Redacts private key on token exchange failure
  await assert.rejects(
    () =>
      getFirestoreAccessToken({
        env,
        fetchImpl: async () => {
          throw new Error(`Boom ${TEST_PRIVATE_KEY}`);
        }
      }),
    err => {
      assert.doesNotMatch(err.message, /BEGIN PRIVATE KEY/);
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    }
  );
  assert.equal(redactSecrets('key=SECRET123456', ['SECRET123456']), 'key=[REDACTED]');
});

test('CORS blocks localhost in production and parseJsonBody rejects arrays/oversized objects', () => {
  const prodEnv = {
    VERCEL_ENV: 'production',
    ALLOWED_ORIGINS: 'https://bvcbackgroundverifaction.vercel.app'
  };
  assert.equal(
    isOriginAllowed('http://localhost:3000', 'bvcbackgroundverifaction.vercel.app', prodEnv),
    false
  );
  assert.equal(
    isOriginAllowed('http://127.0.0.1:8080', 'bvcbackgroundverifaction.vercel.app', prodEnv),
    false
  );
  assert.equal(
    isOriginAllowed('https://bvcbackgroundverifaction.vercel.app', 'bvcbackgroundverifaction.vercel.app', prodEnv),
    true
  );

  const devEnv = { ...prodEnv, VERCEL_ENV: 'preview' };
  assert.equal(isOriginAllowed('http://localhost:3000', 'preview.vercel.app', devEnv), true);

  assert.throws(() => parseJsonBody({ body: ['a', 'b'] }, 1024));
  assert.throws(() => parseJsonBody({ body: { big: 'x'.repeat(2000) } }, 1024));
});

test('Payment API allowlists create response fields and neutralizes unsafe URLs', async () => {
  resetPayLimit();
  const handler = createPaymentHandler({
    getEnv: () => ({
      PAYMENT_GATEWAY_API_KEY: 'TEST_KEY_123456789',
      PAYMENT_GATEWAY_BASE_URL: 'https://pay.example.test',
      PAYMENT_AMOUNT_INR: '500',
      VERCEL_ENV: 'production',
      ALLOWED_ORIGINS: 'https://bvcbackgroundverifaction.vercel.app'
    }),
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          status: 'success',
          data: {
            order_id: 'ORD999',
            payment_url: 'javascript:alert(1)',
            qr_url: 'https://pay.example.test/qr/ORD999.png',
            upi_id: 'college@upi',
            intent: {
              phonepe: 'phonepe://pay?pa=college@upi',
              paytm: 'javascript:alert(2)'
            },
            internal_secret_leak: 'SHOULD_NOT_PASS_THROUGH',
            valid_seconds: 999999
          }
        }),
        { status: 200 }
      )
  });

  const res = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { origin: 'https://bvcbackgroundverifaction.vercel.app' },
      body: { action: 'create', customerName: 'Test', roll: '22221A0501' }
    },
    res
  );
  assert.equal(res.statusCode, 200);
  const data = res.json().data;
  assert.equal(data.payment_url, '');
  assert.equal(data.intent.paytm, undefined);
  assert.equal(data.intent.phonepe, 'phonepe://pay?pa=college@upi');
  assert.equal(data.internal_secret_leak, undefined);
  assert.equal(data.valid_seconds, 3600);

  assert.equal(isAllowedUrl('javascript:alert(1)', ['https:']), false);
  assert.equal(isAllowedUrl('https://pay.example.test/ok', ['https:']), true);
  assert.equal(isAllowedUrl('data:image/svg+xml;base64,PHN2Zz4=', ['https:', 'data-image:']), false);
  assert.equal(isAllowedUrl('data:image/png;base64,iVBORw0KGgo=', ['https:', 'data-image:']), true);
});

test('/api/track enforces constant-time trackingCode and strips private HR/payment PII', async () => {
  resetTrackLimit();
  const handler = createTrackHandler({
    getEnv: () => ({
      VERCEL_ENV: 'production',
      ALLOWED_ORIGINS: 'https://bvcbackgroundverifaction.vercel.app',
      FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(TEST_SA)
    }),
    getAccessTokenImpl: async () => ({ accessToken: 'tok', projectId: 'bvccollege-odalarevu' }),
    fetchRequestImpl: async id => {
      if (id !== 'BVC-ABC123') return null;
      return {
        id: 'BVC-ABC123',
        trackingCode: 'SECRET1234',
        company: 'Infosys',
        hrName: 'Priya',
        hrEmail: 'priya@infosys.com',
        hrPhone: '9876543210',
        utr: '412345678901',
        paymentOrderId: 'ORD_123',
        name: 'Student Name',
        roll: '22221A0501',
        branch: 'CSE',
        year: '2026',
        types: ['degree'],
        status: 'approved',
        remark: 'Verified',
        decidedBy: 'HOD CSE',
        decidedAt: '2027-01-01T10:00:00.000Z'
      };
    }
  });

  // Wrong code -> 404 (same message as missing ID)
  const rBad = mockRes();
  await handler(
    { method: 'POST', headers: {}, body: { requestId: 'BVC-ABC123', trackingCode: 'WRONG12345' } },
    rBad
  );
  assert.equal(rBad.statusCode, 404);

  // Valid code -> 200 without PII/trackingCode/UTR
  const rOk = mockRes();
  await handler(
    { method: 'POST', headers: {}, body: { requestId: 'BVC-ABC123', trackingCode: 'SECRET1234' } },
    rOk
  );
  assert.equal(rOk.statusCode, 200);
  const d = rOk.json().data;
  assert.equal(d.name, 'Student Name');
  assert.equal(d.trackingCode, undefined);
  assert.equal(d.hrEmail, undefined);
  assert.equal(d.hrPhone, undefined);
  assert.equal(d.utr, undefined);
  assert.equal(d.paymentOrderId, undefined);
});

test('/api/submit blocks unpaid orders, prevents orderId replay via atomic commit, and validates types enum', async () => {
  resetSubmitLimit();
  const claimed = new Set();
  const saved = [];
  let emailsDispatched = 0;

  const handler = createSubmitHandler({
    getEnv: () => ({
      VERCEL_ENV: 'production',
      ALLOWED_ORIGINS: 'https://bvcbackgroundverifaction.vercel.app',
      FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(TEST_SA)
    }),
    getAccessTokenImpl: async () => ({ accessToken: 'tok', projectId: 'bvccollege-odalarevu' }),
    verifyGatewayOrderImpl: async orderId => {
      if (orderId === 'ORD_UNPAID') {
        return { isPaid: false, status: 'PENDING', utr: '', amount: 500, expectedAmount: 500 };
      }
      if (orderId === 'ORD_UNDERPAID') {
        return { isPaid: true, status: 'PAID', utr: '412345678902', amount: 1, expectedAmount: 500 };
      }
      return { isPaid: true, status: 'PAID', utr: '412345678901', amount: 500, expectedAmount: 500 };
    },
    commitCreateImpl: async writes => {
      assert.equal(writes.length, 2);
      const orderWrite = writes.find(w => w.collection === 'paid_orders');
      const reqWrite = writes.find(w => w.collection === 'verification_requests');
      assert.ok(orderWrite && reqWrite);
      if (claimed.has(orderWrite.documentId)) {
        return {
          created: false,
          conflict: true,
          errorMessage: `Document already exists: paid_orders/${orderWrite.documentId}`
        };
      }
      claimed.add(orderWrite.documentId);
      saved.push({ id: reqWrite.documentId, data: reqWrite.data });
      return { created: true, conflict: false };
    },
    dispatchEmailsImpl: async () => {
      emailsDispatched += 1;
    }
  });

  const basePayload = {
    orderId: 'ORD_PAID_1',
    company: 'TCS',
    hrName: 'HR User',
    hrEmail: 'hr@example.com',
    hrPhone: '9876543210',
    name: 'Ananya',
    roll: '22221A0501',
    branch: 'CSE',
    year: '2026',
    types: ['degree', 'marks']
  };

  // XSS item in types -> 400
  const rXss = mockRes();
  await handler(
    { method: 'POST', headers: {}, body: { ...basePayload, types: ['<img src=x onerror=alert(1)>'] } },
    rXss
  );
  assert.equal(rXss.statusCode, 400);

  // Unpaid order -> 402
  const rUnpaid = mockRes();
  await handler(
    { method: 'POST', headers: {}, body: { ...basePayload, orderId: 'ORD_UNPAID' } },
    rUnpaid
  );
  assert.equal(rUnpaid.statusCode, 402);

  // Underpaid order -> 402
  const rUnderpaid = mockRes();
  await handler(
    { method: 'POST', headers: {}, body: { ...basePayload, orderId: 'ORD_UNDERPAID' } },
    rUnderpaid
  );
  assert.equal(rUnderpaid.statusCode, 402);

  // Paid order -> 200
  const rOk = mockRes();
  await handler({ method: 'POST', headers: {}, body: basePayload }, rOk);
  assert.equal(rOk.statusCode, 200);
  assert.match(rOk.json().id, /^BVC-[A-Z2-9]{6}$/);
  assert.match(rOk.json().trackingCode, /^[A-Z2-9]{10}$/);
  assert.equal(saved.length, 1);
  assert.equal(emailsDispatched, 1);

  // Replay same orderId -> 409
  const rReplay = mockRes();
  await handler({ method: 'POST', headers: {}, body: basePayload }, rReplay);
  assert.equal(rReplay.statusCode, 409);
  assert.equal(saved.length, 1);
});

test('commitCreateDocumentsAtomic sends exists:false preconditions and verifyGatewayOrder fails closed on explicit zero amount', async () => {
  let sentBody = null;
  const res = await commitCreateDocumentsAtomic(
    [
      { collection: 'paid_orders', documentId: 'ORD1', data: { amount: 500 } },
      { collection: 'verification_requests', documentId: 'BVC-ABC234', data: { status: 'pending' } }
    ],
    {
      projectId: 'bvccollege-odalarevu',
      accessToken: 'tok',
      fetchImpl: async (url, init) => {
        assert.match(url, /:commit$/);
        sentBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ writeResults: [{}, {}] }), { status: 200 });
      }
    }
  );
  assert.equal(res.created, true);
  assert.equal(sentBody.writes.length, 2);
  assert.deepEqual(sentBody.writes[0].currentDocument, { exists: false });
  assert.deepEqual(sentBody.writes[1].currentDocument, { exists: false });

  const env = {
    PAYMENT_GATEWAY_API_KEY: 'TEST_KEY_123456789',
    PAYMENT_GATEWAY_BASE_URL: 'https://pay.example.test',
    PAYMENT_AMOUNT_INR: '500'
  };
  const zeroCheck = await verifyGatewayOrder('ORD_ZERO', {
    env,
    fetchImpl: async () =>
      new Response(JSON.stringify({ status: true, data: { status: 'PAID', amount: 0 } }), { status: 200 })
  });
  assert.equal(zeroCheck.amount, 0);

  const omittedCheck = await verifyGatewayOrder('ORD_OMITTED', {
    env,
    fetchImpl: async () =>
      new Response(JSON.stringify({ status: true, data: { status: 'PAID' } }), { status: 200 })
  });
  assert.equal(omittedCheck.amount, 500);
});

test('Apps Script Code.gs deduplicates SENT_LOG_ERROR entries to prevent double emails', () => {
  const code = fs.readFileSync(new URL('../google-apps-script/Code.gs', import.meta.url), 'utf8');
  const rows = [
    ['ts', 'idempotencyKey', 'req', 'type', 'to', 'sub', 'status', 'err', 'roll', 'co', 'by', 'q'],
    ['2027-01-01', 'BVC-1:received', 'BVC-1', 'received', 'a@b.com', 's', 'SENT_LOG_ERROR', 'sheet err', '', '', '', 99]
  ];
  const fakeSheet = {
    getLastRow: () => rows.length,
    getRange: (r, c, numR, numC) => ({
      getValues: () => rows.slice(r - 1, r - 1 + numR).map(row => row.slice(c - 1, c - 1 + numC))
    })
  };
  const cacheStore = new Map();
  const sandbox = {
    CacheService: {
      getScriptCache: () => ({
        get: k => cacheStore.get(k) || null,
        put: (k, v) => cacheStore.set(k, v)
      })
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => '' }) },
    SpreadsheetApp: {},
    LockService: {},
    MailApp: {},
    ContentService: {},
    Utilities: {},
    Logger: { log: () => {} }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  assert.equal(sandbox.hasAlreadyBeenSent_(fakeSheet, 'BVC-1:received'), true);
  assert.equal(sandbox.hasAlreadyBeenSent_(fakeSheet, 'BVC-2:received'), false);
});
