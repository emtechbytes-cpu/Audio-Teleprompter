import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TakeLogPanel } from './TakeLogPanel';
import type { TakeEntry } from './takeLog';

const noop = (): void => undefined;

function entry(overrides: Partial<TakeEntry> = {}): TakeEntry {
  return {
    tMs: 1500,
    text: 'Plain text',
    chapter: 1,
    paragraph: 2,
    sentence: 3,
    play: 1,
    origin: 'first',
    outcome: '',
    mark: '',
    ...overrides,
  };
}

describe('TakeLogPanel', () => {
  it('shows each row with its time, text, play, origin, outcome and mark', () => {
    const html = renderToStaticMarkup(
      <TakeLogPanel
        entries={[
          entry({
            tMs: 1500,
            text: 'Hi, "world"',
            origin: 'repeatSetting',
            outcome: 'heard',
            mark: 'good',
          }),
          entry({ tMs: 4000, text: 'Second.', play: 2, origin: 'redoParagraph', mark: 'bad' }),
        ]}
        onClose={noop}
      />,
    );
    expect(html).toContain('Take log');
    expect(html).toContain('1.5s');
    expect(html).toContain('Hi,');
    expect(html).toContain('world');
    expect(html).toContain('4.0s');
    expect(html).toContain('Second.');
    expect(html).toContain('repeat setting');
    expect(html).toContain('redo paragraph');
    expect(html).toContain('heard');
    expect(html).toContain('good');
    expect(html).toContain('bad');
    expect(html).toContain('Download CSV');
    expect(html).toContain('ch 1 · p 2 · s 3');
  });

  it('says so when a session logged no takes', () => {
    const html = renderToStaticMarkup(<TakeLogPanel entries={[]} onClose={noop} />);
    expect(html).toContain('No takes were logged in this session.');
    expect(html).toContain('Download CSV');
  });

  it('renders accepted-by-hand, replayed and blank outcomes', () => {
    const html = renderToStaticMarkup(
      <TakeLogPanel
        entries={[
          entry({ text: 'A', outcome: 'accepted' }),
          entry({ text: 'B', outcome: 'replayed' }),
          entry({ text: 'C' }),
        ]}
        onClose={noop}
      />,
    );
    expect(html).toContain('accepted by hand');
    expect(html).toContain('replayed');
    expect(html).toContain('—');
  });
});
