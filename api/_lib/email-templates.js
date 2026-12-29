const DEFAULT_SITE_URL = 'https://bvcbackgroundverifaction.vercel.app';

const TYPE_LABELS = Object.freeze({
  degree: 'Degree & course completion',
  marks: 'Marks & CGPA',
  backlogs: 'Backlog history',
  conduct: 'Attendance & conduct'
});

/**
 * Escapes untrusted text before inserting into HTML templates.
 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[ch]);
}

/**
 * Removes CR/LF control characters to prevent email header injection.
 */
export function sanitizeHeaderText(value, maxLen = 180) {
  return String(value ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function isValidEmailAddress(email) {
  return (
    typeof email === 'string' &&
    email.length <= 120 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
    !/[\r\n\0]/.test(email)
  );
}

function formatDateIST(input) {
  const date = input ? new Date(input) : new Date();
  if (Number.isNaN(date.getTime())) return 'N/A';
  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata'
  }) + ' IST';
}

function formatTypes(types) {
  if (!Array.isArray(types) || !types.length) return 'Academic records';
  return types.map(t => TYPE_LABELS[t] || String(t)).join(', ');
}

function sanitizeSiteUrl(raw) {
  const trimmed = String(raw || DEFAULT_SITE_URL).trim().replace(/\/+$/, '');
  if (/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) return trimmed;
  if (/^http:\/\/localhost(:\d+)?$/i.test(trimmed)) return trimmed;
  return DEFAULT_SITE_URL;
}

function buildDetailsRows(req, extraRows = []) {
  const rows = [
    ['Request ID', req.id || 'N/A'],
    ['Tracking Code', req.trackingCode || 'N/A'],
    ['Company', req.company || 'N/A'],
    ['Student Name', req.name || 'N/A'],
    ['Roll Number', req.roll || 'N/A'],
    ['Branch / Dept.', req.branch || 'N/A'],
    ['Year of Passing', req.year || 'N/A'],
    ['Verification Scope', formatTypes(req.types)],
    ...extraRows
  ];

  return rows
    .map(
      ([label, val], idx) => `
        <tr>
          <td style="padding:10px 14px;font-size:13px;font-weight:600;color:#666666;border-bottom:${idx === rows.length - 1 ? '0' : '1px solid #E8E4DB'};width:38%;vertical-align:top;">${escapeHtml(label)}</td>
          <td style="padding:10px 14px;font-size:13px;color:#2D2D2D;border-bottom:${idx === rows.length - 1 ? '0' : '1px solid #E8E4DB'};vertical-align:top;word-break:break-word;">${escapeHtml(val)}</td>
        </tr>`
    )
    .join('');
}

