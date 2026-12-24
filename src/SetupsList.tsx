/** The user's own named settings: apply, save and delete. */
import { useState } from 'react';
import type { Preset } from './presets';
import { MODES, modeOf } from './modes';
import Icon from './icons';

export interface SetupsListProps {
  custom: Preset[];
  onApply(preset: Preset): void;
  /** Returns an error message (e.g. a duplicate name) or null on success. */
  onSave(name: string): string | null;
  onDelete(id: string): void;
}

export default function SetupsList({ custom, onApply, onSave, onDelete }: SetupsListProps) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  return (
    <>
      {custom.length > 0 && (
        <ul className="setups">
          {custom.map((preset) => (
            <li key={preset.id ?? preset.name}>
              <button type="button" className="setup-apply" onClick={() => onApply(preset)}>
                <span>{preset.name}</span>
                <span className="hint">
                  {MODES.find((m) => m.id === modeOf(preset.settings))?.name} ·{' '}
                  {preset.settings.speed.toFixed(1)}×
                </span>
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Delete setup ${preset.name}`}
                onClick={() => onDelete(preset.id ?? '')}
              >
                <Icon name="close" size={18} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="setup-save"
        onSubmit={(event) => {
          event.preventDefault();
          const problem = onSave(name.trim());
          setError(problem);
          if (problem === null) setName('');
        }}
      >
        <input
          type="text"
          value={name}
          placeholder="Name these settings"
          aria-label="New setup name"
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="btn" disabled={name.trim() === ''}>
          Save
        </button>
      </form>
      {error !== null && (
        <p className="problem" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
