/* BVC Verify - Firebase Backend Integration (Auth + Firestore) */
import {
  auth,
  signUpUser,
  signInUser,
  signOutUser,
  resetUserPassword,
  resendVerificationEmail,
  checkEmailVerified,
  isAuthorityEmail,
  checkPasswordRules,
  validatePassword,
  AUTHORITY_EMAILS,
  getAuthorityRecipients,
  subscribeAuth,
  fetchRequestStatus,
  fetchUserRequests,
  fetchAllRequestsForAuthority,
  subscribeAuthorityRequests,
  reviewRequest
} from './firebase.js';

import {
  GRAM_GATEWAY_CONFIG,
  isAllowedUrl,
  ensureCheckoutScriptLoaded,
  createGramPaymentOrder,
  verifyGramPaymentOrder,
  submitVerifiedOrder,
  openGramCheckoutPopup
} from './gateway.js';

import {
  notifyApplicationReceived,
  notifyApplicationDecision
} from './notifications.js';

const TYPES = [
  { id: 'degree', t: 'Degree & course completion', d: 'Confirms the degree was awarded' },
  { id: 'marks', t: 'Marks & CGPA', d: 'Semester-wise grades and final CGPA' },
  { id: 'backlogs', t: 'Backlog history', d: 'Pending or cleared backlogs' },
  { id: 'conduct', t: 'Attendance & conduct', d: 'Overall attendance and conduct record' }
];

/* ===== PAYMENT SETTINGS ===== */
const PAY = {
  on: true,
  amount: 500, // Fixed 500 INR per single verification request
  payee: 'BVC Engineering College (Autonomous) - Odalarevu'
};
const feeOf = () => 500;
const amtOf = () => 500;
const payLabel = () => 'Pay ₹500 via UPI & Submit';

const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYEOFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.9 17.9A10.1 10.1 0 0112 19c-6.4 0-10-7-10-7a18.5 18.5 0 015.1-5.9M9.9 5.2A9.7 9.7 0 0112 5c6.4 0 10 7 10 7a18.6 18.6 0 01-2.2 3.2M1 1l22 22M9.9 9.9a3 3 0 004.2 4.2"/></svg>';

let currentGramOrder = null;
let gramPollTimer = null;
let gramSecondsLeft = 300;
let gramCountdownTimer = null;
let submittingPaymentOrderId = null;

const safeUrl = (raw, schemes = ['https:']) => (isAllowedUrl(raw, schemes) ? String(raw).trim() : '');
const DEEP_LINK_SCHEMES = ['https:', 'upi:', 'phonepe:', 'paytmmp:', 'tez:', 'gpay:'];

// Professional inline SVG icons for payment UI (zero emojis)
const UPI_WORDMARK = '<span class="upi-pill" aria-hidden="true"><svg viewBox="0 0 64 22" width="44" height="15" xmlns="http://www.w3.org/2000/svg"><text x="2" y="16.5" font-family="Arial,Helvetica,sans-serif" font-weight="900" font-style="italic" font-size="16" letter-spacing="0.5" fill="#4A4A4A">UPI</text><polygon points="39,3 48,11 39,19 44,19 53,11 44,3" fill="#097939"/><polygon points="33,3 42,11 33,19 38,19 47,11 38,3" fill="#F47920"/></svg></span>';
const UPI_BADGE_MARK = '<svg class="pay-ico upi-inline" viewBox="0 0 64 22" width="38" height="13" aria-hidden="true" xmlns="http://www.w3.org/2000/svg"><text x="1" y="16.5" font-family="Arial,Helvetica,sans-serif" font-weight="900" font-style="italic" font-size="16" letter-spacing="0.5" fill="#3D3D3D">UPI</text><polygon points="39,3 48,11 39,19 44,19 53,11 44,3" fill="#097939"/><polygon points="33,3 42,11 33,19 38,19 47,11 38,3" fill="#F47920"/></svg>';
const PAY_SHIELD_SVG = '<svg class="pay-ico" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>';
const PAY_PHONE_SVG = '<svg class="pay-ico" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M12 18h.01"/></svg>';
const PAY_EXT_SVG = '<svg class="pay-ico" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>';
const PAY_REFRESH_SVG = '<svg class="pay-ico" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg>';
const PAY_WARN_SVG = '<svg class="pay-ico" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/></svg>';
const PAY_ARROW_SVG = '<svg class="pay-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

function payBlock(amt) {
  if (!PAY.on) return '';

  if (currentGramOrder) {
    const min = Math.floor(Math.max(0, gramSecondsLeft) / 60);
    const sec = ('0' + (Math.max(0, gramSecondsLeft) % 60)).slice(-2);
    const phonepeUrl = safeUrl(currentGramOrder.intent?.phonepe, DEEP_LINK_SCHEMES);
    const paytmUrl = safeUrl(currentGramOrder.intent?.paytm, DEEP_LINK_SCHEMES);
    const pageUrl = safeUrl(currentGramOrder.payment_url, ['https:']);
    const qrUrl = safeUrl(currentGramOrder.qr_url, ['https:', 'data-image:']);
    return `
      <div class="card" style="border:1.5px solid var(--pri);background:#FFFCF5;padding:18px;margin-top:16px">
        <div class="row" style="align-items:center;margin-bottom:12px">
          <div>
            <div class="pay-gateway-badge">${UPI_BADGE_MARK}<span>Instant Verification · Auto-Confirmed</span></div>
            <h2 style="margin:8px 0 2px;font-size:17px">Order: <code>${esc(currentGramOrder.order_id)}</code></h2>
            <div class="meta">Verification fee for <b>${esc(draft.name)} (${esc(draft.roll)})</b></div>
          </div>
          <div style="text-align:right">
            <span style="font-size:24px;font-weight:700;color:var(--pri-d)">₹500.00</span>
            <div class="meta">Expires in: <b id="gram-timer" style="color:var(--acc)">${min}:${sec}</b></div>
          </div>
        </div>

        <button type="button" class="btn pay-btn" style="width:100%;margin-bottom:12px;font-size:15px;height:48px" data-a="openGramModal">${UPI_WORDMARK}<span>Open UPI Checkout (PhonePe / GPay / Paytm / QR)</span></button>

        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-bottom:12px">
          ${phonepeUrl ? `<a href="${esc(phonepeUrl)}" target="_blank" rel="noopener noreferrer" class="btn sm o pay-btn-sm">${PAY_PHONE_SVG}<span>Pay on PhonePe</span></a>` : ''}
          ${paytmUrl ? `<a href="${esc(paytmUrl)}" target="_blank" rel="noopener noreferrer" class="btn sm o pay-btn-sm">${PAY_PHONE_SVG}<span>Pay on Paytm</span></a>` : ''}
          ${pageUrl ? `<a href="${esc(pageUrl)}" target="_blank" rel="noopener noreferrer" class="btn sm o pay-btn-sm">${PAY_EXT_SVG}<span>Open Payment Page</span></a>` : ''}
        </div>

        ${qrUrl ? `<div class="qrbox" style="margin:14px auto">
          <img src="${esc(qrUrl)}" alt="UPI QR Code" style="width:210px;height:210px">
        </div>` : ''}
        <p class="meta" style="text-align:center;font-weight:500;margin-top:6px">Scan with any UPI app (Google Pay, PhonePe, Paytm, BHIM, Cred, FamPay)</p>
        <p class="meta" style="text-align:center">UPI ID: <b>${esc(currentGramOrder.upi_id)}</b></p>

        <div class="banner" style="background:#FFF9E6;border-color:#F0B429;color:#744210;display:flex;align-items:center;gap:10px;margin-top:14px;font-size:13px">
          <span class="pulse-dot"></span>
          <span><b>Awaiting payment confirmation...</b> Once you pay in your UPI app, this page verifies and submits automatically. No manual UTR entry needed.</span>
        </div>

        <p class="pay-warn-box">
          ${PAY_WARN_SVG}<span>Please do not press Back or refresh this page until your payment is confirmed and your Request ID is displayed.</span>
        </p>

        <div class="row" style="justify-content:center;gap:12px;margin-top:14px">
          <button type="button" class="btn sm o pay-btn-sm" data-a="checkGramPayment">${busy ? 'Verifying...' : `${PAY_REFRESH_SVG}<span>Check Status Now</span>`}</button>
          <button type="button" class="btn-link" style="font-size:12.5px" data-a="cancelGramPayment">Cancel / Restart</button>
        </div>
      </div>
    `;
  }

  return `
    <div class="card" style="border:1px solid var(--bd);background:var(--inp);padding:18px;margin-top:16px">
      <div class="row" style="align-items:center">
        <div>
          <div class="pay-gateway-badge">${PAY_SHIELD_SVG}${UPI_BADGE_MARK}<span>Official Verification Gateway</span></div>
          <h3 style="margin:6px 0 2px;font-size:16px">Statutory Verification Processing Fee</h3>
          <p class="meta">Fee required per candidate for official college records &amp; register verification.</p>
        </div>
        <div style="font-size:24px;font-weight:700;color:var(--pri-d)">₹500 INR</div>
      </div>
      <div style="margin-top:14px">
        <button type="button" class="btn pay-btn" style="width:100%;height:48px;font-size:15px" data-a="startGramPay" ${busy ? 'disabled' : ''}>
          ${busy ? '<span>Connecting to Gateway...</span>' : `${UPI_WORDMARK}<span>Pay ₹500 via UPI &amp; Submit Request</span>${PAY_ARROW_SVG}`}
        </button>
      </div>
      <p class="meta" style="text-align:center;margin-top:8px;font-size:12px">Supports PhonePe, Google Pay, Paytm, BHIM, Cred, Net Banking, and all UPI apps. Processing fee is non-refundable once submitted.</p>
      <p class="pay-warn-inline">${PAY_WARN_SVG}<span>Do not press Back or refresh the page during payment.</span></p>
      <p class="meta" style="text-align:center;margin-top:6px;font-size:11.5px">By proceeding, you agree to the <button type="button" class="btn-link" style="font-size:11.5px" data-go="terms">Terms &amp; Conditions</button> and <button type="button" class="btn-link" style="font-size:11.5px" data-go="privacy">Privacy Policy</button>.</p>
    </div>
  `;
}

