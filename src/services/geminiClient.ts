import { LOW_COST_GEMINI_MODEL, modelPricing } from '../constants';
import type { AskJsonFn, AskJsonOptions, SchemaId, UsageStats } from '../types';
import { defensiveJsonParse } from '../utils/treatment';

export class SpendingCapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpendingCapError';
  }
}

export class UserAbortError extends Error {
  constructor(message = 'Stopped by user.') {
    super(message);
    this.name = 'UserAbortError';
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof UserAbortError) return true;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof Error && err.name === 'AbortError') return true;
  return false;
}

export function calculateCostUsd(
  model: string,
  promptTokens: number,
  outputTokens: number,
  thinkingTokens: number,
  at: Date = new Date()
): number {
  const pricing = modelPricing(model, at);
  const inCost = (promptTokens / 1_000_000) * pricing.inputPerMillion;
  const outCost = ((outputTokens + thinkingTokens) / 1_000_000) * pricing.outputPerMillion;
  return inCost + outCost;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) return Promise.reject(new UserAbortError());
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new UserAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new UserAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RateLimiter {
  acquire: (signal?: AbortSignal) => Promise<void>;
  triggerCooldown: (waitMs: number) => { effectiveIntervalMs: number; slowed: boolean };
  getEffectiveRpm: () => number;
}

/**
 * Shared request pacer + cooldown gate for a run.
 * - Spaces outbound calls evenly at `60_000 / rpmLimit` ms so concurrent scenes never burst.
 * - Shares a single `cooldownUntil` timestamp when any worker hits HTTP 429 so other workers
 *   pause cleanly instead of stampeding into an active rate-limit window.
 * - Gently slows spacing by 25% (down to a 3 RPM floor) after a 429 so the rest of the run
 *   stays under the live API ceiling.
 */
export function createRateLimiter(
  rpmLimit: number,
  options?: {
    now?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    jitterMs?: () => number;
  }
): RateLimiter {
  const now = options?.now ?? (() => Date.now());
  const sleep = options?.sleep ?? sleepWithAbort;
  const jitterMs = options?.jitterMs ?? (() => Math.floor(Math.random() * 1200));

  const MAX_ADAPTIVE_INTERVAL_MS = 20_000; // 3 RPM floor
  let minIntervalMs = rpmLimit > 0 ? Math.ceil(60_000 / rpmLimit) : 0;
  let nextSlotAt = 0;
  let cooldownUntil = 0;
  let gate: Promise<void> = Promise.resolve();

  const acquire = async (signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) throw new UserAbortError();

    let waitMs = 0;
    const prev = gate;
    let release!: () => void;
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await prev;
    try {
      const current = now();
      const earliest = Math.max(current, nextSlotAt, cooldownUntil);
      waitMs = Math.max(0, earliest - current);
      nextSlotAt = earliest + minIntervalMs;
    } finally {
      release();
    }

    if (waitMs > 0) {
      await sleep(waitMs, signal);
    }

    // Re-check if another worker triggered a cooldown while we waited
    while (true) {
      if (signal?.aborted) throw new UserAbortError();
      const remainingCooldown = cooldownUntil - now();
      if (remainingCooldown <= 0) break;
      await sleep(remainingCooldown, signal);
    }
  };

  const triggerCooldown = (waitMs: number) => {
    const jitter = Math.max(0, jitterMs());
    const targetUntil = now() + Math.max(0, waitMs) + jitter;
    if (targetUntil > cooldownUntil) {
      cooldownUntil = targetUntil;
    }
    if (targetUntil > nextSlotAt) {
      nextSlotAt = targetUntil;
    }

    let slowed = false;
    if (minIntervalMs === 0) {
      // Unthrottled mode hit 429 -> switch to a conservative 10 RPM (6s) floor
      minIntervalMs = 6000;
      slowed = true;
    } else if (minIntervalMs < MAX_ADAPTIVE_INTERVAL_MS) {
      const nextInterval = Math.min(MAX_ADAPTIVE_INTERVAL_MS, Math.ceil(minIntervalMs * 1.25));
      if (nextInterval > minIntervalMs) {
        minIntervalMs = nextInterval;
        slowed = true;
      }
    }
    return { effectiveIntervalMs: minIntervalMs, slowed };
  };

  const getEffectiveRpm = () => {
    if (minIntervalMs <= 0) return 0;
    return Math.round((60_000 / minIntervalMs) * 10) / 10;
  };

  return { acquire, triggerCooldown, getEffectiveRpm };
}

