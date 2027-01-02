import { getAuthorityRecipientsForBranch } from './auth.js';
import {
  buildAuthorityAlertEmail,
  buildNotificationEmail,
  isValidEmailAddress
} from './email-templates.js';

export function isValidAppsScriptUrl(raw) {
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'script.google.com' &&
      parsed.pathname.startsWith('/macros/s/') &&
      parsed.pathname.endsWith('/exec')
    );
  } catch {
    return false;
  }
}

export function getAppsScriptConfig(env = process.env) {
  const webhookUrl = (env.APPS_SCRIPT_WEBHOOK_URL || '').trim();
  const webhookSecret = (env.EMAIL_WEBHOOK_SECRET || '').trim();
  if (!webhookUrl || !webhookSecret || webhookSecret.length < 24) {
    return { ok: false, error: 'Email notification service is not configured yet.' };
  }
  if (!isValidAppsScriptUrl(webhookUrl)) {
    return { ok: false, error: 'Email notification service URL is invalid.' };
  }
  return { ok: true, webhookUrl, webhookSecret };
}

export async function callAppsScriptRelay(webhookUrl, payload, { fetchImpl = fetch } = {}) {
  let lastError = null;

  // Retry once on transient network / 5xx errors; Apps Script deduplicates safely via idempotencyKey
  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetchImpl(webhookUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      if (!response.ok) {
        throw new Error(`Email relay HTTP ${response.status}`);
      }

      const text = await response.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('Email relay returned invalid JSON response.');
      }

      if (!data.ok) {
        const err = new Error(data.error || 'Email relay rejected request.');
        err.code = data.code || 'RELAY_ERROR';
        err.permanent =
          data.code === 'QUOTA_EXCEEDED' ||
          data.code === 'UNAUTHORIZED' ||
          data.code === 'BAD_REQUEST';
        throw err;
      }

      return data;
    } catch (err) {
      lastError = err;
      if (err.permanent || attempt === 2) {
        throw err;
      }
      await new Promise(r => setTimeout(r, 400));
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

/**
 * Sends applicant notification email (and authority alerts for 'received') strictly from
 * authoritative Firestore record data. Logs only non-PII idempotency keys.
 */
export async function dispatchApplicationEmails(
  type,
  record,
  { env = process.env, fetchImpl = fetch } = {}
) {
  const cfg = getAppsScriptConfig(env);
  if (!cfg.ok) {
    const err = new Error(cfg.error);
    err.statusCode = 503;
    throw err;
  }

  if (!isValidEmailAddress(record.hrEmail)) {
    const err = new Error('Application has an invalid HR email address.');
    err.statusCode = 422;
    throw err;
  }

  const requestId = String(record.id || '').trim().toUpperCase();
  const email = buildNotificationEmail(type, record, { siteUrl: env.SITE_URL });
  const idempotencyKey = `${requestId}:${type}`;

  const relayRes = await callAppsScriptRelay(
    cfg.webhookUrl,
    {
      secret: cfg.webhookSecret,
      idempotencyKey,
      requestId,
      type,
      to: email.to,
      subject: email.subject,
      htmlBody: email.htmlBody,
      textBody: email.textBody,
      meta: {
        roll: String(record.roll || ''),
        company: String(record.company || ''),
        decidedBy: String(record.decidedBy || '')
      }
    },
    { fetchImpl }
  );

  console.info(
    `[send-email] ${relayRes.duplicate ? 'DUPLICATE_SKIPPED' : 'SENT'} key=${idempotencyKey}`
  );

  let authorities = null;
  if (type === 'received') {
    const recipients = getAuthorityRecipientsForBranch(record.branch);
    authorities = { sent: 0, duplicates: 0, failed: 0 };
    const submitterLower = email.to.toLowerCase();

    for (const recipient of recipients) {
      if (recipient.email.toLowerCase() === submitterLower) {
        authorities.duplicates += 1;
        continue;
      }
      const authKey = `${requestId}:received:authority:${recipient.key}`;
      try {
        const authEmail = buildAuthorityAlertEmail(record, recipient, { siteUrl: env.SITE_URL });
        const authRelayRes = await callAppsScriptRelay(
          cfg.webhookUrl,
          {
            secret: cfg.webhookSecret,
            idempotencyKey: authKey,
            requestId,
            type: 'received',
            to: authEmail.to,
            subject: authEmail.subject,
            htmlBody: authEmail.htmlBody,
            textBody: authEmail.textBody,
            meta: {
              roll: String(record.roll || ''),
              company: String(record.company || ''),
              decidedBy: recipient.role
            }
          },
          { fetchImpl }
        );
        if (authRelayRes.duplicate) {
          authorities.duplicates += 1;
          console.info(`[send-email] DUPLICATE_SKIPPED key=${authKey}`);
        } else {
          authorities.sent += 1;
          console.info(`[send-email] SENT key=${authKey}`);
        }
      } catch (authErr) {
        authorities.failed += 1;
        console.error(`[send-email] FAILED key=${authKey}:`, authErr.message);
      }
    }
  }

  return {
    ok: true,
    duplicate: Boolean(relayRes.duplicate),
    idempotencyKey,
    ...(authorities ? { authorities } : {})
  };
}
