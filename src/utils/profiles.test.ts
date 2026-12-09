import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_APP_SETTINGS, SETTINGS_SCHEMA_VERSION } from '../constants';
import type { AppSettings } from '../types';
import {
  applyProfile,
  findProfile,
  parseProfiles,
  profileMatches,
  profileSettingsOf,
  removeProfile,
  upsertProfile,
} from './profiles';

const base = (): AppSettings => structuredClone(DEFAULT_APP_SETTINGS);

function h3Channel(): AppSettings {
  const s = base();
  s.cut = { ...s.cut, frameGrid: 'minimax_h3' };
  s.export = { ...s.export, modelType: 'minimax_h3_fl2va', resolution: '960x544', lorasText: '' };
  s.style = { ...s.style, channelBrief: 'One teaching per video.' };
  return s;
}

test('a profile keeps the channel settings and leaves the Gemini model and theme alone', () => {
  const saved = upsertProfile([], '  Teachings (H3) ', h3Channel(), '2026-12-09T00:00:00.000Z');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, 'Teachings (H3)');
  assert.equal(saved[0].schema, SETTINGS_SCHEMA_VERSION);
  assert.deepEqual(Object.keys(saved[0].settings).sort(), ['branding', 'cut', 'export', 'style']);

  const current = base();
  current.theme = current.theme === 'dark' ? 'light' : 'dark';
  current.model = { ...current.model, temperature: 0.42 } as AppSettings['model'];
  const applied = applyProfile(current, saved[0]);
  assert.equal(applied.cut.frameGrid, 'minimax_h3');
  assert.equal(applied.export.modelType, 'minimax_h3_fl2va');
  assert.equal(applied.export.resolution, '960x544');
  assert.equal(applied.style.channelBrief, 'One teaching per video.');
  assert.equal(applied.theme, current.theme);
  assert.deepEqual(applied.model, current.model);
  assert.equal(applied.settingsSchemaVersion, SETTINGS_SCHEMA_VERSION);
});

test('saved profiles are copies, so later edits do not change them', () => {
  const s = h3Channel();
  const [profile] = upsertProfile([], 'H3', s);
  s.style.channelBrief = 'Changed afterwards';
  assert.equal(profile.settings.style.channelBrief, 'One teaching per video.');
  const copy = profileSettingsOf(s);
  copy.cut.frameGrid = 'ltx2';
  assert.equal(s.cut.frameGrid, 'minimax_h3');
});

test('profileMatches tells unsaved changes apart', () => {
  const s = h3Channel();
  const [profile] = upsertProfile([], 'H3', s);
  assert.ok(profileMatches(s, profile));
  assert.ok(profileMatches(applyProfile(base(), profile), profile));
  const changed = { ...s, export: { ...s.export, resolution: '544x960' } };
  assert.ok(!profileMatches(changed, profile));
  // The Gemini model and theme are not part of a profile.
  assert.ok(profileMatches({ ...s, theme: s.theme === 'dark' ? 'light' : 'dark' }, profile));
});

test('saving under an existing name replaces it, ignoring case; the list stays sorted', () => {
  let list = upsertProfile([], 'Long-form (LTX)', base(), 'a');
  list = upsertProfile(list, 'Teachings (H3)', h3Channel(), 'b');
  list = upsertProfile(list, 'long-form (ltx)', h3Channel(), 'c');
  assert.deepEqual(list.map((p) => p.name), ['long-form (ltx)', 'Teachings (H3)']);
  assert.equal(findProfile(list, 'LONG-FORM (LTX)')?.savedAt, 'c');
  assert.deepEqual(removeProfile(list, 'teachings (h3)').map((p) => p.name), ['long-form (ltx)']);
  assert.throws(() => upsertProfile(list, '   ', base()), /name/);
});

test('an older profile migrates like older saved settings', () => {
  const legacy = {
    name: 'Old',
    savedAt: 'x',
    schema: 1,
    settings: {
      ...profileSettingsOf(base()),
      export: { ...base().export, modelType: 'ltx2_22B_distilled_1_1' },
    },
  };
  assert.equal(applyProfile(base(), legacy).export.modelType, 'ltx2_25_22B_distilled');
});

test('parseProfiles drops what is not a profile', () => {
  const [good] = upsertProfile([], 'Good', base());
  assert.deepEqual(parseProfiles(undefined), []);
  assert.deepEqual(parseProfiles({}), []);
  assert.deepEqual(parseProfiles([good, null, { name: '' }, { name: 'x', schema: 1 }, 'y']), [good]);
});
