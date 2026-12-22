import { directorSchemas } from './directorSchemas.ts';
import { Type, type Schema } from '@google/genai';
import { LOCATION_KINDS } from '../constants.ts';

/**
 * The JSON shape Gemini must answer in, by the schema id each call names. Gemini can only return what is here: a field
 * or a value the prompts ask for but the schema leaves out never arrives, so keep these in step with the prompts.
 */
export const RESPONSE_SCHEMAS: Record<string, Schema> = {
  ...directorSchemas,
  ping: {
    type: Type.OBJECT,
    properties: {
      ok: { type: Type.BOOLEAN },
    },
    required: ['ok'],
  },
  look: {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      look: {
        type: Type.OBJECT,
        properties: {
          style: { type: Type.STRING },
          palette: { type: Type.STRING },
          camera: { type: Type.STRING },
          light: { type: Type.STRING },
          texture: { type: Type.STRING },
        },
        required: ['style', 'palette', 'camera', 'light', 'texture'],
      },
      characters: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            name: { type: Type.STRING },
            kind: { type: Type.STRING },
            lines: { type: Type.STRING },
            pronoun: { type: Type.STRING, enum: ['he', 'she', 'they'] },
            world: { type: Type.STRING, enum: ['text', 'present'] },
            tag: { type: Type.STRING },
            appearance: { type: Type.STRING },
          },
          required: ['id', 'name', 'kind', 'pronoun', 'world', 'tag', 'appearance'],
        },
      },
      locations: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            name: { type: Type.STRING },
            kind: { type: Type.STRING, enum: [...LOCATION_KINDS] },
            description: { type: Type.STRING },
            // Another visit to a place already listed: that location's id.
            sameAs: { type: Type.STRING },
          },
          required: ['id', 'name', 'kind', 'description'],
        },
      },
    },
    required: ['title', 'look', 'characters', 'locations'],
  },
  places: {
    type: Type.OBJECT,
    properties: {
      locations: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            kind: { type: Type.STRING, enum: [...LOCATION_KINDS] },
          },
          required: ['id', 'kind'],
        },
      },
    },
    required: ['locations'],
  },
  // Symbolic places and emblem spaces added when the look made too few.
  moreplaces: {
    type: Type.OBJECT,
    properties: {
      locations: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            name: { type: Type.STRING },
            kind: { type: Type.STRING, enum: LOCATION_KINDS.filter((k) => k !== 'story') },
            description: { type: Type.STRING },
          },
          required: ['id', 'name', 'kind', 'description'],
        },
      },
    },
    required: ['locations'],
  },
  images: {
    type: Type.OBJECT,
    properties: {
      images: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            cue: { type: Type.INTEGER },
            image: { type: Type.STRING },
          },
          required: ['cue', 'image'],
        },
      },
    },
    required: ['images'],
  },
  scenes: {
    type: Type.OBJECT,
    properties: {
      scenes: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            first_cue: { type: Type.INTEGER },
            last_cue: { type: Type.INTEGER },
            location: { type: Type.STRING },
            characters: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            idea: { type: Type.STRING },
          },
          required: ['first_cue', 'last_cue', 'location', 'characters', 'idea'],
        },
      },
    },
    required: ['scenes'],
  },
  layouts: {
    type: Type.OBJECT,
    properties: {
      places: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            layout: { type: Type.STRING },
            views: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  key: { type: Type.STRING },
                  name: { type: Type.STRING },
                  camera: { type: Type.STRING },
                },
                required: ['key', 'name', 'camera'],
              },
            },
          },
          required: ['id', 'layout', 'views'],
        },
      },
    },
    required: ['places'],
  },
  shots: {
    type: Type.OBJECT,
    properties: {
      shots: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            clip: { type: Type.INTEGER },
            // With first frames: the still the clip opens on, and the key of the view it is seen from.
            frame: { type: Type.STRING },
            prompt: { type: Type.STRING },
            view: { type: Type.STRING },
          },
          required: ['clip', 'prompt'],
          propertyOrdering: ['clip', 'frame', 'prompt', 'view'],
        },
      },
    },
    required: ['shots'],
  },
  // A first frame checked against its prompt and the pictures it was drawn from.
  framecheck: {
    type: Type.OBJECT,
    properties: {
      problems: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            kind: { type: Type.STRING, enum: ['identity', 'layout', 'anatomy', 'text', 'prompt', 'style'] },
            severity: { type: Type.STRING, enum: ['remake', 'minor'] },
            detail: { type: Type.STRING },
          },
          required: ['kind', 'severity', 'detail'],
          propertyOrdering: ['kind', 'severity', 'detail'],
        },
      },
      verdict: { type: Type.STRING, enum: ['ok', 'minor', 'remake'] },
    },
    required: ['problems', 'verdict'],
    propertyOrdering: ['problems', 'verdict'],
  },
};
