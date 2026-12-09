import { useEffect, useState } from 'react';
import { loadProfiles, saveProfiles } from '../services/db';
import type { AppSettings } from '../types';
import {
  applyProfile,
  findProfile,
  profileMatches,
  removeProfile,
  upsertProfile,
  type SettingsProfile,
} from '../utils/profiles';
import { HelpPopover } from './HelpPopover';

interface ProfilesCardProps {
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
}

const fieldClass =
  'w-full min-h-[44px] rounded-lg border border-[#D4CEC2] dark:border-[#34303B] bg-[#FAF8F4] dark:bg-[#121116] px-3.5 py-2 text-sm text-[#1C1917] dark:text-[#EDE8DF] focus:outline-none focus:border-[#9A742B] dark:focus:border-[#C5A059]';
const buttonClass =
  'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#D4CEC2] dark:border-[#3A3642] hover:bg-[#F3EFE7] dark:hover:bg-[#232028] px-4 py-2 text-sm font-medium text-[#1C1917] dark:text-[#EDE8DF] transition-colors whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed';

/**
 * Named channel profiles: the style, branding, cut and export settings of one channel, saved together so
 * switching channels is one choice instead of a dozen fields across the tabs.
 */
export function ProfilesCard({ settings, onUpdateSettings }: ProfilesCardProps) {
  const [profiles, setProfiles] = useState<SettingsProfile[]>([]);
  const [selected, setSelected] = useState('');
  const [newName, setNewName] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let cancelled = false;
    loadProfiles()
      .then((list) => {
        if (!cancelled) setProfiles(list);
      })
      .catch(() => {
        if (!cancelled) setMessage('Saved profiles could not be read from this browser.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const store = async (next: SettingsProfile[], done: string) => {
    try {
      await saveProfiles(next);
      setProfiles(next);
      setMessage(done);
    } catch {
      setMessage('The profiles could not be saved in this browser.');
    }
  };

  const current = selected ? findProfile(profiles, selected) : undefined;
  const matches = current ? profileMatches(settings, current) : false;

  const handleApply = (name: string) => {
    const profile = findProfile(profiles, name);
    if (!profile) {
      setSelected('');
      return;
    }
    // Cancelling keeps the previous profile selected, so its "Update" link can never save these
    // settings into the profile that was not applied.
    if (
      !profileMatches(settings, profile) &&
      !window.confirm(`Replace the current style, branding, cut and export settings with "${profile.name}"?`)
    ) {
      return;
    }
    setSelected(profile.name);
    onUpdateSettings(applyProfile(settings, profile));
    setMessage(`Using "${profile.name}".`);
  };

  const handleSave = async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) {
      setMessage('Give the profile a name.');
      return;
    }
    const existing = findProfile(profiles, trimmed);
    if (existing && existing.name !== current?.name && !window.confirm(`Overwrite the profile "${existing.name}"?`)) {
      return;
    }
    await store(upsertProfile(profiles, trimmed, settings), `Saved "${trimmed}".`);
    setSelected(trimmed);
    setNewName('');
  };

  const handleDelete = async () => {
    if (!current || !window.confirm(`Delete the profile "${current.name}"? Your current settings stay as they are.`)) {
      return;
    }
    await store(removeProfile(profiles, current.name), `Deleted "${current.name}".`);
    setSelected('');
  };

  return (
    <section className="rounded-xl border border-[#DDD7CB] dark:border-[#2A2730] bg-white dark:bg-[#19171D] p-5 sm:p-6">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-xl font-semibold text-[#1C1917] dark:text-[#F2EDE4]">Channel profile</h2>
          <p className="text-sm text-[#6B655E] dark:text-[#A69F93] mt-0.5">
            Switch between channels in one step: a profile holds the style, branding, cut and export settings.
          </p>
        </div>
        <HelpPopover
          title="Channel profile"
          text="Save the settings you use for a channel under a name, such as the frame grid, WanGP model, resolution, LoRAs, visual preset, channel brief and storyboard options. Choosing a profile puts all of them back. The Gemini model and the theme are not part of a profile. Profiles are kept in this browser, beside your settings."
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label htmlFor="profile-select" className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5">
            Profile
          </label>
          <div className="flex gap-2">
            <select
              id="profile-select"
              value={current?.name ?? ''}
              onChange={(e) => handleApply(e.target.value)}
              className={fieldClass}
            >
              <option value="">{profiles.length ? 'Choose a profile…' : 'No profiles saved yet'}</option>
              {profiles.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
            <button type="button" onClick={handleDelete} disabled={!current} className={buttonClass}>
              Delete
            </button>
          </div>
          {current && (
            <p className="mt-1.5 text-xs text-[#6B655E] dark:text-[#A69F93]" aria-live="polite">
              {matches ? (
                'Current settings match this profile.'
              ) : (
                <>
                  Current settings differ from this profile.{' '}
                  <button
                    type="button"
                    onClick={() => handleSave(current.name)}
                    className="underline text-[#7A5B1F] dark:text-[#DFC180]"
                  >
                    Update "{current.name}"
                  </button>
                </>
              )}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="profile-name" className="block text-sm font-medium text-[#3F3A35] dark:text-[#D9D3C7] mb-1.5">
            Save the current settings as
          </label>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSave(newName);
            }}
          >
            <input
              id="profile-name"
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Teachings (H3)"
              className={fieldClass}
            />
            <button type="submit" disabled={!newName.trim()} className={buttonClass}>
              Save
            </button>
          </form>
        </div>
      </div>

      {message && (
        <p className="mt-3 text-sm text-[#6B655E] dark:text-[#A69F93]" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
