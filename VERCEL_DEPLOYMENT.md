# Vercel Deployment & Environment Variables Guide

## Why Email Sending Showed "Not Configured Yet" on Vercel

When a Vite project is deployed on Vercel without serverless API files, Vercel only serves the static frontend (`dist/`) and does **not** run `server.ts`. As a result, requests to `/api/brevo/status` and `/api/brevo/send-single` returned a 404/HTML page instead of JSON.

This project now includes native Vercel Serverless Functions (`api/brevo/[action].ts` and `api/health.ts`) and `vercel.json` so email sending works directly on Vercel (`https://deptos-uetm.vercel.app`).

---

## 1. Environment Variables to Add in Vercel

Open **Vercel Dashboard → Your Project (`deptos-uetm`) → Settings → Environment Variables** and add the following variables for **Production, Preview, and Development**:

| Variable Name | Required? | Value to Paste | Purpose |
| --- | --- | --- | --- |
| `BREVO_API_KEY` | **Required for Email** | Your Brevo API v3 key (`xkeysib-...`) | Authenticates transactional, bulk, and campaign email sending |
| `BREVO_SENDER_EMAIL` | **Required for Email** | Your verified sender email in Brevo (e.g., `23mdbcs468@uetmardan.edu.pk`) | Verified "From" email address used for all outgoing emails |
| `BREVO_SENDER_NAME` | Recommended | `Department of Computer Science` | Default display name shown in student inboxes |
| `GROQ_API_KEY` | Optional | Your Groq key (`gsk_...`) | Optional AI form drafting & analytics |
| `GEMINI_API_KEY` | Optional | Your Gemini key (`AIza...`) | Optional AI assistant & vision features |

> **Security Note:** Never commit real secret keys into GitHub. Only paste your actual `BREVO_API_KEY` value inside **Vercel → Settings → Environment Variables**.

---

## 2. Files to Push / Copy Manually to GitHub (If Not Auto-Pushed)

Make sure these files exist in your GitHub repository root (exact paths):

1. `vercel.json` — Routes `/api/*` to Vercel serverless functions and keeps SPA & `/f/:formId` links working.
2. `api/brevo/[action].ts` — Self-contained serverless handler for:
   - `GET /api/brevo/status`
   - `POST /api/brevo/send-single`
   - `POST /api/brevo/send-batch`
   - `POST /api/brevo/campaign`
3. `api/health.ts` — Health check endpoint (`GET /api/health`) to verify environment variables are detected.
4. `.env.example` — Reference template of environment variable names (no secret values).

---

## 3. Redeploy & Verify on Vercel

1. Push (or manually upload/commit) the files above to GitHub.
2. Add `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, and `BREVO_SENDER_NAME` in **Vercel → Settings → Environment Variables**.
3. Trigger a fresh **Redeploy** in Vercel (Deployments → Latest → **Redeploy**).
4. Open `https://deptos-uetm.vercel.app/api/health` in your browser and confirm `"hasBrevoKey": true`.
5. Open `https://deptos-uetm.vercel.app`, go to **Tools → Bulk Email**, and click **Refresh** — the status will turn green (**Mail Service Ready**) and emails will send immediately.