const esc = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = n => '₹' + n.toLocaleString('en-IN');
const names = ids => (ids || []).map(i => {
  const match = TYPES.find(t => t.id === i);
  return match ? match.t : i;
});
const date = ts => {
  if (!ts) return 'N/A';
  return new Date(typeof ts === 'string' ? ts.replace(' ', 'T') : ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};
const badge = s => `<span class="badge b-${s}">${s ? (s[0].toUpperCase() + s.slice(1)) : 'Unknown'}</span>`;

// URL Route Detection (e.g. /hod or #hod)
function detectRoleFromUrl() {
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  const hash = window.location.hash.toLowerCase().replace(/^#\/?/, '');
  const q = new URLSearchParams(window.location.search);

  if (path === '/hod' || path.endsWith('/hod') || hash === 'hod' || q.get('role') === 'hod' || q.has('hod')) {
    return 'hod';
  }
  if (path === '/track' || hash === 'track' || q.get('role') === 'track') return 'track';
  if (path === '/submission' || path === '/company' || hash === 'submission' || hash === 'company') return 'company';
  if (path === '/about' || hash === 'about') return 'about';
  if (path === '/terms' || hash === 'terms') return 'terms';
  if (path === '/auth' || hash === 'auth') return 'auth';
  return 'home';
}

// State
let currentUser = null;
let userProfile = null;
let role = detectRoleFromUrl();
let view = 'form';
let draft = {};
let step = 1;
let sent = null;
let found = null;
let busy = false;
let trackIn = { id: '', code: '' };
let myRequests = [];
let pendingRequests = [];
let allAuthorityRequests = [];
let hodFilterBranch = 'ALL';
let hodFilterStatus = 'ALL';
let hodSearchQuery = '';
let authorityUnsub = null;
let authMode = 'signin'; // 'signin' | 'signup' | 'forgot' | 'verify'
let lastRegisteredEmail = '';
let fromNexora = /[?&]src=nexora/.test(location.search);

// Listen to Firebase Auth state
subscribeAuth((user, profile) => {
  currentUser = user;
  userProfile = profile;
  if (user && profile) {
    if (profile.companyName && !draft.company) draft.company = profile.companyName;
    if (profile.displayName && !draft.hrName) draft.hrName = profile.displayName;
    if (user.email && !draft.hr) draft.hr = user.email;
  }
  updateAcctHeader();
  updateTabs();
  if (role === 'my-requests') loadMyRequests();
  if (role === 'hod' || role === 'reviewer') startAuthorityListener();
  render();
});

function isVerifiedAuthority(user) {
  return Boolean(user && isAuthorityEmail(user.email) && user.emailVerified);
}

let lastAcctKey = null;
function updateAcctHeader() {
  const acct = document.getElementById('acct');
  if (!acct) return;
  let key = 'guest';
  let html = `<button class="btn sm o" data-go="auth">Sign In</button>`;
  if (currentUser) {
    const isAuthority = isVerifiedAuthority(currentUser);
    const roleTag = isAuthority ? ' (HOD / College Authority)' : '';
    const name = (userProfile?.displayName || userProfile?.companyName || currentUser.email.split('@')[0]) + roleTag;
    key = `user:${currentUser.uid}:${name}`;
    html = `<span class="who" title="${esc(currentUser.email)}">👤 ${esc(name)}</span><button class="btn sm o" data-a="signout">Sign Out</button>`;
  }
  if (key !== lastAcctKey) {
    acct.innerHTML = html;
    lastAcctKey = key;
  }
}

const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let lastSegRect = null;

function positionLiquidThumb(container, { instant = false, fromRect = null } = {}) {
  if (!container) return null;
  let thumb = container.querySelector('.lg-thumb');
  if (!thumb) {
    thumb = document.createElement('span');
    thumb.className = 'lg-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    container.prepend(thumb);
  }
  container.classList.add('lg-ready');

  const active = container.querySelector('button.on');
  if (!active) {
    thumb.style.opacity = '0';
    return null;
  }

  const target = {
    x: active.offsetLeft,
    y: active.offsetTop,
    w: active.offsetWidth,
    h: active.offsetHeight
  };
  if (target.w === 0 || target.h === 0) return null;

  const applyRect = (r, isInstant) => {
    thumb.classList.toggle('lg-instant', isInstant);
    thumb.style.width = `${r.w}px`;
    thumb.style.height = `${r.h}px`;
    thumb.style.transform = `translate3d(${r.x}px, ${r.y}px, 0)`;
    thumb.style.opacity = '1';
  };

  if (instant || !thumb.dataset.lgInit) {
    if (fromRect && !prefersReducedMotion) {
      applyRect(fromRect, true);
      void thumb.offsetWidth;
      thumb.classList.add('lg-moving');
      applyRect(target, false);
      clearTimeout(thumb._mvTimer);
      thumb._mvTimer = setTimeout(() => thumb.classList.remove('lg-moving'), 420);
    } else {
      applyRect(target, true);
      void thumb.offsetWidth;
      thumb.classList.remove('lg-instant');
    }
    thumb.dataset.lgInit = '1';
    thumb.dataset.lgX = String(target.x);
    return target;
  }

  const prevX = Number(thumb.dataset.lgX || target.x);
  const moved = Math.abs(prevX - target.x) > 1;
  if (moved && !prefersReducedMotion) {
    thumb.classList.add('lg-moving');
    clearTimeout(thumb._mvTimer);
    thumb._mvTimer = setTimeout(() => thumb.classList.remove('lg-moving'), 440);
  }
  thumb.dataset.lgX = String(target.x);
  applyRect(target, false);
  return target;
}

function updateTabs() {
  const nav = document.getElementById('tabs');
  if (!nav) return;
  const isAuthority = isVerifiedAuthority(currentUser);
  const tabKey = isAuthority ? 'authority' : currentUser ? 'user' : 'guest';

  // Rebuild button DOM only when the set of tabs actually changes (keeps transitions alive!)
  if (nav.dataset.lgKey !== tabKey) {
    let roleBtn = '';
    if (isAuthority) {
      roleBtn = `<button data-r="hod"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 14l9-5-9-5-9 5 9 5z"/><path d="M12 14l6.16-3.422a12.083 12.083 0 01.665 6.479A11.952 11.952 0 0012 20.055a11.952 11.952 0 00-5.825-2.998 12.078 12.078 0 01.665-6.479L12 14z"/></svg><span>HOD Portal</span></button>`;
    } else if (currentUser) {
      roleBtn = `<button data-r="my-requests"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg><span>My Submissions</span></button>`;
    }

    nav.innerHTML = `
      <span class="lg-thumb" aria-hidden="true"></span>
      <button data-r="home"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg><span>Home</span></button>
      <button data-r="company"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg><span>Submission</span></button>
      <button data-r="track"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg><span>Track</span></button>
      ${roleBtn}
      <button data-r="about"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/></svg><span>About</span></button>
      <button data-r="terms"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg><span>Terms</span></button>
    `;
    nav.dataset.lgKey = tabKey;
  }

  nav.querySelectorAll('button[data-r]').forEach(btn => {
    btn.classList.toggle('on', btn.dataset.r === role);
  });

  // Slide the persistent Liquid Glass droplet smoothly to the active tab
  requestAnimationFrame(() => {
    positionLiquidThumb(nav);
    const active = nav.querySelector('button.on');
    if (active && nav.scrollWidth > nav.clientWidth + 2) {
      active.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', inline: 'nearest', block: 'nearest' });
    }
  });
}

document.getElementById('tabs').onclick = e => {
  const bt = e.target.closest('button'), r = bt && bt.dataset.r;
  if (!r) return;
  goto(r);
};

function logoData({ circular = true, opacity = 1, size = 256 } = {}) {
  try {
    const im = document.querySelector('.bvclogo');
    if (!im || !im.naturalWidth) return null;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    ctx.globalAlpha = opacity;
    if (circular) {
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
    }
    const iw = im.naturalWidth, ih = im.naturalHeight;
    const scale = Math.max(size / iw, size / ih);
    const dw = iw * scale, dh = ih * scale;
    ctx.drawImage(im, (size - dw) / 2, (size - dh) / 2, dw, dh);
    return c.toDataURL('image/png');
  } catch (e) {
    return null;
  }
}

function smartTitle(str) {
  const s = String(str || '').trim();
  if (!s) return 'N/A';
  // Only title-case fully lowercase entries (e.g. "infosys" -> "Infosys"); preserve "TCS", "Wipro Ltd", etc.
  if (s === s.toLowerCase()) {
    return s.replace(/\b[a-z]/g, ch => ch.toUpperCase());
  }
  return s;
}

async function computeCertFingerprint(r) {
  const canonical = [
    r.id || '',
    String(r.roll || '').toUpperCase(),
    String(r.name || '').trim().toUpperCase(),
    r.branch || '',
    String(r.year || ''),
    [...(r.types || [])].sort().join(','),
    r.status || 'approved',
    r.company || '',
    r.decidedBy || '',
    date(r.decidedAt || r.createdAt),
    String(r.remark || '').trim()
  ].join('|');

  if (window.crypto?.subtle && window.TextEncoder) {
    try {
      const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
      const hex = Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
      return hex.match(/.{1,8}/g).join('-');
    } catch (e) { }
  }
  return 'VERIFY-ONLINE-AT-PORTAL';
}

async function makeCert(r) {
  if (!window.jspdf) {
    alert('The PDF tool could not load. Check your internet connection and try again.');
    return;
  }

  const d = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const W = 842, H = 595, CX = W / 2, C = { align: 'center' };
  const certId = String(r.id || 'BVC-RECORD').toUpperCase();
  const candName = String(r.name || 'CANDIDATE').trim().toUpperCase();
  const companyDisplay = smartTitle(r.company);
  const decisionDate = date(r.decidedAt || r.createdAt);
  const approverName = String(r.decidedBy || 'Authorized Examination Authority').trim();
  const remarkText = String(r.remark || '').trim() || 'Verified against official college records.';
  const verifiedItems = names(r.types || []);
  const fingerprint = await computeCertFingerprint(r);
  const fpParts = fingerprint.split('-');
  const fpLine1 = fpParts.slice(0, 4).join(' ');
  const fpLine2 = fpParts.slice(4).join(' ');

  // Official PDF document properties
  d.setProperties({
    title: `BVC Official Verification Certificate - ${certId}`,
    subject: `Academic Background Verification for ${candName} (${r.roll || ''})`,
    author: 'BVC Engineering College (Autonomous), Odalarevu',
    keywords: `BVC Verify, Academic Verification, ${certId}, ${r.roll || ''}`,
    creator: 'BVC Verify Official Portal'
  });

  // 1. Ivory parchment base
  d.setFillColor(252, 251, 247);
  d.rect(0, 0, W, H, 'F');

  // 2. Subtle anti-copy diagonal security micro-watermark grid
  d.setFont('helvetica', 'bold');
  d.setFontSize(10);
  d.setTextColor(238, 232, 219);
  for (let wy = 140; wy < H + 80; wy += 84) {
    for (let wx = -40; wx < W + 60; wx += 290) {
      d.text('BVC ENGINEERING COLLEGE  ·  OFFICIAL RECORD', wx, wy, { angle: 20 });
    }
  }

  // 3. Faint circular college crest watermark in center
  const wm = logoData({ circular: true, opacity: 0.06, size: 320 });
  if (wm) {
    try { d.addImage(wm, 'PNG', CX - 92, 226, 184, 184); } catch (e) { }
  }

  // 4. Multi-layer security frame (Obsidian + Antique Gold + Inner Hairline)
  d.setDrawColor(28, 26, 23);
  d.setLineWidth(2.4);
  d.rect(18, 18, W - 36, H - 36);

  d.setDrawColor(200, 138, 22);
  d.setLineWidth(1.3);
  d.rect(24, 24, W - 48, H - 48);

  d.setDrawColor(227, 184, 90);
  d.setLineWidth(0.6);
  d.rect(28, 28, W - 56, H - 56);

  // Ornamental bottom corner brackets (top is framed by dark header band)
  const drawBottomCorner = (x, y, sx) => {
    d.setDrawColor(200, 138, 22);
    d.setLineWidth(1.2);
    d.line(x, y, x + sx * 22, y);
    d.line(x, y, x, y - 22);
    d.setFillColor(200, 138, 22);
    d.rect(x + (sx > 0 ? 4 : -9), y - 9, 5, 5, 'F');
    d.setDrawColor(28, 26, 23);
    d.setLineWidth(0.7);
    d.line(x + sx * 12, y - 4, x + sx * 30, y - 4);
    d.line(x + sx * 4, y - 12, x + sx * 4, y - 30);
  };
  drawBottomCorner(32, H - 32, 1);
  drawBottomCorner(W - 32, H - 32, -1);

  // 5. Institutional Obsidian Header Band
  d.setFillColor(28, 26, 23);
  d.rect(28, 28, W - 56, 86, 'F');
  d.setFillColor(217, 148, 0);
  d.rect(28, 114, W - 56, 3, 'F');

  // Subtle gold highlight line at top of header
  d.setDrawColor(227, 184, 90);
  d.setLineWidth(0.6);
  d.line(34, 34, W - 34, 34);

  // Circular-masked college emblem inside double gold ring (no white square box!)
  d.setFillColor(255, 255, 255);
  d.circle(78, 71, 32, 'F');
  const lg = logoData({ circular: true, opacity: 1, size: 256 });
  if (lg) {
    try { d.addImage(lg, 'PNG', 47, 40, 62, 62); } catch (e) { }
  }
  d.setDrawColor(217, 148, 0);
  d.setLineWidth(1.5);
  d.circle(78, 71, 32.5, 'S');
  d.setDrawColor(242, 201, 107);
  d.setLineWidth(0.6);
  d.circle(78, 71, 35.5, 'S');

  // College Name & Accreditation Block
  d.setFont('times', 'bold');
  d.setFontSize(12.2);
  d.setTextColor(250, 248, 243);
  d.text('BONAM VENKATA CHALAMAYYA ENGINEERING COLLEGE (AUTONOMOUS)', 126, 57);

  d.setFont('helvetica', 'bold');
  d.setFontSize(8.1);
  d.setTextColor(242, 201, 107);
  d.text('Approved by AICTE   ·   Accredited by NAAC   ·   Affiliated to JNTUK, Kakinada', 126, 74);

  d.setFont('helvetica', 'normal');
  d.setFontSize(7.8);
  d.setTextColor(229, 223, 211);
  d.text('Odalarevu - 533210, Allavaram Mandal, East Godavari District, Andhra Pradesh, India', 126, 89);

  d.setFontSize(7);
  d.setTextColor(192, 184, 170);
  d.text('bvcec.edu.in   ·   bvcbackgroundverifaction.vercel.app', 126, 103);

  // Right Certificate Reference Badge inside header
  d.setFillColor(40, 36, 30);
  d.setDrawColor(217, 148, 0);
  d.setLineWidth(1);
  d.roundedRect(654, 44, 142, 54, 5, 5, 'FD');

  d.setFont('helvetica', 'bold');
  d.setFontSize(6.5);
  d.setTextColor(242, 201, 107);
  d.text('CERTIFICATE REF. NO.', 725, 57, C);

  d.setFont('courier', 'bold');
  d.setFontSize(10.5);
  d.setTextColor(255, 255, 255);
  d.text(certId, 725, 72, C);

  d.setFillColor(76, 175, 80);
  d.circle(683, 86, 3.2, 'F');
  d.setFont('helvetica', 'bold');
  d.setFontSize(7.2);
  d.setTextColor(135, 232, 139);
  d.text('VERIFIED RECORD', 730, 88.5, C);

  // 6. Formal Title Block
  d.setFont('helvetica', 'bold');
  d.setFontSize(7.8);
  d.setTextColor(184, 106, 27);
  d.text('OFFICE OF THE CONTROLLER OF EXAMINATIONS & ACADEMICS', CX, 138, C);

  d.setFont('times', 'bold');
  d.setFontSize(21);
  d.setTextColor(28, 26, 23);
  d.text('CERTIFICATE OF ACADEMIC VERIFICATION', CX, 165, C);

  // Decorative gold divider with central diamond
  d.setDrawColor(200, 138, 22);
  d.setLineWidth(1);
  d.line(240, 175, CX - 10, 175);
  d.line(CX + 10, 175, 602, 175);
  d.setFillColor(200, 138, 22);
  d.lines([[4, 4], [-4, 4], [-4, -4], [4, -4]], CX, 171, [1, 1], 'F', true);

  d.setFont('times', 'italic');
  d.setFontSize(10.2);
  d.setTextColor(85, 80, 73);
  d.text('This is to certify that the academic records of the candidate named below have been duly examined and', CX, 194, C);
  d.text('verified against the official institutional registers and archives of BVC Engineering College (Autonomous).', CX, 207, C);

  // 7. Candidate Spotlight
  let nameSize = 21;
  if (candName.length > 26) nameSize = 18;
  if (candName.length > 36) nameSize = 15;
  d.setFont('times', 'bold');
  d.setFontSize(nameSize);
  d.setTextColor(28, 26, 23);
  d.text(candName, CX, 239, C);

  d.setDrawColor(200, 138, 22);
  d.setLineWidth(1.1);
  d.line(235, 247, 607, 247);

  // 3-Column Candidate Particulars Strip
  d.setFillColor(246, 242, 233);
  d.setDrawColor(214, 204, 186);
  d.setLineWidth(0.8);
  d.roundedRect(64, 258, 714, 38, 4, 4, 'FD');
  d.line(302, 265, 302, 289);
  d.line(540, 265, 540, 289);

  const drawParticular = (cx, label, value, font = 'helvetica') => {
    d.setFont('helvetica', 'bold');
    d.setFontSize(6.5);
    d.setTextColor(136, 128, 114);
    d.text(label, cx, 271, C);
    d.setFont(font, 'bold');
    d.setFontSize(font === 'courier' ? 11.2 : 10.5);
    d.setTextColor(28, 26, 23);
    d.text(String(value || 'N/A'), cx, 287, C);
  };
  drawParticular(183, 'ROLL NUMBER', String(r.roll || 'N/A').toUpperCase(), 'courier');
  drawParticular(421, 'DEPARTMENT / BRANCH', String(r.branch || 'N/A').toUpperCase());
  drawParticular(659, 'YEAR OF PASSING', `Class of ${r.year || 'N/A'}`);

  // 8. Two-Column Verification Details Panels
  const panelY = 310, panelH = 118, panelW = 346;

  // Left Panel: Verified Academic Credentials
  d.setFillColor(255, 255, 255);
  d.setDrawColor(214, 204, 186);
  d.setLineWidth(0.8);
  d.roundedRect(64, panelY, panelW, panelH, 4, 4, 'FD');
  d.setFillColor(244, 238, 224);
  d.rect(64.5, panelY + 0.5, panelW - 1, 22, 'F');
  d.setDrawColor(225, 216, 198);
  d.line(64, panelY + 22.5, 64 + panelW, panelY + 22.5);

  d.setFont('helvetica', 'bold');
  d.setFontSize(7.6);
  d.setTextColor(143, 90, 0);
  d.text('VERIFIED ACADEMIC CREDENTIALS', 78, panelY + 14.5);

  const itemStep = verifiedItems.length > 4 ? 17 : 21;
  verifiedItems.slice(0, 5).forEach((item, idx) => {
    const iy = panelY + 42 + idx * itemStep;
    // Vector green circle + crisp checkmark
    d.setFillColor(46, 125, 50);
    d.circle(83, iy - 3, 5.8, 'F');
    d.setDrawColor(255, 255, 255);
    d.setLineWidth(1.3);
    d.line(80.2, iy - 3, 82.3, iy - 0.9);
    d.line(82.3, iy - 0.9, 86.1, iy - 5.1);

    d.setFont('helvetica', 'bold');
    d.setFontSize(9.2);
    d.setTextColor(40, 38, 34);
    d.text(item, 96, iy);

    d.setFillColor(227, 244, 228);
    d.roundedRect(344, iy - 9.5, 52, 13, 3, 3, 'F');
    d.setFont('helvetica', 'bold');
    d.setFontSize(6.6);
    d.setTextColor(46, 125, 50);
    d.text('VERIFIED', 370, iy - 0.7, C);
  });

  // Right Panel: Verification Record Metadata
  const rx = 432;
  d.setFillColor(255, 255, 255);
  d.setDrawColor(214, 204, 186);
  d.setLineWidth(0.8);
  d.roundedRect(rx, panelY, panelW, panelH, 4, 4, 'FD');
  d.setFillColor(244, 238, 224);
  d.rect(rx + 0.5, panelY + 0.5, panelW - 1, 22, 'F');
  d.setDrawColor(225, 216, 198);
  d.line(rx, panelY + 22.5, rx + panelW, panelY + 22.5);

  d.setFont('helvetica', 'bold');
  d.setFontSize(7.6);
  d.setTextColor(143, 90, 0);
  d.text('VERIFICATION RECORD PARTICULARS', rx + 14, panelY + 14.5);

  const metaRows = [
    ['Requested By:', companyDisplay],
    ['Decision Date:', decisionDate],
    ['Payment Ref.:', r.utr ? String(r.utr).toUpperCase() : certId],
    ['Official Remark:', remarkText]
  ];
  metaRows.forEach(([k, v], idx) => {
    const ry = panelY + 41 + idx * 19;
    d.setFont('helvetica', 'bold');
    d.setFontSize(8.2);
    d.setTextColor(115, 108, 96);
    d.text(k, rx + 14, ry);

    d.setFont('helvetica', idx === 0 ? 'bold' : 'normal');
    d.setFontSize(8.4);
    d.setTextColor(35, 33, 30);
    const valStr = String(v || 'N/A');
    const wrapped = d.splitTextToSize(valStr, 218);
    if (idx === metaRows.length - 1) {
      d.text(wrapped.slice(0, 2), rx + 114, ry);
    } else {
      d.text(wrapped[0] || 'N/A', rx + 114, ry);
    }
  });

  // 9. Bottom Authenticity, Official Seal & Signatory Zone
  // Left: Cryptographic Integrity & Online Verification Box
  d.setFillColor(246, 242, 233);
  d.setDrawColor(200, 138, 22);
  d.setLineWidth(0.9);
  d.roundedRect(64, 444, 294, 86, 4, 4, 'FD');

  d.setFont('helvetica', 'bold');
  d.setFontSize(6.8);
  d.setTextColor(143, 90, 0);
  d.text('DOCUMENT INTEGRITY & ONLINE AUTHENTICATION', 76, 459);

  d.setFont('helvetica', 'bold');
  d.setFontSize(6.8);
  d.setTextColor(80, 74, 65);
  d.text('SHA-256 Tamper-Evident Fingerprint:', 76, 474);

  d.setFont('courier', 'bold');
  d.setFontSize(6.8);
  d.setTextColor(28, 26, 23);
  d.text(fpLine1, 76, 485);
  if (fpLine2) d.text(fpLine2, 76, 494);

  d.setDrawColor(218, 208, 190);
  d.setLineWidth(0.5);
  d.line(76, 501, 346, 501);

  d.setFont('helvetica', 'bold');
  d.setFontSize(6.8);
  d.setTextColor(28, 26, 23);
  d.text('Verify online: bvcbackgroundverifaction.vercel.app/#track', 76, 513);

  d.setFont('helvetica', 'normal');
  d.setFontSize(6.2);
  d.setTextColor(102, 96, 86);
  d.text(`Enter Request ID ${certId} with the requester's confidential Tracking Code.`, 76, 523);

  // Center: Official Vector Circular Institutional Seal
  const sx = 434, sy = 487;
  d.setDrawColor(200, 138, 22);
  d.setLineWidth(0.9);
  d.setLineDashPattern([2, 2], 0);
  d.circle(sx, sy, 42, 'S');
  d.setLineDashPattern([], 0);

  d.setFillColor(251, 246, 232);
  d.setDrawColor(28, 26, 23);
  d.setLineWidth(1.5);
  d.circle(sx, sy, 37.5, 'FD');

  d.setDrawColor(200, 138, 22);
  d.setLineWidth(0.8);
  d.circle(sx, sy, 31.5, 'S');

  d.setFont('helvetica', 'bold');
  d.setFontSize(5.4);
  d.setTextColor(28, 26, 23);
  d.text('BVC COLLEGE', sx, sy - 14.5, C);
  d.setFontSize(4.6);
  d.setTextColor(143, 90, 0);
  d.text('OFFICIAL SEAL', sx, sy - 22, C);

  // Center obsidian ribbon across seal
  d.setFillColor(28, 26, 23);
  d.roundedRect(sx - 40, sy - 8, 80, 16, 2, 2, 'F');
  d.setDrawColor(217, 148, 0);
  d.setLineWidth(0.7);
  d.roundedRect(sx - 40, sy - 8, 80, 16, 2, 2, 'S');

  d.setFont('helvetica', 'bold');
  d.setFontSize(8.4);
  d.setTextColor(245, 198, 92);
  d.text('VERIFIED', sx, sy + 2.8, C);

  d.setFont('helvetica', 'bold');
  d.setFontSize(5.4);
  d.setTextColor(28, 26, 23);
  d.text('ODALAREVU', sx, sy + 16.5, C);
  d.setFontSize(4.6);
  d.setTextColor(143, 90, 0);
  d.text('AUTONOMOUS', sx, sy + 23.5, C);

  // Green verified stamp dot at base of seal
  d.setFillColor(46, 125, 50);
  d.circle(sx, sy + 37.5, 6.2, 'F');
  d.setDrawColor(255, 255, 255);
  d.setLineWidth(1.2);
  d.line(sx - 2.6, sy + 37.5, sx - 0.6, sy + 39.5);
  d.line(sx - 0.6, sy + 39.5, sx + 3, sy + 35.5);

  // Right: Authorized Signatory Block
  const sigCX = 648;
  d.setFont('helvetica', 'bold');
  d.setFontSize(6.8);
  d.setTextColor(143, 90, 0);
  d.text('ELECTRONICALLY APPROVED BY', sigCX, 456, C);

  d.setFont('times', 'italic');
  d.setFontSize(8.6);
  d.setTextColor(46, 125, 50);
  d.text(`Digitally Verified on ${decisionDate}`, sigCX, 476, C);

  d.setDrawColor(28, 26, 23);
  d.setLineWidth(0.9);
  d.line(530, 486, 766, 486);

  d.setFont('times', 'bold');
  d.setFontSize(approverName.length > 28 ? 9.4 : 10.6);
  d.setTextColor(28, 26, 23);
  d.text(approverName, sigCX, 501, { align: 'center', maxWidth: 238 });

  d.setFont('helvetica', 'normal');
  d.setFontSize(7.6);
  d.setTextColor(85, 80, 73);
  d.text('Authorized Verifying Official', sigCX, 514, C);

  d.setFontSize(7.2);
  d.setTextColor(120, 114, 104);
  d.text('BVC Engineering College (Autonomous), Odalarevu', sigCX, 525, C);

  // 10. Formal Footer Bar
  d.setDrawColor(221, 212, 195);
  d.setLineWidth(0.7);
  d.line(40, 543, W - 40, 543);

  d.setFont('helvetica', 'normal');
  d.setFontSize(6.7);
  d.setTextColor(122, 116, 106);
  d.text('Electronically issued via BVC Verify · Confirm authenticity online using Request ID & Tracking Code (hash is informational only) · bvce@bvcgroup.in', 42, 556);

  d.setFont('helvetica', 'bold');
  d.setFontSize(6.7);
  d.setTextColor(80, 74, 65);
  d.text(`Doc Ref: ${certId}`, W - 42, 556, { align: 'right' });

  d.save(`BVC-Verification-${certId}.pdf`);
}

const lk = (i, t, sm, h) => h ? `<a class="lk" href="${esc(safeUrl(h, ['https:']))}" target="_blank" rel="noopener noreferrer"><i>${i}</i><span>${esc(t)}<small>${esc(sm)}</small></span></a>` : `<div class="lk off"><i>${i}</i><span>${esc(t)}<small>${esc(sm)}</small></span></div>`;
const FAQ = [
  ['What do I need to start?', 'Your company and HR details, plus the student\'s full name, roll number, branch and year of passing.'],
  ['Who approves a request?', 'Only the HOD or the Training & Placement (TNP) office can approve or reject a request through the authorized college portal.'],
  ['How do I get the result?', 'You get a request ID and a tracking code when you submit. Enter both on the Track page, or log in to view all your requests and download verified PDF certificates.']
];
const doc = (t, sub, body) => `<h1>${t}</h1><p class="sub">${sub}</p><div class="card doc">${body}</div>`;
const SV = x => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${x}</svg>`;
const SI = {
  ig: SV('<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><path d="M17.5 6.5v.01"/>'),
  web: SV('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
  li: SV('<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 11v6M8 7.5v.01M12 17v-6M12 13.5a2.5 2.5 0 0 1 5 0V17"/>'),
  wa: SV('<path d="M3 21l1.7-5A8.5 8.5 0 1 1 8 19.3z"/><path d="M9 9c0 3 2.5 5.5 5.5 5.5l1-1.5-2-1-1 .7a4 4 0 0 1-1.7-1.7l.7-1-1-2z"/>')
};
const I = {
  award: SV('<circle cx="12" cy="9" r="6"/><path d="M8.5 14.5L7 21l5-3 5 3-1.5-6.5"/>'),
  cap: SV('<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11.5V16c0 1.5 2.7 3 6 3s6-1.5 6-3v-4.5M22 9v6"/>'),
  bank: SV('<path d="M3 10l9-6 9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 21h18"/>'),
  shield: SV('<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>'),
  arrow: SV('<path d="M5 12h14M13 6l6 6-6 6"/>')
};

function home() {
  return `<section class="hero"><div class="heroimg"></div><div class="eyebrow">Bonam Venkata Chalamayya Engineering College &ndash; Odalarevu</div><h1>Academic Verification <span>Portal</span></h1><p>BVC Engineering College (Autonomous), Odalarevu, East Godavari, Andhra Pradesh, is AICTE approved, NAAC accredited and affiliated to JNTUK. Submit and verify student academic records with Firebase real-time backend synchronization.</p><div class="trust">${[['AICTE', 'Approved', I.award], ['NAAC', 'Accredited', I.cap], ['JNTUK', 'Affiliated', I.bank]].map(x => `<div class="tr"><i>${x[2]}</i><div><b>${x[0]}</b><span>${x[1]}</span></div></div>`).join('')}</div></section>
  <section class="card sbm"><i class="sico">${I.shield}</i><div class="sbt"><h2>Submit a verification</h2><p class="sub" style="margin:0 0 14px">Submit a student's details and track the college's decision. Sign in to save your submissions automatically.</p><button class="btn pill" data-go="company">Get Started ${I.arrow}</button></div></section>
  <h2 class="sec">Common questions</h2><div class="svc">${FAQ.map(f => `<div class="card"><h3>${f[0]}</h3><p>${f[1]}</p></div>`).join('')}</div>
  <h2 class="sec">Official BVC links</h2><div class="links">${lk(SI.ig, 'Instagram', 'BVC Engineering College, Odalarevu', 'https://share.google/S3uXgTDYh53UeSGsc')}${lk(SI.web, 'College website', 'bvcec.edu.in', 'https://bvcec.edu.in')}${lk(SI.li, 'LinkedIn', 'bvcec-odalarevu', 'https://www.linkedin.com/school/bvcec-odalarevu/')}${lk(SI.wa, 'WhatsApp channel', 'Latest college updates', 'https://whatsapp.com/channel/0029VbBbf9o5q08lOEu9jl0d')}</div>`;
}

function about() {
  return `<h1>About BVC</h1><p class="sub">BVC Engineering College (Autonomous)</p><div class="card doc"><p>BVC Engineering College (Autonomous) is at Odalarevu in East Godavari District, Andhra Pradesh. It is AICTE approved, NAAC accredited and affiliated to JNTUK, offering B.Tech, M.Tech and diploma programmes along with Ph.D. research admissions.</p><h2>Address</h2><p>B.V.C Engineering College, Odalarevu &ndash; 533210, Allavaram Mandal, East Godavari District, Andhra Pradesh, India.</p></div>
  <h2 class="sec">How verification works</h2><div class="steps3"><div class="card"><i>1</i><h3>Enter student details</h3><p>Provide company HR contacts and student roll number.</p></div><div class="card"><i>2</i><h3>Select scope</h3><p>Choose degree, marks, backlogs, or conduct checks.</p></div><div class="card"><i>3</i><h3>Track & Download</h3><p>College officers review in Firestore; download your formal verification certificate.</p></div></div>
  <h2 class="sec">What can be verified</h2><div class="svc">${TYPES.map(t => `<div class="card"><h3>${t.t}</h3><p>${t.d}</p></div>`).join('')}</div>`;
}

function contact() {
  return `<h1>Contact</h1><p class="sub">BVC Engineering College (Autonomous)</p><div class="grid"><div class="card doc"><h2 style="margin-top:0">General</h2><p>B.V.C Engineering College, Odalarevu &ndash; 533210, Allavaram Mandal, East Godavari District, Andhra Pradesh, India.</p><p>Email: bvce@bvcgroup.in<br>Phone: +91 93925 22444<br>Mon &ndash; Sat, 9:00 AM &ndash; 4:30 PM</p></div><div class="card doc"><h2 style="margin-top:0">Training &amp; Placement Officer</h2><p>Dr. K. Rajashekar<br>Email: tpo.bvce@bvcgroup.in<br>Placements Head: head_cra@bvcgroup.in<br>Phone: +91 80746 15994</p></div></div><div class="grid"><div class="card doc"><h2 style="margin-top:0">Examination Cell (CoE)</h2><p>Controller of Examinations<br>Email: ce.bvce@bvcgroup.in</p></div><div class="card doc"><h2 style="margin-top:0">Technical Support (Developer)</h2><p>Facing a technical issue, payment sync problem, or bug on this portal? Contact the developer directly:<br>Email: <a href="mailto:vkola306@gmail.com?subject=BVC%20Verify%20Technical%20Issue" style="color:var(--pri-d);font-weight:600">vkola306@gmail.com</a></p></div></div>`;
}

function terms() {
  return doc(
    'Terms &amp; Conditions',
    'Effective Date: December 2026 &middot; BVC Verify (BVC Engineering College, Autonomous)',
    `<h2>1. Acceptance &amp; Purpose</h2>
     <p>By accessing or submitting a request on <b>BVC Verify</b>, you agree to these Terms &amp; Conditions. This portal enables employers, background verification agencies, alumni, and other authorized requesters to verify academic records (degree completion, marks/CGPA, backlog history, and attendance/conduct) of students of <b>BVC Engineering College (Autonomous), Odalarevu</b>.</p>

     <h2>2. Eligibility &amp; Candidate Consent</h2>
     <p>You may submit a request using a valid corporate or personal email address. Under the <b>Digital Personal Data Protection (DPDP) Act, 2023</b>, you represent and warrant that you hold free, specific, informed, and unambiguous consent from the student/alumnus (or lawful authority) before submitting their personal and academic details for verification. Submitting unauthorized, false, or misleading requests is strictly prohibited and may result in denial of service and legal action.</p>

     <h2>3. Accuracy of Submitted Details</h2>
     <p>Requesters are solely responsible for entering accurate details, including the student&rsquo;s full name, JNTUK roll number, branch, year of passing, and contact email address. Incorrect or mismatched details may result in delays or rejection of the verification request.</p>

     <h2>4. Verification Fee &amp; Non-Refundable Policy</h2>
     <p>Each verification request requires a processing fee of <b>₹500 INR</b> payable online via UPI prior to submission. Because archival record retrieval, departmental routing, and manual review begin upon submission, <b>the verification fee is strictly non-refundable</b>&mdash;including where a request is rejected, incomplete, duplicated, contains incorrect details entered by the requester, or is withdrawn after submission.</p>
     <p><b>Payment Handling:</b> Do not press the browser Back button or refresh the page while payment is being processed or confirmed. If an amount is debited from your account without generating a Request ID, please email your payment reference/UTR, date, and candidate roll number to <b>bvce@bvcgroup.in</b> for reconciliation (verified duplicate/failed debits are reviewed manually by the college accounts office).</p>

     <h2>5. Review Decisions &amp; Turnaround</h2>
     <p>Only authorized officials of BVC Engineering College (the respective Department HOD, Principal, or Training &amp; Placement Officer) can approve or reject a request after verifying against official college archives. Decisions are recorded with reviewer remarks where applicable. While the college aims to process requests promptly during working days (Mon&ndash;Sat, 9:00 AM&ndash;4:30 PM IST), turnaround times are indicative and may vary during examinations, holidays, or legacy archive checks.</p>

     <h2>6. Tracking Credentials &amp; Notifications</h2>
     <p>Upon successful submission, you receive a <b>Request ID</b> and confidential <b>Tracking Code</b> (also sent to your submitted email address along with approval or rejection updates). You are responsible for keeping the Tracking Code confidential and using downloaded verification certificates solely for legitimate employment or academic verification purposes.</p>

     <h2>7. Acceptable Use &amp; Prohibited Conduct</h2>
     <ul>
       <li>Do not attempt to access, scrape, or enumerate other applicants&rsquo; requests or tracking codes.</li>
       <li>Do not forge, alter, or misrepresent any verification report or PDF certificate issued by the college.</li>
       <li>Do not impersonate college faculty, officials, or employers.</li>
       <li>Do not submit abusive payloads, spam, or automated requests that disrupt portal operations.</li>
     </ul>

     <h2>8. Limitation of Liability</h2>
     <p>To the extent permitted by Indian law, BVC Engineering College (Autonomous) and its technology service providers shall not be liable for indirect, incidental, or consequential damages arising from inaccurate inputs supplied by the requester, delays in third-party banking/UPI or email networks, legacy archive discrepancies, or temporary portal unavailability.</p>

     <h2>9. Updates to Terms</h2>
     <p>The college may update these Terms &amp; Conditions from time to time to reflect institutional procedures or legal requirements. Continued use of the portal after an update constitutes acceptance of the revised terms.</p>

     <h2>10. Governing Law, Jurisdiction &amp; Grievance Officer</h2>
     <p>These Terms are governed by the laws of India, and any disputes shall be subject to the exclusive jurisdiction of the competent courts in East Godavari District, Andhra Pradesh, India. For queries, payment reconciliation, or grievances, contact:<br><b>BVC Engineering College (Autonomous)</b><br>Odalarevu &ndash; 533210, Allavaram Mandal, East Godavari District, Andhra Pradesh, India<br>Email: <b>bvce@bvcgroup.in</b> &middot; Phone: +91 93925 22444</p>`
  );
}

function privacy() {
  return doc(
    'Privacy Policy',
    'Effective Date: December 2026 &middot; Aligned with the Digital Personal Data Protection (DPDP) Act, 2023',
    `<h2>1. Notice &amp; Scope</h2>
     <p>This Privacy Policy explains how <b>BVC Verify</b> (operated for <b>BVC Engineering College (Autonomous), Odalarevu</b>) collects, uses, stores, and protects personal data submitted through this verification portal, in accordance with applicable Indian data protection law, including the <b>Digital Personal Data Protection (DPDP) Act, 2023</b>.</p>

     <h2>2. Information We Collect</h2>
     <ul>
       <li><b>Requester Details:</b> Company/organization name, requester name, email address (work or personal), and optional phone number.</li>
       <li><b>Candidate Details:</b> Student full name, roll number, branch/department, year of passing, and requested verification scope.</li>
       <li><b>Payment Metadata:</b> Verification fee amount, payment order ID, and UPI transaction/UTR reference (the portal does <b>not</b> store your UPI PIN, bank account credentials, or card numbers).</li>
       <li><b>Account Credentials (if signed in):</b> Email address, display name, and authentication tokens managed via Firebase Authentication.</li>
       <li><b>Audit &amp; Delivery Logs:</b> Request status, reviewer decision, official remarks, timestamps, and automated email delivery logs (sent/skipped/failed status).</li>
     </ul>

     <h2>3. Purpose Limitation</h2>
     <p>We process personal data strictly to:</p>
     <ul>
       <li>Verify student academic records against official college registers and archives;</li>
       <li>Process and reconcile verification fees;</li>
       <li>Send automated status emails (Application Received, Approved, or Rejected with reviewer remarks) to the submitted email address and internal alert emails to the relevant Department HOD, Principal, and Placement Cell;</li>
       <li>Issue downloadable verified PDF certificates for approved requests; and</li>
       <li>Maintain audit trails, prevent fraud, and comply with legal or accreditation obligations.</li>
     </ul>
     <p>We do <b>not</b> sell, rent, or use your personal data for marketing or unrelated commercial profiling.</p>

     <h2>4. Data Sharing</h2>
     <p>Data is accessible strictly to authorized BVC Engineering College officials (Department HOD, Principal, and Training &amp; Placement Cell) and necessary infrastructure providers used strictly to operate the portal (Google Firebase for authentication/database, UPI payment processing, and Google Workspace/Gmail for automated email delivery).</p>

     <h2>5. Security Safeguards</h2>
     <p>We implement reasonable technical and organizational safeguards including HTTPS/TLS encryption in transit, role-based access controls restricting HOD portal actions to verified official college email addresses, server-side token verification for decision emails, HTML/input sanitization, and audit logging of review decisions and email dispatches. Applicants must safeguard their confidential Request ID and Tracking Code.</p>

     <h2>6. Data Retention &amp; Deletion</h2>
     <p>Verification requests, review decisions, and payment references are retained for institutional audit, accreditation, and dispute-resolution purposes. Where permitted by college archival obligations and law, Data Principals (students/alumni) or requesters may request correction of inaccurate entries or erasure of personal data once processing is complete.</p>

     <h2>7. Your Rights &amp; Consent Withdrawal</h2>
     <p>Under the DPDP Act, 2023, candidates and users may request access to a summary of their personal data processed on this portal, correction of inaccurate records, erasure where eligible, or withdrawal of consent for future processing (withdrawal does not affect processing already completed lawfully). To exercise these rights, email <b>bvce@bvcgroup.in</b> with your Request ID and supporting proof of identity.</p>

     <h2>8. Grievance Redressal</h2>
     <p>If you have any privacy concern, breach report, or grievance regarding personal data handling on BVC Verify, please contact:<br><b>Office of the Principal / Grievance Redressal Contact</b><br>BVC Engineering College (Autonomous), Odalarevu &ndash; 533210, East Godavari District, Andhra Pradesh, India<br>Email: <b>bvce@bvcgroup.in</b> &middot; Phone: +91 93925 22444</p>`
  );
}

// Authentication Views (Sign In, Sign Up, Forgot Password, Email Verification)
function authView() {
  if (currentUser) {
    const isVerified = currentUser.emailVerified;
    return `<div class="card" style="max-width:480px;margin:20px auto">
      <h2>Signed In</h2>
      <p class="sub">You are currently signed in as <b>${esc(currentUser.email)}</b></p>
      ${!isVerified ? `
        <div class="verify-banner" style="margin:16px 0">
          <div><b>Email not verified:</b> A verification link was sent to your email.</div>
          <div style="display:flex;gap:6px;align-items:center;margin-top:6px">
            <button class="btn-chip" data-a="doResendVerify" ${busy ? 'disabled' : ''}>Resend Link</button>
            <button class="btn-chip pri" data-a="doCheckVerify" ${busy ? 'disabled' : ''}>Check Status</button>
          </div>
        </div>
      ` : `<div class="badge b-approved" style="margin-bottom:12px">✓ Email Verified</div>`}
      ${userProfile?.companyName ? `<p class="meta">Company: <b>${esc(userProfile.companyName)}</b></p>` : ''}
      ${userProfile?.role ? `<p class="meta">Role: <b>${esc(userProfile.role)}</b></p>` : ''}
      <div class="row" style="margin-top:20px">
        <button class="btn o sm" data-a="signout">Sign Out</button>
        <button class="btn sm" data-go="${isVerifiedAuthority(currentUser) ? 'hod' : 'company'}">Continue to Portal</button>
      </div>
    </div>`;
  }

  const isSignUp = authMode === 'signup';
  const isForgot = authMode === 'forgot';
  const isVerify = authMode === 'verify';

  if (isVerify) {
    return `<div class="card verify-card">
      <div class="verify-icon">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
      </div>
      <h2>Verify your Email</h2>
      <p class="sub">We have sent a verification link to <b>${esc(lastRegisteredEmail || currentUser?.email || 'your email')}</b>.</p>
      <div class="banner" style="text-align:left;font-size:13px;margin:16px 0">
        Please check your inbox (and spam folder) and click the link to confirm your email address.
      </div>
      <div class="err" id="e-auth" style="margin-bottom:10px"></div>
      <div style="display:flex;flex-direction:column;gap:10px;margin-top:14px">
        <button class="btn" data-a="doCheckVerify" ${busy ? 'disabled' : ''}>${busy ? 'Checking...' : "I've Clicked The Verification Link ✓"}</button>
        <button class="btn o" data-a="doResendVerify" ${busy ? 'disabled' : ''}>${busy ? 'Sending...' : 'Resend Verification Email'}</button>
        <button class="btn-link" style="margin-top:6px" data-go="company">Continue to Verification Portal →</button>
      </div>
    </div>`;
  }

  return `<div class="card" style="max-width:460px;margin:20px auto">
    <div class="seg">
      <button class="${!isSignUp && !isForgot ? 'on' : ''}" data-a="authMode" data-val="signin">Sign In</button>
      <button class="${isSignUp ? 'on' : ''}" data-a="authMode" data-val="signup">Create Account</button>
    </div>
    
    ${isForgot ? `
      <h2>Reset Password</h2>
      <p class="sub">Enter your email and we'll send you a password reset link.</p>
      <div class="fld"><label>Email address</label><input id="a-email" type="email" placeholder="name@company.com"></div>
      <div class="err" id="e-auth"></div>
      <button class="btn" style="width:100%;margin-top:10px" data-a="doForgot" ${busy ? 'disabled' : ''}>${busy ? 'Sending...' : 'Send Reset Link'}</button>
      <div style="text-align:center;margin-top:14px"><button type="button" class="btn-link" data-a="authMode" data-val="signin">← Back to Sign In</button></div>
    ` : isSignUp ? `
      <h2>Create Company Account</h2>
      <p class="sub">Save and manage all your background verification requests in one place.</p>
      <div class="fld"><label>HR / Contact Full Name</label><input id="a-name" placeholder="e.g. Priya Sharma"></div>
      <div class="fld"><label>Company Name</label><input id="a-company" placeholder="e.g. Infosys Ltd"></div>
      <div class="fld"><label>Work Email</label><input id="a-email" type="email" placeholder="hr@company.com"></div>
      <div class="fld">
        <label>Password (strong password required)</label>
        <div class="pw"><input id="a-pw" type="password" autocomplete="new-password" placeholder="e.g. Hr@2027"><button type="button" class="eye" aria-label="Show password">${EYE}</button></div>
        <ul class="pw-rules" id="pw-rules" aria-live="polite">
          <li data-rule="minLength">At least 8 characters</li>
          <li data-rule="noSpaces">No blank spaces</li>
          <li data-rule="hasUpper">At least 1 capital letter (A&ndash;Z)</li>
          <li data-rule="hasSymbol">At least 1 symbol (e.g. @, #, !, $)</li>
        </ul>
      </div>
      <div class="err" id="e-auth"></div>
      <button class="btn" style="width:100%;margin-top:12px" data-a="doSignup" ${busy ? 'disabled' : ''}>${busy ? 'Creating Account & Sending Link...' : 'Sign Up'}</button>
      <p class="meta" style="margin-top:16px;text-align:center">Already have an account? <button type="button" class="btn-link" data-a="authMode" data-val="signin">Sign In</button></p>
    ` : `
      <h2>Sign In</h2>
      <p class="sub">Sign in with your Email and Password</p>
      <div class="fld"><label>Work Email</label><input id="a-email" type="email" placeholder="hr@company.com"></div>
      <div class="fld"><label>Password</label><div class="pw"><input id="a-pw" type="password"><button type="button" class="eye" aria-label="Show password">${EYE}</button></div></div>
      <div style="text-align:right;margin-bottom:12px"><button type="button" class="btn-link" style="font-size:12.5px" data-a="authMode" data-val="forgot">Forgot password?</button></div>
      <div class="err" id="e-auth"></div>
      <button class="btn" style="width:100%;margin-top:6px" data-a="doSignin" ${busy ? 'disabled' : ''}>${busy ? 'Signing In...' : 'Sign In'}</button>
      <p class="meta" style="margin-top:16px;text-align:center">Need an account? <button type="button" class="btn-link" data-a="authMode" data-val="signup">Create one</button></p>
    `}
  </div>`;
}

// User Dashboard: "My Requests"
function myRequestsView() {
  return `
    <div class="row">
      <div>
        <h1>My Submissions</h1>
        <p class="sub">Verification requests submitted from your account.</p>
      </div>
      <button class="btn sm" data-go="company">New Request +</button>
    </div>
    ${busy ? '<div class="card empty">Loading requests...</div>' :
      !myRequests.length ? `<div class="card empty"><p>No verification requests submitted yet.</p><button class="btn sm" style="margin-top:12px" data-go="company">Submit your first request</button></div>` :
      myRequests.map(r => reqCard(r)).join('')
    }
  `;
}

// HOD & College Authority Dashboard
function hodView() {
  if (!currentUser) {
    return `
      <div class="card" style="max-width:520px;margin:30px auto;text-align:center;padding:36px 24px">
        <div class="verify-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 14l9-5-9-5-9 5 9 5z"/><path d="M12 14l6.16-3.422a12.083 12.083 0 01.665 6.479A11.952 11.952 0 0012 20.055a11.952 11.952 0 00-5.825-2.998 12.078 12.078 0 01.665-6.479L12 14z"/></svg>
        </div>
        <h2>HOD &amp; College Authority Portal</h2>
        <p class="sub">Exclusive portal for Department HODs, Principal, and Training &amp; Placement Officers.</p>
        <div class="banner" style="text-align:left;margin:18px 0;font-size:13px">
          🔒 <b>Authentication Required:</b> Please sign in with an authorized official HOD, Principal, or Placement Cell email address to view and approve verification requests. Student accounts are not permitted.
        </div>
        <button class="btn" style="width:100%" data-go="auth">Sign In with Official Authority Account →</button>
      </div>
    `;
  }

  const isAllowlisted = isAuthorityEmail(currentUser.email);
  if (!isAllowlisted) {
    return `
      <div class="card" style="max-width:520px;margin:30px auto;text-align:center;padding:36px 24px">
        <div style="width:64px;height:64px;border-radius:50%;background:var(--err-l);color:var(--err);display:flex;align-items:center;justify-content:center;margin:0 auto 16px;font-size:30px;font-weight:700">✕</div>
        <h2>Access Restricted</h2>
        <p class="sub">You are signed in as <b>${esc(currentUser.email)}</b>.</p>
        <div class="banner" style="background:var(--err-l);border-color:var(--err);color:var(--err);margin:16px 0;text-align:left;font-size:13px">
          ⚠️ This portal is restricted strictly to authorized official college authority accounts (Department HODs, Principal, or Placement Cell). Student and general <b>@bvcgroup.in</b> emails do not have HOD access.
        </div>
        <div class="row" style="justify-content:center;gap:10px;margin-top:16px">
          <button class="btn o sm" data-a="signout">Sign Out / Switch Account</button>
          <button class="btn sm" data-go="home">Return Home</button>
        </div>
      </div>
    `;
  }

  if (!currentUser.emailVerified) {
    return `
      <div class="card" style="max-width:520px;margin:30px auto;text-align:center;padding:36px 24px">
        <h2>Verify Your Official Email</h2>
        <p class="sub">You are signed in as <b>${esc(currentUser.email)}</b>.</p>
        <div class="banner" style="text-align:left;margin:16px 0;font-size:13px">
          🔒 Please verify ownership of this official authority mailbox before accessing candidate records. Check your inbox (and spam folder) and click the verification link.
        </div>
        <div style="display:flex;flex-direction:column;gap:10px;margin-top:14px">
          <button class="btn" data-a="doCheckVerify" ${busy ? 'disabled' : ''}>${busy ? 'Checking...' : "I've Verified My Email ✓"}</button>
          <button class="btn o" data-a="doResendVerify" ${busy ? 'disabled' : ''}>${busy ? 'Sending...' : 'Resend Verification Email'}</button>
          <button class="btn-link" data-a="signout">Sign Out</button>
        </div>
      </div>
    `;
  }

  // Filter requests
  const total = allAuthorityRequests.length;
  const pendingCount = allAuthorityRequests.filter(r => r.status === 'pending').length;
  const approvedCount = allAuthorityRequests.filter(r => r.status === 'approved').length;
  const rejectedCount = allAuthorityRequests.filter(r => r.status === 'rejected').length;

  let list = allAuthorityRequests;
  if (hodFilterBranch !== 'ALL') {
    list = list.filter(r => r.branch === hodFilterBranch);
  }
  if (hodFilterStatus !== 'ALL') {
    list = list.filter(r => r.status === hodFilterStatus);
  }
  if (hodSearchQuery) {
    const q = hodSearchQuery.toLowerCase();
    list = list.filter(r =>
      (r.name && r.name.toLowerCase().includes(q)) ||
      (r.roll && r.roll.toLowerCase().includes(q)) ||
      (r.company && r.company.toLowerCase().includes(q)) ||
      (r.id && r.id.toLowerCase().includes(q))
    );
  }

  const branches = ['ALL', 'CSE', 'CSE (AI & ML)', 'ECE', 'EEE', 'MECH', 'CIVIL', 'IT'];
  const statuses = ['ALL', 'pending', 'approved', 'rejected'];

  return `
    <div class="row" style="align-items:center;margin-bottom:12px">
      <div>
        <h1>HOD &amp; Authority Dashboard</h1>
        <p class="sub">Departmental verification requests &bull; Signed in as <b>${esc(currentUser.email)}</b></p>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn sm o" data-a="refreshAuthority">${busy ? 'Refreshing...' : '🔄 Refresh List'}</button>
      </div>
    </div>

    <!-- Stats Cards -->
    <div class="stats">
      <div class="stat"><b style="color:var(--txt)">${total}</b><span>Total Requests</span></div>
      <div class="stat"><b style="color:var(--pri)">${pendingCount}</b><span>Pending Review</span></div>
      <div class="stat"><b style="color:var(--ok)">${approvedCount}</b><span>Approved</span></div>
      <div class="stat"><b style="color:var(--err)">${rejectedCount}</b><span>Rejected</span></div>
    </div>

    <!-- Department & Status Filters -->
    <div class="card" style="padding:14px;margin-bottom:16px">
      <div style="font-size:12.5px;font-weight:600;color:var(--txt2);margin-bottom:8px">FILTER BY DEPARTMENT / BRANCH:</div>
      <div class="filters" style="margin-bottom:12px">
        ${branches.map(b => `<button class="${hodFilterBranch === b ? 'on' : ''}" data-a="setHodBranch" data-val="${b}">${b}</button>`).join('')}
      </div>
      <div style="font-size:12.5px;font-weight:600;color:var(--txt2);margin-bottom:8px">FILTER BY STATUS:</div>
      <div class="filters" style="margin-bottom:12px">
        ${statuses.map(s => `<button class="${hodFilterStatus === s ? 'on' : ''}" data-a="setHodStatus" data-val="${s}">${s.toUpperCase()}</button>`).join('')}
      </div>
      <div>
        <input id="hodSearch" placeholder="🔍 Search student name, roll number, or company..." value="${esc(hodSearchQuery)}" style="padding:9px 12px;font-size:14px">
      </div>
    </div>

    ${allAuthorityRequests.length >= 100 ? `<div class="banner" style="margin-bottom:12px;font-size:12.5px">Showing the latest 100 requests. Use filters or search to find specific records.</div>` : ''}

    <!-- Requests List -->
    ${busy ? '<div class="card empty">Loading candidate verification requests...</div>' :
      !list.length ? '<div class="card empty">No verification requests found matching your filters.</div>' :
      list.map(r => `
        <div class="req card">
          <div class="row">
            <div>
              <h3>${esc(r.name)} <span class="meta">&middot; Roll: <b>${esc(r.roll)}</b></span></h3>
              <div class="meta"><b>Branch:</b> ${esc(r.branch)} &middot; <b>Class of:</b> ${esc(r.year)}</div>
              <div class="meta"><b>Company:</b> ${esc(r.company)} &middot; <b>HR:</b> ${esc(r.hrName || '')} (${esc(r.hrEmail || '')})</div>
              <div class="meta"><b>Request ID:</b> <code>${esc(r.id)}</code> &middot; <b>Date:</b> ${date(r.createdAt)}</div>
            </div>
            <div>${badge(r.status)}</div>
          </div>
          <div class="chips">${names(r.types).map(n => `<span class="chip">${esc(n)}</span>`).join('')}</div>
          ${r.utr ? `<div class="meta" style="margin-top:6px">Payment UTR: <code>${esc(r.utr)}</code></div>` : ''}

          ${r.status === 'pending' ? `
            <div style="margin-top:14px;border-top:1px solid var(--div);padding-top:12px">
              <div class="grid" style="margin-bottom:10px">
                <div>
                  <label>Approver / Signer Designation</label>
                  <input id="signer-${esc(r.id)}" placeholder="e.g. Dr. K. Rao (HOD CSE)" value="${esc(userProfile?.displayName || 'HOD - ' + (r.branch || ''))}">
                </div>
                <div>
                  <label>Official Remark</label>
                  <input id="rem-${esc(r.id)}" placeholder="e.g. Verified against college register; degree conferred.">
                </div>
              </div>
              <div class="row" style="justify-content:flex-end;gap:8px">
                <button class="btn no sm" data-a="doReject" data-id="${esc(r.id)}">Reject Request</button>
                <button class="btn ok sm" data-a="doApprove" data-id="${esc(r.id)}">✓ Approve Verification</button>
              </div>
            </div>
          ` : `
            <div style="margin-top:12px;border-top:1px solid var(--div);padding-top:10px;font-size:13px;color:var(--txt2)">
              <div><b>Decided By:</b> ${esc(r.decidedBy || 'College Authority')} on ${date(r.decidedAt || r.createdAt)}</div>
              ${r.remark ? `<div><b>Remark:</b> ${esc(r.remark)}</div>` : ''}
              ${r.status === 'approved' ? `
                <div style="margin-top:10px">
                  <button class="btn sm o" data-a="cert" data-id="${esc(r.id)}">📥 Download Verified Certificate (PDF)</button>
                </div>
              ` : ''}
            </div>
          `}
        </div>
      `).join('')
    }
  `;
}

function company_form() {
  const steps = ['Details', PAY.on ? 'Verification & payment' : 'Verification', 'Done'];
  const sh = `<div class="steps">${steps.map((s, i) => `<div class="${i + 1 <= step ? 'on' : ''}">${i + 1}. ${s}</div>`).join('')}</div>`;
  const head = `<div class="row"><div><h1>Verify a student</h1><p class="sub">Add student credentials and the college will confirm.</p></div><button class="btn o sm" data-go="track">Track a request</button></div>`;
  const fld = (l, id, extra, err) => `<div><label>${l}</label><input id="${id}" ${extra || ''}><div class="err" id="e-${err || id}"></div></div>`;

  if (step === 1) {
    return head + sh + `
    ${!currentUser ? `<div class="banner">💡 <b>Tip:</b> <button type="button" class="btn-chip" data-go="auth">Sign in with email →</button> to track all your requests in real-time. Guest submissions are also supported!</div>` : ''}
    <div class="card"><div class="grid">
    ${fld('Company name', 'company', `value="${esc(draft.company || '')}"`)}
    ${fld('HR / Requester name', 'hrName', `value="${esc(draft.hrName || '')}"`)}
    ${fld('Email address (work or personal)', 'hr', `type="email" placeholder="name@gmail.com or hr@company.com" value="${esc(draft.hr || '')}"`)}
    ${fld('Phone number (optional)', 'phone', `inputmode="tel" placeholder="10-digit mobile number" value="${esc(draft.phone || '')}"`)}
    ${fld('Student full name', 'name', `value="${esc(draft.name || '')}"`)}
    ${fld('Roll number', 'roll', `placeholder="e.g. 21221A0572" value="${esc(draft.roll || '')}"`)}
    <div><label>Branch</label><select id="branch">${['CSE', 'CSE (AI & ML)', 'ECE', 'EEE', 'MECH', 'CIVIL', 'IT'].map(b => `<option ${draft.branch === b ? 'selected' : ''}>${b}</option>`).join('')}</select></div>
    ${fld('Year of passing', 'year', `inputmode="numeric" maxlength="4" placeholder="e.g. 2025" value="${esc(draft.year || '')}"`)}</div>
    <div style="margin-top:18px;text-align:right"><button class="btn" data-a="next1">Continue</button></div></div>`;
  }

  if (step === 2) {
    const sel = draft.types || ['degree', 'marks'];
    if (!draft.types) draft.types = sel;
    return head + sh + `<div class="card">
      <h2>Select Verification Scope</h2>
      <p class="sub">Choose the academic credentials to verify for <b>${esc(draft.name)}</b> (Roll: ${esc(draft.roll)}):</p>
      ${TYPES.map(t => `<label class="opt"><input type="checkbox" value="${t.id}" ${sel.includes(t.id) ? 'checked' : ''}><span class="t">${t.t}<small>${t.d}</small></span><span class="p">✓ Included</span></label>`).join('')}
      <div id="payarea">${payBlock(500)}</div>
      <div class="err" id="e-pay"></div>
      <div class="row" style="margin-top:16px"><button class="btn o" data-a="back" ${busy ? 'disabled' : ''}>← Back to Details</button></div>
    </div>`;
  }

  return head + sh + `<div class="card ok-box">
    <div class="tick">&#10003;</div>
    <h2>Request Submitted &amp; Payment Confirmed!</h2>
    <p class="sub">Your payment of <b>₹500 INR</b> has been verified successfully via UPI. The verification request for <b>${esc(sent.name)}</b> is now submitted to the college.</p>
    <div class="idgrid">
      <div class="idbox"><small>Request ID</small><b>${esc(sent.id)}</b></div>
      <div class="idbox"><small>Tracking Code</small><b>${esc(sent.code)}</b></div>
    </div>
    <div class="banner" style="text-align:left">
      ${sent.emailSent
        ? `✓ Notifications have been dispatched simultaneously to the <b>${esc(draft.branch || 'Department')} HOD</b>, <b>Principal</b>, and <b>Placement Cell</b>. You can track status anytime using your Request ID and Tracking Code.`
        : `✓ Your request is saved securely in our database! Please save the Request ID and Tracking Code above immediately — automated confirmation email delivery was delayed.`}
    </div>
    <div class="row" style="justify-content:center;gap:10px;margin-top:18px">
      <button class="btn" data-a="trackNow">Track This Request →</button>
      <button class="btn o" data-a="new">Submit Another Verification</button>
    </div>
  </div>`;
}

function track() {
  const form = `<div class="card" style="max-width:460px"><div class="fld"><label>Request ID</label><input id="tId" placeholder="e.g. BVC-ABC123" autocapitalize="characters" value="${esc(trackIn.id)}"></div><div class="fld"><label>Tracking code</label><input id="tCode" placeholder="10-character code" autocapitalize="characters" autocomplete="off" value="${esc(trackIn.code)}"></div><div class="err" id="e-track"></div><button class="btn" style="width:100%;margin-top:12px" data-a="check" ${busy ? 'disabled' : ''}>${busy ? 'Checking Firestore...' : 'Check status'}</button></div>`;
  return `<h1>Track a request</h1><p class="sub">Enter the request ID and tracking code you received when you submitted.</p>` + form + (found ? `<div style="margin-top:16px">${reqCard(found)}</div>` : '');
}

function reqCard(r) {
  return `<div class="req"><div class="row"><div><h3>${esc(r.name)} <span class="meta">&middot; ${esc(r.roll)}</span></h3><div class="meta">${esc(r.branch)} &middot; Class of ${esc(r.year)}</div><div class="meta">${esc(r.company)} &middot; ${esc(r.id)} &middot; ${date(r.createdAt)}</div></div>${badge(r.status)}</div>
  <div class="chips">${names(r.types).map(n => `<span class="chip">${esc(n)}</span>`).join('')}</div>
  ${r.remark ? `<div class="meta" style="margin-top:6px"><b>College remark:</b> ${esc(r.remark)}</div>` : ''}
  ${r.decidedBy ? `<div class="meta">Decided by <b>${esc(r.decidedBy)}</b> &middot; ${date(r.decidedAt)}</div>` : ''}
  ${r.status === 'pending' ? '<div class="meta" style="margin-top:8px;color:var(--warn-t)">⏳ Waiting for the college examination authority to review this request.</div>' : ''}
  ${r.status === 'approved' ? `<div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn sm" data-a="cert" data-id="${esc(r.id)}">Download verified certificate (PDF)</button></div>` : ''}</div>`;
}

async function loadMyRequests() {
  if (!currentUser) return;
  busy = true;
  render();
  try {
    myRequests = await fetchUserRequests(currentUser.uid);
  } catch (err) {
    console.error(err);
  } finally {
    busy = false;
    render();
  }
}

function startAuthorityListener() {
  if (authorityUnsub) { authorityUnsub(); authorityUnsub = null; }
  if (!isVerifiedAuthority(currentUser)) return;
  busy = true;
  render();
  authorityUnsub = subscribeAuthorityRequests(
    list => {
      allAuthorityRequests = list;
      busy = false;
      render();
    },
    err => {
      console.warn("Authority live listener falling back to single fetch:", err);
      loadAuthorityRequests();
    }
  );
}

async function loadAuthorityRequests() {
  busy = true;
  render();
  try {
    allAuthorityRequests = await fetchAllRequestsForAuthority();
  } catch (err) {
    console.error(err);
  } finally {
    busy = false;
    render();
  }
}

async function startGramPay() {
  const sel = draft.types || [];
  if (!sel.length) {
    const el = document.getElementById('e-pay');
    if (el) el.textContent = 'Please select at least one item to verify.';
    return;
  }
  busy = true;
  render();
  try {
    const order = await createGramPaymentOrder({
      customerName: draft.hrName || draft.company,
      customerPhone: draft.phone,
      roll: draft.roll,
      note: `BVC Verification: ${draft.name} (${draft.roll})`
    });
    currentGramOrder = order;
    gramSecondsLeft = order.valid_seconds || 300;
    busy = false;
    render();

    // Start countdown timer
    if (gramCountdownTimer) clearInterval(gramCountdownTimer);
    gramCountdownTimer = setInterval(() => {
      gramSecondsLeft--;
      const el = document.getElementById('gram-timer');
      if (el) {
        const m = Math.floor(Math.max(0, gramSecondsLeft) / 60);
        const s = ('0' + (Math.max(0, gramSecondsLeft) % 60)).slice(-2);
        el.textContent = `${m}:${s}`;
      }
      if (gramSecondsLeft <= 0) {
        clearInterval(gramCountdownTimer);
        clearInterval(gramPollTimer);
      }
    }, 1000);

    // Lazy-load checkout popup script only on the payment step (never loaded on /hod)
    await ensureCheckoutScriptLoaded();

    // Automatically open checkout popup when available
    openGramCheckoutPopup(order.payment_url, {
      onSuccess: async p => {
        await handlePaymentCompleted(p);
      },
      onExpired: () => {
        alert('Payment window expired. Please create a new payment order.');
        cancelGramPay();
      }
    });

    // Start polling payment verification every 3 seconds
    startGramPolling(order.order_id);
  } catch (err) {
    busy = false;
    render();
    const el = document.getElementById('e-pay');
    if (el) el.textContent = err.message;
  }
}

function startGramPolling(orderId) {
  if (gramPollTimer) clearInterval(gramPollTimer);
  gramPollTimer = setInterval(async () => {
    if (!currentGramOrder || currentGramOrder.order_id !== orderId) {
      clearInterval(gramPollTimer);
      return;
    }
    try {
      const res = await verifyGramPaymentOrder(orderId);
      if (res.isPaid) {
        clearInterval(gramPollTimer);
        if (gramCountdownTimer) clearInterval(gramCountdownTimer);
        await handlePaymentCompleted({
          order_id: orderId,
          amount: res.amount || 500,
          utr: res.utr || orderId
        });
      }
    } catch (e) {
      console.warn("Polling payment check:", e);
    }
  }, 3000);
}

function cancelGramPay() {
  if (gramPollTimer) clearInterval(gramPollTimer);
  if (gramCountdownTimer) clearInterval(gramCountdownTimer);
  gramPollTimer = null;
  gramCountdownTimer = null;
  currentGramOrder = null;
  render();
}

async function handlePaymentCompleted(p) {
  const orderId = String(p?.order_id || currentGramOrder?.order_id || '').trim();
  if (!orderId) return;
  // Re-entrancy mutex prevents duplicate submissions when popup callback + 3s poll race
  if (submittingPaymentOrderId === orderId) return;
  submittingPaymentOrderId = orderId;

  if (gramPollTimer) clearInterval(gramPollTimer);
  if (gramCountdownTimer) clearInterval(gramCountdownTimer);
  gramPollTimer = null;
  gramCountdownTimer = null;
  busy = true;
  render();
  try {
    // Authoritative server-side flow: verifies payment status directly, enforces one-time orderId,
    // writes to Firestore, and dispatches confirmation + authority emails.
    const res = await submitVerifiedOrder(
      {
        orderId,
        company: draft.company,
        hrName: draft.hrName,
        hrEmail: draft.hr,
        hrPhone: draft.phone,
        name: draft.name,
        roll: draft.roll,
        branch: draft.branch,
        year: draft.year,
        types: draft.types && draft.types.length ? draft.types : ['degree']
      },
      auth.currentUser
    );
    let emailSent = Boolean(res.emailSent);
    if (!emailSent) {
      // Quiet single fallback retry via /api/send-email if initial server dispatch had a transient hiccup
      try {
        await notifyApplicationReceived(res.id, res.trackingCode);
        emailSent = true;
      } catch (emailErr) {
        console.warn('Confirmation email retry delayed:', emailErr.message);
      }
    }
    sent = { ...res, emailSent };
    trackIn = { id: res.id, code: res.trackingCode };
    currentGramOrder = null;
    submittingPaymentOrderId = null;
    draft = {};
    busy = false;
    step = 3;
    render();
  } catch (err) {
    submittingPaymentOrderId = null;
    busy = false;
    render();
    alert('Could not complete verification submission: ' + err.message);
  }
}

async function checkStatus() {
  const er = document.getElementById('e-track');
  const id = document.getElementById('tId').value.trim().toUpperCase();
  const code = document.getElementById('tCode').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  trackIn = { id, code };
  if (!id || !code) {
    er.textContent = 'Enter both the request ID and the tracking code.';
    return;
  }
  busy = true; found = null; render();
  try {
    found = await fetchRequestStatus(id, code);
  } catch (e) {
    busy = false;
    render();
    document.getElementById('e-track').textContent = e.message;
    return;
  }
  busy = false; render();
}

function goto(r, push = true) {
  role = r;
  view = 'form';
  step = 1;
  if (r !== 'track') found = null;
  window.scrollTo(0, 0);
  if (push) {
    const targetUrl = r === 'hod' ? '/hod' : (r === 'home' ? '/' : `/#${r}`);
    try {
      if (window.location.pathname !== targetUrl && window.location.hash !== `#${r}`) {
        history.pushState({ role: r }, '', targetUrl);
      }
    } catch (e) {}
  }
  updateTabs();
  if (r === 'my-requests') loadMyRequests();
  if (r === 'hod' || r === 'reviewer') {
    startAuthorityListener();
  } else if (authorityUnsub) {
    authorityUnsub();
    authorityUnsub = null;
  }
  render();
}