function isOverloadError(status: number, code?: string, message?: string): boolean {
  return (
    status === 503 ||
    code === 'UNAVAILABLE' ||
    /UNAVAILABLE|high demand|overloaded|service unavailable/i.test(message || '')
  );
}

function humanizeGeminiError(
  status: number,
  rawMessage: string,
  label: string,
  model?: string,
  quotaScope?: 'zero' | 'daily' | 'minute',
  code?: string
): string {
  const modelLabel = model ? `"${model}"` : 'this model';
  if (status === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawMessage)) {
    return `${label}: Gemini rejected the API key. Check your key in AI Studio Settings > Secrets.`;
  }
  if (status === 404 || /NOT_FOUND/i.test(rawMessage)) {
    return `${label}: Gemini model ${modelLabel} was not found or is not accessible on this key. Pick gemini-3.8-flash or gemini-4-hydrogen in Setup.`;
  }
  if (quotaScope === 'zero' || /limit:\s*0\b/i.test(rawMessage)) {
    return `${label}: ${modelLabel} has no free-tier quota on this API key. Switch to gemini-3.8-flash or gemini-4-hydrogen in Setup, or attach a paid API key in Settings > Secrets.`;
  }
  if (quotaScope === 'daily' || /PerDay|RequestsPerDay|daily\s+quota/i.test(rawMessage)) {
    return `${label}: Daily Gemini quota reached for ${modelLabel}. Switch to ${LOW_COST_GEMINI_MODEL} in Setup or resume once quota resets.`;
  }
  if (status === 429 || /RESOURCE_EXHAUSTED/i.test(rawMessage)) {
    return `${label}: Gemini's rate limit stayed busy after all retries. Lower "Max requests per minute" or "Scenes written at once" in Setup and resume.`;
  }
  if (isOverloadError(status, code, rawMessage)) {
    if (label === 'Model check') {
      return `${label}: ${modelLabel} is temporarily overloaded on Gemini (503 high demand) after retrying. Try again shortly or switch to ${LOW_COST_GEMINI_MODEL}.`;
    }
    return `${label}: ${modelLabel} stayed temporarily overloaded on Gemini (503 high demand) after all retries. Resume in a minute or switch to ${LOW_COST_GEMINI_MODEL} in Setup.`;
  }
  if (status >= 500) {
    if (label === 'Model check') {
      return `${label}: Gemini had a temporary server error (${status}). Try checking again in a moment or switch to ${LOW_COST_GEMINI_MODEL}.`;
    }
    return `${label}: Gemini had a temporary server error (${status}). Resume when ready to retry this step.`;
  }
  return `${label}: ${rawMessage}`;
}

interface RawGeminiResponse {
  text: string;
  finishReason: string;
  usageMetadata: {
    promptTokenCount: number;
    candidatesTokenCount: number;
    thoughtsTokenCount: number;
    totalTokenCount: number;
  };
}

interface ErrorPayload {
  error?: string;
  code?: string;
  retryDelaySec?: number;
  quotaZero?: boolean;
  quotaScope?: 'zero' | 'daily' | 'minute';
}

