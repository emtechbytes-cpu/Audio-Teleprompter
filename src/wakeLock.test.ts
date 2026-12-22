import { describe, expect, it } from 'vitest';

import { ScreenWakeLock } from './wakeLock';
import type { WakeLockApiLike, WakeLockSentinelLike, WakeLockState } from './wakeLock';

function sentinel(): WakeLockSentinelLike & { releaseCalls: number } {
  return {
    released: false,
    releaseCalls: 0,
    async release() {
      this.releaseCalls += 1;
      this.released = true;
    },
  };
}

function fakeApi(sentinelToReturn: WakeLockSentinelLike | Error): WakeLockApiLike & { requests: number } {
  return {
    requests: 0,
    async request(type: 'screen') {
      this.requests += 1;
      expect(type).toBe('screen');
      if (sentinelToReturn instanceof Error) throw sentinelToReturn;
      return sentinelToReturn;
    },
  };
}

describe('ScreenWakeLock', () => {
  it('reports unsupported when the browser has no wake lock API', async () => {
    const states: WakeLockState[] = [];
    const lock = new ScreenWakeLock({ api: null, onStateChange: (s) => states.push(s) });
    expect(lock.isUnsupported()).toBe(true);
    await lock.acquire();
    expect(lock.getState()).toBe('unsupported');
    await lock.handleVisible();
    expect(lock.getState()).toBe('unsupported');
  });

  it('holds the lock and releases it', async () => {
    const s = sentinel();
    const api = fakeApi(s);
    const lock = new ScreenWakeLock({ api });
    await lock.acquire();
    expect(lock.getState()).toBe('held');
    expect(api.requests).toBe(1);

    lock.release();
    expect(lock.getState()).toBe('off');
    expect(s.released).toBe(true);
    expect(s.releaseCalls).toBe(1);
  });

  it('does not request twice while already held', async () => {
    const s = sentinel();
    const api = fakeApi(s);
    const lock = new ScreenWakeLock({ api });
    await lock.acquire();
    await lock.acquire();
    expect(api.requests).toBe(1);
  });

  it('re-requests when the page becomes visible again', async () => {
    const s1 = sentinel();
    const s2 = sentinel();
    let call = 0;
    const api: WakeLockApiLike & { requests: number } = {
      requests: 0,
      async request() {
        call += 1;
        this.requests += 1;
        return call === 1 ? s1 : s2;
      },
    };
    const lock = new ScreenWakeLock({ api });
    await lock.acquire();
    lock.handleHidden();
    expect(lock.getState()).toBe('off');
    expect(s1.released).toBe(true);

    await lock.handleVisible();
    expect(lock.getState()).toBe('held');
    expect(api.requests).toBe(2);
  });

  it('does not re-request on visible when the session never asked', async () => {
    const s = sentinel();
    const api = fakeApi(s);
    const lock = new ScreenWakeLock({ api });
    await lock.handleVisible();
    expect(api.requests).toBe(0);
    expect(lock.getState()).toBe('off');
  });

  it('reports failed when the request is refused', async () => {
    const states: WakeLockState[] = [];
    const api = fakeApi(new Error('not allowed'));
    const lock = new ScreenWakeLock({ api, onStateChange: (s) => states.push(s) });
    await lock.acquire();
    expect(lock.getState()).toBe('failed');
    expect(states).toContain('failed');
  });

  it('releasing after a failure is harmless', () => {
    const api = fakeApi(new Error('nope'));
    const lock = new ScreenWakeLock({ api });
    lock.release();
    expect(lock.getState()).toBe('off');
  });
});