/**
 * Background pause rules (Prompt 5): when the app goes into the background or
 * a call interrupts, the session pauses cleanly and waits for the user to
 * press Resume. Pure helpers so the rule is tested without a browser.
 */

import type { EngineStateName } from './engine';

/** Engine states that mean "a session is running right now". */
export const ACTIVE_ENGINE_STATES: readonly EngineStateName[] = [
  'countdown',
  'speaking',
  'gap',
  'boundaryPause',
  'listening',
];

/**
 * True when hiding the page should pause the session. Paused, finished and
 * errored sessions are already stopped, and a null snapshot means no session.
 */
export function shouldPauseOnHide(state: EngineStateName | null | undefined): boolean {
  if (state === null || state === undefined) return false;
  return ACTIVE_ENGINE_STATES.includes(state);
}