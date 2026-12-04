import type { IncomingMessage, ServerResponse } from 'node:http';

interface VercelResponse extends ServerResponse {
  status?: (statusCode: number) => VercelResponse;
  json?: (body: unknown) => VercelResponse;
}

export default function handler(_req: IncomingMessage, res: VercelResponse) {
  const rawApiKey = String(process.env.BREVO_API_KEY || '').trim();
  const hasRestKey = Boolean(rawApiKey && !/^xsmtpsib-/i.test(rawApiKey));
  const hasSmtpKey = Boolean(
    process.env.BREVO_SMTP_USER?.trim() &&
      (process.env.BREVO_SMTP_KEY?.trim() || /^xsmtpsib-/i.test(rawApiKey))
  );
  const payload = {
    ok: true,
    hasBrevoKey: hasRestKey,
    hasSmtpConfig: hasSmtpKey,
    hasInboundWebhookSecret: Boolean(process.env.INBOUND_WEBHOOK_SECRET?.trim()),
    hasGroqKey: Boolean(process.env.GROQ_API_KEY?.trim()),
    hasGeminiKey: Boolean((process.env.GEMINI_API_KEY || process.env.API_KEY)?.trim()),
  };
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const statusRes = res.status(200);
    if (typeof statusRes.json === 'function') {
      statusRes.json(payload);
      return;
    }
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}
