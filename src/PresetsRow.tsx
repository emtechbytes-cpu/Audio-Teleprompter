/**
 * The presets row (Prompt 5): the four built-ins plus the user's own named
 * presets, one tap to apply, and "save the current settings as a preset".
 *
 * Built-ins live in code (presets.ts) so an import can never replace them;
 * custom presets are passed in by the caller from the library store.
 */
import { useState } from 'react';
import { BUILT_IN_PRESETS } from './presets';
import type { Preset } from './presets';
import type { PlaybackSettings } from './engine';

export interface PresetsRowProps {
  /** User-named presets from the library. */
  custom: Preset[];
  onApply(preset: Preset): void;
  /** Returns an error message (e.g. a duplicate name) or null on success. */
  onSave(name: string): string | null;
  onDelete(id: string): void;
}

export default function PresetsRow({ custom, onApply, onSave, onDelete }: PresetsRowProps) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (): void => {
    const trimmed = name.trim();
    if (trimmed === '') return;
    const problem = onSave(trimmed);
    if (problem !== null) {
      // Stay open so the user can pick another name.
      setError(problem);
      return;
    }
    setError(null);
    setName('');
    setSaving(false);
  };

  return (
    <div className="presets-row" aria-label="Setting presets">
      <span className="field-label">Presets</span>
      <div className="presets-list">
        {BUILT_IN_PRESETS.map((preset) => (
          <button
            key={preset.name}
            type="button"
            className="btn btn-preset"
            title={presetSummary(preset.settings)}
            onClick={() => onApply(preset)}
          >
            {preset.name}
          </button>
        ))}
        {custom.map((preset) => (
          <span className="preset-custom" key={preset.id ?? preset.name}>
            <button
              type="button"
              className="btn btn-preset"
              title={presetSummary(preset.settings)}
              onClick={() => onApply(preset)}
            >
              {preset.name}
            </button>
            <button
              type="button"
              className="preset-delete"
              aria-label={`Delete preset ${preset.name}`}
              onClick={() => onDelete(preset.id ?? '')}
            >
              ×
            </button>
          </span>
        ))}
        {saving ? (
          <span className="preset-save-form">
            <input
              type="text"
              value={name}
              placeholder="Preset name"
              aria-label="New preset name"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
                if (e.key === 'Escape') {
                  setSaving(false);
                  setName('');
                  setError(null);
                }
              }}
            />
            <button type="button" className="btn" onClick={submit} disabled={name.trim() === ''}>
              Save
            </button>
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setSaving(false);
                setName('');
                setError(null);
              }}
            >
              Cancel
            </button>
            {error !== null && (
              <span className="hint problem" role="alert">
                {error}
              </span>
            )}
          </span>
        ) : (
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setError(null);
              setSaving(true);
            }}
          >
            Save current settings as a preset…
          </button>
        )}
      </div>
    </div>
  );
}

/** One line describing what a preset changes, shown as the button title. */
function presetSummary(settings: PlaybackSettings): string {
  const parts: string[] = [`mode: ${settings.mode}`];
  if (settings.gapType === 'follow') parts.push('gap: follow my voice');
  if (settings.sentencePlays !== 1) parts.push(`sentences ×${settings.sentencePlays}`);
  return parts.join(', ');
}