window.addEventListener('popstate', () => {
  const r = detectRoleFromUrl();
  if (r !== role) goto(r, false);
});

window.addEventListener('hashchange', () => {
  const r = detectRoleFromUrl();
  if (r !== role) goto(r, false);
});

function render() {
  updateAcctHeader();
  updateTabs();
  const a = document.getElementById('app');
  if (!a) return;
  const nb = fromNexora ? '<div class="banner">You opened this from the Nexora app.</div>' : '';
  const verifyNotice = (currentUser && !currentUser.emailVerified && role !== 'auth') ? `
    <div class="verify-banner">
      <div><b>📧 Verify your email:</b> A verification link was sent to <b>${esc(currentUser.email)}</b>. Check your inbox to verify your account.</div>
      <div style="display:flex;gap:6px;align-items:center">
        <button type="button" class="btn-chip" data-a="doResendVerify" ${busy ? 'disabled' : ''}>Resend Link</button>
        <button type="button" class="btn-chip pri" data-a="doCheckVerify" ${busy ? 'disabled' : ''}>Check Status</button>
      </div>
    </div>` : '';

  a.innerHTML = nb + verifyNotice + (
    role === 'home' ? home() :
    role === 'about' ? about() :
    role === 'terms' ? terms() :
    role === 'privacy' ? privacy() :
    role === 'contact' ? contact() :
    role === 'track' ? track() :
    role === 'auth' ? authView() :
    role === 'my-requests' ? myRequestsView() :
    (role === 'hod' || role === 'reviewer') ? hodView() :
    company_form()
  );
  bind();
}

