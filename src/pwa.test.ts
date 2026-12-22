import { describe, expect, it } from 'vitest';

import { applyWaitingUpdate, registerPwa, shouldOfferUpdate } from './pwa';
import type { PwaRegistrationLike, PwaWorkerLike } from './pwa';

function worker(state: string): PwaWorkerLike & { messages: unknown[]; state: string } {
  return {
    state,
    messages: [] as unknown[],
    addEventListener() {},
    postMessage(message: unknown) {
      this.messages.push(message);
    },
  };
}

describe('shouldOfferUpdate', () => {
  it('offers only when an update waits and no session is running', () => {
    expect(shouldOfferUpdate(true, false)).toBe(true);
    expect(shouldOfferUpdate(true, true)).toBe(false); // never reload mid-session
    expect(shouldOfferUpdate(false, false)).toBe(false);
    expect(shouldOfferUpdate(false, true)).toBe(false);
  });
});

describe('registerPwa', () => {
  it('reports an update that is already waiting when registration finishes', async () => {
    const waiting = worker('installed');
    const registration: PwaRegistrationLike = { waiting, installing: null, addEventListener() {} };
    let reported: PwaRegistrationLike | null = null;
    await registerPwa(async () => registration, (reg) => {
      reported = reg;
    });
    expect(reported).toBe(registration);
  });

  it('reports later, through updatefound and statechange', async () => {
    const listeners: Record<string, (() => void)[]> = {};
    const installing = worker('installing');
    // The installing worker's own listeners:
    const installingListeners: (() => void)[] = [];
    installing.addEventListener = (type, listener) => {
      if (type === 'statechange') installingListeners.push(listener);
    };
    const waiting = worker('installed');
    const registration: PwaRegistrationLike = {
      waiting: null,
      installing,
      addEventListener: (type, listener) => {
        (listeners[type] ??= []).push(listener);
      },
    };

    let reports = 0;
    await registerPwa(async () => registration, () => {
      reports += 1;
    });
    expect(reports).toBe(0); // nothing waiting yet

    // A new version arrives while the app is open.
    for (const listener of listeners['updatefound'] ?? []) listener();
    // The new worker finishes installing; the old one is now "waiting".
    registration.waiting = waiting;
    installing.state = 'installed';
    for (const listener of installingListeners) listener();
    expect(reports).toBe(1);
  });

  it('swallows registration failures', async () => {
    await expect(
      registerPwa(async () => {
        throw new Error('service worker not supported');
      }, () => undefined),
    ).resolves.toBeUndefined();
  });
});

describe('applyWaitingUpdate', () => {
  it('tells the waiting worker to skip waiting', () => {
    const waiting = worker('installed');
    const registration: PwaRegistrationLike = { waiting, installing: null, addEventListener() {} };
    applyWaitingUpdate(registration);
    expect(waiting.messages).toEqual([{ type: 'SKIP_WAITING' }]);
  });

  it('does nothing when no update is waiting', () => {
    const registration: PwaRegistrationLike = { waiting: null, installing: null, addEventListener() {} };
    expect(() => applyWaitingUpdate(registration)).not.toThrow();
  });
});