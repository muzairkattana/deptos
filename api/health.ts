import type { IncomingMessage, ServerResponse } from 'node:http';

interface VercelResponse extends ServerResponse {
  status?: (statusCode: number) => VercelResponse;
  json?: (body: unknown) => VercelResponse;
}

export default function handler(_req: IncomingMessage, res: VercelResponse) {
  const payload = {
    ok: true,
    hasBrevoKey: Boolean(process.env.BREVO_API_KEY?.trim()),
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
