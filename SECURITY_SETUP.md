# Least-Privilege Firebase Service Account Setup (₹0 Spark Plan)

This guide explains how to create a **dedicated, least-privilege** Google Cloud service account for `FIREBASE_SERVICE_ACCOUNT_JSON` so Vercel can verify payments, lock order IDs, write `verification_requests`, and serve `/api/track` securely **without enabling Firebase Blaze billing**.

## Why Least Privilege Matters
Never reuse the default `firebase-adminsdk@...` service account (which has broad project editor/admin permissions). Instead, create a dedicated account with **Firestore-only** permissions.

## Step 1: Create a Dedicated Service Account
1. Open [Google Cloud Console → IAM & Admin → Service Accounts](https://console.cloud.google.com/iam-admin/serviceaccounts?project=bvccollege-odalarevu).
2. Click **Create Service Account**:
   - **Name:** `bvc-verify-api`
   - **Description:** `Least-privilege Firestore access for BVC Verify Vercel APIs (/api/submit, /api/track, /api/send-email)`
3. Click **Create and Continue**.

## Step 2: Grant ONLY Minimum Required Role
1. Assign **only**: **`Cloud Datastore User`** (`roles/datastore.user`)
   - Allows reading/writing Firestore documents ONLY (`verification_requests`, `paid_orders`).
   - Does **NOT** grant Firebase Auth Admin, Storage, IAM, Hosting, Secrets, or Billing access.
2. Click **Continue → Done**.

## Step 3: Generate & Upload the Key Safely
1. Click `bvc-verify-api` → **Keys** tab → **Add Key → Create new key → JSON**.
2. Open **Vercel Dashboard → Project Settings → Environment Variables**.
3. Click **Add Environment Variable**:
   - **Type:** **Secret** (write-only; cannot be revealed after saving)
   - **Key:** `FIREBASE_SERVICE_ACCOUNT_JSON`
   - **Value:** Paste the entire single-line JSON file contents
   - **Environments:** Production (and Preview if desired)
4. **Immediately delete** the downloaded `.json` key file from your computer's Downloads folder (and Empty Recycle Bin).
5. **Never** commit it to Git (`.gitignore` already blocks `*service-account*.json`, `*firebase-adminsdk*.json`, `*.pem`, `*.key`, and `.env.*`).

## Step 4: How Our Code Protects the Credential
- Parsed and strictly validated server-side in `api/_lib/service-auth.js`:
  - Rejects wrong `project_id`, invalid `client_email`, invalid PEM format, or any non-Google `token_uri` (SSRF guard).
  - Requests **only** the `https://www.googleapis.com/auth/datastore` OAuth2 scope.
  - Signs short-lived (1 hour) RS256 JWTs in-memory using Node's built-in `crypto` (zero external dependencies).
  - Redacts `private_key`, `client_email`, and JWT assertions from every error message before logging or returning.
- **Never** imported by any frontend file under `js/`.
- **Never** returned in HTTP responses or logged to console.

## Step 5: Key Rotation
Every 90–180 days (or immediately if suspected compromised):
1. Create a new JSON key in Google Cloud Console.
2. Update `FIREBASE_SERVICE_ACCOUNT_JSON` in Vercel and redeploy.
3. Delete the old key ID in Google Cloud Console.
