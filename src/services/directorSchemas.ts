import { Type, type Schema } from '@google/genai';

const str: Schema = { type: Type.STRING };
const num: Schema = { type: Type.INTEGER };
const choice = (...values: string[]): Schema => ({ ...str, enum: values });
const list = (items: Schema): Schema => ({ type: Type.ARRAY, items });
const record = (properties: Record<string, Schema>): Schema => ({
  type: Type.OBJECT, properties, required: Object.keys(properties),
});

export const directorSchemas = {
  narrative: record({
    title: str, argument: str, arc: str, motifs: list(str),
    passages: list(record({
      first: num, last: num, purpose: str, essential: str,
      pace: choice('hook', 'explanation', 'history', 'idea', 'quiet', 'reveal'),
    })),
  }),
  beats: record({ beats: list(record({
    cue: num, meaning: str, image: str, approach: str, mustShow: str, avoid: str,
    connection: str, motif: str, boundary: choice('continue', 'change', 'contrast'),
    reveal: str, references: list(str), continuity: choice('independent', 'identity', 'place', 'continue'),
  })) }),
  library: record({ assets: list(record({
    id: str, kind: choice('character', 'location', 'object'), name: str, description: str,
  })) }),
  directedShots: record({ shots: list(record({ clip: num, frame: str, prompt: str, second: str, ambience: str })) }),
  directedShotsFull: record({ shots: list(record({
    clip: num, frame: str, prompt: str, action: str, ending: str,
    second: str, secondAction: str, secondEnding: str, ambience: str,
  })) }),
  critique: record({ reviews: list(record({
    clip: num, relevance: num, clarity: num, interest: num, education: num,
    progression: num, continuity: num, problem: str, blocker: str,
  })) }),
  alternative: record({ concept: str, purpose: str, references: list(str) }),
};