function bind() {
  const a = document.getElementById('app');
  if (!a) return;

  // Mount / glide Liquid Glass thumb on auth switcher (.seg)
  const seg = a.querySelector('.seg');
  if (seg) {
    const prev = lastSegRect;
    lastSegRect = null;
    requestAnimationFrame(() => positionLiquidThumb(seg, { fromRect: prev }));
  }

  // Eye toggle for password
  a.querySelectorAll('.eye').forEach(btn => {
    btn.onclick = () => {
      const inp = btn.previousElementSibling;
      if (inp.type === 'password') {
        inp.type = 'text';
        btn.innerHTML = EYEOFF;
      } else {
        inp.type = 'password';
        btn.innerHTML = EYE;
      }
    };
  });

  // Live password strength checklist on Sign Up form
  const pwRulesList = document.getElementById('pw-rules');
  const pwInput = document.getElementById('a-pw');
  if (pwRulesList && pwInput) {
    const syncPwRules = () => {
      const val = pwInput.value;
      const rules = checkPasswordRules(val);
      pwRulesList.querySelectorAll('li[data-rule]').forEach(li => {
        const key = li.dataset.rule;
        const ok = Boolean(rules[key]);
        li.classList.toggle('ok', ok);
        li.classList.toggle('bad', val.length > 0 && !ok);
      });
    };
    pwInput.addEventListener('input', syncPwRules);
    syncPwRules();
  }

  // Search candidate filter in HOD Dashboard
  const hodSearch = document.getElementById('hodSearch');
  if (hodSearch) {
    hodSearch.oninput = e => {
      hodSearchQuery = e.target.value;
      render();
      const reInp = document.getElementById('hodSearch');
      if (reInp) {
        reInp.focus();
        reInp.selectionStart = reInp.selectionEnd = reInp.value.length;
      }
    };
  }

  a.onclick = async e => {
    const t = e.target.closest('button,[data-a]');
    if (!t) return;
    if (t.dataset.go) return goto(t.dataset.go);

    const act = t.dataset.a;
    if (!act) return;

    if (act === 'cert') {
      const reqId = t.dataset.id;
      const targetReq = found?.id === reqId ? found : myRequests.find(r => r.id === reqId) || allAuthorityRequests.find(r => r.id === reqId) || found;
      if (targetReq) {
        try {
          await makeCert(targetReq);
        } catch (err) {
          alert('Could not generate certificate PDF: ' + err.message);
        }
      }
      return;
    }

    if (act === 'signout') {
      if (authorityUnsub) { authorityUnsub(); authorityUnsub = null; }
      await signOutUser();
      goto('home');
      return;
    }

    if (act === 'authMode') {
      const seg = a.querySelector('.seg');
      const curActive = seg && seg.querySelector('button.on');
      lastSegRect = curActive
        ? { x: curActive.offsetLeft, y: curActive.offsetTop, w: curActive.offsetWidth, h: curActive.offsetHeight }
        : null;
      authMode = t.dataset.val;
      render();
      return;
    }

    if (act === 'doSignin') {
      const email = document.getElementById('a-email').value.trim();
      const pw = document.getElementById('a-pw').value;
      const er = document.getElementById('e-auth');
      if (!email || !pw) { er.textContent = 'Please enter both email and password.'; return; }
      busy = true; render();
      try {
        await signInUser(email, pw);
        busy = false;
        goto(isAuthorityEmail(email) ? 'hod' : 'company');
      } catch (err) {
        busy = false;
        render();
        const errEl = document.getElementById('e-auth');
        if (errEl) {
          const m = err.message || '';
          if (m.includes('invalid-credential') || m.includes('wrong-password') || m.includes('user-not-found')) {
            errEl.textContent = 'Invalid email or password. Please check your credentials.';
          } else if (m.includes('invalid-email')) {
            errEl.textContent = 'Please enter a valid email address.';
          } else {
            errEl.textContent = m.replace(/^Firebase:\s*/, '').replace(/\s*\(auth\/[^)]+\)\.?$/, '');
          }
        }
      }
      return;
    }

    if (act === 'doSignup') {
      const name = document.getElementById('a-name').value.trim();
      const company = document.getElementById('a-company').value.trim();
      const email = document.getElementById('a-email').value.trim();
      const pw = document.getElementById('a-pw').value;
      const er = document.getElementById('e-auth');
      if (!name || !company || !email || !pw) { er.textContent = 'Please fill in all fields.'; return; }
      const pwCheck = validatePassword(pw);
      if (!pwCheck.valid) {
        er.textContent = 'Password must contain: ' + pwCheck.errors.join(', ') + '.';
        return;
      }
      busy = true; render();
      try {
        await signUpUser(email, pw, name, company);
        lastRegisteredEmail = email;
        authMode = 'verify';
        busy = false;
        render();
      } catch (err) {
        busy = false;
        render();
        const errEl = document.getElementById('e-auth');
        if (errEl) {
          const m = err.message || '';
          if (m.includes('email-already-in-use')) {
            errEl.textContent = 'An account with this email already exists. Please Sign In.';
          } else if (m.includes('weak-password')) {
            errEl.textContent = 'Password must be at least 8 characters and include a capital letter and symbol.';
          } else if (m.includes('invalid-email')) {
            errEl.textContent = 'Please enter a valid email address.';
          } else {
            errEl.textContent = m.replace(/^Firebase:\s*/, '').replace(/\s*\(auth\/[^)]+\)\.?$/, '');
          }
        }
      }
      return;
    }

    if (act === 'doResendVerify') {
      busy = true; render();
      try {
        await resendVerificationEmail();
        busy = false;
        alert('Verification email has been sent! Please check your inbox.');
        render();
      } catch (err) {
        busy = false;
        render();
        alert('Could not resend email: ' + err.message.replace('Firebase: ', ''));
      }
      return;
    }

    if (act === 'doCheckVerify') {
      busy = true; render();
      try {
        const verified = await checkEmailVerified();
        busy = false;
        if (verified) {
          alert('🎉 Email verified successfully!');
          goto(isAuthorityEmail(currentUser?.email) ? 'hod' : 'company');
        } else {
          alert('Email is not verified yet. Please click the link sent to your inbox and try again.');
          render();
        }
      } catch (err) {
        busy = false;
        render();
        alert('Error checking status: ' + err.message.replace('Firebase: ', ''));
      }
      return;
    }

    if (act === 'doForgot') {
      const email = document.getElementById('a-email').value.trim();
      const er = document.getElementById('e-auth');
      if (!email || !/^\S+@\S+\.\S+$/.test(email)) { er.textContent = 'Enter a valid email address.'; return; }
      busy = true; render();
      try {
        await resetUserPassword(email);
      } catch (err) {
        console.warn('Password reset request:', err?.code || err?.message);
      }
      // Generic message prevents account enumeration
      busy = false;
      alert('If an account exists for that email address, a password reset link has been sent.');
      authMode = 'signin';
      render();
      return;
    }

    if (act === 'refreshReview' || act === 'refreshAuthority') {
      return loadAuthorityRequests();
    }

    if (act === 'setHodBranch') {
      hodFilterBranch = t.dataset.val;
      render();
      return;
    }

    if (act === 'setHodStatus') {
      hodFilterStatus = t.dataset.val;
      render();
      return;
    }

    if (act === 'doApprove' || act === 'doReject') {
      const reqId = t.dataset.id;
      const isApprove = act === 'doApprove';
      const remInput = document.getElementById('rem-' + reqId);
      const remark = remInput ? remInput.value.trim() : '';
      const signerInput = document.getElementById('signer-' + reqId);
      const signer = signerInput && signerInput.value.trim() ? signerInput.value.trim() : (userProfile?.displayName || userProfile?.role?.toUpperCase() || 'HOD / College Authority');
      busy = true; render();
      try {
        const decision = isApprove ? 'approved' : 'rejected';
        await reviewRequest(reqId, decision, remark, signer);
        try {
          await notifyApplicationDecision(decision, reqId, auth.currentUser);
        } catch (emailErr) {
          console.warn('Decision email notification failed:', emailErr.message);
          alert(`Request marked as ${decision.toUpperCase()}, but the HR notification email could not be sent: ${emailErr.message}`);
        }
        await loadAuthorityRequests();
      } catch (err) {
        alert('Failed to update request: ' + err.message);
      } finally {
        busy = false;
        render();
      }
      return;
    }

    if (act === 'startGramPay') {
      return startGramPay();
    }

    if (act === 'openGramModal') {
      if (currentGramOrder?.payment_url) {
        await ensureCheckoutScriptLoaded();
        openGramCheckoutPopup(currentGramOrder.payment_url, {
          onSuccess: handlePaymentCompleted,
          onExpired: () => {
            alert('Payment session expired. Please restart.');
            cancelGramPay();
          }
        });
      }
      return;
    }

    if (act === 'checkGramPayment') {
      if (!currentGramOrder) return;
      busy = true; render();
      try {
        const res = await verifyGramPaymentOrder(currentGramOrder.order_id);
        if (res.isPaid) {
          await handlePaymentCompleted({
            order_id: currentGramOrder.order_id,
            amount: res.amount || 500,
            utr: res.utr || currentGramOrder.order_id
          });
          return;
        } else {
          busy = false;
          render();
          alert('Status: ' + (res.status || 'PENDING') + '. Waiting for payment confirmation.');
        }
      } catch (err) {
        busy = false;
        render();
        alert('Could not verify status: ' + err.message);
      }
      return;
    }

    if (act === 'cancelGramPayment') {
      cancelGramPay();
      return;
    }

    if (act === 'new') { cancelGramPay(); draft = {}; sent = null; step = 1; view = 'form'; return render(); }
    if (act === 'back') { cancelGramPay(); step = 1; return render(); }
    if (act === 'check') return checkStatus();
    if (act === 'trackNow') { role = 'track'; found = null; updateTabs(); render(); return checkStatus(); }

    if (act === 'next1') {
      const g = i => document.getElementById(i).value.trim();
      const d = {
        company: g('company'),
        hrName: g('hrName'),
        hr: g('hr').toLowerCase(),
        phone: g('phone').replace(/[\s-]/g, '').replace(/^\+91/, ''),
        name: g('name'),
        roll: g('roll').toUpperCase(),
        branch: g('branch'),
        year: g('year')
      };
      const er = {
        company: !d.company && 'Enter the company name',
        hrName: !d.hrName && 'Enter the HR name',
        hr: !/^\S+@\S+\.\S+$/.test(d.hr) ? 'Enter a valid email' : '',
        phone: d.phone && !/^[6-9]\d{9}$/.test(d.phone) && 'Enter a valid 10-digit number',
        name: !d.name && 'Enter the student name',
        roll: !/^[0-9]{2}[0-9A-Z]{8}$/.test(d.roll) && 'Roll number format: e.g. 21221A0572',
        year: !/^20\d\d$/.test(d.year) && 'Enter a year like 2025'
      };
      let bad = false;
      for (const k in er) {
        const el = document.getElementById('e-' + k);
        if (el) el.textContent = er[k] || '';
        if (er[k]) bad = true;
      }
      if (bad) return;
      Object.assign(draft, d);
      step = 2;
      render();
    }
  };

  a.onchange = e => {
    if (e.target.type === 'checkbox') {
      draft.types = [...a.querySelectorAll('.opt input:checked')].map(i => i.value);
      const payArea = document.getElementById('payarea');
      if (payArea) payArea.innerHTML = payBlock(500);
    }
  };
}

