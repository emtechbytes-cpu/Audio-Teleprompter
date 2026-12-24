import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import App from './App';

// Rendered in the node environment, where window is absent: the screen must
// still render, and must say plainly that this browser cannot speak.
describe('App (script screen)', () => {
  const html = renderToStaticMarkup(<App />);

  it('shows the heading, the example script and the format hint', () => {
    expect(html).toContain('Audio Teleprompter');
    expect(html).toContain('This is your audio teleprompter.');
    expect(html).toContain('# Title');
    expect(html).toContain('blank line');
    expect(html).toContain('[brackets]');
  });

  it('shows the word count and an approximate session length', () => {
    expect(html).toContain('words');
    expect(html).toMatch(/about <strong>\d+s/);
  });

  it('offers the four modes, with one chosen', () => {
    for (const name of ['Repeat after me', 'Follow my voice', 'Cue me', 'Speak along']) {
      expect(html).toContain(name);
    }
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
  });

  it('has one obvious Start button', () => {
    expect(html.match(/btn-accent/g)).toHaveLength(1);
    expect(html).toMatch(/Start<\/button>/);
  });

  it('says what to do when the browser cannot speak', () => {
    expect(html).toContain('This browser cannot speak.');
  });

  it('shows no take-log or flash UI until it is used', () => {
    expect(html).not.toContain('sync-flash');
    expect(html).not.toContain('Download CSV');
  });
});