export interface CreateAskJsonConfig {
  model: string;
  spendingCapUsd: number;
  rpmLimit?: number;
  getUsage: () => UsageStats;
  addUsage: (delta: {
    promptTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    costUsd: number;
  }) => void;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  fetchImpl?: typeof fetch;
  rateLimiter?: RateLimiter;
  overloadWaitsSec?: number[];
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export const RATE_LIMIT_WAITS_SEC = [15, 30, 60, 90, 120];
export const OVERLOAD_WAITS_SEC = [5, 10, 20, 40, 60];
export const SERVER_ERROR_WAITS_SEC = [2, 5, 10];
export const MODEL_CHECK_RETRY_WAITS_SEC = [2, 4, 8];

export function createAskJson(cfg: CreateAskJsonConfig): AskJsonFn {
  const fetchFn = cfg.fetchImpl ?? fetch;
  const sleepFn = cfg.sleepImpl ?? sleepWithAbort;
  const overloadWaits = cfg.overloadWaitsSec ?? OVERLOAD_WAITS_SEC;
  const limiter =
    cfg.rateLimiter ??
    createRateLimiter(cfg.rpmLimit ?? 10, cfg.sleepImpl ? { sleep: cfg.sleepImpl } : undefined);

  return async function askJson<T>(
    system: string,
    user: string,
    schemaId: SchemaId,
    options: AskJsonOptions
  ): Promise<T> {
    const { label, signal } = options;

    let currentUser = user;
    let currentMaxTokens = options.maxOutputTokens;
    let currentThinking = options.thinking;

    let rateLimitAttempts = 0;
    let overloadAttempts = 0;
    let transientAttempts = 0;
    let truncatedRetried = false;
    let emptyRetried = false;
    let invalidJsonRetried = false;

    while (true) {
      if (signal?.aborted) {
        throw new UserAbortError();
      }

      const usageNow = cfg.getUsage();
      if (cfg.spendingCapUsd > 0 && usageNow.estimatedCostUsd >= cfg.spendingCapUsd) {
        const msg = `Spending cap reached (≈ $${usageNow.estimatedCostUsd.toFixed(2)} of $${cfg.spendingCapUsd.toFixed(2)} limit). Stopped starting new calls.`;
        cfg.onLog('warn', msg);
        throw new SpendingCapError(msg);
      }

      // Pace outbound calls smoothly across concurrent workers
      await limiter.acquire(signal);

      let res: Response;
      try {
        res = await fetchFn('/api/gemini/ask-json', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            model: cfg.model,
            system,
            user: currentUser,
            schemaId,
            maxOutputTokens: currentMaxTokens,
            temperature: options.temperature,
            thinking: currentThinking,
            ...(options.images?.length ? { images: options.images } : {}),
          }),
        });
      } catch (fetchErr: unknown) {
        if (isAbortError(fetchErr) || signal?.aborted) {
          throw new UserAbortError();
        }
        if (transientAttempts < SERVER_ERROR_WAITS_SEC.length) {
          const waitSec = SERVER_ERROR_WAITS_SEC[transientAttempts];
          transientAttempts++;
          cfg.onLog(
            'warn',
            `${label}: Network glitch — waiting ${waitSec} s and retrying (${transientAttempts} of ${SERVER_ERROR_WAITS_SEC.length}).`
          );
          await sleepFn(waitSec * 1000, signal);
          continue;
        }
        throw new Error(
          `${label}: Network connection failed after ${SERVER_ERROR_WAITS_SEC.length} retries. Check your connection and resume.`
        );
      }

