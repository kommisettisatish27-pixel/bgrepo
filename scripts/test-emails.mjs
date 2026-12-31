import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

import {
  verifyFirebaseIdToken,
  isAllowlistedAuthorityEmail,
  safeEqual,
  __resetCertCacheForTests
} from '../api/_lib/auth.js';
import { decodeFields } from '../api/_lib/firestore.js';
import {
  buildNotificationEmail,
  escapeHtml,
  sanitizeHeaderText
} from '../api/_lib/email-templates.js';
import {
  createSendEmailHandler,
  __resetRateLimitForTests
} from '../api/send-email.js';

// Generate an ephemeral RSA key pair + self-signed cert once for JWT verification tests
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubSpkiPem = publicKey.export({ type: 'spki', format: 'pem' });
const TEST_KID = 'test-key-1';
const PROJECT_ID = 'bvccollege-odalarevu';

function b64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function signTestJwt(claims, { kid = TEST_KID, priv = privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const payload = {
    aud: PROJECT_ID,
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    sub: 'uid-hod-123',
    iat: now - 10,
    auth_time: now - 10,
    exp: now + 3600,
    email: 'hodcse.bvce@bvcgroup.in',
    email_verified: true,
    ...claims
  };
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = crypto.createSign('RSA-SHA256').update(data).end().sign(priv);
  return `${data}.${b64url(sig)}`;
}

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

function baseRecord(overrides = {}) {
  return {
    id: 'BVC-TEST01',
    trackingCode: 'ABCDE12345',
    company: 'Infosys Ltd',
    hrName: 'Priya Sharma',
    hrEmail: 'priya.hr@infosys.com',
    hrPhone: '9876543210',
    name: 'Kiran Kumar',
    roll: '22221A0501',
    branch: 'CSE',
    year: '2026',
    types: ['degree', 'marks', 'backlogs'],
    status: 'pending',
    utr: 'UPI123456789012',
    amount: 500,
    paymentOrderId: 'ORD-001',
    createdAt: '2026-12-29T08:00:00Z',
    ...overrides
  };
}

const TEST_ENV = {
  APPS_SCRIPT_WEBHOOK_URL: 'https://script.google.com/macros/s/TEST_DEPLOY/exec',
  EMAIL_WEBHOOK_SECRET: 'a'.repeat(64),
  FIREBASE_PROJECT_ID: PROJECT_ID,
  SITE_URL: 'https://bvcbackgroundverifaction.vercel.app',
  ALLOWED_ORIGINS: 'https://bvcbackgroundverifaction.vercel.app'
};

test('HTML email templates: all 3 scenarios render cleanly and never reveal gateway provider name', () => {
  const received = buildNotificationEmail('received', baseRecord(), {
    siteUrl: TEST_ENV.SITE_URL
  });
  assert.equal(received.to, 'priya.hr@infosys.com');
  assert.match(received.subject, /Application Received.*22221A0501.*BVC-TEST01/);
  assert.match(received.htmlBody, /BVC Verify/);
  assert.match(received.htmlBody, /ABCDE12345/);
  assert.match(received.htmlBody, /Pending Review/);
  assert.match(received.textBody, /Tracking Code: ABCDE12345/);
  assert.doesNotMatch(received.htmlBody, /gram|anujbots/i);
  assert.doesNotMatch(received.textBody, /gram|anujbots/i);

  const approved = buildNotificationEmail(
    'approved',
    baseRecord({
      status: 'approved',
      decidedBy: 'Dr. Rao (HOD CSE)',
      decidedAt: '2026-12-29T09:00:00Z',
      remark: 'Degree conferred and verified against college register.'
    }),
    { siteUrl: TEST_ENV.SITE_URL }
  );
  assert.match(approved.subject, /Application Approved/);
  assert.match(approved.htmlBody, /Download Verified Certificate/);
  assert.match(approved.htmlBody, /Dr\. Rao \(HOD CSE\)/);
  assert.match(approved.textBody, /Degree conferred/);
  assert.doesNotMatch(approved.htmlBody, /gram|anujbots/i);

  const rejected = buildNotificationEmail(
    'rejected',
    baseRecord({
      status: 'rejected',
      decidedBy: 'Dr. Rao (HOD CSE)',
      decidedAt: '2026-12-29T09:30:00Z',
      remark: 'Roll number does not match student name <script>alert(1)</script>'
    }),
    { siteUrl: TEST_ENV.SITE_URL }
  );
  assert.match(rejected.subject, /Application Rejected/);
  assert.match(rejected.htmlBody, /Reviewer Remarks/);
  assert.match(rejected.htmlBody, /Roll number does not match student name/);
  assert.doesNotMatch(rejected.htmlBody, /<script>/i);
  assert.match(rejected.htmlBody, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(rejected.textBody, /Roll number does not match student name/);

  // Rejected fallback message when remark is blank
  const rejectedEmpty = buildNotificationEmail(
    'rejected',
    baseRecord({ status: 'rejected', remark: '' }),
    { siteUrl: TEST_ENV.SITE_URL }
  );
  assert.match(rejectedEmpty.htmlBody, /No additional remarks were provided/);
});

test('Sanitizers strip CRLF header injection and escape HTML', () => {
  assert.equal(sanitizeHeaderText('Hello\r\nBcc: evil@example.com'), 'Hello Bcc: evil@example.com');
  assert.equal(escapeHtml('<a href="x">\'&</a>'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&lt;/a&gt;');
  assert.equal(safeEqual('SECRET123', 'SECRET123'), true);
  assert.equal(safeEqual('SECRET123', 'SECRET124'), false);
  assert.equal(safeEqual('SHORT', 'LONGER'), false);
});

test('Firestore REST field decoder handles scalar, array, and nested map values', () => {
  const decoded = decodeFields({
    id: { stringValue: 'BVC-123456' },
    amount: { integerValue: '500' },
    rating: { doubleValue: 4.5 },
    verified: { booleanValue: true },
    createdAt: { timestampValue: '2026-12-29T08:00:00Z' },
    types: { arrayValue: { values: [{ stringValue: 'degree' }, { stringValue: 'marks' }] } },
    meta: { mapValue: { fields: { note: { stringValue: 'ok' } } } },
    empty: { nullValue: null }
  });
  assert.deepEqual(decoded, {
    id: 'BVC-123456',
    amount: 500,
    rating: 4.5,
    verified: true,
    createdAt: '2026-12-29T08:00:00Z',
    types: ['degree', 'marks'],
    meta: { note: 'ok' },
    empty: null
  });
});

test('Authority email allowlist blocks student @bvcgroup.in addresses', () => {
  assert.equal(isAllowlistedAuthorityEmail('hodcse.bvce@bvcgroup.in'), true);
  assert.equal(isAllowlistedAuthorityEmail('PRINCIPAL@BVCGROUP.IN'), true);
  assert.equal(isAllowlistedAuthorityEmail('tpo.bvce@bvcgroup.in'), true);
  assert.equal(isAllowlistedAuthorityEmail('head_cra@bvcgroup.in'), true);
  assert.equal(isAllowlistedAuthorityEmail('ce.bvce@bvcgroup.in'), true);
  assert.equal(isAllowlistedAuthorityEmail('hod.cse@bvcgroup.in'), false);
  // Notification-only copy email must NOT receive /hod authority login rights
  assert.equal(isAllowlistedAuthorityEmail('vkola306@gmail.com'), false);
  assert.equal(isAllowlistedAuthorityEmail('25221a0568@bvcgroup.in'), false);
  assert.equal(isAllowlistedAuthorityEmail('random@gmail.com'), false);
});

test('verifyFirebaseIdToken validates RSA-256 signature and rejects tampered/expired tokens', async () => {
  __resetCertCacheForTests();
  const validJwt = signTestJwt({});
  const claims = await verifyFirebaseIdToken(validJwt, {
    projectId: PROJECT_ID,
    certsOverride: { [TEST_KID]: pubSpkiPem }
  });
  assert.equal(claims.email, 'hodcse.bvce@bvcgroup.in');

  // Tamper payload
  const parts = validJwt.split('.');
  const tamperedPayload = b64url(JSON.stringify({ ...claims, email: 'attacker@evil.com' }));
  await assert.rejects(
    () =>
      verifyFirebaseIdToken(`${parts[0]}.${tamperedPayload}.${parts[2]}`, {
        projectId: PROJECT_ID,
        certsOverride: { [TEST_KID]: pubSpkiPem }
      }),
    /signature/i
  );

  // Expired token
  const expiredJwt = signTestJwt({ exp: Math.floor(Date.now() / 1000) - 60 });
  await assert.rejects(
    () =>
      verifyFirebaseIdToken(expiredJwt, {
        projectId: PROJECT_ID,
        certsOverride: { [TEST_KID]: pubSpkiPem }
      }),
    /expired/i
  );

  // Audience mismatch
  const badAudJwt = signTestJwt({ aud: 'other-firebase-project' });
  await assert.rejects(
    () =>
      verifyFirebaseIdToken(badAudJwt, {
        projectId: PROJECT_ID,
        certsOverride: { [TEST_KID]: pubSpkiPem }
      }),
    /audience/i
  );

  // Issuer mismatch
  const badIssJwt = signTestJwt({ iss: 'https://evil.example.com' });
  await assert.rejects(
    () =>
      verifyFirebaseIdToken(badIssJwt, {
        projectId: PROJECT_ID,
        certsOverride: { [TEST_KID]: pubSpkiPem }
      }),
    /issuer/i
  );
});

test('API Scenario 1: Application Received supports personal Gmail, notifies applicant + HOD + Principal + Placement Cell, rejects mismatch', async () => {
  __resetRateLimitForTests();
  const sentPayloads = [];
  const handler = createSendEmailHandler({
    getEnv: () => TEST_ENV,
    fetchRequestImpl: async () =>
      baseRecord({ status: 'pending', branch: 'ECE', hrEmail: 'applicant.user@gmail.com' }),
    fetchImpl: async (url, opts) => {
      assert.equal(url, TEST_ENV.APPS_SCRIPT_WEBHOOK_URL);
      sentPayloads.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 200 });
    }
  });

  // Valid received request with personal Gmail address
  const resOk = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { origin: TEST_ENV.SITE_URL, host: 'bvcbackgroundverifaction.vercel.app' },
      body: { type: 'received', requestId: 'BVC-TEST01', trackingCode: 'ABCDE12345' }
    },
    resOk
  );
  assert.equal(resOk.statusCode, 200);
  assert.equal(resOk.json().ok, true);
  assert.equal(resOk.json().idempotencyKey, 'BVC-TEST01:received');
  assert.deepEqual(resOk.json().authorities, { sent: 6, duplicates: 0, failed: 0 });

  // Verify 7 emails dispatched: submitter + ECE HOD + Principal + TPO + CRA Head + Exam Cell (CoE) + vkola306@gmail.com
  assert.equal(sentPayloads.length, 7);
  assert.equal(sentPayloads[0].to, 'applicant.user@gmail.com');
  assert.equal(sentPayloads[0].secret, TEST_ENV.EMAIL_WEBHOOK_SECRET);
  assert.match(sentPayloads[0].htmlBody, /ABCDE12345/);

  assert.equal(sentPayloads[1].to, 'hod.ece@bvcgroup.in');
  assert.equal(sentPayloads[1].idempotencyKey, 'BVC-TEST01:received:authority:hod');
  assert.equal(sentPayloads[2].to, 'principal@bvcgroup.in');
  assert.equal(sentPayloads[2].idempotencyKey, 'BVC-TEST01:received:authority:principal');
  assert.equal(sentPayloads[3].to, 'tpo.bvce@bvcgroup.in');
  assert.equal(sentPayloads[3].idempotencyKey, 'BVC-TEST01:received:authority:placement');
  assert.equal(sentPayloads[4].to, 'head_cra@bvcgroup.in');
  assert.equal(sentPayloads[4].idempotencyKey, 'BVC-TEST01:received:authority:placement_head');
  assert.equal(sentPayloads[5].to, 'ce.bvce@bvcgroup.in');
  assert.equal(sentPayloads[5].idempotencyKey, 'BVC-TEST01:received:authority:exam_cell');
  assert.equal(sentPayloads[6].to, 'vkola306@gmail.com');
  assert.equal(sentPayloads[6].idempotencyKey, 'BVC-TEST01:received:authority:coordinator');

  // Authority alert emails must link to /hod and must NOT leak trackingCode
  for (const authMsg of sentPayloads.slice(1)) {
    assert.equal(authMsg.type, 'received');
    assert.match(authMsg.htmlBody, /\/hod/);
    assert.doesNotMatch(authMsg.htmlBody, /ABCDE12345/);
    assert.doesNotMatch(authMsg.textBody, /ABCDE12345/);
    assert.match(authMsg.htmlBody, /applicant\.user@gmail\.com/);
    assert.doesNotMatch(authMsg.htmlBody, /gram|anujbots/i);
  }

  // Partial authority failure does not break applicant confirmation
  let callNum = 0;
  const partialFailHandler = createSendEmailHandler({
    getEnv: () => TEST_ENV,
    fetchRequestImpl: async () =>
      baseRecord({ status: 'pending', branch: 'CSE', hrEmail: 'normal@gmail.com' }),
    fetchImpl: async (_url, opts) => {
      callNum += 1;
      const body = JSON.parse(opts.body);
      if (body.to === 'principal@bvcgroup.in') {
        return new Response(
          JSON.stringify({ ok: false, code: 'QUOTA_EXCEEDED', error: 'Quota exceeded' }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 200 });
    }
  });
  const resPartial = mockRes();
  await partialFailHandler(
    {
      method: 'POST',
      headers: { origin: TEST_ENV.SITE_URL },
      body: { type: 'received', requestId: 'BVC-TEST01', trackingCode: 'ABCDE12345' }
    },
    resPartial
  );
  assert.equal(resPartial.statusCode, 200);
  assert.equal(resPartial.json().ok, true);
  assert.deepEqual(resPartial.json().authorities, { sent: 5, duplicates: 0, failed: 1 });
  assert.equal(callNum, 7);

  // Wrong tracking code rejected
  const resBadCode = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { origin: TEST_ENV.SITE_URL },
      body: { type: 'received', requestId: 'BVC-TEST01', trackingCode: 'WRONGCODE9' }
    },
    resBadCode
  );
  assert.equal(resBadCode.statusCode, 403);

  // Unexpected fields rejected (prevents recipient/html spoofing)
  const resSpoof = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { origin: TEST_ENV.SITE_URL },
      body: { type: 'received', requestId: 'BVC-TEST01', trackingCode: 'ABCDE12345', to: 'spam@evil.com' }
    },
    resSpoof
  );
  assert.equal(resSpoof.statusCode, 400);
});

