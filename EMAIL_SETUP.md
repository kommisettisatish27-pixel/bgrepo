# BVC Verify — Automated Email Notification Setup (₹0 Cost)

This guide sets up the three automated HR emails using **Vercel Serverless Functions** + **Google Apps Script (`MailApp`)** + **Google Sheets Delivery Logs** at **₹0 cost** (no Firebase Blaze billing, no custom domain, no paid email provider).

## Architecture

```text
Browser (no secrets)
  └── POST /api/send-email  (Vercel Serverless Function)
        ├── Verifies Firebase ID token cryptographically (for approved/rejected)
        ├── Verifies trackingCode + status='pending' (for received)
        ├── Reads authoritative request data directly from Firestore
        ├── Builds branded HTML + plain-text email templates
        └── POST (with EMAIL_WEBHOOK_SECRET) ──► Google Apps Script Web App
                                                    ├── Constant-time secret check
                                                    ├── LockService atomic lock
                                                    ├── Deduplicates via email_logs Sheet
                                                    ├── Sends via Gmail MailApp
                                                    └── Logs SENT / FAILED / DUPLICATE_SKIPPED
```

### The Three Automated Emails
| Event | Trigger | Auth Check | Idempotency Key |
| :--- | :--- | :--- | :--- |
| **Application Received** | After `submitVerification()` saves the request | Matching `trackingCode` + Firestore `status == 'pending'` | `<requestId>:received` |
| **Application Approved** | After HOD clicks **Approve** | Verified allowlisted authority Firebase ID token + Firestore `status == 'approved'` | `<requestId>:approved` |
| **Application Rejected** | After HOD clicks **Reject** (includes remarks) | Verified allowlisted authority Firebase ID token + Firestore `status == 'rejected'` | `<requestId>:rejected` |

---

## Step 1: Generate a Strong Shared Secret

Run this once in your terminal:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Save the generated 64-character hex string — you will paste it into **both** Google Apps Script and Vercel. Never commit it to Git.

---

## Step 2: Create the Google Sheet + Apps Script Email Relay

1. Go to [Google Sheets](https://sheets.google.com) using the Gmail account you want emails sent from (e.g., an official college/BVC Verify Gmail account).
2. Create a new blank spreadsheet and name it **`BVC Verify Email Logs`**.
3. Open **Extensions → Apps Script**.
4. Delete any placeholder code in `Code.gs` and paste the entire contents of [`google-apps-script/Code.gs`](google-apps-script/Code.gs). Click **Save** (`Ctrl+S`).
5. Open **Project Settings** (gear icon on the left) → scroll to **Script Properties** → click **Add script property**:
   - **Property:** `EMAIL_WEBHOOK_SECRET`
   - **Value:** *(paste the 64-char secret from Step 1)*
   - Click **Save script properties**.
6. Go back to **Editor**, select the **`setup`** function from the dropdown at the top, and click **Run**.
   - Click **Review permissions** → choose your Google account → click **Advanced → Go to ... (unsafe)** *(normal for your own private Apps Script)* → click **Allow**.
   - Check the Execution log: it should say `Setup complete. Log sheet ready: email_logs` and show your remaining daily Gmail quota (typically **100 emails/day** on a free `@gmail.com` account, or **1,500/day** on Google Workspace).
   - Verify your Google Sheet now has an **`email_logs`** tab with bold header columns.
7. Click **Deploy → New deployment**:
   - Click the gear next to "Select type" → select **Web app**.
   - **Description:** `BVC Verify Email Relay v1`
   - **Execute as:** `Me`
   - **Who has access:** `Anyone` *(required so Vercel server can reach the endpoint; requests without the secret are rejected immediately)*
   - Click **Deploy**.
8. Copy the **Web app URL** (it looks like `https://script.google.com/macros/s/AKfycb.../exec`).

---

## Step 3: Configure Vercel Environment Variables

1. Open your project in the [Vercel Dashboard](https://vercel.com/dashboard).
2. Go to **Settings → Environment Variables**.
3. Add these variables (enable for **Production** and **Preview**):

| Key | Value |
| :--- | :--- |
| `APPS_SCRIPT_WEBHOOK_URL` | Your Apps Script Web app URL ending in `/exec` |
| `EMAIL_WEBHOOK_SECRET` | Exact same 64-char secret from Step 1 |
| `FIREBASE_PROJECT_ID` | `bvccollege-odalarevu` |
| `SITE_URL` | `https://bvcbackgroundverifaction.vercel.app` |
| `ALLOWED_ORIGINS` | `https://bvcbackgroundverifaction.vercel.app` |

4. Go to **Deployments** and redeploy (or push to `main`) so the new environment variables take effect.

---

## Step 4: Verify All 3 Scenarios End-to-End

1. **Automated Unit Tests (local)**:
   ```bash
   npm run test:emails
   ```
   Verifies all 3 email templates, XSS escaping, CRLF protection, authority JWT verification, student blocking, tracking code matching, duplicate skipping, retry logic, quota handling, and `Code.gs` execution.

2. **Live End-to-End Test on Vercel**:
   - Submit a test verification request using your own HR email address.
     - Check your inbox for **`[BVC Verify] Application Received – <ROLL> (<REQUEST_ID>)`**.
     - Check the `email_logs` tab in Google Sheets: status should be **`SENT`**.
   - Open `/hod` and sign in with a **verified** allowlisted official email.
   - **Approve** one test request:
     - Check inbox for **`[BVC Verify] Application Approved – <ROLL> (<REQUEST_ID>)`** with the PDF download button.
   - **Reject** another test request **with remarks**:
     - Check inbox for **`[BVC Verify] Application Rejected – <ROLL> (<REQUEST_ID>)`** displaying the exact reviewer remarks.
   - Re-check `email_logs` in Google Sheets: every sent row should have status `SENT`, and duplicate calls log `DUPLICATE_SKIPPED` without sending again.

---

## Honest Limitations Under the ₹0 / No-Blaze Restriction

1. **Gmail Daily Quota:** Free `@gmail.com` accounts allow **100 emails/day** (Google Workspace allows **1,500/day**). If exhausted, the API returns HTTP `429`, logs `FAILED` in `email_logs`, and preserves the Firestore decision/application.
2. **Sender Address:** Without a custom domain/SMTP service, emails are sent from the Gmail account that deployed the Apps Script (with display name **`BVC Verify`** and `Reply-To: bvce@bvcgroup.in`).
3. **No Background Firestore Triggers:** Because Firebase Cloud Functions require the Blaze plan, emails are triggered via Vercel `/api/send-email` immediately after the frontend saves to Firestore rather than by server-side Firestore triggers. If a user's browser crashes in the exact millisecond between saving to Firestore and calling `/api/send-email`, the email would not be sent automatically.
4. **Guest `received` Spam Surface:** Because unauthenticated guests can submit directly to Firestore (no server-side payment webhook on Spark plan), someone could manually craft a valid Firestore document and call `/api/send-email` once to trigger a `received` email to the address they entered. Mitigations in place: tracking code verification, `status == 'pending'` check, origin enforcement, per-instance IP burst limiting, strict `LockService` deduplication, and Gmail's daily quota.
5. **Serverless In-Memory Rate Limit:** Vercel functions don't share in-memory state across cold starts, so rate limiting in `api/send-email.js` is best-effort per instance.