      if (!res.ok) {
        let errPayload: ErrorPayload = {};
        try {
          errPayload = (await res.json()) as ErrorPayload;
        } catch {
          errPayload = { error: `HTTP ${res.status}` };
        }

        const isRateLimit =
          res.status === 429 ||
          errPayload.code === 'RESOURCE_EXHAUSTED' ||
          /RESOURCE_EXHAUSTED|429/i.test(errPayload.error || '');

        if (isRateLimit) {
          const isZeroOrDailyQuota =
            Boolean(errPayload.quotaZero) ||
            errPayload.quotaScope === 'zero' ||
            errPayload.quotaScope === 'daily' ||
            /limit:\s*0\b|PerDay|RequestsPerDay/i.test(errPayload.error || '');

          // Fail fast if this model has zero quota on the active key or daily cap is exhausted
          if (isZeroOrDailyQuota) {
            throw new Error(
              humanizeGeminiError(
                429,
                errPayload.error || 'Quota exhausted',
                label,
                cfg.model,
                errPayload.quotaScope ??
                  (/limit:\s*0\b/i.test(errPayload.error || '') ? 'zero' : 'daily'),
                errPayload.code
              )
            );
          }

          if (rateLimitAttempts < RATE_LIMIT_WAITS_SEC.length) {
            const fallbackWaitSec = RATE_LIMIT_WAITS_SEC[rateLimitAttempts];
            const waitSec =
              typeof errPayload.retryDelaySec === 'number' && errPayload.retryDelaySec > 0
                ? Math.max(errPayload.retryDelaySec + 2, 5)
                : fallbackWaitSec;
            rateLimitAttempts++;

            const cooldown = limiter.triggerCooldown(waitSec * 1000);
            const paceNote = cooldown.slowed
              ? ` (pacing eased to ${limiter.getEffectiveRpm()} req/min)`
              : '';
            cfg.onLog(
              'warn',
              `${label}: Gemini rate limit — pausing ${waitSec} s before retry ${rateLimitAttempts} of ${RATE_LIMIT_WAITS_SEC.length}${paceNote}.`
            );
            await sleepFn(waitSec * 1000, signal);
            continue;
          }
          throw new Error(
            humanizeGeminiError(
              429,
              errPayload.error || 'Rate limited',
              label,
              cfg.model,
              'minute',
              errPayload.code
            )
          );
        }

        const isOverloaded = isOverloadError(res.status, errPayload.code, errPayload.error);
        if (isOverloaded) {
          if (overloadAttempts < overloadWaits.length) {
            const fallbackWaitSec = overloadWaits[overloadAttempts];
            const waitSec =
              typeof errPayload.retryDelaySec === 'number' && errPayload.retryDelaySec > 0
                ? Math.max(errPayload.retryDelaySec + 1, 3)
                : fallbackWaitSec;
            overloadAttempts++;

            const cooldown = limiter.triggerCooldown(waitSec * 1000);
            const paceNote = cooldown.slowed
              ? ` (pacing eased to ${limiter.getEffectiveRpm()} req/min)`
              : '';
            cfg.onLog(
              'warn',
              `${label}: ${cfg.model} is temporarily busy (503 high demand) — pausing ${waitSec} s before retry ${overloadAttempts} of ${overloadWaits.length}${paceNote}.`
            );
            await sleepFn(waitSec * 1000, signal);
            continue;
          }
          throw new Error(
            humanizeGeminiError(
              503,
              errPayload.error || 'Service unavailable',
              label,
              cfg.model,
              undefined,
              errPayload.code
            )
          );
        }

        if (res.status >= 500 && transientAttempts < SERVER_ERROR_WAITS_SEC.length) {
          const waitSec = SERVER_ERROR_WAITS_SEC[transientAttempts];
          transientAttempts++;
          cfg.onLog(
            'warn',
            `${label}: Gemini server error (${res.status}) — waiting ${waitSec} s and retrying (${transientAttempts} of ${SERVER_ERROR_WAITS_SEC.length}).`
          );
          await sleepFn(waitSec * 1000, signal);
          continue;
        }

        throw new Error(
          humanizeGeminiError(
            res.status,
            errPayload.error || `HTTP ${res.status}`,
            label,
            cfg.model,
            errPayload.quotaScope,
            errPayload.code
          )
        );
      }

      const data = (await res.json()) as RawGeminiResponse;
      const u = data.usageMetadata || {
        promptTokenCount: 0,
        candidatesTokenCount: 0,
        thoughtsTokenCount: 0,
      };
      const costUsd = calculateCostUsd(
        cfg.model,
        u.promptTokenCount || 0,
        u.candidatesTokenCount || 0,
        u.thoughtsTokenCount || 0
      );
      cfg.addUsage({
        promptTokens: u.promptTokenCount || 0,
        outputTokens: u.candidatesTokenCount || 0,
        thinkingTokens: u.thoughtsTokenCount || 0,
        costUsd,
      });

      const finishReason = (data.finishReason || '').toUpperCase();
      const rawText = data.text || '';

      // Retry truncated reply once with 2x maxOutputTokens (up to 65536) and lowest thinking level
      if (finishReason === 'MAX_TOKENS' && !truncatedRetried) {
        truncatedRetried = true;
        currentMaxTokens = Math.min(currentMaxTokens * 2, 65536);
        currentThinking = 'low';
        cfg.onLog(
          'warn',
          `${label}: Reply hit the token limit — retrying once with ${currentMaxTokens} max tokens and low thinking.`
        );
        continue;
      }

      // Retry empty reply once
      if (!rawText.trim()) {
        if (!emptyRetried) {
          emptyRetried = true;
          cfg.onLog('warn', `${label}: Gemini returned an empty reply — retrying once.`);
          continue;
        }
        throw new Error(`${label}: Gemini returned an empty reply twice. Try again or switch models.`);
      }