test('API Scenario 2 & 3: Approved/Rejected enforce verified authority auth, status match, and remarks', async () => {
  __resetRateLimitForTests();
  const captured = [];
  const hodToken = signTestJwt({ email: 'hodcse.bvce@bvcgroup.in', email_verified: true });
  const studentToken = signTestJwt({ email: '25221a0568@bvcgroup.in', email_verified: true });
  const unverifiedHodToken = signTestJwt({ email: 'hodcse.bvce@bvcgroup.in', email_verified: false });

  const handler = createSendEmailHandler({
    getEnv: () => TEST_ENV,
    verifyTokenImpl: tok =>
      verifyFirebaseIdToken(tok, {
        projectId: PROJECT_ID,
        certsOverride: { [TEST_KID]: pubSpkiPem }
      }),
    fetchRequestImpl: async id =>
      id === 'BVC-APP001'
        ? baseRecord({ id, status: 'approved', decidedBy: 'HOD CSE', remark: 'Verified OK' })
        : baseRecord({ id, status: 'rejected', decidedBy: 'HOD CSE', remark: 'Marks mismatch' }),
    fetchImpl: async (_url, opts) => {
      captured.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 200 });
    }
  });

  // No auth -> 401
  const resNoAuth = mockRes();
  await handler(
    { method: 'POST', headers: {}, body: { type: 'approved', requestId: 'BVC-APP001' } },
    resNoAuth
  );
  assert.equal(resNoAuth.statusCode, 401);

  // Student @bvcgroup.in -> 403
  const resStudent = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${studentToken}` },
      body: { type: 'approved', requestId: 'BVC-APP001' }
    },
    resStudent
  );
  assert.equal(resStudent.statusCode, 403);

  // Unverified HOD -> 403
  const resUnverified = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${unverifiedHodToken}` },
      body: { type: 'approved', requestId: 'BVC-APP001' }
    },
    resUnverified
  );
  assert.equal(resUnverified.statusCode, 403);

  // Approved with verified HOD -> 200
  const resApproved = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${hodToken}` },
      body: { type: 'approved', requestId: 'BVC-APP001' }
    },
    resApproved
  );
  assert.equal(resApproved.statusCode, 200);
  assert.equal(captured[0].idempotencyKey, 'BVC-APP001:approved');
  assert.match(captured[0].htmlBody, /Verified OK/);

  // Status mismatch (doc is approved, requested rejected) -> 409
  const resMismatch = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${hodToken}` },
      body: { type: 'rejected', requestId: 'BVC-APP001' }
    },
    resMismatch
  );
  assert.equal(resMismatch.statusCode, 409);

  // Rejected with verified HOD -> 200 with remark
  const resRejected = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${hodToken}` },
      body: { type: 'rejected', requestId: 'BVC-REJ001' }
    },
    resRejected
  );
  assert.equal(resRejected.statusCode, 200);
  assert.equal(captured[1].idempotencyKey, 'BVC-REJ001:rejected');
  assert.match(captured[1].htmlBody, /Marks mismatch/);
  assert.match(captured[1].textBody, /Marks mismatch/);
  // Decision emails go strictly to the submitter (no extra authority fan-out)
  assert.equal(captured.length, 2);
});

test('API handles duplicate skip, transient retry, quota exceeded, CORS, HTTP methods, and missing env', async () => {
  __resetRateLimitForTests();

  // Duplicate skip
  const dupHandler = createSendEmailHandler({
    getEnv: () => TEST_ENV,
    fetchRequestImpl: async () => baseRecord({ status: 'pending' }),
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: true, duplicate: true, skipped: true }), { status: 200 })
  });
  const resDup = mockRes();
  await dupHandler(
    { method: 'POST', headers: {}, body: { type: 'received', requestId: 'BVC-TEST01', trackingCode: 'ABCDE12345' } },
    resDup
  );
  assert.equal(resDup.statusCode, 200);
  assert.equal(resDup.json().duplicate, true);

  // Transient error retries once and succeeds (applicant + 3 authority alerts)
  let applicantAttempts = 0;
  const retryHandler = createSendEmailHandler({
    getEnv: () => TEST_ENV,
    fetchRequestImpl: async () => baseRecord({ status: 'pending' }),
    fetchImpl: async (_url, opts) => {
      const payload = JSON.parse(opts.body);
      if (payload.idempotencyKey === 'BVC-TEST01:received') {
        applicantAttempts += 1;
        if (applicantAttempts === 1) return new Response('Temporary error', { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 200 });
    }
  });
  const resRetry = mockRes();
  await retryHandler(
    { method: 'POST', headers: {}, body: { type: 'received', requestId: 'BVC-TEST01', trackingCode: 'ABCDE12345' } },
    resRetry
  );
  assert.equal(applicantAttempts, 2);
  assert.equal(resRetry.statusCode, 200);
  assert.deepEqual(resRetry.json().authorities, { sent: 6, duplicates: 0, failed: 0 });

  // Quota exceeded returns 429 without retry
  let quotaAttempts = 0;
  const quotaHandler = createSendEmailHandler({
    getEnv: () => TEST_ENV,
    fetchRequestImpl: async () => baseRecord({ status: 'pending' }),
    fetchImpl: async () => {
      quotaAttempts += 1;
      return new Response(
        JSON.stringify({ ok: false, code: 'QUOTA_EXCEEDED', error: 'Daily Gmail sending quota exceeded.' }),
        { status: 200 }
      );
    }
  });
  const resQuota = mockRes();
  await quotaHandler(
    { method: 'POST', headers: {}, body: { type: 'received', requestId: 'BVC-TEST01', trackingCode: 'ABCDE12345' } },
    resQuota
  );
  assert.equal(quotaAttempts, 1);
  assert.equal(resQuota.statusCode, 429);

  // Disallowed origin -> 403
  const resOrigin = mockRes();
  await dupHandler(
    {
      method: 'POST',
      headers: { origin: 'https://evil.example.com', host: 'bvcbackgroundverifaction.vercel.app' },
      body: { type: 'received', requestId: 'BVC-TEST01', trackingCode: 'ABCDE12345' }
    },
    resOrigin
  );
  assert.equal(resOrigin.statusCode, 403);

  // GET -> 405
  const resGet = mockRes();
  await dupHandler({ method: 'GET', headers: {} }, resGet);
  assert.equal(resGet.statusCode, 405);

  // Missing env -> 503
  const unconfHandler = createSendEmailHandler({ getEnv: () => ({}) });
  const resUnconf = mockRes();
  await unconfHandler({ method: 'POST', headers: {}, body: {} }, resUnconf);
  assert.equal(resUnconf.statusCode, 503);

  // Weak secret (<24 chars) -> 503
  const weakSecretHandler = createSendEmailHandler({
    getEnv: () => ({ ...TEST_ENV, EMAIL_WEBHOOK_SECRET: 'too-short' })
  });
  const resWeak = mockRes();
  await weakSecretHandler({ method: 'POST', headers: {}, body: {} }, resWeak);
  assert.equal(resWeak.statusCode, 503);

  // Invalid Apps Script URL path -> 503
  const badUrlHandler = createSendEmailHandler({
    getEnv: () => ({ ...TEST_ENV, APPS_SCRIPT_WEBHOOK_URL: 'https://script.google.com/not-a-webapp' })
  });
  const resBadUrl = mockRes();
  await badUrlHandler({ method: 'POST', headers: {}, body: {} }, resBadUrl);
  assert.equal(resBadUrl.statusCode, 503);

  // String "true" email_verified must be rejected strictly -> 403
  const strVerifiedJwt = signTestJwt({ email: 'hodcse.bvce@bvcgroup.in', email_verified: 'true' });
  const strictHandler = createSendEmailHandler({
    getEnv: () => TEST_ENV,
    verifyTokenImpl: tok =>
      verifyFirebaseIdToken(tok, {
        projectId: PROJECT_ID,
        certsOverride: { [TEST_KID]: pubSpkiPem }
      })
  });
  const resStrVer = mockRes();
  await strictHandler(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${strVerifiedJwt}` },
      body: { type: 'approved', requestId: 'BVC-APP001' }
    },
    resStrVer
  );
  assert.equal(resStrVer.statusCode, 403);
});

