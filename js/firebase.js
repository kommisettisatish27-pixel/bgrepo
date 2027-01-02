// Firebase Initialization and Services using Firebase Web SDK v10 (Modular)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  sendEmailVerification,
  onAuthStateChanged,
  updateProfile
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  setDoc,
  getDoc,
  collection,
  query,
  where,
  getDocs,
  onSnapshot,
  updateDoc,
  serverTimestamp,
  orderBy,
  limit
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

export const firebaseConfig = {
  apiKey: "AIzaSyDd83pFxihWdTsTNVLfviLyCW__-UZQjq0",
  authDomain: "bvccollege-odalarevu.firebaseapp.com",
  projectId: "bvccollege-odalarevu",
  storageBucket: "bvccollege-odalarevu.firebasestorage.app",
  messagingSenderId: "473449939169",
  appId: "1:473449939169:web:09902136a3673531d677a0"
};

// Initialize Firebase
export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

// Authentication Helpers
export const AUTHORITY_EMAILS = {
  principal: 'principal@bvcgroup.in',
  placement: 'tpo.bvce@bvcgroup.in',
  placementHead: 'head_cra@bvcgroup.in',
  examCell: 'ce.bvce@bvcgroup.in',
  hods: {
    'CSE': 'hodcse.bvce@bvcgroup.in',
    'CSE (AI & ML)': 'hod.aiml@bvcgroup.in',
    'ECE': 'hod.ece@bvcgroup.in',
    'EEE': 'hod.eee@bvcgroup.in',
    'MECH': 'hod.mech@bvcgroup.in',
    'CIVIL': 'hod.civil@bvcgroup.in',
    'IT': 'hod.it@bvcgroup.in'
  }
};

// Strict allowlist of official college authority emails (student @bvcgroup.in mails are NOT included)
const AUTHORITY_ROLE_MAP = Object.freeze({
  [AUTHORITY_EMAILS.principal.toLowerCase()]: 'principal',
  [AUTHORITY_EMAILS.placement.toLowerCase()]: 'placement',
  [AUTHORITY_EMAILS.placementHead.toLowerCase()]: 'placement',
  [AUTHORITY_EMAILS.examCell.toLowerCase()]: 'reviewer',
  ...Object.fromEntries(
    Object.values(AUTHORITY_EMAILS.hods).map(e => [e.toLowerCase(), 'hod'])
  )
});

export const getAuthorityRole = email => {
  const normalized = (email || '').trim().toLowerCase();
  return AUTHORITY_ROLE_MAP[normalized] || null;
};

export const isAuthorityEmail = email => Boolean(getAuthorityRole(email));

export const NOTIFICATION_COPY_EMAILS = Object.freeze([
  { role: 'Portal Coordinator', email: 'vkola306@gmail.com' }
]);

export function getAuthorityRecipients(branch) {
  const hodEmail = AUTHORITY_EMAILS.hods[branch] || AUTHORITY_EMAILS.hods['CSE'];
  return [
    { role: 'HOD (' + branch + ')', email: hodEmail },
    { role: 'Principal', email: AUTHORITY_EMAILS.principal },
    { role: 'Placement Cell (TPO)', email: AUTHORITY_EMAILS.placement },
    { role: 'Placement Cell (CRA Head)', email: AUTHORITY_EMAILS.placementHead },
    { role: 'Examination Cell (CoE)', email: AUTHORITY_EMAILS.examCell },
    ...NOTIFICATION_COPY_EMAILS
  ];
}

export function checkPasswordRules(password) {
  const pw = String(password ?? '');
  return {
    minLength: pw.length >= 8, // OWASP/NIST-aligned minimum (also satisfies Firebase's 6-char floor)
    noSpaces: pw.length > 0 && !/\s/.test(pw),
    hasUpper: /[A-Z]/.test(pw),
    hasSymbol: /[^A-Za-z0-9\s]/.test(pw)
  };
}

