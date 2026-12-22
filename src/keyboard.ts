/**
 * Keyboard shortcut handling for the prompter screen.
 * Pure functions with duck-typed DOM arguments so tests can pass mocks.
 */

export type ShortcutAction =
  | 'pauseResume'
  | 'back'
  | 'next'
  | 'repeat'
  | 'redoParagraph'
  | 'redoChapter'
  | 'escape'
  | 'help'
  | 'accept'
  | 'markGood'
  | 'markBad';

/**
 * Returns true if the event target is a text input field (input, textarea,
 * select, or contenteditable). Shortcuts must not fire while typing.
 */
export function isTextField(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = el.tagName?.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (el.isContentEditable) return true;
  return false;
}

/**
 * Maps a keyboard event key to a shortcut action. Returns null if the key
 * is not a recognized shortcut. `listening` is true while the engine is in
 * the listening state: Page Down then means Accept (brief), and Enter is
 * always Accept.
 */
export function shortcutAction(key: string, listening = false): ShortcutAction | null {
  switch (key) {
    case ' ':
      return 'pauseResume';
    case 'ArrowLeft':
      return 'back';
    case 'ArrowRight':
      return 'next';
    case 'r':
    case 'R':
      return 'repeat';
    case 'p':
    case 'P':
      return 'redoParagraph';
    case 'c':
    case 'C':
      return 'redoChapter';
    case 'g':
    case 'G':
      // Prompt 7: mark the current take good (take log).
      return 'markGood';
    case 'b':
    case 'B':
      // Prompt 7: mark the current take bad (take log).
      return 'markBad';
    case 'Escape':
      return 'escape';
    case 'PageDown':
      // While listening, Page Down accepts the line (brief); otherwise Next.
      return listening ? 'accept' : 'next';
    case 'Enter':
      return 'accept';
    case 'PageUp':
      return 'repeat';
    case '?':
      return 'help';
    default:
      return null;
  }
}

/**
 * True for elements that activate with Space (or Enter) on their own —
 * buttons and submit/reset inputs. The global shortcut handler must not also
 * fire for them, or Space would press the focused button twice.
 */
export function isButtonLike(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; type?: string };
  const tag = el.tagName?.toLowerCase();
  if (tag === 'button') return true;
  if (tag === 'input') {
    const type = el.type?.toLowerCase();
    return type === 'button' || type === 'submit' || type === 'reset';
  }
  return false;
}

/** A row in the shortcut list shown behind the "?" button. */
export interface ShortcutInfo {
  keys: string;
  action: string;
  /** Prompt 7: only list this shortcut while the take log is on. */
  takeLogOnly?: boolean;
}

/** The shortcut list shown behind the "?" button. */
export const SHORTCUTS: ReadonlyArray<ShortcutInfo> = [
  { keys: 'Space', action: 'Pause or resume' },
  { keys: 'Left arrow', action: 'Back one piece' },
  { keys: 'Right arrow', action: 'Next piece' },
  { keys: 'R', action: 'Repeat the current piece' },
  { keys: 'P', action: 'Redo the paragraph' },
  { keys: 'C', action: 'Redo the chapter' },
  { keys: 'Page down', action: 'Accept while listening, otherwise Next piece (also sent by presentation clickers)' },
  { keys: 'Enter', action: 'Accept the current line while listening' },
  { keys: 'Page up', action: 'Repeat the current piece (also sent by presentation clickers)' },
  { keys: 'Escape', action: 'Pause, then leave for the script' },
  { keys: '?', action: 'Show or hide this list' },
  { keys: 'G', action: 'Mark the current take good (take log)', takeLogOnly: true },
  { keys: 'B', action: 'Mark the current take bad (take log)', takeLogOnly: true },
];