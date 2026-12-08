import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_STORYBOARD_SETTINGS,
  getModelPreset,
  SETTINGS_SCHEMA_VERSION,
  UNAVAILABLE_DEFAULT_MODELS,
  PREVIOUS_DEFAULT_GEMINI_MODEL,
  REPLACED_GEMINI_MODELS,
  PREVIOUS_DEFAULT_STYLE_PRESET_ID,
  ANIME_LORA_TEXT,
  STYLE_PRESETS,
  PREVIOUS_CHANNEL_BRIEFS,
  PREVIOUS_DEFAULT_VISUAL_WORLD,
  PREVIOUS_DEFAULT_METAPHOR_BOLDNESS,
} from '../constants';
import type { AppSettings, ClipRecord, RunRecord } from '../types';

const DB_NAME = 'ltx_prompt_queue_db';
const DB_VERSION = 1;
const STORE_SETTINGS = 'settings';
const STORE_RUNS = 'runs';
const STORE_CLIPS = 'clipSets';

/**
 * One shared connection. Each save awaits it and then opens its transaction, so saves start their transactions in
 * the order they were called: a save fired earlier can never land after a later one (as it could when every call
 * opened its own connection, which let a stale run record overwrite a fresh one).
 */
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = openConnection().then(
      (db) => {
        // Another tab upgrading the database, or the browser closing it: open afresh next time.
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        db.onclose = () => {
          dbPromise = null;
        };
        return db;
      },
      (err: unknown) => {
        dbPromise = null;
        throw err;
      }
    );
  }
  return dbPromise;
}

function openConnection(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
        db.createObjectStore(STORE_SETTINGS);
      }
      if (!db.objectStoreNames.contains(STORE_RUNS)) {
        db.createObjectStore(STORE_RUNS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_CLIPS)) {
        db.createObjectStore(STORE_CLIPS, { keyPath: 'runId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Could not open IndexedDB.'));
  });
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
  });
}

export function migrateLoadedSettings(saved?: Partial<AppSettings>): AppSettings {
  if (!saved) return structuredClone(DEFAULT_APP_SETTINGS);

  const savedSchemaVersion =
    typeof saved.settingsSchemaVersion === 'number' ? saved.settingsSchemaVersion : 1;

  const savedModel = saved.model || ({} as Partial<AppSettings['model']>);
  const savedModelName = (savedModel.model || '').trim();
  // A model replaced by a successor (schema 5: gemini-3.1-flash-lite by gemini-3.5-flash-lite) follows it once.
  const replacement = REPLACED_GEMINI_MODELS[savedModelName];
  const rawModelName = replacement && savedSchemaVersion < replacement.schema ? replacement.by : savedModelName;
  // Schema 4 made gemini-3.8-flash the default: settings still on the old default follow it once.
  const needsModelMigration =
    !rawModelName ||
    UNAVAILABLE_DEFAULT_MODELS.has(rawModelName) ||
    (savedSchemaVersion < 4 && rawModelName === PREVIOUS_DEFAULT_GEMINI_MODEL);
  const resolvedModel = needsModelMigration ? DEFAULT_GEMINI_MODEL : rawModelName;
  const preset = getModelPreset(resolvedModel);

  const mergedModel: AppSettings['model'] = {
    ...DEFAULT_APP_SETTINGS.model,
    ...savedModel,
    model: resolvedModel,
    rpmLimit:
      typeof savedModel.rpmLimit === 'number' && Number.isFinite(savedModel.rpmLimit)
        ? Math.max(0, Math.min(120, Math.round(savedModel.rpmLimit)))
        : (preset?.recommendedRpm ?? DEFAULT_APP_SETTINGS.model.rpmLimit),
    concurrency:
      needsModelMigration && savedModel.concurrency === 4
        ? (preset?.recommendedConcurrency ?? DEFAULT_APP_SETTINGS.model.concurrency)
        : (savedModel.concurrency ?? DEFAULT_APP_SETTINGS.model.concurrency),
    shotsThinking:
      needsModelMigration && savedModel.shotsThinking === 'default'
        ? (preset?.recommendedShotsThinking ?? DEFAULT_APP_SETTINGS.model.shotsThinking)
        : (savedModel.shotsThinking ?? DEFAULT_APP_SETTINGS.model.shotsThinking),
  };

  const savedExport = saved.export || ({} as Partial<AppSettings['export']>);
  const shouldUpgradeLtxModel =
    savedSchemaVersion < 2 &&
    (!savedExport.modelType || savedExport.modelType === 'ltx2_22B_distilled_1_1');

  const mergedExport: AppSettings['export'] = {
    ...DEFAULT_APP_SETTINGS.export,
    ...savedExport,
    modelType: shouldUpgradeLtxModel
      ? DEFAULT_APP_SETTINGS.export.modelType
      : (savedExport.modelType || DEFAULT_APP_SETTINGS.export.modelType),
  };
  // Schema 3 moved the reference images to H3-Image Pruned: settings still on the old 33B default follow it.
  const savedReferenceModel = savedExport.storyboard?.referenceModelType;
  if (savedSchemaVersion < 3 && (!savedReferenceModel || savedReferenceModel === 'minimax_h3_image')) {
    mergedExport.storyboard = {
      ...DEFAULT_STORYBOARD_SETTINGS,
      ...(savedExport.storyboard || {}),
      referenceModelType: DEFAULT_STORYBOARD_SETTINGS.referenceModelType,
    };
  }

  // Schema 6 made fantasy-realism the default style: settings still on the untouched old default
  // (the 1990s cel anime preset) follow it once, and drop that preset's LoRA.
  const savedStyle = saved.style || ({} as Partial<AppSettings['style']>);
  const previousPreset = STYLE_PRESETS.find((p) => p.id === PREVIOUS_DEFAULT_STYLE_PRESET_ID);
  const onUntouchedOldStyle =
    savedSchemaVersion < 6 &&
    savedStyle.presetId === PREVIOUS_DEFAULT_STYLE_PRESET_ID &&
    !!previousPreset &&
    (savedStyle.look ?? previousPreset.look) === previousPreset.look &&
    (savedStyle.line ?? previousPreset.line) === previousPreset.line;
  const mergedStyle: AppSettings['style'] = { ...DEFAULT_APP_SETTINGS.style, ...savedStyle };
  if (onUntouchedOldStyle) {
    mergedStyle.presetId = DEFAULT_APP_SETTINGS.style.presetId;
    mergedStyle.look = DEFAULT_APP_SETTINGS.style.look;
    mergedStyle.line = DEFAULT_APP_SETTINGS.style.line;
  }
  // Schema 7 made the mundane-and-mystical direction the default: settings still on both old defaults
  // (Everyday Hermetics with grounded surrealism) follow it once.
  if (
    savedSchemaVersion < 7 &&
    mergedStyle.visualWorld === PREVIOUS_DEFAULT_VISUAL_WORLD &&
    mergedStyle.metaphorBoldness === PREVIOUS_DEFAULT_METAPHOR_BOLDNESS
  ) {
    mergedStyle.visualWorld = DEFAULT_APP_SETTINGS.style.visualWorld;
    mergedStyle.metaphorBoldness = DEFAULT_APP_SETTINGS.style.metaphorBoldness;
  }
  // A channel brief still word for word an earlier default follows the current default; an edited one stays.
  if (PREVIOUS_CHANNEL_BRIEFS.includes((mergedStyle.channelBrief || '').trim())) {
    mergedStyle.channelBrief = DEFAULT_APP_SETTINGS.style.channelBrief;
  }
  if (onUntouchedOldStyle && mergedExport.lorasText.trim() === ANIME_LORA_TEXT) {
    mergedExport.lorasText = DEFAULT_APP_SETTINGS.export.lorasText;
  }

  return {
    settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
    theme: saved.theme === 'light' ? 'light' : 'dark',
    model: mergedModel,
    style: mergedStyle,
    branding: {
      enabled:
        typeof saved.branding?.enabled === 'boolean'
          ? saved.branding.enabled
          : DEFAULT_APP_SETTINGS.branding.enabled,
      intro:
        Array.isArray(saved.branding?.intro) && saved.branding.intro.length > 0
          ? saved.branding.intro
          : structuredClone(DEFAULT_APP_SETTINGS.branding.intro),
      outro:
        Array.isArray(saved.branding?.outro) && saved.branding.outro.length > 0
          ? saved.branding.outro
          : structuredClone(DEFAULT_APP_SETTINGS.branding.outro),
    },
    cut: { ...DEFAULT_APP_SETTINGS.cut, ...(saved.cut || {}) },
    export: mergedExport,
  };
}

