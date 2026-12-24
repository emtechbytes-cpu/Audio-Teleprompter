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
  it('says LISTEN while the voice speaks and YOUR TURN during the gap', () => {
    const speaking = renderToStaticMarkup(<PrompterScreen {...baseProps} snapshot={snap()} />);
    expect(speaking).toContain('LISTEN');
    const gapping = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        snapshot={snap({ state: 'gap', remainingMs: 1500, phaseTotalMs: 2000 })}
      />,
    );
    expect(gapping).toContain('YOUR TURN');
    // The whole-screen frame follows whose turn it is.
    expect(speaking).toContain('data-turn="app"');
    expect(gapping).toContain('data-turn="you"');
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
    expect(html).toContain('Press Resume to try this line again.');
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

  // --- Prompt 4: the listening state --------------------------------------

  const listeningSnap = (
    phase: 'your-turn' | 'heard' | 'try-again',
    replays = 0,
  ): ReturnType<typeof snap> =>
    snap({
      state: 'listening',
      listening: {
        phase,
        speechStarted: false,
        level: 0.4,
        heardWords: [],
        matchedWords: [],
        missedWords: [],
        replays,
      },
    });

  it('shows YOUR TURN, the microphone meter and Accept while listening', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen {...baseProps} onAccept={() => {}} snapshot={listeningSnap('your-turn')} />,
    );
    expect(html).toContain('YOUR TURN');
    expect(html).toContain('mic-meter');
    expect(html).toContain('Accept');
    expect(html).toContain('Say the line out loud');
  });

  it('shows Checking... while the recogniser is still working on the line', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        onAccept={() => {}}
        snapshot={snap({
          state: 'listening',
          listening: {
            phase: 'your-turn',
            speechStarted: true,
            level: 0.4,
            heardWords: [],
            matchedWords: [],
            missedWords: [],
            replays: 0,
            checking: true,
          },
        })}
      />,
    );
    expect(html).toContain('Checking...');
    expect(html).toContain('Accept'); // still usable while checking
  });

  it('shows HEARD briefly after the line was heard', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen {...baseProps} snapshot={listeningSnap('heard')} />,
    );
    expect(html).toContain('HEARD');
  });

  it('shows TRY AGAIN with the Accept wording once replays run out', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        onAccept={() => {}}
        snapshot={listeningSnap('try-again', 2)}
      />,
    );
    expect(html).toContain('TRY AGAIN');
    expect(html).toContain('Say it again, or press Accept');
    expect(html).toContain('Replay 2 of 2');
  });

  it('never shows a replay count above 2', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen {...baseProps} snapshot={listeningSnap('try-again', 3)} />,
    );
    expect(html).toContain('Replay 2 of 2');
    expect(html).not.toContain('Replay 3 of 2');
  });

  // --- Prompt 7: the optional take log ------------------------------------

  it('shows the mark buttons and the current mark only while the take log is on', () => {
    const off = renderToStaticMarkup(<PrompterScreen {...baseProps} snapshot={snap()} />);
    expect(off).not.toContain('Mark good take');
    expect(off).not.toContain('Mark bad take');
    expect(off).not.toContain('take-mark-badge');

    const on = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        takeLogEnabled
        currentMark="good"
        onMarkGood={noop}
        onMarkBad={noop}
        snapshot={snap()}
      />,
    );
    expect(on).toContain('Mark good take');
    expect(on).toContain('Mark bad take');
    expect(on).toContain('GOOD TAKE');
    expect(on).toContain('take-mark-good');
  });

  it('lists the G/B shortcuts only while the take log is on', () => {
    const off = renderToStaticMarkup(
      <PrompterScreen {...baseProps} helpOpen snapshot={snap()} />,
    );
    expect(off).not.toContain('Mark the current take good');
    expect(off).not.toContain('Mark the current take bad');

    const on = renderToStaticMarkup(
      <PrompterScreen {...baseProps} helpOpen takeLogEnabled snapshot={snap()} />,
    );
    expect(on).toContain('Mark the current take good');
    expect(on).toContain('Mark the current take bad');
  });

  it('shows the clap hint during the countdown when the beep cannot reach the camera', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        takeLogEnabled
        clapHint
        snapshot={snap({
          state: 'countdown',
          position: null,
          remainingMs: 2400,
          phaseTotalMs: 3000,
        })}
      />,
    );
    expect(html).toContain('Clap at the flash');
  });

  it('offers the timed-gap switch when the microphone is lost while paused', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        settings={{ ...DEFAULT_SETTINGS, gapType: 'follow' }}
        onUseTimedGap={() => {}}
        snapshot={snap({
          state: 'paused',
          error: 'The microphone was disconnected. Playback is paused.',
        })}
      />,
    );
    expect(html).toContain('Microphone problem.');
    expect(html).toContain('Use timed gaps instead');
  });

  it('offers Turn on microphone and resume for a microphone error', () => {
    const paused = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        settings={{ ...DEFAULT_SETTINGS, gapType: 'follow' }}
        onUseTimedGap={() => {}}
        onTurnOnMicAndResume={() => {}}
        micError="Permission was denied."
        snapshot={snap({
          state: 'paused',
          error: 'The microphone was disconnected. Playback is paused.',
        })}
      />,
    );
    expect(paused).toContain('Turn on microphone and resume');
    expect(paused).toContain('Permission was denied.');

    const errored = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        settings={{ ...DEFAULT_SETTINGS, gapType: 'follow' }}
        onTurnOnMicAndResume={() => {}}
        snapshot={snap({
          state: 'error',
          error: 'No microphone is available for Follow my voice.',
        })}
      />,
    );
    expect(errored).toContain('Turn on microphone and resume');
  });

  // --- Word highlight, wrap-up, and controls that match the mode ----------

  it('marks the word being spoken and dims the words still to come', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen {...baseProps} snapshot={snap()} spokenWord={0} />,
    );
    expect(html).toContain('<span class="word word-now">Hello</span>');
    expect(html).toContain('<span class="word word-ahead">there.</span>');
  });

  it('marks the words the recogniser has heard', () => {
    const base = listeningSnap('your-turn');
    const html = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        snapshot={{ ...base, listening: { ...base.listening!, heardWords: ['hello'] } }}
      />,
    );
    expect(html).toContain('<span class="word word-heard">Hello</span>');
    expect(html).toContain('<span class="word">there.</span>');
  });

  it('offers Pause in every running state, including while listening', () => {
    for (const state of ['countdown', 'speaking', 'gap', 'boundaryPause', 'listening'] as const) {
      expect(
        renderToStaticMarkup(<PrompterScreen {...baseProps} snapshot={snap({ state })} />),
      ).toContain('<span>Pause</span>');
    }
  });

  it('shows the session summary with the lines worth practising', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        snapshot={snap({ state: 'finished' })}
        onPractise={noop}
        summary={{
          activeMs: 65000,
          lines: 4,
          words: 12,
          retries: 2,
          tricky: [{ index: 1, text: 'This is a test line.', retries: 2 }],
        }}
      />,
    );
    expect(html).toContain('1m 5s');
    expect(html).toContain('This is a test line.');
    expect(html).toContain('Practise these lines');
  });

  it('shows a control that works in Follow my voice, not a timed-gap slider', () => {
    const html = renderToStaticMarkup(
      <PrompterScreen
        {...baseProps}
        adjustOpen
        settings={{ ...DEFAULT_SETTINGS, gapType: 'follow' }}
        snapshot={snap()}
      />,
    );
    expect(html).toContain('prompter-quiet');
    expect(html).not.toContain('prompter-fixed-gap');
    expect(html).not.toContain('prompter-gap-multiplier');
  });
});