test('Google Apps Script Code.gs parses cleanly, deduplicates concurrent/repeat sends, and logs failures', () => {
  const gsCode = fs.readFileSync(new URL('../google-apps-script/Code.gs', import.meta.url), 'utf8');
  const sentEmails = [];
  const rows = [];
  let quota = 100;

  const mockSheet = {
    getName: () => 'email_logs',
    getLastRow: () => rows.length,
    appendRow: row => rows.push(row),
    getRange: (startRow, startCol, numRows, numCols) => ({
      setFontWeight: () => {},
      getValues: () =>
        rows
          .slice(startRow - 1, startRow - 1 + numRows)
          .map(r => r.slice(startCol - 1, startCol - 1 + numCols))
    }),
    setFrozenRows: () => {}
  };

  let flushCount = 0;
  let lockBusy = false;
  const sandbox = {
    LockService: {
      getScriptLock: () => ({
        tryLock: () => !lockBusy,
        releaseLock: () => {}
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (k === 'EMAIL_WEBHOOK_SECRET' ? 's'.repeat(40) : '')
      })
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: () => mockSheet,
        insertSheet: () => mockSheet
      }),
      flush: () => {
        flushCount += 1;
      },
      openById: () => {
        throw new Error('Not used');
      }
    },
    MailApp: {
      getRemainingDailyQuota: () => quota,
      sendEmail: opts => {
        sentEmails.push(opts);
        quota -= 1;
      }
    },
    Utilities: {
      formatDate: () => '2026-12-29 14:00:00'
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: text => ({
        text,
        setMimeType() {
          return this;
        }
      })
    },
    Logger: { log: () => {} },
    Date,
    String,
    Object,
    JSON,
    Math
  };

  vm.runInNewContext(gsCode, sandbox, { filename: 'Code.gs' });

  const makeEvent = body => ({ postData: { contents: JSON.stringify(body) } });

  // Unauthorized secret -> rejected
  const badRes = JSON.parse(
    sandbox.doPost(makeEvent({ secret: 'wrong', idempotencyKey: 'BVC-1:received', requestId: 'BVC-1', type: 'received' })).text
  );
  assert.equal(badRes.ok, false);
  assert.equal(badRes.code, 'UNAUTHORIZED');
  assert.equal(sentEmails.length, 0);

  // First valid send -> SENT and flushed before lock release
  const payload = {
    secret: 's'.repeat(40),
    idempotencyKey: 'BVC-1:rejected',
    requestId: 'BVC-1',
    type: 'rejected',
    to: 'hr@company.com',
    subject: '[BVC Verify] Application Rejected',
    htmlBody: '<p>Remarks</p>',
    textBody: 'Remarks',
    meta: { roll: '22221A0501', company: '=MALICIOUS()', decidedBy: 'HOD CSE' }
  };
  const firstRes = JSON.parse(sandbox.doPost(makeEvent(payload)).text);
  assert.equal(firstRes.ok, true);
  assert.equal(firstRes.duplicate, false);
  assert.equal(sentEmails.length, 1);
  assert.equal(flushCount, 1);
  // Check spreadsheet formula injection protection
  assert.equal(rows[1][9], "'=MALICIOUS()");

  // Concurrent call while lock is held -> BUSY (no duplicate send!)
  lockBusy = true;
  const busyRes = JSON.parse(sandbox.doPost(makeEvent(payload)).text);
  assert.equal(busyRes.ok, false);
  assert.equal(busyRes.code, 'BUSY');
  assert.equal(sentEmails.length, 1);
  lockBusy = false;

  // Second identical call -> DUPLICATE_SKIPPED (no second email sent!)
  const secondRes = JSON.parse(sandbox.doPost(makeEvent(payload)).text);
  assert.equal(secondRes.ok, true);
  assert.equal(secondRes.duplicate, true);
  assert.equal(sentEmails.length, 1);
  assert.equal(rows[2][6], 'DUPLICATE_SKIPPED');

  // Quota = 0 -> FAILED logged cleanly
  quota = 0;
  const quotaRes = JSON.parse(
    sandbox.doPost(makeEvent({ ...payload, idempotencyKey: 'BVC-2:approved', requestId: 'BVC-2', type: 'approved' })).text
  );
  assert.equal(quotaRes.ok, false);
  assert.equal(quotaRes.code, 'QUOTA_EXCEEDED');
  assert.equal(sentEmails.length, 1);
  assert.equal(rows[3][6], 'FAILED');

  // Unauthorized request does not even append a log row
  assert.equal(rows.length, 4);
});
