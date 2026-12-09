import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  isUnsupportedThinkingError,
  nextThinkingLevel,
  thinkingLevelFor,
  type GeminiThinkingLevel,
} from './src/utils/thinking.ts';
import { DEFAULT_GEMINI_MODEL } from './src/constants.ts';
import { RESPONSE_SCHEMAS } from './src/services/responseSchemas.ts';

const __filename = fileURLToPath(import.meta.url);
const MAX_IMAGES_PER_CALL = 12;
const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
  if (!apiKey) {
    throw Object.assign(new Error('Gemini API key is not configured on the server.'), {
      status: 500,
      code: 'API_KEY_MISSING',
    });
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

const THINKING_LEVELS: Record<GeminiThinkingLevel, ThinkingLevel> = {
  MINIMAL: ThinkingLevel.MINIMAL,
  LOW: ThinkingLevel.LOW,
  MEDIUM: ThinkingLevel.MEDIUM,
  HIGH: ThinkingLevel.HIGH,
};

/** A level a model refused, remembered so later calls to it skip straight to the one it took. */
const refusedThinking = new Map<string, Set<GeminiThinkingLevel>>();

function collectErrorText(err: unknown): string {
  if (typeof err === 'string') return err;
  const parts: string[] = [];
  if (err instanceof Error && err.message) parts.push(err.message);
  try {
    const serialized = JSON.stringify(err);
    if (serialized && serialized !== '{}') parts.push(serialized);
  } catch {
    // ignore circular structures
  }
  return parts.join(' ');
}

function extractRetryDelaySeconds(err: unknown): number | undefined {
  const text = collectErrorText(err);

  const jsonMatch = text.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s?/i);
  if (jsonMatch) {
    const val = Number(jsonMatch[1]);
    if (Number.isFinite(val) && val > 0) return Math.min(180, Math.max(2, Math.ceil(val)));
  }
  const headerMatch = text.match(/retry-after["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/i);
  if (headerMatch) {
    const val = Number(headerMatch[1]);
    if (Number.isFinite(val) && val > 0) return Math.min(180, Math.max(2, Math.ceil(val)));
  }
  const proseMatch = text.match(/retry in\s+(\d+(?:\.\d+)?)\s*s/i);
  if (proseMatch) {
    const val = Number(proseMatch[1]);
    if (Number.isFinite(val) && val > 0) return Math.min(180, Math.max(2, Math.ceil(val)));
  }
  return undefined;
}

function classifyQuotaError(err: unknown): {
  quotaZero: boolean;
  quotaScope?: 'zero' | 'daily' | 'minute';
} {
  const text = collectErrorText(err);
  if (/limit:\s*0\b|free_tier_requests.*0|quota.*limit:\s*0/i.test(text)) {
    return { quotaZero: true, quotaScope: 'zero' };
  }
  if (/PerDay|RequestsPerDay|GenerateRequestsPerDay|daily\s+quota/i.test(text)) {
    return { quotaZero: true, quotaScope: 'daily' };
  }
  return { quotaZero: false, quotaScope: 'minute' };
}

function extractCleanErrorMessage(rawMessage: string): string {
  const trimmed = rawMessage.trim();
  if (!trimmed) return 'Unknown Gemini error';
  try {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start !== -1 && end > start) {
      const parsed = JSON.parse(trimmed.slice(start, end + 1)) as {
        error?: { message?: string };
        message?: string;
      };
      const inner = parsed?.error?.message || parsed?.message;
      if (typeof inner === 'string' && inner.trim()) {
        return inner.trim();
      }
    }
  } catch {
    // keep raw message
  }
  return trimmed;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.post('/api/gemini/ask-json', async (req, res) => {
    try {
      const {
        model,
        system,
        user,
        schemaId,
        maxOutputTokens,
        temperature,
        thinking,
        images,
      } = req.body as {
        model?: string;
        system?: string;
        user?: string;
        schemaId?: string;
        maxOutputTokens?: number;
        temperature?: number;
        thinking?: string;
        images?: { mimeType?: string; data?: string }[];
      };

      // Pictures go ahead of the text, in the order given (the frame check numbers them).
      const imageParts: { inlineData: { mimeType: string; data: string } }[] = [];
      if (images !== undefined) {
        const valid =
          Array.isArray(images) &&
          images.length <= MAX_IMAGES_PER_CALL &&
          images.every(
            (img) =>
              img &&
              typeof img.data === 'string' &&
              img.data.length > 0 &&
              typeof img.mimeType === 'string' &&
              IMAGE_MIME_TYPES.has(img.mimeType)
          );
        if (!valid) {
          return res.status(400).json({
            error: `Images must be at most ${MAX_IMAGES_PER_CALL} JPEG, PNG or WebP pictures in base64.`,
            code: 'INVALID_IMAGES',
          });
        }
        for (const img of images) imageParts.push({ inlineData: { mimeType: img.mimeType!, data: img.data! } });
      }
      const contents = imageParts.length
        ? [{ role: 'user', parts: [...imageParts, { text: user || '' }] }]
        : user || '';

      const selectedModel = (model || DEFAULT_GEMINI_MODEL).trim();
      const responseSchema = schemaId ? RESPONSE_SCHEMAS[schemaId] : undefined;
      if (!responseSchema) {
        return res.status(400).json({
          error: `Unknown response schema: ${String(schemaId)}`,
          code: 'INVALID_SCHEMA',
        });
      }

      const ai = getAiClient();
      const config: Record<string, unknown> = {
        responseMimeType: 'application/json',
        responseSchema,
      };

      if (system) {
        config.systemInstruction = system;
      }
      if (typeof maxOutputTokens === 'number' && maxOutputTokens > 0) {
        const minForPing = schemaId === 'ping' ? 1024 : 1;
        config.maxOutputTokens = Math.min(65536, Math.max(minForPing, Math.round(maxOutputTokens)));
      }
      if (typeof temperature === 'number' && !selectedModel.startsWith('gemini-4-')) {
        config.temperature = temperature;
      }

      let thinkingLevel = thinkingLevelFor(thinking, selectedModel);
      while (thinkingLevel && refusedThinking.get(selectedModel)?.has(thinkingLevel)) {
        thinkingLevel = nextThinkingLevel(thinkingLevel);
      }

      // A model that refuses the level is asked again one step down (MINIMAL to LOW, then its own default).
      let response;
      for (;;) {
        if (thinkingLevel) config.thinkingConfig = { thinkingLevel: THINKING_LEVELS[thinkingLevel] };
        else delete config.thinkingConfig;
        try {
          response = await ai.models.generateContent({
            model: selectedModel,
            contents,
            config,
          });
          break;
        } catch (err: unknown) {
          const message = (err as { message?: string })?.message || String(err);
          if (!thinkingLevel || !isUnsupportedThinkingError(message)) throw err;
          const refused = refusedThinking.get(selectedModel) || new Set<GeminiThinkingLevel>();
          refused.add(thinkingLevel);
          refusedThinking.set(selectedModel, refused);
          console.warn(`${selectedModel} refused thinking level ${thinkingLevel}; retrying with ${nextThinkingLevel(thinkingLevel) || 'its default'}.`);
          thinkingLevel = nextThinkingLevel(thinkingLevel);
        }
      }

      const finishReason = response.candidates?.[0]?.finishReason ?? 'STOP';
      const usage = response.usageMetadata;

      return res.json({
        text: response.text ?? '',
        finishReason,
        usageMetadata: {
          promptTokenCount: usage?.promptTokenCount ?? 0,
          candidatesTokenCount: usage?.candidatesTokenCount ?? 0,
          thoughtsTokenCount:
            (usage as { thoughtsTokenCount?: number } | undefined)?.thoughtsTokenCount ?? 0,
          totalTokenCount: usage?.totalTokenCount ?? 0,
        },
      });
    } catch (err: unknown) {
      const e = err as {
        status?: number;
        code?: number | string;
        message?: string;
      };
      const rawMessage = e?.message || String(err);
      const cleanMessage = extractCleanErrorMessage(rawMessage);
      const isRateLimit =
        e?.status === 429 ||
        e?.code === 429 ||
        /RESOURCE_EXHAUSTED|429|rate limit|quota/i.test(rawMessage);
      const isOverloaded =
        e?.status === 503 ||
        e?.code === 503 ||
        /UNAVAILABLE|503|high demand|overloaded|service unavailable/i.test(rawMessage);
      const status =
        typeof e?.status === 'number' && e.status >= 400 && e.status < 600
          ? e.status
          : isRateLimit
            ? 429
            : isOverloaded
              ? 503
              : /NOT_FOUND|404/i.test(rawMessage)
                ? 404
                : /API_KEY_INVALID|PERMISSION_DENIED|403/i.test(rawMessage)
                  ? 403
                  : 500;

      const retryDelaySec =
        isRateLimit || isOverloaded ? extractRetryDelaySeconds(err) : undefined;
      const quotaInfo = isRateLimit ? classifyQuotaError(err) : { quotaZero: false };

      return res.status(status).json({
        error: cleanMessage,
        status,
        code: isRateLimit
          ? 'RESOURCE_EXHAUSTED'
          : isOverloaded
            ? 'UNAVAILABLE'
            : String(e?.code || 'GEMINI_ERROR'),
        retryDelaySec,
        quotaZero: quotaInfo.quotaZero,
        quotaScope: quotaInfo.quotaScope,
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LTX Prompt Queue server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