export async function loadSettings(): Promise<AppSettings> {
  const db = await openDb();
  const tx = db.transaction(STORE_SETTINGS, 'readonly');
  const saved = await reqToPromise<Partial<AppSettings> | undefined>(
    tx.objectStore(STORE_SETTINGS).get('app')
  );
  return migrateLoadedSettings(saved);
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_SETTINGS, 'readwrite');
  tx.objectStore(STORE_SETTINGS).put(settings, 'app');
  await txDone(tx);
}

export async function listRuns(): Promise<RunRecord[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_RUNS, 'readonly');
  const runs = await reqToPromise<RunRecord[]>(tx.objectStore(STORE_RUNS).getAll());
  return (runs || []).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
}

export async function getRun(runId: string): Promise<RunRecord | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_RUNS, 'readonly');
  const run = await reqToPromise<RunRecord | undefined>(tx.objectStore(STORE_RUNS).get(runId));
  return run ?? null;
}

export async function saveRun(run: RunRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_RUNS, 'readwrite');
  tx.objectStore(STORE_RUNS).put(run);
  await txDone(tx);
}

export async function getClips(runId: string): Promise<ClipRecord[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_CLIPS, 'readonly');
  const entry = await reqToPromise<{ runId: string; clips: ClipRecord[] } | undefined>(
    tx.objectStore(STORE_CLIPS).get(runId)
  );
  return entry?.clips ?? [];
}

export async function saveClips(runId: string, clips: ClipRecord[]): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_CLIPS, 'readwrite');
  tx.objectStore(STORE_CLIPS).put({ runId, clips });
  await txDone(tx);
}

export async function saveRunAndClips(run: RunRecord, clips: ClipRecord[]): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_RUNS, STORE_CLIPS], 'readwrite');
  tx.objectStore(STORE_RUNS).put(run);
  tx.objectStore(STORE_CLIPS).put({ runId: run.id, clips });
  await txDone(tx);
}

export async function deleteRun(runId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_RUNS, STORE_CLIPS], 'readwrite');
  tx.objectStore(STORE_RUNS).delete(runId);
  tx.objectStore(STORE_CLIPS).delete(runId);
  await txDone(tx);
}
