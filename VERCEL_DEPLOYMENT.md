# Vercel Deployment & Environment Variables Guide

## Dual Email Engine: Brevo SMTP Relay + Brevo REST API v3

This portal supports **both** Brevo delivery engines automatically on local Express (`server.ts`) and Vercel Serverless Functions (`api/brevo/[action].ts`):

1. **Brevo SMTP Relay** (`BREVO_SMTP_HOST`, `BREVO_SMTP_PORT`, `BREVO_SMTP_USER`, `BREVO_SMTP_KEY`) — works directly with your `xsmtpsib-...` SMTP key (`smtp-relay.brevo.com`, port `587`). Supports single emails, bulk personalized broadcasts, inline university/department logos, QR badge PNGs, PDF certificates, and immediate campaigns.
2. **Brevo REST API v3** (`BREVO_API_KEY` with an `xkeysib-...` key) — optional upgrade that also unlocks **scheduled future campaigns**, **Brevo contact lists**, and **automatic verified sender discovery**.

> **Important Distinction:** `xsmtpsib-...` is an **SMTP Relay Key** (`BREVO_SMTP_KEY`). `xkeysib-...` is a **REST API v3 Key** (`BREVO_API_KEY`). If you accidentally paste `xsmtpsib-...` into `BREVO_API_KEY` alongside `BREVO_SMTP_USER`, the server automatically routes it through SMTP Relay safely.

---

## 1. Environment Variables to Add in Vercel

Open **Vercel Dashboard → Your Project (`deptos-uetm`) → Settings → Environment Variables** and add these for **Production, Preview, and Development**:

| Variable Name | Required? | Example / Format | Purpose |
| --- | --- | --- | --- |
| `BREVO_SMTP_HOST` | **Required (SMTP)** | `smtp-relay.brevo.com` | Brevo SMTP relay server hostname |
| `BREVO_SMTP_PORT` | **Required (SMTP)** | `587` | STARTTLS SMTP port |
| `BREVO_SMTP_USER` | **Required (SMTP)** | `your-login@smtp-brevo.com` | Your Brevo SMTP login username |
| `BREVO_SMTP_KEY` | **Required (SMTP)** | `xsmtpsib-...` (rotate if exposed) | Your Brevo SMTP relay password/key |
| `BREVO_SENDER_EMAIL` | **Required** | `your-verified-email@uetmardan.edu.pk` | Verified sender email address in Brevo |
| `BREVO_SENDER_NAME` | Recommended | `Department of Computer Science — UET Mardan` | Official sender display name |
| `BREVO_API_KEY` | Optional | `xkeysib-...` | Optional Brevo REST API v3 key (scheduled campaigns & sender list) |
| `INBOUND_WEBHOOK_SECRET` | Optional | Any random 32+ char string | Secures `/api/brevo/inbound` for auto-syncing direct Gmail replies |
| `GROQ_API_KEY` | Optional | `gsk_...` | Optional AI form drafting & insights |
| `GEMINI_API_KEY` | Optional | `AIza...` | Optional AI features |

> **Security Reminder:** Never commit real keys or passwords to GitHub. Only paste secret values inside **Vercel → Settings → Environment Variables**. Make sure `BREVO_SENDER_EMAIL` is verified under **Brevo → Senders, Domains & Dedicated IPs → Senders**.

---

## 2. Per-Form Email History & Student Queries Inbox

Every form in the portal now has dedicated email & query tracking inside **Tools → Bulk Email → Form Emails & Queries**:

1. **Automatic Outbound Logging:** Every broadcast, single email, or campaign sent from the portal is logged automatically under its specific form and tagged with `[REF:<formId>]`.
2. **Built-in Student Query Portal (`?query=<formId>`):** Every outgoing email includes a **Submit Query Online** link in the footer (and every public form includes a **Submit a Query →** link). When a student submits a query, it appears immediately under that exact form in **Form Emails & Queries** and alerts the coordinator by email.
3. **Direct Replies:** Click any student query inside **Form Emails & Queries** to send a branded reply directly from the portal and mark the query as **Resolved**.
4. **Optional Auto-Sync for Direct Gmail Replies:** Inside **Form Emails & Queries → Auto-Sync Replies**, copy the Google Apps Script snippet into [script.google.com](https://script.google.com) on your university email account and set the matching `INBOUND_WEBHOOK_SECRET` in Vercel so direct student replies to your university inbox automatically show up under the matching form.

---

## 3. Files to Push / Copy Manually to GitHub (If Not Auto-Pushed)

Ensure these key files are pushed to your GitHub repository:

1. `package.json` (includes `nodemailer` for SMTP Relay)
2. `vercel.json` (routes `/api/*` with `maxDuration: 60` + SPA/short-link rewrites)
3. `api/brevo/[action].ts` (serverless handler for `status`, `send-single`, `send-batch`, `campaign`, and `inbound`)
4. `api/health.ts` (non-secret diagnostic check at `/api/health`)
5. `src/utils/mailTransportConfig.ts`, `src/utils/formEmailInbox.ts`, `src/services/formEmailSync.ts`
6. `src/components/FormEmailInboxPanel.tsx`, `src/components/PublicQueryPortal.tsx`, `src/components/BrevoEmailBroadcastHub.tsx`
7. `.env.example` (template without secrets)

---

## 4. Redeploy & Verify on Vercel

1. Push the updated code to GitHub.
2. Add the environment variables above in **Vercel → Settings → Environment Variables**.
3. Click **Deployments → Latest → Redeploy**.
4. Visit `https://deptos-uetm.vercel.app/api/health` and verify `"hasSmtpConfig": true` (and/or `"hasBrevoKey": true`).
5. Open **Tools → Bulk Email** and click **Refresh** — the indicator will show **Mail Service Ready** and you can send a test email or check **Form Emails & Queries**.
