/**
 * BVC Verify - Zero-Cost Email Notification Relay (Google Apps Script + Gmail MailApp)
 *
 * SETUP:
 * 1. Create a Google Sheet named "BVC Verify Email Logs".
 * 2. Click Extensions -> Apps Script, paste this file into Code.gs, and save.
 * 3. Click Project Settings (gear icon) -> Script Properties -> Add:
 *      - EMAIL_WEBHOOK_SECRET = <same 64-char random secret as Vercel env>
 *    (Optional if standalone script not bound to a Sheet: add LOG_SHEET_ID = <spreadsheet ID>)
 * 4. Run the setup() function once in the Apps Script editor and approve Gmail + Sheets permissions.
 * 5. Click Deploy -> New deployment -> Web app:
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 6. Copy the Web app URL (ending in /exec) into Vercel env var APPS_SCRIPT_WEBHOOK_URL.
 *
 * SECURITY:
 * - No secrets are stored in source code (always read from Script Properties).
 * - Constant-time secret check rejects unauthorized callers.
 * - LockService prevents race-condition duplicate emails.
 * - Every attempt (SENT / FAILED / DUPLICATE_SKIPPED) is logged in the email_logs sheet.
 */

var LOG_SHEET_NAME = 'email_logs';
var SENDER_NAME = 'BVC Verify';
var ALLOWED_TYPES = { received: true, approved: true, rejected: true };
var LOG_HEADERS = [
  'Timestamp (IST)',
  'Idempotency Key',
  'Request ID',
  'Email Type',
  'Recipient (HR Email)',
  'Subject',
  'Status',
  'Error Details',
  'Candidate Roll',
  'Company',
  'Decided By',
  'Remaining Quota'
];

/**
 * Run once manually from the Apps Script editor to initialize the log sheet and check config.
 */
function setup() {
  var sheet = getLogSheet_();
  var secret = getWebhookSecret_();
  if (!secret || secret.length < 24) {
    throw new Error(
      'Missing or weak EMAIL_WEBHOOK_SECRET in Project Settings -> Script Properties (use at least 24 chars).'
    );
  }
  Logger.log('Setup complete. Log sheet ready: ' + sheet.getName());
  Logger.log('Remaining Gmail daily quota: ' + MailApp.getRemainingDailyQuota());
}

/**
 * Minimal non-sensitive health check.
 */
function doGet() {
  return jsonResponse_({ ok: true, service: 'BVC Verify Email Relay' });
}

/**
 * Receives signed JSON requests exclusively from Vercel serverless API (/api/send-email).
 */
function doPost(e) {
  var lock = LockService.getScriptLock();
  var lockAcquired = false;
  var authorized = false;
  var emailSent = false;

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, code: 'BAD_REQUEST', error: 'Empty request body.' });
    }

    var payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse_({ ok: false, code: 'BAD_REQUEST', error: 'Invalid JSON.' });
    }

    var expectedSecret = getWebhookSecret_();
    if (!expectedSecret || expectedSecret.length < 24) {
      return jsonResponse_({
        ok: false,
        code: 'MISCONFIGURED',
        error: 'EMAIL_WEBHOOK_SECRET is missing or too short in Script Properties.'
      });
    }

    if (!constantTimeEquals_(String(payload.secret || ''), expectedSecret)) {
      return jsonResponse_({ ok: false, code: 'UNAUTHORIZED', error: 'Unauthorized request.' });
    }
    authorized = true;

    var idempotencyKey = sanitizeText_(payload.idempotencyKey, 100);
    var requestId = sanitizeText_(payload.requestId, 40);
    var type = sanitizeText_(payload.type, 20).toLowerCase();
    var to = sanitizeHeader_(payload.to, 120);
    var subject = sanitizeHeader_(payload.subject, 200);
    var htmlBody = String(payload.htmlBody || '');
    var textBody = String(payload.textBody || '');
    var meta = payload.meta || {};

    if (!idempotencyKey || !requestId || !ALLOWED_TYPES[type]) {
      return jsonResponse_({ ok: false, code: 'BAD_REQUEST', error: 'Invalid email metadata.' });
    }
    if (!isValidEmail_(to) || !subject || !htmlBody) {
      return jsonResponse_({ ok: false, code: 'BAD_REQUEST', error: 'Missing recipient, subject, or body.' });
    }

    // Serialize deduplication + send + logging to prevent duplicate emails
    lockAcquired = lock.tryLock(15000);
    if (!lockAcquired) {
      return jsonResponse_({ ok: false, code: 'BUSY', error: 'Email relay is busy. Please retry.' });
    }

    var sheet = getLogSheet_();

    // Atomic duplicate check against SENT entries in email_logs
    if (hasAlreadyBeenSent_(sheet, idempotencyKey)) {
      appendLog_(sheet, {
        idempotencyKey: idempotencyKey,
        requestId: requestId,
        type: type,
        to: to,
        subject: subject,
        status: 'DUPLICATE_SKIPPED',
        error: 'Already sent earlier',
        meta: meta,
        remainingQuota: MailApp.getRemainingDailyQuota()
      });
      return jsonResponse_({ ok: true, duplicate: true, skipped: true, idempotencyKey: idempotencyKey });
    }

    var remaining = MailApp.getRemainingDailyQuota();
    if (remaining <= 0) {
      appendLog_(sheet, {
        idempotencyKey: idempotencyKey,
        requestId: requestId,
        type: type,
        to: to,
        subject: subject,
        status: 'FAILED',
        error: 'Daily Gmail MailApp quota exceeded',
        meta: meta,
        remainingQuota: remaining
      });
      return jsonResponse_({
        ok: false,
        code: 'QUOTA_EXCEEDED',
        error: 'Daily Gmail sending quota exceeded.'
      });
    }

    MailApp.sendEmail({
      to: to,
      subject: subject,
      body: textBody || 'Please view this email in an HTML-capable email client.',
      htmlBody: htmlBody,
      name: SENDER_NAME,
      replyTo: 'bvce@bvcgroup.in'
    });
    emailSent = true;

    var quotaAfter = MailApp.getRemainingDailyQuota();
    appendLog_(sheet, {
      idempotencyKey: idempotencyKey,
      requestId: requestId,
      type: type,
      to: to,
      subject: subject,
      status: 'SENT',
      error: '',
      meta: meta,
      remainingQuota: quotaAfter
    });
    SpreadsheetApp.flush();
    try {
      var sentCache = CacheService.getScriptCache();
      if (sentCache) sentCache.put('sent:' + idempotencyKey, '1', 21600);
    } catch (_) {}

    return jsonResponse_({
      ok: true,
      duplicate: false,
      idempotencyKey: idempotencyKey,
      remainingQuota: quotaAfter
    });
  } catch (err) {
    var msg = err && err.message ? String(err.message) : String(err);
    if (authorized) {
      try {
        var errSheet = getLogSheet_();
        var p = {};
        try { p = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (_) {}
        appendLog_(errSheet, {
          idempotencyKey: sanitizeText_(p.idempotencyKey, 100),
          requestId: sanitizeText_(p.requestId, 40),
          type: sanitizeText_(p.type, 20),
          to: sanitizeHeader_(p.to, 120),
          subject: sanitizeHeader_(p.subject, 200),
          status: emailSent ? 'SENT_LOG_ERROR' : 'FAILED',
          error: msg.slice(0, 400),
          meta: p.meta || {},
          remainingQuota: safeQuota_()
        });
        SpreadsheetApp.flush();
      } catch (_) {
        // Never hide the original error
      }
    }
    if (emailSent) {
      return jsonResponse_({
        ok: true,
        duplicate: false,
        warning: 'Email sent, but delivery log write failed.'
      });
    }
    return jsonResponse_({ ok: false, code: 'SEND_FAILED', error: msg.slice(0, 300) });
  } finally {
    if (lockAcquired) {
      lock.releaseLock();
    }
  }
}

