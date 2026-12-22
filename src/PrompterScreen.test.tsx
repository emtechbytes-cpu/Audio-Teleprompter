import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import PrompterScreen from './PrompterScreen';
import { parseScript } from './parser';
import { DEFAULT_SETTINGS } from './engine';
import type { EngineSnapshot, Position } from './engine';

const chapters = parseScript(
  '# Intro\nHello there. This is a test line.\n\nSecond paragraph line.\n\n# Outro\nBye now.',
);

const POSITION: Position = {
  chapter: 0,
  chapterPlay: 1,
  paragraph: 0,
  paragraphPlay: 1,
  sentence: 0,
  sentencePlay: 1,
  item: 0,
};

function snap(over: Partial<EngineSnapshot> = {}): EngineSnapshot {
  return {
    state: 'speaking',
    position: POSITION,
    currentText: 'Hello there.',
    plays: {
      chapter: { current: 1, total: 1 },
      paragraph: { current: 1, total: 1 },
      sentence: { current: 1, total: 1 },
    },
    remainingMs: null,
    phaseTotalMs: null,
    error: null,
    nothingToPlay: false,
    ...over,
  };
}

const noop = (): void => undefined;

const baseProps = {
  chapters,
  settings: { ...DEFAULT_SETTINGS },
  helpOpen: false,
  chaptersOpen: false,
  adjustOpen: false,
  onToggleHelp: noop,
  onToggleChapters: noop,
  onToggleAdjust: noop,
  onBack: noop,
  onTogglePause: noop,
  onRepeat: noop,
  onNext: noop,
  onRedoParagraph: noop,
  onRedoChapter: noop,
  onJumpSentence: noop,
  onJumpChapter: noop,
  onStop: noop,
  onSettingsChange: noop,
};

describe('PrompterScreen', () => {
  it('says LISTEN while the voice speaks and SPEAK during the gap', () => {
    const speaking = renderToStaticMarkup(<PrompterScreen {...baseProps} snapshot={snap()} />);
    expect(speaking).toContain('LISTEN');
    const gapping = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        snapshot={snap({ state: 'gap', remainingMs: 1500, phaseTotalMs: 2000 })}
      />,
    );
    expect(gapping).toContain('SPEAK');
    expect(gapping).toContain('Repeat it now');
    expect(gapping).toContain('gapbar');
    expect(gapping).toContain('aria-valuenow="75"');
  });

  it('shows the countdown large during the countdown', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        snapshot={snap({
          state: 'countdown',
          position: null,
          remainingMs: 2400,
          phaseTotalMs: 3000,
        })}
      />,
    );
    expect(html).toContain('GET READY');
    expect(html).toContain('phase-count');
    expect(html).toContain('>3<');
  });

  it('shows the play counter only when repeats are on', () => {
    const repeats = { ...DEFAULT_SETTINGS, sentencePlays: 2 };
    const html = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        settings={repeats}
        snapshot={snap({
          plays: {
            chapter: { current: 1, total: 1 },
            paragraph: { current: 1, total: 1 },
            sentence: { current: 1, total: 2 },
          },
        })}
      />,
    );
    expect(html).toContain('Sentence 1 of 2');
    const noRepeats = renderToStaticMarkup(<PrompterScreen {...baseProps} snapshot={snap()} />);
    expect(noRepeats).not.toContain('play-indicator');
  });

  it('shows the speech error with what to do', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        snapshot={snap({ state: 'error', error: 'No speech voices are available in this browser.' })}
      />,
    );
    expect(html).toContain('No speech voices are available in this browser.');
    expect(html).toContain('Press Repeat');
  });

  it('shows the finished notice', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen {...baseProps} snapshot={snap({ state: 'finished' })} />,
    );
    expect(html).toContain('Session finished.');
  });

  it('lists chapters and sentences for jumping when the drawer is open', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen {...baseProps} chaptersOpen snapshot={snap()} />,
    );
    expect(html).toContain('Jump to');
    expect(html).toContain('Intro');
    expect(html).toContain('Outro');
    expect(html).toContain('This is a test line.');
    expect(html).toContain('Go here');
  });

  it('shows the shortcut list when help is open', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen {...baseProps} helpOpen snapshot={snap()} />,
    );
    expect(html).toContain('Keyboard shortcuts');
    expect(html).toContain('Page down');
    expect(html).toContain('Pause or resume');
  });

  it('offers speed and gap controls on the prompter screen', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen {...baseProps} adjustOpen snapshot={snap()} />,
    );
    expect(html).toContain('Speed and gap');
    expect(html).toContain('prompter-speed');
    expect(html).toContain('prompter-gap-multiplier');
  });

  it('shows the previous and next lines around the current one', () => {
    const html = renderToStaticMarkup(<PrompterScreen {...baseProps} snapshot={snap()} />);
    expect(html).toContain('line-prev');
    expect(html).toContain('line-current');
    expect(html).toContain('line-next');
    expect(html).toContain('This is a test line.');
  });
});