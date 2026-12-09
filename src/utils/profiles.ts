import { SETTINGS_SCHEMA_VERSION } from '../constants';
import { migrateLoadedSettings } from '../services/db';
import type { AppSettings } from '../types';

/**
 * The part of the settings a channel keeps: its look and creative direction, branding, cut and export
 * (frame grid, WanGP model, resolution, LoRAs, storyboard options). The Gemini model settings and the
 * theme belong to this browser, not to a channel, so a profile leaves them as they are.
 */
export type ProfileSettings = Pick<AppSettings, 'style' | 'branding' | 'cut' | 'export'>;

export interface SettingsProfile {
  name: string;
  savedAt: string;
  /** The settings schema the profile was saved with, so an older profile migrates like saved settings do. */
  schema: number;
  settings: ProfileSettings;
}

export function profileSettingsOf(settings: AppSettings): ProfileSettings {
  return structuredClone({
    style: settings.style,
    branding: settings.branding,
    cut: settings.cut,
    export: settings.export,
  });
}

/** The current settings with a profile's channel settings in place, migrated to today's schema. */
export function applyProfile(current: AppSettings, profile: SettingsProfile): AppSettings {
  const applied = migrateLoadedSettings({
    ...structuredClone(profile.settings),
    settingsSchemaVersion: profile.schema,
    theme: current.theme,
  });
  return { ...applied, model: current.model, theme: current.theme };
}

/** Whether the current settings still equal the profile (after migrating it), so nothing is unsaved. */
export function profileMatches(current: AppSettings, profile: SettingsProfile): boolean {
  return (
    JSON.stringify(profileSettingsOf(applyProfile(current, profile))) ===
    JSON.stringify(profileSettingsOf(current))
  );
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function findProfile(profiles: SettingsProfile[], name: string): SettingsProfile | undefined {
  return profiles.find((p) => sameName(p.name, name));
}

/** The list with the current settings saved under name, replacing a profile of the same name, sorted by name. */
export function upsertProfile(
  profiles: SettingsProfile[],
  name: string,
  current: AppSettings,
  savedAt: string = new Date().toISOString()
): SettingsProfile[] {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Give the profile a name.');
  const profile: SettingsProfile = {
    name: trimmed,
    savedAt,
    schema: SETTINGS_SCHEMA_VERSION,
    settings: profileSettingsOf(current),
  };
  return [...profiles.filter((p) => !sameName(p.name, trimmed)), profile].sort((a, b) =>
    a.name.localeCompare(b.name)
  );
}

export function removeProfile(profiles: SettingsProfile[], name: string): SettingsProfile[] {
  return profiles.filter((p) => !sameName(p.name, name));
}

/** Profiles as stored, keeping only well-formed ones. */
export function parseProfiles(raw: unknown): SettingsProfile[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (p): p is SettingsProfile =>
      !!p &&
      typeof p === 'object' &&
      typeof p.name === 'string' &&
      p.name.trim() !== '' &&
      typeof p.schema === 'number' &&
      !!p.settings &&
      typeof p.settings === 'object'
  );
}
