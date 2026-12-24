/**
 * Spoken commands: "repeat that", "go back", "skip this line", "pause".
 *
 * They only exist while the on-device recogniser is already checking words
 * ("Follow my voice" with word checking), so nothing new listens. A command
 * must be the whole utterance, and is ignored when those words are part of
 * the line itself, so a script about pausing can still be read out.
 */
import type { Listener, ListenerHandlers } from './engine';
import { normalizeWords } from './wordMatch';

export type VoiceCommand = 'repeat' | 'back' | 'next' | 'pause';

const PHRASES: Record<VoiceCommand, string[]> = {
  repeat: ['repeat', 'repeat that', 'repeat the line', 'say that again', 'say it again', 'one more time'],
  back: ['go back', 'previous line', 'go back one'],
  next: ['skip', 'skip that', 'skip this', 'skip this line', 'skip the line', 'next line'],
  pause: ['pause', 'pause there', 'pause please'],
};

/** What the help and settings screens list. */
export const VOICE_COMMAND_HELP: ReadonlyArray<{ say: string; does: string }> = [
  { say: 'Repeat that', does: 'Hear the line again' },
  { say: 'Go back', does: 'Return to the previous line' },
  { say: 'Skip this line', does: 'Move on without saying it' },
  { say: 'Pause', does: 'Stop until you press Resume' },
];

export function voiceCommandIn(heard: string[], expectedLine: string): VoiceCommand | null {
  const said = normalizeWords(heard.join(' ')).join(' ');
  if (said === '') return null;
  const line = ` ${normalizeWords(expectedLine).join(' ')} `;
  for (const command of Object.keys(PHRASES) as VoiceCommand[]) {
    for (const phrase of PHRASES[command]) {
      const words = normalizeWords(phrase).join(' ');
      if (said === words && !line.includes(` ${words} `)) return command;
    }
  }
  return null;
}

/**
 * Wraps a listener so commands are acted on instead of being counted as an
 * attempt at the line. Everything else passes straight through.
 */
export function withVoiceCommands(
  inner: Listener,
  options: { enabled(): boolean; onCommand(command: VoiceCommand): void },
): Listener {
  return {
    listen(expectedText: string, handlers: ListenerHandlers) {
      // The recogniser reports every word of the session so far; only the
      // words added since the last report are the new utterance.
      let seen = 0;
      return inner.listen(expectedText, {
        onSpeechStart: () => handlers.onSpeechStart(),
        onSpeechEnd: () => handlers.onSpeechEnd(),
        onLevel: (level) => handlers.onLevel(level),
        onDeviceLost: (reason) => handlers.onDeviceLost(reason),
        onError: (message) => handlers.onError(message),
        onWordsPending: (pending) => handlers.onWordsPending?.(pending),
        onWords: (words) => {
          const fresh = words.slice(seen);
          seen = words.length;
          const command = options.enabled() ? voiceCommandIn(fresh, expectedText) : null;
          if (command !== null) options.onCommand(command);
          else handlers.onWords(words);
        },
      });
    },
  };
}