// Global click delegation for elements outside #app (e.g. Header sign-out or footer links)
document.addEventListener('click', async e => {
  const g = e.target.closest('[data-go]');
  if (g) return goto(g.dataset.go);
  const a = e.target.closest('[data-a]');
  if (a && a.dataset.a === 'signout') {
    await signOutUser();
    goto('home');
  }
});

// Liquid Glass pointer-tracking specular sheen & resize sync (respects reduced motion)
if (!prefersReducedMotion) {
  document.addEventListener('pointermove', e => {
    const surface = e.target.closest && e.target.closest('#tabs, .seg, #acct .btn.o');
    if (!surface) return;
    const rect = surface.getBoundingClientRect();
    surface.style.setProperty('--lg-x', `${((e.clientX - rect.left) / rect.width) * 100}%`);
    surface.style.setProperty('--lg-y', `${((e.clientY - rect.top) / rect.height) * 100}%`);
    surface.style.setProperty('--lg-o', '0.95');
  }, { passive: true });
  document.addEventListener('pointerout', e => {
    const surface = e.target.closest && e.target.closest('#tabs, .seg, #acct .btn.o');
    if (surface && !surface.contains(e.relatedTarget)) {
      surface.style.setProperty('--lg-o', '0.42');
    }
  }, { passive: true });
}
window.addEventListener('resize', () => {
  positionLiquidThumb(document.getElementById('tabs'), { instant: true });
  positionLiquidThumb(document.querySelector('#app .seg'), { instant: true });
}, { passive: true });

// Initial render
updateAcctHeader();
updateTabs();
render();