export function validatePassword(password) {
  const rules = checkPasswordRules(password);
  const errors = [];
  if (!rules.minLength) errors.push('at least 8 characters');
  if (!rules.noSpaces) errors.push('no blank spaces');
  if (!rules.hasUpper) errors.push('at least 1 capital letter (A-Z)');
  if (!rules.hasSymbol) errors.push('at least 1 symbol (e.g. @, #, !, $)');
  return { valid: errors.length === 0, rules, errors };
}

export async function signUpUser(email, password, displayName, companyName, branch) {
  const cleanEmail = (email || '').trim();
  const pwCheck = validatePassword(password);
  if (!pwCheck.valid) {
    throw new Error('Password must include: ' + pwCheck.errors.join(', ') + '.');
  }
  // Firebase Authentication automatically hashes and salts passwords server-side using scrypt.
  // Passwords (even hashed) are never stored in Firestore.
  const credential = await createUserWithEmailAndPassword(auth, cleanEmail, password);
  const user = credential.user;

  if (displayName) {
    try {
      await updateProfile(user, { displayName: displayName.trim() });
    } catch (e) {
      console.warn("Update profile:", e);
    }
  }

  // Send email verification link to user's inbox
  try {
    await sendEmailVerification(user);
  } catch (err) {
    console.warn("Could not send email verification immediately:", err);
  }

  // Assign authority role ONLY for explicitly allowlisted & verified college authority emails
  // (student @bvcgroup.in addresses default to standard 'company' role)
  const authorityRole = getAuthorityRole(cleanEmail);
  const isAuthority = Boolean(authorityRole);
  const role = (isAuthority && user.emailVerified) ? authorityRole : 'company';

  // Create user profile in Firestore
  const userRef = doc(db, "users", user.uid);
  const profileData = {
    uid: user.uid,
    email: user.email,
    displayName: displayName ? displayName.trim() : "",
    companyName: isAuthority ? "BVC Engineering College" : (companyName ? companyName.trim() : ""),
    role,
    branch: branch || "",
    createdAt: serverTimestamp()
  };
  try {
    await setDoc(userRef, profileData);
  } catch (err) {
    console.warn("Could not save initial user doc:", err);
  }

  return { user, profile: profileData };
}

export async function resendVerificationEmail() {
  if (!auth.currentUser) throw new Error("Please sign in first to request a verification email.");
  await sendEmailVerification(auth.currentUser);
}

export async function checkEmailVerified() {
  if (!auth.currentUser) return false;
  await auth.currentUser.reload();
  if (auth.currentUser.emailVerified) {
    // Force ID token refresh so Firestore security rules immediately see email_verified: true
    await auth.currentUser.getIdToken(true);
  }
  return auth.currentUser.emailVerified;
}

export async function signInUser(email, password) {
  const cleanEmail = (email || '').trim();
  const credential = await signInWithEmailAndPassword(auth, cleanEmail, password);
  const user = credential.user;
  const userRef = doc(db, "users", user.uid);
  const authorityRole = getAuthorityRole(user.email);
  const isAuthority = Boolean(authorityRole);
  const effectiveRole = (isAuthority && user.emailVerified) ? authorityRole : 'company';
  let profile = {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName || "",
    role: effectiveRole
  };

  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      profile = snap.data();
      // Sync role strictly against the verified authority allowlist
      // (also downgrades student @bvcgroup.in accounts previously saved as 'hod')
      if (profile.role !== effectiveRole) {
        profile.role = effectiveRole;
        try {
          await setDoc(userRef, { role: effectiveRole }, { merge: true });
        } catch (e) {
          console.warn("Could not update role in doc:", e);
        }
      }
    } else {
      profile = {
        uid: user.uid,
        email: user.email,
        displayName: user.displayName || "",
        companyName: isAuthority ? "BVC Engineering College" : "",
        role: effectiveRole,
        createdAt: serverTimestamp()
      };
      await setDoc(userRef, profile);
    }
  } catch (err) {
    console.warn("Could not read or update user profile in Firestore:", err);
  }

  return { user, profile };
}

