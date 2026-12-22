import { describe, expect, it } from 'vitest';

import { ACTIVE_ENGINE_STATES, shouldPauseOnHide } from './backgroundPause';

describe('shouldPauseOnHide', () => {
  it('pauses every active engine state', () => {
    for (const state of ACTIVE_ENGINE_STATES) {
      expect(shouldPauseOnHide(state)).toBe(true);
    }
  });

  it('leaves stopped states alone', () => {
    expect(shouldPauseOnHide('idle')).toBe(false);
    expect(shouldPauseOnHide('paused')).toBe(false);
    expect(shouldPauseOnHide('finished')).toBe(false);
    expect(shouldPauseOnHide('error')).toBe(false);
  });

  it('treats a missing snapshot as nothing to pause', () => {
    expect(shouldPauseOnHide(null)).toBe(false);
    expect(shouldPauseOnHide(undefined)).toBe(false);
  });
});