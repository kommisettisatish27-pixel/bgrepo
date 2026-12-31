import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPaymentHandler,
  __resetRateLimitForTests
} from '../api/payment.js';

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

const TEST_ENV = {
  PAYMENT_GATEWAY_API_KEY: 'TEST_SECRET_KEY_1234567890',
  PAYMENT_GATEWAY_BASE_URL: 'https://pay.example.test',
  PAYMENT_AMOUNT_INR: '500',
  ALLOWED_ORIGINS: 'https://bvcbackgroundverifaction.vercel.app'
};

test('Payment API create uses server-side secret & fixed amount, rejects client amount tampering', async () => {
  __resetRateLimitForTests();
  let capturedUrl = null;
  const handler = createPaymentHandler({
    getEnv: () => TEST_ENV,
    fetchImpl: async url => {
      capturedUrl = new URL(url);
      return new Response(
        JSON.stringify({
          status: 'success',
          data: {
            order_id: 'ORD12345',
            payment_url: 'https://pay.example.test/checkout/ORD12345',
            qr_url: 'https://pay.example.test/qr/ORD12345.png',
            upi_id: 'college@upi',
            valid_seconds: 300
          }
        }),
        { status: 200 }
      );
    }
  });

  // Valid create
  const resOk = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { origin: TEST_ENV.ALLOWED_ORIGINS },
      body: {
        action: 'create',
        customerName: 'Priya Sharma',
        customerPhone: '9876543210',
        roll: '22221A0501',
        note: 'Verification Fee'
      }
    },
    resOk
  );
  assert.equal(resOk.statusCode, 200);
  assert.equal(resOk.json().ok, true);
  assert.equal(resOk.json().data.order_id, 'ORD12345');
  assert.equal(resOk.json().data.amount, 500);
  assert.equal(capturedUrl.origin, 'https://pay.example.test');
  assert.equal(capturedUrl.pathname, '/autoqr.php');
  assert.equal(capturedUrl.searchParams.get('api_key'), TEST_ENV.PAYMENT_GATEWAY_API_KEY);
  assert.equal(capturedUrl.searchParams.get('amount'), '500');
  // Never echo secret in response
  assert.doesNotMatch(resOk.body, /TEST_SECRET_KEY/);

  // Client trying to tamper with amount -> 400
  const resTamper = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { origin: TEST_ENV.ALLOWED_ORIGINS },
      body: { action: 'create', amount: 1, customerName: 'Hack' }
    },
    resTamper
  );
  assert.equal(resTamper.statusCode, 400);
});

test('Payment API verify validates orderId, omits raw upstream payload, and redacts secrets on error', async () => {
  __resetRateLimitForTests();
  const handler = createPaymentHandler({
    getEnv: () => TEST_ENV,
    fetchImpl: async url => {
      const u = new URL(url);
      if (u.searchParams.get('order_id') === 'ORD_PAID') {
        return new Response(
          JSON.stringify({
            status: true,
            data: { status: 'PAID', utr: '412345678901', amount: 500 },
            debug_key: TEST_ENV.PAYMENT_GATEWAY_API_KEY
          }),
          { status: 200 }
        );
      }
      throw new Error(`Upstream failed for key ${TEST_ENV.PAYMENT_GATEWAY_API_KEY}`);
    }
  });

  const resPaid = mockRes();
  await handler(
    {
      method: 'POST',
      headers: {},
      body: { action: 'verify', orderId: 'ORD_PAID' }
    },
    resPaid
  );
  assert.equal(resPaid.statusCode, 200);
  assert.deepEqual(resPaid.json(), {
    ok: true,
    isPaid: true,
    status: 'PAID',
    utr: '412345678901',
    amount: 500
  });
  assert.doesNotMatch(resPaid.body, /TEST_SECRET_KEY/);

  // Invalid orderId -> 400
  const resBadId = mockRes();
  await handler(
    { method: 'POST', headers: {}, body: { action: 'verify', orderId: '../etc/passwd' } },
    resBadId
  );
  assert.equal(resBadId.statusCode, 400);

  // Upstream error does not leak secret
  const resErr = mockRes();
  await handler(
    { method: 'POST', headers: {}, body: { action: 'verify', orderId: 'ORD_FAIL' } },
    resErr
  );
  assert.equal(resErr.statusCode, 502);
  assert.doesNotMatch(resErr.body, /TEST_SECRET_KEY/);
});

test('Payment API enforces missing env 503, HTTP https URL, method 405, and origin 403', async () => {
  __resetRateLimitForTests();

  const missingHandler = createPaymentHandler({ getEnv: () => ({}) });
  const r503 = mockRes();
  await missingHandler({ method: 'POST', headers: {}, body: { action: 'verify', orderId: 'ORD123' } }, r503);
  assert.equal(r503.statusCode, 503);

  const httpHandler = createPaymentHandler({
    getEnv: () => ({ ...TEST_ENV, PAYMENT_GATEWAY_BASE_URL: 'http://insecure.example.test' })
  });
  const rHttp = mockRes();
  await httpHandler({ method: 'POST', headers: {}, body: { action: 'verify', orderId: 'ORD123' } }, rHttp);
  assert.equal(rHttp.statusCode, 503);

  const handler = createPaymentHandler({ getEnv: () => TEST_ENV });
  const r405 = mockRes();
  await handler({ method: 'GET', headers: {} }, r405);
  assert.equal(r405.statusCode, 405);

  const r403 = mockRes();
  await handler(
    {
      method: 'POST',
      headers: { origin: 'https://evil.example.com', host: 'bvcbackgroundverifaction.vercel.app' },
      body: { action: 'verify', orderId: 'ORD123' }
    },
    r403
  );
  assert.equal(r403.statusCode, 403);
});
