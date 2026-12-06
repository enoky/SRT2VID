/**
 * Thinking levels per Gemini model. The app asks for "minimal" on small classification calls (place kinds,
 * place layouts); only some models take it, so the others get "low". A model that still refuses a level is
 * retried one step down (see nextThinkingLevel).
 */
export type GeminiThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';

/** Models that accept the MINIMAL level: Flash-Lite and the Gemini 2.5 to 3.1 Flash models. */
export function acceptsMinimalThinking(model: string): boolean {
  const id = model.trim().toLowerCase();
  return id.includes('flash-lite') || /^gemini-(2\.5|3|3\.1)-flash\b/.test(id);
}

/** The level to send for the app's thinking choice, or undefined to leave it to the model. */
export function thinkingLevelFor(level: string | undefined, model: string): GeminiThinkingLevel | undefined {
  if (!level || level === 'default') return undefined;
  const normalized = level.toLowerCase();
  if (normalized === 'minimal') return acceptsMinimalThinking(model) ? 'MINIMAL' : 'LOW';
  if (normalized === 'low') return 'LOW';
  if (normalized === 'medium') return 'MEDIUM';
  if (normalized === 'high') return 'HIGH';
  return undefined;
}

/** Whether Gemini refused the request's thinking level ("Thinking level MINIMAL is not supported for this model"). */
export function isUnsupportedThinkingError(message: string): boolean {
  return /thinking[ _]?level\b.*\bnot supported|unsupported thinking[ _]?level/i.test(message);
}

/** What to retry with after a refused level: MINIMAL becomes LOW, anything else the model's own default. */
export function nextThinkingLevel(level: GeminiThinkingLevel): GeminiThinkingLevel | undefined {
  return level === 'MINIMAL' ? 'LOW' : undefined;
}
