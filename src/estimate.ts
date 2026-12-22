// Pure estimate of total session length for a script + settings, including
// gaps and repeats. No React, no browser APIs.
import { parseScript, countWords } from './parser';
import { sentenceSpeechItems } from './speechItems';
import type { PlaybackSettings } from './engine';

const WORDS_PER_MINUTE = 160; // Approximate average speaking rate.

function estimateUnitMs(words: number, speed: number): number {
  return Math.round((words / WORDS_PER_MINUTE) * 60000 / speed);
}

function estimateGapMs(
  unitWords: number,
  speed: number,
  settings: PlaybackSettings,
): number {
  if (settings.gapType === 'fixed') return Math.round(settings.fixedGap * 1000);
  const unitMs = estimateUnitMs(unitWords, speed);
  const matched = unitMs * settings.speed * settings.gapMultiplier;
  return Math.max(Math.round(settings.shortestGap * 1000), Math.round(matched));
}

export function estimateSessionMs(
  scriptText: string,
  settings: PlaybackSettings,
): number {
  const chapters = parseScript(scriptText);
  if (chapters.length === 0) return 0;

  let totalMs = 0;

  for (const chapter of chapters) {
    // Chapter plays (1-based loop).
    for (let cp = 1; cp <= settings.chapterPlays; cp++) {
      for (const paragraph of chapter.paragraphs) {
        // Paragraph plays.
        for (let pp = 1; pp <= settings.paragraphPlays; pp++) {
          const sentences = paragraph.sentences.filter((s) => s.hasSpeech);
          if (sentences.length === 0) continue;

          // Unit = Phrase: each phrase is a unit with a gap after it.
          // Unit = Sentence: whole sentence is one unit, gap after it.
          // Unit = Paragraph: whole paragraph is one unit, gap after it.
          if (settings.unit === 'paragraph') {
            const paraWords = sentences.reduce((n, s) => n + s.wordCount, 0);
            totalMs += estimateUnitMs(paraWords, settings.speed);
            totalMs += estimateGapMs(paraWords, settings.speed, settings);
          } else if (settings.unit === 'sentence') {
            for (const sentence of sentences) {
              // Sentence plays.
              for (let sp = 1; sp <= settings.sentencePlays; sp++) {
                totalMs += estimateUnitMs(sentence.wordCount, settings.speed);
                totalMs += estimateGapMs(
                  sentence.wordCount,
                  settings.speed,
                  settings,
                );
              }
            }
          } else {
            // unit === 'phrase'
            for (const sentence of sentences) {
              const items = sentenceSpeechItems(sentence, {
                mode: settings.mode,
                unit: 'phrase',
                longestPhrase: settings.longestPhrase,
              });
              // Phrase plays: each item is played sentencePlays times.
              for (let sp = 1; sp <= settings.sentencePlays; sp++) {
                for (const item of items) {
                  const itemWords = countWords(item);
                  totalMs += estimateUnitMs(itemWords, settings.speed);
                  totalMs += estimateGapMs(itemWords, settings.speed, settings);
                }
              }
            }
          }

          // Paragraph pause after each paragraph play (not the last in a chapter).
          const isLastParaOfChapter =
            pp === settings.paragraphPlays &&
            chapter.paragraphs.indexOf(paragraph) ===
              chapter.paragraphs.filter((p) => p.hasSpeech).length - 1;
          if (!isLastParaOfChapter) {
            totalMs += Math.round(settings.paragraphPause * 1000);
          }
        }
      }

      // Chapter pause after each chapter play (not the last chapter).
      const isLastChapter = cp === settings.chapterPlays;
      if (!isLastChapter) {
        totalMs += Math.round(settings.chapterPause * 1000);
      }
    }
  }

  return totalMs;
}

export function formatDurationMs(ms: number): string {
  if (ms < 60000) return `${Math.ceil(ms / 1000)}s`;
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return sec === 0 ? `${min}m` : `${min}m ${sec}s`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin === 0 ? `${hr}h` : `${hr}h ${remMin}m`;
}