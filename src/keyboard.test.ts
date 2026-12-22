import { describe, expect, it } from 'vitest';
import { SHORTCUTS, isButtonLike, isTextField, shortcutAction } from './keyboard';

describe('shortcutAction', () => {
  it('maps every key from the brief', () => {
    expect(shortcutAction(' ')).toBe('pauseResume');
    expect(shortcutAction('ArrowLeft')).toBe('back');
    expect(shortcutAction('ArrowRight')).toBe('next');
    expect(shortcutAction('r')).toBe('repeat');
    expect(shortcutAction('R')).toBe('repeat');
    expect(shortcutAction('p')).toBe('redoParagraph');
    expect(shortcutAction('P')).toBe('redoParagraph');
    expect(shortcutAction('c')).toBe('redoChapter');
    expect(shortcutAction('C')).toBe('redoChapter');
    expect(shortcutAction('Escape')).toBe('escape');
    expect(shortcutAction('PageDown')).toBe('next');
    expect(shortcutAction('PageUp')).toBe('repeat');
    expect(shortcutAction('?')).toBe('help');
  });

  it('ignores keys that are not shortcuts', () => {
    expect(shortcutAction('a')).toBeNull();
    expect(shortcutAction('Tab')).toBeNull();
  });

  // Prompt 4: Enter accepts the current line while listening (brief). This
  // replaces the old "Enter is not a shortcut" pin — a deliberate change.
  it('maps Enter to Accept', () => {
    expect(shortcutAction('Enter')).toBe('accept');
  });

  // Prompt 7: G and B mark the current take for the take log. A deliberate
  // addition to the shortcut set; it replaces nothing.
  it('maps G and B to take marks', () => {
    expect(shortcutAction('g')).toBe('markGood');
    expect(shortcutAction('G')).toBe('markGood');
    expect(shortcutAction('b')).toBe('markBad');
    expect(shortcutAction('B')).toBe('markBad');
  });

  it('makes Page Down mean Accept while listening', () => {
    expect(shortcutAction('PageDown', true)).toBe('accept');
    expect(shortcutAction('PageDown')).toBe('next'); // unchanged outside listening
  });
});

describe('isTextField', () => {
  it('recognises fields where shortcuts must not fire', () => {
    expect(isTextField({ tagName: 'INPUT' })).toBe(true);
    expect(isTextField({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextField({ tagName: 'SELECT' })).toBe(true);
    expect(isTextField({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  });

  it('lets everything else through', () => {
    expect(isTextField({ tagName: 'BUTTON' })).toBe(false);
    expect(isTextField({ tagName: 'DIV' })).toBe(false);
    expect(isTextField(null)).toBe(false);
    expect(isTextField(undefined)).toBe(false);
  });
});

describe('isButtonLike', () => {
  it('recognises controls that Space would activate on its own', () => {
    expect(isButtonLike({ tagName: 'BUTTON' })).toBe(true);
    expect(isButtonLike({ tagName: 'INPUT', type: 'submit' })).toBe(true);
    expect(isButtonLike({ tagName: 'INPUT', type: 'reset' })).toBe(true);
  });

  it('leaves text fields and other elements alone', () => {
    expect(isButtonLike({ tagName: 'INPUT', type: 'text' })).toBe(false);
    expect(isButtonLike({ tagName: 'TEXTAREA' })).toBe(false);
    expect(isButtonLike({ tagName: 'DIV' })).toBe(false);
    expect(isButtonLike(null)).toBe(false);
  });
});

describe('SHORTCUTS', () => {
  it('lists every shortcut for the help panel', () => {
    expect(SHORTCUTS).toHaveLength(13); // Prompt 7 added G and B: a deliberate change
    const keys = SHORTCUTS.map((s) => s.keys);
    expect(keys).toContain('Enter');
    expect(keys).toContain('Space');
    expect(keys).toContain('Page up');
    expect(keys).toContain('Escape');
  });
});