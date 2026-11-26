import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  GROQ_MODELS,
  isAllowedAppsScriptUrl,
  isSafeExternalConnectorUrl,
  parseJsonFromModelText,
  resolveActiveProvider,
  sanitizeImageMimeType,
} from './src/utils/aiServerHelpers.ts';
import { parseFormPromptLocally } from './src/utils/smartFormParser.ts';
import { SharedFormStore } from './src/utils/sharedFormStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

type GroqMessageContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    >;

interface GroqMessage {
  role: 'system' | 'user' | 'assistant';
  content: GroqMessageContent;
}

async function callGroqChat(options: {
  models: string[];
  messages: GroqMessage[];
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
}): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured. Please add GROQ_API_KEY in Settings > Secrets.');
  }

  let lastError: Error | null = null;
  for (const model of options.models) {
    const body: Record<string, unknown> = {
      model,
      messages: options.messages,
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens ?? 2048,
    };
    if (options.jsonMode) {
      body.response_format = { type: 'json_object' };
    }
    if (options.reasoningEffort && model.startsWith('openai/gpt-oss')) {
      body.reasoning_effort = options.reasoningEffort;
    }

    const upstream = await fetch(GROQ_CHAT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    const payload = (await upstream.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
      error?: { message?: string; code?: string };
    };

    if (upstream.ok) {
      const text = payload.choices?.[0]?.message?.content;
      if (typeof text === 'string' && text.trim()) {
        return text.trim();
      }
      lastError = new Error('Groq returned an empty response.');
      continue;
    }

    const errMsg = payload.error?.message || `Groq API HTTP ${upstream.status}`;
    lastError = new Error(errMsg);
    // Stop retrying on authentication errors; retry alternate model on 429/500/502/503
    if (upstream.status === 401 || upstream.status === 403) {
      throw lastError;
    }
    if (upstream.status === 502 || upstream.status === 503 || upstream.status === 504) {
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  throw lastError || new Error('Groq API request failed.');
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('AI API key is not configured. Please add GROQ_API_KEY in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function formatAiError(err: unknown): { status: number; message: string } {
  let raw = err instanceof Error ? err.message : String(err);
  // Unwrap nested JSON error blobs such as {"error":{"code":503,"message":"..."}}
  if (raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: string; code?: number }; message?: string };
      raw = parsed.error?.message || parsed.message || raw;
    } catch {
      // Keep original message
    }
  }
  if (raw.includes('not configured')) {
    return { status: 503, message: raw };
  }
  if (
    raw.includes('PERMISSION_DENIED') ||
    raw.includes('API_KEY_INVALID') ||
    raw.includes('invalid_api_key') ||
    raw.includes('Invalid API Key') ||
    raw.includes('401') ||
    raw.includes('403')
  ) {
    return {
      status: 403,
      message: 'AI API authentication error. Please verify your GROQ_API_KEY in Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('rate_limit') || raw.includes('429')) {
    return {
      status: 429,
      message: 'AI service is temporarily busy (rate limit). Please wait a few seconds and try again.',
    };
  }
  if (raw.includes('UNAVAILABLE') || raw.includes('high demand') || raw.includes('503')) {
    return {
      status: 503,
      message: 'AI model is temporarily experiencing high demand. Please retry in a moment.',
    };
  }
  return { status: 500, message: raw || 'Unexpected AI backend error.' };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));
  const sharedFormStore = new SharedFormStore();

  // Health check (exposes only provider status booleans, never secret values)
  app.get('/api/health', (_req, res) => {
    const provider = resolveActiveProvider({
      GROQ_API_KEY: process.env.GROQ_API_KEY,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    });
    res.json({
      ok: true,
      provider,
      hasGroqKey: Boolean(process.env.GROQ_API_KEY?.trim()),
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  // 1. AI Conversational Form Generator (English & Roman Urdu)
  app.post('/api/gemini/generate-form', async (req, res) => {
    try {
      const { prompt, deptName, universityName, language } = req.body ?? {};
      if (!prompt || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000) {
        return res.status(400).json({ error: 'A valid prompt (1-8000 characters) is required.' });
      }

      const instruction = `You are DeptOS Form Architect for ${deptName || 'Operations'}, ${universityName || 'Organization'}.
The administrator may speak or type in English, Urdu, or Roman Urdu (e.g., "AI seminar ke liye registration form banao...").
Generate a complete, well-structured organizational form based on this request:
"${prompt.trim()}"
Preferred language hint: ${language || 'Auto-Detect'}.
Include appropriate fields (types must be one of: text, number, email, phone, dropdown, radio, date, file, location). Always include an Email field so certificates/passes can be emailed.
If the user mentions a participant limit or seat cap (e.g., "limit 50" or "max 100 seats"), set "maxResponses" to that number; otherwise null.
Also generate three polished group announcement messages (formal, friendly, urgent) ready for WhatsApp/Google Chat with a {{FORM_URL}} placeholder.
Return ONLY valid JSON matching this schema:
{
  "title": "string",
  "description": "string",
  "category": "string",
  "deadline": "YYYY-MM-DD",
  "maxResponses": null,
  "venue": "string",
  "fields": [{ "label": "string", "type": "text|number|email|phone|dropdown|radio|date|file|location", "required": true, "placeholder": "string", "options": ["string"] }],
  "announcements": { "formal": "string", "friendly": "string", "urgent": "string" }
}`;

      const hasGroq = Boolean(process.env.GROQ_API_KEY?.trim());
      const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());

      if (hasGroq) {
        try {
          const text = await callGroqChat({
            models: [GROQ_MODELS.versatile, GROQ_MODELS.reasoning, GROQ_MODELS.fast],
            messages: [
              { role: 'system', content: 'You are a university departmental form schema architect. Output strict JSON only.' },
              { role: 'user', content: instruction },
            ],
            jsonMode: true,
            temperature: 0.25,
            maxTokens: 2500,
          });
          return res.json({ ...parseJsonFromModelText(text), generatedBy: 'groq' });
        } catch (groqErr) {
          console.warn('Groq generate-form failed, trying failover:', groqErr instanceof Error ? groqErr.message : groqErr);
        }
      }

      if (hasGemini) {
        try {
          const ai = getAiClient();
          const response = await ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: instruction,
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  description: { type: Type.STRING },
                  category: { type: Type.STRING },
                  deadline: { type: Type.STRING, description: 'ISO date YYYY-MM-DD or clear deadline text' },
                  venue: { type: Type.STRING },
                  fields: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        label: { type: Type.STRING },
                        type: {
                          type: Type.STRING,
                          description: 'One of: text, number, email, phone, dropdown, radio, date, file, location',
                        },
                        required: { type: Type.BOOLEAN },
                        placeholder: { type: Type.STRING },
                        options: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                      required: ['label', 'type', 'required'],
                    },
                  },
                  announcements: {
                    type: Type.OBJECT,
                    properties: {
                      formal: { type: Type.STRING },
                      friendly: { type: Type.STRING },
                      urgent: { type: Type.STRING },
                    },
                    required: ['formal', 'friendly', 'urgent'],
                  },
                },
                required: ['title', 'description', 'fields', 'announcements'],
              },
            },
          });

          const parsed = parseJsonFromModelText(response.text ?? '{}');
          return res.json({ ...parsed, generatedBy: 'gemini' });
        } catch (geminiErr) {
          console.warn('Gemini generate-form failed, using deterministic local parser:', geminiErr instanceof Error ? geminiErr.message : geminiErr);
        }
      }

      // Guaranteed zero-downtime local natural-language parser fallback
      const localForm = parseFormPromptLocally({
        prompt: prompt.trim(),
        deptName: typeof deptName === 'string' ? deptName : undefined,
        universityName: typeof universityName === 'string' ? universityName : undefined,
      });
      return res.json(localForm);
    } catch (err) {
      const formatted = formatAiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 2. High-Thinking Record & Sheet Data Insights
  app.post('/api/gemini/analyze-records', async (req, res) => {
    try {
      const { formTitle, fields, records } = req.body ?? {};
      if (!formTitle || typeof formTitle !== 'string' || !Array.isArray(records)) {
        return res.status(400).json({ error: 'formTitle and records array are required.' });
      }

      const analysisPrompt = `Analyze this university departmental form dataset thoroughly.
Form: ${formTitle}
Fields: ${JSON.stringify(fields ?? [])}
Records (${records.length} total): ${JSON.stringify(records.slice(0, 120))}

Identify:
1. Executive summary (2-3 crisp sentences)
2. Duplicate registrations (by Reg No, Email, Phone, or Name)
3. Missing required or incomplete fields
4. Semester/section/status distribution insights
5. Concrete recommended administrative actions

Return ONLY valid JSON:
{
  "summary": "string",
  "duplicates": ["string"],
  "missingFlags": ["string"],
  "executiveBullets": ["string"],
  "recommendations": ["string"]
}`;

      const provider = resolveActiveProvider({
        GROQ_API_KEY: process.env.GROQ_API_KEY,
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      });

      if (provider === 'groq') {
        const text = await callGroqChat({
          models: [GROQ_MODELS.reasoning, GROQ_MODELS.versatile],
          messages: [
            { role: 'system', content: 'You are an expert university departmental data auditor. Output strict JSON only.' },
            { role: 'user', content: analysisPrompt },
          ],
          jsonMode: true,
          reasoningEffort: 'high',
          temperature: 0.2,
          maxTokens: 2400,
        });
        return res.json(parseJsonFromModelText(text));
      }

      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: analysisPrompt,
        config: {
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.HIGH,
          },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              duplicates: { type: Type.ARRAY, items: { type: Type.STRING } },
              missingFlags: { type: Type.ARRAY, items: { type: Type.STRING } },
              executiveBullets: { type: Type.ARRAY, items: { type: Type.STRING } },
              recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['summary', 'duplicates', 'missingFlags', 'executiveBullets', 'recommendations'],
          },
        },
      });

      const parsed = parseJsonFromModelText(response.text ?? '{}');
      res.json(parsed);
    } catch (err) {
      const formatted = formatAiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 3. Natural Language AI Filter for Records
  app.post('/api/gemini/filter-records', async (req, res) => {
    try {
      const { query, fields, records } = req.body ?? {};
      if (!query || typeof query !== 'string' || !Array.isArray(records)) {
        return res.status(400).json({ error: 'query and records array are required.' });
      }

      const compactRecords = records
        .slice(0, 200)
        .map((r: { id: string; status: string; data: Record<string, string> }) => ({
          id: r.id,
          status: r.status,
          data: r.data,
        }));

      const filterPrompt = `Filter the following student/department records strictly according to the user's natural language filter query (supports English and Roman Urdu).
Query: "${query.slice(0, 500)}"
Fields: ${JSON.stringify(fields ?? [])}
Records: ${JSON.stringify(compactRecords)}

Return ONLY valid JSON with matching record IDs and a 1-sentence plain-English explanation:
{ "matchedIds": ["id1"], "explanation": "string" }`;

      const provider = resolveActiveProvider({
        GROQ_API_KEY: process.env.GROQ_API_KEY,
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      });

      if (provider === 'groq') {
        const text = await callGroqChat({
          models: [GROQ_MODELS.fast, GROQ_MODELS.versatile],
          messages: [
            { role: 'system', content: 'You filter structured student records accurately. Output strict JSON only.' },
            { role: 'user', content: filterPrompt },
          ],
          jsonMode: true,
          temperature: 0.1,
          maxTokens: 1200,
        });
        return res.json(parseJsonFromModelText(text));
      }

      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: filterPrompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              matchedIds: { type: Type.ARRAY, items: { type: Type.STRING } },
              explanation: { type: Type.STRING },
            },
            required: ['matchedIds', 'explanation'],
          },
        },
      });

      const parsed = parseJsonFromModelText(response.text ?? '{}');
      res.json(parsed);
    } catch (err) {
      const formatted = formatAiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 4. Image-to-Sheet Scanner (Multimodal Vision)
  app.post('/api/gemini/scan-image', async (req, res) => {
    try {
      const { imageBase64, mimeType, targetFields } = req.body ?? {};
      if (!imageBase64 || typeof imageBase64 !== 'string') {
        return res.status(400).json({ error: 'imageBase64 is required.' });
      }
      const safeMime = sanitizeImageMimeType(mimeType);
      const cleanBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
      const fieldHint = Array.isArray(targetFields) && targetFields.length > 0
        ? `Try to map columns to these target fields where possible: ${targetFields.join(', ')}.`
        : 'Infer clean column headers (e.g., Full Name, Reg No, Semester, Section, Phone, Status).';

      const visionPrompt = `Extract all tabular rows from this handwritten attendance sheet, printed student roster, or ID card photo.
${fieldHint}
Return ONLY valid JSON:
{
  "documentType": "string",
  "confidenceNote": "string",
  "headers": ["string"],
  "rows": [["string"]]
}`;

      const provider = resolveActiveProvider({
        GROQ_API_KEY: process.env.GROQ_API_KEY,
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      });

      if (provider === 'groq') {
        const text = await callGroqChat({
          models: [GROQ_MODELS.vision],
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: visionPrompt },
                { type: 'image_url', image_url: { url: `data:${safeMime};base64,${cleanBase64}` } },
              ],
            },
          ],
          jsonMode: true,
          temperature: 0.1,
          maxTokens: 2400,
        });
        return res.json(parseJsonFromModelText(text));
      }

      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: safeMime,
                data: cleanBase64,
              },
            },
            {
              text: visionPrompt,
            },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              documentType: { type: Type.STRING },
              confidenceNote: { type: Type.STRING },
              headers: { type: Type.ARRAY, items: { type: Type.STRING } },
              rows: {
                type: Type.ARRAY,
                items: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
            },
            required: ['documentType', 'headers', 'rows'],
          },
        },
      });

      const parsed = parseJsonFromModelText(response.text ?? '{}');
      res.json(parsed);
    } catch (err) {
      const formatted = formatAiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 5. Campus & Event Maps Search (Gemini Maps Grounding when available; Groq Venue Guide + Google Maps Search Link otherwise)
  app.post('/api/gemini/maps-search', async (req, res) => {
    try {
      const { query, lat, lng } = req.body ?? {};
      if (!query || typeof query !== 'string' || !query.trim()) {
        return res.status(400).json({ error: 'Search query is required.' });
      }
      const trimmedQuery = query.trim().slice(0, 300);

      // Prefer Groq when GROQ_API_KEY is configured and GEMINI_API_KEY is absent
      const hasGroq = Boolean(process.env.GROQ_API_KEY?.trim());
      const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());

      if (hasGemini && !hasGroq) {
        const ai = getAiClient();
        const config: {
          tools: Array<{ googleMaps: Record<string, never> }>;
          toolConfig?: { retrievalConfig: { latLng: { latitude: number; longitude: number } } };
        } = {
          tools: [{ googleMaps: {} }],
        };

        if (typeof lat === 'number' && typeof lng === 'number' && !Number.isNaN(lat) && !Number.isNaN(lng)) {
          config.toolConfig = {
            retrievalConfig: {
              latLng: { latitude: lat, longitude: lng },
            },
          };
        }

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Find accurate venue and campus location information for: ${trimmedQuery}. Provide address, landmarks, and helpful arrival guidance for university students and faculty.`,
          config,
        });

        const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        const places: Array<{ title: string; uri: string; reviewSnippets?: string[] }> = [];
        for (const chunk of rawChunks as Array<{
          maps?: {
            title?: string;
            uri?: string;
            placeAnswerSources?: { reviewSnippets?: Array<{ content?: string }> };
          };
        }>) {
          if (chunk.maps?.uri) {
            places.push({
              title: chunk.maps.title || 'Google Maps Location',
              uri: chunk.maps.uri,
              reviewSnippets:
                chunk.maps.placeAnswerSources?.reviewSnippets
                  ?.map((s) => s.content)
                  .filter((s): s is string => Boolean(s)) ?? [],
            });
          }
        }

        return res.json({
          text: response.text ?? '',
          places,
        });
      }

      if (hasGroq) {
        const guideText = await callGroqChat({
          models: [GROQ_MODELS.versatile, GROQ_MODELS.reasoning],
          messages: [
            {
              role: 'system',
              content:
                'You help university event coordinators prepare clear arrival instructions and checklist notes for a venue query. Never invent fake GPS coordinates or street numbers if uncertain—focus on helpful student arrival guidance and direct them to verify exact pin on Google Maps.',
            },
            {
              role: 'user',
              content: `Provide concise event arrival guidance and logistics notes for: "${trimmedQuery}".`,
            },
          ],
          temperature: 0.3,
          maxTokens: 600,
        });

        const safeSearchUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(trimmedQuery)}`;
        return res.json({
          text: guideText,
          places: [
            {
              title: trimmedQuery,
              uri: safeSearchUrl,
              reviewSnippets: ['Open directly in Google Maps to verify live directions and pin'],
            },
          ],
        });
      }

      return res.status(503).json({
        error: 'AI backend key is not configured. Please add GROQ_API_KEY in Settings > Secrets.',
      });
    } catch (err) {
      const formatted = formatAiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 6. Multi-turn Actionable Admin Copilot (with High Thinking Toggle & Workspace Actions)
  app.post('/api/gemini/copilot', async (req, res) => {
    try {
      const { messages, contextSummary, highThinking, conciseness, deptName, universityName } = req.body ?? {};
      if (!Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({ error: 'messages array is required.' });
      }

      const styleInstruction =
        conciseness === 'concise'
          ? 'Keep responses brief, scannable, and executive (under 150 words unless drafting a formal letter).'
          : conciseness === 'detailed'
            ? 'Provide thorough, structured administrative detail with concrete breakdowns.'
            : 'Be clear, practical, and balanced in length.';

      const systemInstruction = `You are the DeptOS Admin Copilot for ${deptName || 'Operations'}, ${universityName || 'Organization'}.
You understand English, Urdu, and Roman Urdu seamlessly.
You help the administrator run forms, enforce limits, audit records & certificates, draft branded notices/letters/certificate email templates, and execute live workspace actions.
${styleInstruction}

When the user asks to perform an executable workspace action, return a valid JSON object with "reply" and optional "actions" array. Otherwise, return a valid JSON object with "reply" and "actions": [].
Supported action types:
1. {"type":"create_form","label":"Create form","payload":{"title":"string","description":"string","category":"string","deadline":"YYYY-MM-DD","maxResponses":50,"venue":"string"}}
2. {"type":"update_form_status","label":"Update form status","payload":{"formId":"exact_form_id","status":"Active|Paused|Closed"}}
3. {"type":"update_form_limit","label":"Update response limit","payload":{"formId":"exact_form_id","maxResponses":100}} (use null for Unlimited)
4. {"type":"filter_records","label":"Filter records","payload":{"formId":"exact_form_id","certificateFilter":"All|Sent|Pending|Failed|Not Enabled","statusFilter":"All|Verified|Pending|Flagged","duplicatesOnly":false,"search":"","explanation":"short reason"}}
5. {"type":"navigate","label":"Open tab","payload":{"tab":"home|forms|records|tools|settings"}}

Always return strict JSON: {"reply": "your helpful markdown/plain answer", "actions": []}

Current Organization Live Snapshot:
${typeof contextSummary === 'string' ? contextSummary.slice(0, 14000) : 'No records loaded.'}`;

      const safeMessages = messages
        .slice(-20)
        .filter((m): m is { role: string; text: string } => Boolean(m && typeof m.text === 'string'));

      const provider = resolveActiveProvider({
        GROQ_API_KEY: process.env.GROQ_API_KEY,
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      });

      const parseCopilotPayload = (raw: string) => {
        try {
          const parsed = parseJsonFromModelText<{ reply?: string; actions?: unknown[] }>(raw);
          if (typeof parsed.reply === 'string') {
            return {
              reply: parsed.reply,
              actions: Array.isArray(parsed.actions) ? parsed.actions : [],
            };
          }
        } catch {
          // Plain text fallback if model responded outside JSON
        }
        return { reply: raw.trim(), actions: [] };
      };

      if (provider === 'groq') {
        const groqMsgs: GroqMessage[] = [
          { role: 'system', content: systemInstruction },
          ...safeMessages.map((m) => ({
            role: (m.role === 'assistant' ? 'assistant' : 'user') as 'assistant' | 'user',
            content: m.text.slice(0, 4000),
          })),
        ];

        const rawReply = await callGroqChat({
          models: highThinking
            ? [GROQ_MODELS.reasoning, GROQ_MODELS.versatile]
            : [GROQ_MODELS.versatile, GROQ_MODELS.reasoning],
          messages: groqMsgs,
          jsonMode: true,
          reasoningEffort: highThinking ? 'high' : 'low',
          temperature: 0.35,
          maxTokens: 2048,
        });

        const parsed = parseCopilotPayload(rawReply);
        return res.json({
          reply: parsed.reply,
          actions: parsed.actions,
          usedHighThinking: Boolean(highThinking),
          provider: 'groq',
        });
      }

      const ai = getAiClient();
      const contents = safeMessages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.text }],
      }));

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          thinkingConfig: {
            thinkingLevel: highThinking ? ThinkingLevel.HIGH : ThinkingLevel.LOW,
          },
        },
      });

      const parsed = parseCopilotPayload(response.text ?? '');
      res.json({
        reply: parsed.reply || 'I could not generate a response. Please try again.',
        actions: parsed.actions,
        usedHighThinking: Boolean(highThinking),
        provider: 'gemini',
      });
    } catch (err) {
      const formatted = formatAiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 7. Google Apps Script Webhook Proxy (strictly validates HTTPS script.google.com/macros/ URL)
  app.post('/api/apps-script-proxy', async (req, res) => {
    try {
      const { webhookUrl, scriptUrl, action, payload } = req.body ?? {};
      const targetUrl = webhookUrl || scriptUrl;
      if (!isAllowedAppsScriptUrl(targetUrl)) {
        return res.status(400).json({
          error: 'Invalid Apps Script URL. It must be an HTTPS URL on script.google.com/macros/.',
        });
      }
      const outboundBody =
        action && payload && typeof payload === 'object' && !('action' in (payload as Record<string, unknown>))
          ? { action, ...(payload as Record<string, unknown>) }
          : (payload ?? {});
      const upstream = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(outboundBody),
        redirect: 'follow',
      });
      const text = await upstream.text();
      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        // Return plain text if script returned HTML/text
      }
      res.status(upstream.ok ? 200 : upstream.status).json({ ok: upstream.ok, data });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to reach Google Apps Script webhook.',
      });
    }
  });

  // 8. Universal External Backend Connector Proxy (Webhook / Firebase REST / Supabase REST)
  // Enforces strict HTTPS-only public host validation to block loopback, private, and metadata IPs.
  app.post('/api/connector-proxy', async (req, res) => {
    try {
      const { endpointUrl, payload, authHeader, method } = req.body ?? {};
      if (!isSafeExternalConnectorUrl(endpointUrl)) {
        return res.status(400).json({
          error: 'Invalid connector URL. Must be a public HTTPS URL (no localhost or private IPs).',
        });
      }
      const safeMethod = method === 'PUT' ? 'PUT' : 'POST';
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (typeof authHeader === 'string' && authHeader.trim() && authHeader.length < 512) {
        headers.Authorization = authHeader.trim();
      }
      const upstream = await fetch(endpointUrl.trim(), {
        method: safeMethod,
        headers,
        body: JSON.stringify(payload ?? {}),
        redirect: 'manual',
      });
      const text = await upstream.text();
      let data: unknown = text.slice(0, 8000);
      try {
        data = JSON.parse(text);
      } catch {
        // Keep text snippet
      }
      res.status(upstream.ok ? 200 : upstream.status).json({ ok: upstream.ok, data });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to reach external connector endpoint.',
      });
    }
  });

  // 9. Cross-Account Public Forms & Submissions Persistence API
  app.put('/api/public-forms/:formId', (req, res) => {
    try {
      const formId = req.params.formId;
      const { workspaceId, form, branding } = req.body ?? {};
      if (!form || typeof form !== 'object' || form.id !== formId) {
        return res.status(400).json({ error: 'Form payload id must match route formId.' });
      }
      const saved = sharedFormStore.upsertPublicForm({
        workspaceId: String(workspaceId || ''),
        form,
        branding,
      });
      res.json(saved);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to publish form.';
      const status = msg.includes('different workspace') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.delete('/api/public-forms/:formId', (req, res) => {
    const workspaceId = typeof req.query.orgId === 'string' ? req.query.orgId : '';
    const deleted = sharedFormStore.deleteForm(workspaceId, req.params.formId);
    res.json({ ok: deleted });
  });

  app.get('/api/public-forms/:formId', (req, res) => {
    const orgId = typeof req.query.orgId === 'string' ? req.query.orgId : undefined;
    const found = sharedFormStore.getPublicForm(req.params.formId, orgId);
    if (!found) {
      return res.status(404).json({ error: 'Form not found or not published.' });
    }
    res.json(found);
  });

  app.post('/api/public-forms/:formId/submissions', (req, res) => {
    const orgId =
      typeof req.body?.orgId === 'string'
        ? req.body.orgId
        : typeof req.query.orgId === 'string'
          ? req.query.orgId
          : undefined;
    const result = sharedFormStore.submitPublicEntry({
      formId: req.params.formId,
      orgId,
      data: req.body?.data,
      attachments: req.body?.attachments,
    });
    if (!result.ok) {
      return res.status(result.status).json({
        error: result.error,
        fieldErrors: result.fieldErrors,
      });
    }
    res.status(201).json(result);
  });

  app.get('/api/public-submissions', (req, res) => {
    const orgId = typeof req.query.orgId === 'string' ? req.query.orgId : '';
    const formId = typeof req.query.formId === 'string' ? req.query.formId : undefined;
    if (!orgId) {
      return res.status(400).json({ error: 'orgId query parameter is required.' });
    }
    const records = sharedFormStore.listWorkspaceSubmissions(orgId, formId);
    res.json({ ok: true, records });
  });

  app.get('/api/verify/:recordId', (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const verified = sharedFormStore.verifyRecord(req.params.recordId, code);
    if (!verified) {
      return res.status(404).json({ error: 'Verification entry not found.' });
    }
    res.json({ ok: true, ...verified });
  });

  // Mount Vite dev middleware or static dist
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = http.createServer(app);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`DeptOS server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start DeptOS server:', err);
  process.exit(1);
});
