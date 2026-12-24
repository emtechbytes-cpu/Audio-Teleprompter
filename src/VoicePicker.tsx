/** Choose a voice by ear: tapping one selects it and plays a sample. */
import { useState } from 'react';
import type { BrowserVoiceInfo } from './browserSpeaker';
import Icon from './icons';

/** "Microsoft Hazel - English (United Kingdom)" -> "Hazel". */
export function shortVoiceName(name: string): string {
  const short = name
    .replace(/^(Microsoft|Google|Apple)\s+/i, '')
    .replace(/\s+-\s+.*$/, '')
    .replace(/\s+Online\b/i, '')
    .trim();
  return short === '' ? name : short;
}

function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(tag.replace('_', '-')) ?? tag;
  } catch {
    return tag;
  }
}

export default function VoicePicker({
  voices,
  selected,
  language,
  disabled,
  onChoose,
}: {
  voices: BrowserVoiceInfo[];
  selected: string | undefined;
  /** Device language; other languages stay behind "Show all". */
  language: string;
  disabled: boolean;
  /** undefined = let the app pick the best voice on this device. */
  onChoose(voiceId: string | undefined): void;
}) {
  const [all, setAll] = useState(false);
  const family = language.split('-')[0].toLowerCase();
  const near = voices.filter(
    (v) => v.lang.toLowerCase().startsWith(family) || v.voiceId === selected,
  );
  const shown = (all || near.length === 0 ? voices : near)
    .slice()
    .sort((a, b) => Number(b.localService) - Number(a.localService));

  const row = (id: string | undefined, name: string, detail: string, online: boolean) => (
    <li key={id ?? 'default'}>
      <button
        type="button"
        className="voice-row"
        aria-pressed={selected === id}
        disabled={disabled}
        onClick={() => onChoose(id)}
      >
        <Icon name={selected === id ? 'check' : 'play'} size={18} />
        <span className="voice-name">{name}</span>
        <span className="voice-detail">
          {detail}
          {online && ' · Online'}
        </span>
      </button>
    </li>
  );

  return (
    <div className="field">
      <ul className="voice-list">
        {row(undefined, 'Automatic', 'Best voice on this device', false)}
        {shown.map((v) => row(v.voiceId, shortVoiceName(v.name), languageName(v.lang), !v.localService))}
      </ul>
      {near.length > 0 && voices.length > near.length && (
        <button type="button" className="link-btn" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${voices.length} voices`}
        </button>
      )}
      {shown.some((v) => !v.localService) && (
        <p className="hint">Online voices send your script text to the voice provider.</p>
      )}
    </div>
  );
}
