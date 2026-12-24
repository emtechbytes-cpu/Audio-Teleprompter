// Pure estimate of session length for a script + settings, following the
// playback order in SPEC section 6: gaps, pauses, repeats and the countdown.
// No React, no browser APIs.
import type { Chapter } from './parser';
import { countWords, parseScript } from './parser';
import { itemsOf } from './lines';
import type { PlaybackSettings } from './engine';

const WORDS_PER_MINUTE = 160; // Approximate average speaking rate.

function speakMs(words: number, speed: number): number {
  return ((words / WORDS_PER_MINUTE) * 60000) / speed;
}

/** One play of a unit: the voice, then the time to say it back. */
function unitMs(words: number, settings: PlaybackSettings): number {
  const cued =
    settings.mode === 'echo' && settings.cueWords > 0 && words > settings.cueWords + 1
      ? settings.cueWords
      : words;
  const voice = speakMs(cued, settings.speed);
  if (settings.mode === 'shadow') return voice;
  if (settings.gapType === 'fixed') return voice + settings.fixedGap * 1000;
  // Following the voice takes about as long as saying the line, plus the
  // quiet beat that ends it.
  if (settings.gapType === 'follow') return voice + speakMs(words, 1) + settings.finishQuiet * 1000;
  // The engine's gap is measured time x speed x multiplier, which is the
  // line at normal speed x multiplier.
  return voice + Math.max(settings.shortestGap * 1000, speakMs(words, 1) * settings.gapMultiplier);
}

function paragraphMs(paragraph: Chapter['paragraphs'][number], settings: PlaybackSettings): number {
  if (settings.mode === 'echo' && settings.unit === 'paragraph') {
    return unitMs(paragraph.wordCount, settings);
  }
  let total = 0;
  for (const sentence of paragraph.sentences) {
    if (!sentence.hasSpeech) continue;
    const units =
      settings.mode === 'echo' && settings.unit === 'phrase'
        ? itemsOf(sentence, settings).map(countWords)
        : [sentence.wordCount];
    for (const words of units) total += unitMs(words, settings) * settings.sentencePlays;
  }
  return total;
}

export function estimateChaptersMs(chapters: Chapter[], settings: PlaybackSettings): number {
  const spoken = chapters.filter((chapter) => chapter.hasSpeech);
  if (spoken.length === 0) return 0;
  let total = settings.countdown * 1000;
  for (const chapter of spoken) {
    const paragraphs = chapter.paragraphs.filter((paragraph) => paragraph.hasSpeech);
    let once = 0;
    for (const paragraph of paragraphs) once += paragraphMs(paragraph, settings);
    // Every paragraph play is followed by a pause; the last one in a chapter
    // play is the chapter pause instead.
    const pauses = paragraphs.length * settings.paragraphPlays - 1;
    total +=
      settings.chapterPlays *
      (once * settings.paragraphPlays +
        pauses * settings.paragraphPause * 1000 +
        settings.chapterPause * 1000);
  }
  // No pause after the very last play of the script.
  return Math.round(total - settings.chapterPause * 1000);
}

export function estimateSessionMs(scriptText: string, settings: PlaybackSettings): number {
  return estimateChaptersMs(parseScript(scriptText), settings);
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