export async function signOutUser() {
  await signOut(auth);
}

export async function resetUserPassword(email) {
  await sendPasswordResetEmail(auth, email);
}

export function subscribeAuth(callback) {
  return onAuthStateChanged(auth, async (user) => {
    if (user) {
      const authorityRole = getAuthorityRole(user.email);
      const isAuthority = Boolean(authorityRole);
      const effectiveRole = (isAuthority && user.emailVerified) ? authorityRole : "company";
      try {
        const snap = await getDoc(doc(db, "users", user.uid));
        let profile = snap.exists() ? snap.data() : null;
        if (!profile) {
          profile = {
            uid: user.uid,
            email: user.email,
            displayName: user.displayName || "",
            companyName: isAuthority ? "BVC Engineering College" : "",
            role: effectiveRole
          };
        } else if (profile.role !== effectiveRole) {
          profile.role = effectiveRole;
        }
        callback(user, profile);
      } catch (err) {
        callback(user, { uid: user.uid, email: user.email, role: effectiveRole });
      }
    } else {
      callback(null, null);
    }
  });
}

// CSPRNG helper using Web Crypto API (32-char alphabet divides 256 evenly -> zero modulo bias)
const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomSecureCode(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ID_ALPHABET.charAt(bytes[i] & 31);
  }
  return out;
}

function generateRequestId() {
  return 'BVC-' + randomSecureCode(6);
}

function generateTrackingCode() {
  return randomSecureCode(10);
}

// Track status via secure server-side /api/track endpoint (no public Firestore PII reads)
export async function fetchRequestStatus(id, trackingCode) {
  const cleanId = String(id || '').trim().toUpperCase();
  const cleanCode = String(trackingCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

  const res = await fetch('/api/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: cleanId, trackingCode: cleanCode })
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok || !json.data) {
    throw new Error(json.error || `Unable to check status (${res.status}).`);
  }

  return json.data;
}

export async function fetchUserRequests(uid) {
  if (!uid) return [];
  const q = query(
    collection(db, "verification_requests"),
    where("createdByUid", "==", uid),
    limit(50)
  );
  const snap = await getDocs(q);
  const list = [];
  snap.forEach(d => {
    const data = d.data();
    list.push({
      ...data,
      createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.createdAt,
      decidedAt: data.decidedAt?.toDate ? data.decidedAt.toDate().toISOString() : data.decidedAt
    });
  });
  return list;
}

export function subscribeAuthorityRequests(callback, onError) {
  const q = query(
    collection(db, "verification_requests"),
    limit(100)
  );
  return onSnapshot(q, snap => {
    const list = [];
    snap.forEach(d => {
      const data = d.data();
      list.push({
        ...data,
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.createdAt,
        decidedAt: data.decidedAt?.toDate ? data.decidedAt.toDate().toISOString() : data.decidedAt
      });
    });
    list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    callback(list);
  }, err => {
    console.error("Authority requests snapshot error:", err);
    if (onError) onError(err);
  });
}

export async function fetchAllRequestsForAuthority() {
  const q = query(
    collection(db, "verification_requests"),
    limit(100)
  );
  const snap = await getDocs(q);
  const list = [];
  snap.forEach(d => {
    const data = d.data();
    list.push({
      ...data,
      createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.createdAt,
      decidedAt: data.decidedAt?.toDate ? data.decidedAt.toDate().toISOString() : data.decidedAt
    });
  });
  list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return list;
}

export async function reviewRequest(id, status, remark, decidedBy) {
  const docRef = doc(db, "verification_requests", id);
  const updateData = {
    status,
    remark: remark || "",
    decidedBy: decidedBy || "BVC Examination Cell",
    decidedAt: serverTimestamp()
  };
  if (auth.currentUser?.email) {
    updateData.decidedByEmail = auth.currentUser.email.toLowerCase();
  }
  await updateDoc(docRef, updateData);
}
