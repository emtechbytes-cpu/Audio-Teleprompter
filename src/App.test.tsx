import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import App from './App';

describe('preview page', () => {
  it('shows the SPEC section 8 example script split on load', () => {
    const html = renderToStaticMarkup(<App />);
    // Chapters
    expect(html).toContain('Intro');
    expect(html).toContain('Outro');
    // Sentences, with the phrase split of Example A visible as items
    expect(html).toContain('Hi there.');
    expect(html).toContain('Today I tested three tools,');
    expect(html).toContain('and one of them surprised me.');
    expect(html).toContain('Thanks for watching.');
    // Word counts and the longest-phrase control
    expect(html).toContain('(2 words)');
    expect(html).toContain('(11 words)');
    expect(html).toContain('Longest phrase');
  });
});