function wrapLayout({
  preheader,
  badgeText,
  badgeBg,
  badgeColor,
  headline,
  greeting,
  introHtml,
  highlightHtml = '',
  detailsHtml,
  ctaLabel = '',
  ctaUrl = '',
  footerNote = ''
}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(headline)}</title>
</head>
<body style="margin:0;padding:0;background-color:#FAF8F3;font-family:'Segoe UI',Arial,Helvetica,sans-serif;color:#2D2D2D;line-height:1.55;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FAF8F3;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#FFFFFF;border:1px solid #DDD9D0;border-radius:16px;overflow:hidden;">
          <!-- Header -->
          <tr>
            <td style="background:linear-gradient(135deg,#F59100 0%,#CC8400 100%);background-color:#F59100;padding:24px 28px;color:#FFFFFF;">
              <div style="font-size:20px;font-weight:700;letter-spacing:0.2px;margin:0;">BVC Verify</div>
              <div style="font-size:12px;opacity:0.95;margin-top:4px;">Bonam Venkata Chalamayya Engineering College (Autonomous) &bull; Odalarevu</div>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:28px;">
              <div style="display:inline-block;background-color:${badgeBg};color:${badgeColor};font-size:12px;font-weight:700;padding:4px 12px;border-radius:99px;margin-bottom:14px;">${escapeHtml(badgeText)}</div>
              <h1 style="margin:0 0 12px;font-size:21px;font-weight:700;color:#2D2D2D;line-height:1.3;">${escapeHtml(headline)}</h1>
              <p style="margin:0 0 12px;font-size:14px;color:#2D2D2D;">${escapeHtml(greeting)}</p>
              <p style="margin:0 0 18px;font-size:14px;color:#444444;">${introHtml}</p>

              ${highlightHtml}

              <!-- Request Details Card -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FBF9F5;border:1px solid #DDD9D0;border-radius:12px;margin:18px 0;border-collapse:separate;">
                <tr>
                  <td colspan="2" style="padding:10px 14px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;color:#CC8400;border-bottom:1px solid #E8E4DB;">Verification Details</td>
                </tr>
                ${detailsHtml}
              </table>

              ${ctaLabel && ctaUrl ? `
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 8px;">
                <tr>
                  <td align="center" style="border-radius:10px;background-color:#F59100;">
                    <a href="${escapeHtml(ctaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:10px;">${escapeHtml(ctaLabel)}</a>
                  </td>
                </tr>
              </table>` : ''}

              ${footerNote ? `<p style="margin:16px 0 0;font-size:12.5px;color:#666666;">${footerNote}</p>` : ''}
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="background-color:#FAF8F3;border-top:1px solid #E8E4DB;padding:18px 28px;font-size:11.5px;color:#666666;line-height:1.5;">
              <div style="font-weight:600;color:#2D2D2D;margin-bottom:4px;">BVC Engineering College (Autonomous), Odalarevu</div>
              <div>Odalarevu &ndash; 533210, Allavaram Mandal, East Godavari District, Andhra Pradesh, India</div>
              <div style="margin-top:4px;">Support: <a href="mailto:bvce@bvcgroup.in" style="color:#CC8400;text-decoration:none;">bvce@bvcgroup.in</a></div>
              <div style="margin-top:8px;color:#888888;">This is an automated email from BVC Verify. Please keep your Tracking Code confidential.</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Builds the exact subject, HTML body, and plain-text body for one of the three supported email events:
 *   - 'received'
 *   - 'approved'
 *   - 'rejected'
 */
