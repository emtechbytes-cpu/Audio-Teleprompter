/**
 * The script as a flat list of pieces, in playback order, exactly as the
 * engine will speak them with the current settings. Used by the script
 * screen's line list, the prompter's previous/next lines and progress, and
 * the word highlight. Pure: no React, no browser APIs.
 */
import type { Chapter, Sentence } from './parser';
import { countWords } from './parser';
import { sentenceSpeechItems } from './speechItems';
import type { PlaybackSettings, Position } from './engine';

export interface Line {
  chapter: number;
  paragraph: number;
  sentence: number;
  /** Speech item within the sentence when the unit is a phrase, else null. */
  item: number | null;
  /** What is spoken. [Directions] are not part of it. */
  text: string;
  words: number;
  /** [Directions] belonging to this piece, without the brackets. */
  directions: string[];
}

export function directionsOf(displayText: string): string[] {
  return [...displayText.matchAll(/\[([^[\]]*)\]/g)]
    .map((match) => match[1].trim())
    .filter((text) => text !== '');
}

function unitOf(settings: PlaybackSettings): PlaybackSettings['unit'] {
  return settings.mode === 'shadow' ? 'sentence' : settings.unit;
}

export function itemsOf(sentence: Sentence, settings: PlaybackSettings): string[] {
  return sentenceSpeechItems(sentence, {
    mode: settings.mode,
    unit: settings.unit,
    longestPhrase: settings.longestPhrase,
  });
}

export function buildLines(chapters: Chapter[], settings: PlaybackSettings): Line[] {
  const lines: Line[] = [];
  const unit = unitOf(settings);
  chapters.forEach((chapter, ci) => {
    chapter.paragraphs.forEach((paragraph, pi) => {
      // A line holding only a [direction] is shown with the next spoken one.
      let waiting: string[] = [];
      const push = (sentence: number, item: number | null, text: string, own: string[]): void => {
        lines.push({
          chapter: ci,
          paragraph: pi,
          sentence,
          item,
          text,
          words: countWords(text),
          directions: [...waiting, ...own],
        });
        waiting = [];
      };
      if (unit === 'paragraph') {
        if (!paragraph.hasSpeech) return;
        const first = paragraph.sentences.findIndex((s) => s.hasSpeech);
        push(first, null, paragraph.spokenText, directionsOf(paragraph.displayText));
        return;
      }
      paragraph.sentences.forEach((sentence, si) => {
        const own = directionsOf(sentence.displayText);
        if (!sentence.hasSpeech) {
          waiting.push(...own);
          return;
        }
        if (unit === 'sentence') {
          push(si, null, sentence.spokenText, own);
          return;
        }
        itemsOf(sentence, settings).forEach((item, ii) => push(si, ii, item, ii === 0 ? own : []));
      });
    });
  });
  return lines;
}

/** Index of the line the engine is on, or -1. */
export function lineIndexAt(lines: Line[], pos: Position | null, settings: PlaybackSettings): number {
  if (pos === null) return -1;
  const unit = unitOf(settings);
  return lines.findIndex(
    (line) =>
      line.chapter === pos.chapter &&
      line.paragraph === pos.paragraph &&
      (unit === 'paragraph' || line.sentence === pos.sentence) &&
      (unit !== 'phrase' || line.item === pos.item),
  );
}

/**
 * Words of the current line spoken before the item at `pos`. A sentence or
 * paragraph can take several speech items, and the voice reports positions
 * within one item only.
 */
export function wordsBeforeItem(
  chapters: Chapter[],
  settings: PlaybackSettings,
  pos: Position,
): number {
  const unit = unitOf(settings);
  if (unit === 'phrase') return 0;
  const sentences = chapters[pos.chapter]?.paragraphs[pos.paragraph]?.sentences ?? [];
  let words = 0;
  if (unit === 'paragraph') {
    for (const sentence of sentences.slice(0, pos.sentence)) words += sentence.wordCount;
  }
  const current = sentences[pos.sentence];
  if (current !== undefined) {
    for (const item of itemsOf(current, settings).slice(0, pos.item)) words += countWords(item);
  }
  return words;
}