      // Defensive JSON parse; retry once on invalid JSON
      try {
        return defensiveJsonParse<T>(rawText);
      } catch {
        if (!invalidJsonRetried) {
          invalidJsonRetried = true;
          currentUser = `${user}\n\nYour previous reply was not valid JSON. Answer again with the JSON object only.`;
          cfg.onLog('warn', `${label}: Reply was not valid JSON — asking Gemini to answer with JSON only.`);
          continue;
        }
        throw new Error(`${label}: Gemini did not return valid JSON after retrying.`);
      }
    }
  };
}

export interface TestModelConnectionOptions {
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  retryWaitsSec?: number[];
}

export async function testModelConnection(
  model: string,
  options?: AbortSignal | TestModelConnectionOptions
): Promise<{ ok: boolean; message: string; overloaded?: boolean }> {
  const opts: TestModelConnectionOptions =
    options && 'aborted' in options ? { signal: options } : options || {};
  const signal = opts.signal;
  const fetchFn = opts.fetchImpl ?? fetch;
  const sleepFn = opts.sleepImpl ?? sleepWithAbort;
  const retryWaits = opts.retryWaitsSec ?? MODEL_CHECK_RETRY_WAITS_SEC;

  let attempt = 0;

  while (true) {
    try {
      if (signal?.aborted) {
        return { ok: false, message: 'Model check cancelled.' };
      }

      const res = await fetchFn('/api/gemini/ask-json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          model,
          system: 'Return {"ok": true} as plain JSON.',
          user: 'Confirm readiness.',
          schemaId: 'ping',
          maxOutputTokens: 1024,
          thinking: 'low',
        }),
      });

      if (!res.ok) {
        let errPayload: ErrorPayload = { error: `HTTP ${res.status}` };
        try {
          errPayload = (await res.json()) as ErrorPayload;
        } catch {
          // ignore
        }

        const overloaded = isOverloadError(res.status, errPayload.code, errPayload.error);
        const transientServer = res.status >= 500 || overloaded;

        if (transientServer && attempt < retryWaits.length) {
          const waitSec =
            typeof errPayload.retryDelaySec === 'number' && errPayload.retryDelaySec > 0
              ? Math.min(12, Math.max(2, errPayload.retryDelaySec))
              : retryWaits[attempt];
          attempt++;
          opts.onProgress?.(
            overloaded
              ? `${model} is busy (503 high demand) — retrying in ${waitSec} s (${attempt}/${retryWaits.length})…`
              : `${model} returned server error ${res.status} — retrying in ${waitSec} s (${attempt}/${retryWaits.length})…`
          );
          await sleepFn(waitSec * 1000, signal);
          continue;
        }

        return {
          ok: false,
          overloaded,
          message: humanizeGeminiError(
            res.status,
            errPayload.error || `HTTP ${res.status}`,
            'Model check',
            model,
            errPayload.quotaScope,
            errPayload.code
          ),
        };
      }

      const data = (await res.json()) as RawGeminiResponse;
      const parsed = defensiveJsonParse<{ ok?: boolean }>(data.text || '{}');
      const retryNote = attempt > 0 ? ` (succeeded on retry ${attempt})` : '';
      if (parsed.ok) {
        return {
          ok: true,
          message: `OK — ${model} is accessible and responded with valid JSON${retryNote}.`,
        };
      }
      return { ok: true, message: `OK — ${model} responded${retryNote}.` };
    } catch (err: unknown) {
      if (isAbortError(err) || signal?.aborted) {
        return { ok: false, message: 'Model check cancelled.' };
      }
      if (attempt < retryWaits.length) {
        const waitSec = retryWaits[attempt];
        attempt++;
        opts.onProgress?.(
          `Connection glitch checking ${model} — retrying in ${waitSec} s (${attempt}/${retryWaits.length})…`
        );
        try {
          await sleepFn(waitSec * 1000, signal);
          continue;
        } catch {
          return { ok: false, message: 'Model check cancelled.' };
        }
      }
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Could not reach the Gemini endpoint.',
      };
    }
  }
}