export function buildNotificationEmail(type, req, { siteUrl = process.env.SITE_URL } = {}) {
  const baseUrl = sanitizeSiteUrl(siteUrl);
  const trackUrl = `${baseUrl}/#track`;
  const hrName = req.hrName || 'HR Team';
  const studentRoll = sanitizeHeaderText(req.roll || 'Candidate', 24);
  const requestId = sanitizeHeaderText(req.id || '', 32);

  if (!isValidEmailAddress(req.hrEmail)) {
    throw new Error('Verification request does not contain a valid HR email address.');
  }

  if (type === 'received') {
    const amountText = req.amount ? `₹${Number(req.amount).toLocaleString('en-IN')} INR` : '₹500 INR';
    const paymentRef = req.utr || req.paymentOrderId || 'Confirmed';
    const subject = sanitizeHeaderText(
      `[BVC Verify] Application Received – ${studentRoll} (${requestId})`
    );
    const submittedAt = formatDateIST(req.createdAt);

    const htmlBody = wrapLayout({
      preheader: `We have received your verification request ${requestId} for ${req.name}.`,
      badgeText: 'Application Received',
      badgeBg: '#FFF1D6',
      badgeColor: '#8A5A00',
      headline: 'Your verification application has been received',
      greeting: `Dear ${hrName},`,
      introHtml: `Thank you for submitting an academic background verification request for <strong>${escapeHtml(req.name || 'the candidate')}</strong>. Your request has been logged and routed to the college verification authorities for review.`,
      highlightHtml: `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FFF9E6;border:1px solid #F0B429;border-radius:10px;margin:14px 0;">
          <tr>
            <td style="padding:12px 16px;font-size:13px;color:#744210;">
              <strong>Save these credentials to track your status:</strong><br>
              Request ID: <strong style="font-family:monospace;font-size:14px;">${escapeHtml(req.id)}</strong> &nbsp;|&nbsp;
              Tracking Code: <strong style="font-family:monospace;font-size:14px;">${escapeHtml(req.trackingCode)}</strong>
            </td>
          </tr>
        </table>`,
      detailsHtml: buildDetailsRows(req, [
        ['Payment Status', `${amountText} (${paymentRef})`],
        ['Current Status', 'Pending Review'],
        ['Submitted On', submittedAt]
      ]),
      ctaLabel: 'Track Application Status',
      ctaUrl: trackUrl,
      footerNote: 'You will receive another email automatically once the college authority completes the review and issues a decision.'
    });

    const textBody = [
      'BVC Verify - Application Received',
      '',
      `Dear ${hrName},`,
      '',
      `We have received your academic background verification request for ${req.name || 'the candidate'}.`,
      '',
      `Request ID: ${req.id}`,
      `Tracking Code: ${req.trackingCode}`,
      `Company: ${req.company}`,
      `Student Name: ${req.name}`,
      `Roll Number: ${req.roll}`,
      `Branch: ${req.branch}`,
      `Year of Passing: ${req.year}`,
      `Scope: ${formatTypes(req.types)}`,
      `Payment: ${amountText} (${paymentRef})`,
      `Status: Pending Review`,
      `Submitted On: ${submittedAt}`,
      '',
      `Track status: ${trackUrl}`,
      '',
      'You will receive an email automatically once your request is approved or rejected.',
      '',
      'BVC Engineering College (Autonomous), Odalarevu',
      'Contact: bvce@bvcgroup.in'
    ].join('\n');

    return { to: req.hrEmail.trim(), subject, htmlBody, textBody };
  }

  if (type === 'approved') {
    const decidedAt = formatDateIST(req.decidedAt);
    const decidedBy = req.decidedBy || 'College Verification Authority';
    const remark = (req.remark || '').trim();
    const subject = sanitizeHeaderText(
      `[BVC Verify] Application Approved – ${studentRoll} (${requestId})`
    );

    const extraRows = [
      ['Decision Status', 'Approved'],
      ['Decided By', decidedBy],
      ['Decision Date', decidedAt]
    ];
    if (remark) extraRows.push(['Official Remarks', remark]);

    const htmlBody = wrapLayout({
      preheader: `Good news! Verification request ${requestId} for ${req.name} has been approved.`,
      badgeText: 'Application Approved',
      badgeBg: '#E3F4E4',
      badgeColor: '#2E7D32',
      headline: 'Academic verification approved',
      greeting: `Dear ${hrName},`,
      introHtml: `Your academic background verification request for <strong>${escapeHtml(req.name || 'the candidate')}</strong> (Roll No: <strong>${escapeHtml(req.roll || 'N/A')}</strong>) has been <strong>approved</strong> by the college verification authority.`,
      highlightHtml: remark ? `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#E3F4E4;border:1px solid #4CAF50;border-radius:10px;margin:14px 0;">
          <tr>
            <td style="padding:12px 16px;font-size:13px;color:#1B5E20;">
              <strong>Official Reviewer Remarks:</strong><br>
              ${escapeHtml(remark)}
            </td>
          </tr>
        </table>` : '',
      detailsHtml: buildDetailsRows(req, extraRows),
      ctaLabel: 'Download Verified Certificate (PDF)',
      ctaUrl: trackUrl,
      footerNote: 'Use your Request ID and Tracking Code on the Track page to download the official verified PDF certificate.'
    });

    const textBody = [
      'BVC Verify - Application Approved',
      '',
      `Dear ${hrName},`,
      '',
      `Your academic background verification request for ${req.name} (${req.roll}) has been APPROVED.`,
      '',
      `Request ID: ${req.id}`,
      `Tracking Code: ${req.trackingCode}`,
      `Company: ${req.company}`,
      `Student Name: ${req.name}`,
      `Roll Number: ${req.roll}`,
      `Branch: ${req.branch}`,
      `Year of Passing: ${req.year}`,
      `Scope: ${formatTypes(req.types)}`,
      `Decided By: ${decidedBy}`,
      `Decision Date: ${decidedAt}`,
      ...(remark ? [`Official Remarks: ${remark}`] : []),
      '',
      `Download your verified certificate (PDF): ${trackUrl}`,
      '',
      'BVC Engineering College (Autonomous), Odalarevu',
      'Contact: bvce@bvcgroup.in'
    ].join('\n');

    return { to: req.hrEmail.trim(), subject, htmlBody, textBody };
  }

  if (type === 'rejected') {
    const decidedAt = formatDateIST(req.decidedAt);
    const decidedBy = req.decidedBy || 'College Verification Authority';
    const remark = (req.remark || '').trim() || 'No additional remarks were provided by the reviewer.';
    const subject = sanitizeHeaderText(
      `[BVC Verify] Application Rejected – ${studentRoll} (${requestId})`
    );

    const htmlBody = wrapLayout({
      preheader: `Update on verification request ${requestId} for ${req.name}: Rejected.`,
      badgeText: 'Application Rejected',
      badgeBg: '#FBE4E2',
      badgeColor: '#C62828',
      headline: 'Academic verification could not be approved',
      greeting: `Dear ${hrName},`,
      introHtml: `Your academic background verification request for <strong>${escapeHtml(req.name || 'the candidate')}</strong> (Roll No: <strong>${escapeHtml(req.roll || 'N/A')}</strong>) has been reviewed and marked as <strong>rejected</strong>.`,
      highlightHtml: `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FBE4E2;border:1px solid #F44336;border-radius:10px;margin:14px 0;">
          <tr>
            <td style="padding:12px 16px;font-size:13px;color:#8E1B1B;">
              <strong>Reviewer Remarks / Reason for Rejection:</strong><br>
              ${escapeHtml(remark)}
            </td>
          </tr>
        </table>`,
      detailsHtml: buildDetailsRows(req, [
        ['Decision Status', 'Rejected'],
        ['Decided By', decidedBy],
        ['Decision Date', decidedAt]
      ]),
      ctaLabel: 'View Application Status',
      ctaUrl: trackUrl,
      footerNote: 'If you believe this decision requires clarification or wish to resubmit with corrected candidate details, please contact the college office at <a href="mailto:bvce@bvcgroup.in" style="color:#CC8400;text-decoration:none;">bvce@bvcgroup.in</a> and quote your Request ID.'
    });

    const textBody = [
      'BVC Verify - Application Rejected',
      '',
      `Dear ${hrName},`,
      '',
      `Your academic background verification request for ${req.name} (${req.roll}) has been REJECTED.`,
      '',
      `Reviewer Remarks: ${remark}`,
      '',
      `Request ID: ${req.id}`,
      `Tracking Code: ${req.trackingCode}`,
      `Company: ${req.company}`,
      `Student Name: ${req.name}`,
      `Roll Number: ${req.roll}`,
      `Branch: ${req.branch}`,
      `Year of Passing: ${req.year}`,
      `Scope: ${formatTypes(req.types)}`,
      `Decided By: ${decidedBy}`,
      `Decision Date: ${decidedAt}`,
      '',
      `View status: ${trackUrl}`,
      'For clarification, please contact bvce@bvcgroup.in with your Request ID.',
      '',
      'BVC Engineering College (Autonomous), Odalarevu',
      'Contact: bvce@bvcgroup.in'
    ].join('\n');

    return { to: req.hrEmail.trim(), subject, htmlBody, textBody };
  }

  throw new Error(`Unsupported email notification type: ${type}`);
}