function getWebhookSecret_() {
  return String(PropertiesService.getScriptProperties().getProperty('EMAIL_WEBHOOK_SECRET') || '').trim();
}

function getLogSheet_() {
  var ss = null;
  var configuredId = String(PropertiesService.getScriptProperties().getProperty('LOG_SHEET_ID') || '').trim();
  if (configuredId) {
    ss = SpreadsheetApp.openById(configuredId);
  } else {
    ss = SpreadsheetApp.getActiveSpreadsheet();
  }
  if (!ss) {
    throw new Error('No log spreadsheet bound. Bind this script to a Google Sheet or set LOG_SHEET_ID in Script Properties.');
  }

  var sheet = ss.getSheetByName(LOG_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(LOG_SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(LOG_HEADERS);
    sheet.getRange(1, 1, 1, LOG_HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function hasAlreadyBeenSent_(sheet, idempotencyKey) {
  // Fast-path cache avoids O(n) sheet scans for repeated/concurrent keys
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    if (cache && cache.get('sent:' + idempotencyKey) === '1') {
      return true;
    }
  } catch (_) {}

  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return false;

  // Read Idempotency Key (col 2) through Status (col 7)
  var values = sheet.getRange(2, 2, lastRow - 1, 6).getValues();
  for (var i = values.length - 1; i >= 0; i--) {
    var rowKey = String(values[i][0] || '').trim();
    var rowStatus = String(values[i][5] || '').trim().toUpperCase();
    // Treat both SENT and SENT_LOG_ERROR as already delivered to prevent double emails on retry
    if (rowKey === idempotencyKey && (rowStatus === 'SENT' || rowStatus === 'SENT_LOG_ERROR')) {
      try { if (cache) cache.put('sent:' + idempotencyKey, '1', 21600); } catch (_) {}
      return true;
    }
  }
  return false;
}

function appendLog_(sheet, entry) {
  var ts = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd HH:mm:ss');
  var meta = entry.meta || {};
  sheet.appendRow([
    ts,
    sheetSafe_(entry.idempotencyKey),
    sheetSafe_(entry.requestId),
    sheetSafe_(entry.type),
    sheetSafe_(entry.to),
    sheetSafe_(entry.subject),
    sheetSafe_(entry.status),
    sheetSafe_(entry.error),
    sheetSafe_(meta.roll || ''),
    sheetSafe_(meta.company || ''),
    sheetSafe_(meta.decidedBy || ''),
    entry.remainingQuota
  ]);
}

function sheetSafe_(val) {
  var s = String(val == null ? '' : val);
  // Prevent spreadsheet formula injection (=, +, -, @)
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function sanitizeText_(val, maxLen) {
  return String(val == null ? '' : val).replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
}

function sanitizeHeader_(val, maxLen) {
  return String(val == null ? '' : val).replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
}

function isValidEmail_(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ''));
}

function constantTimeEquals_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  var diff = a.length ^ b.length;
  var maxLen = Math.max(a.length, b.length);
  for (var i = 0; i < maxLen; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function safeQuota_() {
  try {
    return MailApp.getRemainingDailyQuota();
  } catch (_) {
    return -1;
  }
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
