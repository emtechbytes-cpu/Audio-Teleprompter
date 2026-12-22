import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import App from './App';

// Rendered in the node environment, where window is absent: the screen must
// still render, and must say plainly that this browser cannot speak.
describe('App (script screen)', () => {
  const html = renderToStaticMarkup(<App />);

  it('shows the heading and the format hint', () => {
    expect(html).toContain('Audio Teleprompter');
    expect(html).toContain('# Title');
    expect(html).toContain('blank line');
    expect(html).toContain('[brackets]');
  });

  it('shows the example script split', () => {
    expect(html).toContain('Intro');
    expect(html).toContain('Hi there.');
    expect(html).toContain('Outro');
    expect(html).toContain('Thanks for watching.');
  });

  it('shows the word count and labels the session length as an estimate', () => {
    expect(html).toContain('words');
    expect(html).toContain('estimate');
  });

  it('shows the main settings in plain words, plus More settings', () => {
    for (const label of [
      'Mode',
      'Pause after each',
      'Gap',
      'Play each sentence',
      'Play each paragraph',
      'Play each chapter',
      'Voice',
      'Speed',
      'More settings',
    ]) {
      expect(html).toContain(label);
    }
  });

  it('offers the keep-earbuds-awake setting with its one-line explanation', () => {
    expect(html).toContain('Keep earbuds awake');
    expect(html).toContain('first word being cut off');
  });

  it('has one obvious Start button', () => {
    expect(html).toContain('>Start<');
  });

  it('says what to do when the browser cannot speak', () => {
    expect(html).toContain('This browser cannot speak.');
  });
});