/**
 * Builds the internal notification email sent simultaneously to:
 *   - Department HOD (matched to candidate branch)
 *   - Principal
 *   - Placement Cell (TPO)
 * whenever a new paid verification application is submitted.
 * Intentionally omits the applicant's private trackingCode.
 */
export function buildAuthorityAlertEmail(req, recipient, { siteUrl = process.env.SITE_URL } = {}) {
  const baseUrl = sanitizeSiteUrl(siteUrl);
  const hodPortalUrl = `${baseUrl}/hod`;
  const roleLabel = sanitizeHeaderText(recipient?.role || 'College Authority', 60);
  const to = String(recipient?.email || '').trim();
  if (!isValidEmailAddress(to)) {
    throw new Error('Invalid authority recipient email address.');
  }

  const studentRoll = sanitizeHeaderText(req.roll || 'Candidate', 24);
  const requestId = sanitizeHeaderText(req.id || '', 32);
  const branch = sanitizeHeaderText(req.branch || 'General', 40);
  const amountText = req.amount ? `₹${Number(req.amount).toLocaleString('en-IN')} INR` : '₹500 INR';
  const paymentRef = req.utr || req.paymentOrderId || 'Confirmed';
  const submittedAt = formatDateIST(req.createdAt);

  const subject = sanitizeHeaderText(
    `[BVC Verify] New Request (${branch}) – ${studentRoll} (${requestId})`
  );

  const rows = [
    ['Request ID', req.id || 'N/A'],
    ['Student Name', req.name || 'N/A'],
    ['Roll Number', req.roll || 'N/A'],
    ['Branch / Dept.', req.branch || 'N/A'],
    ['Year of Passing', req.year || 'N/A'],
    ['Verification Scope', formatTypes(req.types)],
    ['Company / Organization', req.company || 'N/A'],
    ['Requester Name', req.hrName || 'N/A'],
    ['Requester Email', req.hrEmail || 'N/A'],
    ...(req.hrPhone ? [['Requester Phone', req.hrPhone]] : []),
    ['Payment Confirmed', `${amountText} (${paymentRef})`],
    ['Submitted On', submittedAt]
  ];

  const detailsHtml = rows
    .map(
      ([label, val], idx) => `
        <tr>
          <td style="padding:10px 14px;font-size:13px;font-weight:600;color:#666666;border-bottom:${idx === rows.length - 1 ? '0' : '1px solid #E8E4DB'};width:38%;vertical-align:top;">${escapeHtml(label)}</td>
          <td style="padding:10px 14px;font-size:13px;color:#2D2D2D;border-bottom:${idx === rows.length - 1 ? '0' : '1px solid #E8E4DB'};vertical-align:top;word-break:break-word;">${escapeHtml(val)}</td>
        </tr>`
    )
    .join('');

  const htmlBody = wrapLayout({
    preheader: `New paid verification request ${requestId} for ${req.name} (${studentRoll}, ${branch}) is awaiting review.`,
    badgeText: 'Action Required • New Paid Request',
    badgeBg: '#FFF1D6',
    badgeColor: '#8A5A00',
    headline: 'New verification request awaiting review',
    greeting: `Dear ${roleLabel},`,
    introHtml: `A new academic background verification request for <strong>${escapeHtml(req.name || 'a student')}</strong> (Roll No: <strong>${escapeHtml(req.roll || 'N/A')}</strong>, <strong>${escapeHtml(branch)}</strong>) has been submitted with payment confirmed and is awaiting review in the HOD Portal.`,
    highlightHtml: `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#E3F4E4;border:1px solid #4CAF50;border-radius:10px;margin:14px 0;">
        <tr>
          <td style="padding:12px 16px;font-size:13px;color:#1B5E20;">
            <strong>Payment Confirmed:</strong> ${escapeHtml(amountText)} &nbsp;|&nbsp; Reference: <strong style="font-family:monospace;">${escapeHtml(paymentRef)}</strong>
          </td>
        </tr>
      </table>`,
    detailsHtml,
    ctaLabel: 'Open HOD Portal to Review',
    ctaUrl: hodPortalUrl,
    footerNote: 'Sign in at the HOD Portal with your verified official college email address to approve or reject this request. An automated decision email will be sent to the requester.'
  });

  const textBody = [
    'BVC Verify - New Verification Request Awaiting Review',
    '',
    `Dear ${roleLabel},`,
    '',
    `A new paid verification request has been submitted for ${req.name} (${req.roll}, ${branch}).`,
    '',
    `Request ID: ${req.id}`,
    `Student Name: ${req.name}`,
    `Roll Number: ${req.roll}`,
    `Branch: ${req.branch}`,
    `Year of Passing: ${req.year}`,
    `Scope: ${formatTypes(req.types)}`,
    `Company / Organization: ${req.company}`,
    `Requester Name: ${req.hrName}`,
    `Requester Email: ${req.hrEmail}`,
    ...(req.hrPhone ? [`Requester Phone: ${req.hrPhone}`] : []),
    `Payment Confirmed: ${amountText} (${paymentRef})`,
    `Submitted On: ${submittedAt}`,
    '',
    `Review in HOD Portal: ${hodPortalUrl}`,
    '',
    'BVC Engineering College (Autonomous), Odalarevu'
  ].join('\n');

  return { to, subject, htmlBody, textBody };
}
