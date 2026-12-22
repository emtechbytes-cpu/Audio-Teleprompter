/**
 * ScreenWakeLock (Prompt 5): keeps the screen awake during a session.
 *
 * The Screen Wake Lock API exists in Android Chrome and iOS Safari 16.4+.
 * Browsers release the lock automatically when the page is hidden, so the
 * manager re-requests it when the page becomes visible again. If the API is
 * missing or the request fails, the caller tells the user to raise their
 * screen timeout instead.
 *
 * The wake lock API is injected so the tests can drive every branch without
 * a real screen.
 */

export type WakeLockState = 'unsupported' | 'off' | 'held' | 'failed';

export interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
}

export interface WakeLockApiLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

export interface ScreenWakeLockDeps {
  /** null when navigator.wakeLock does not exist. */
  api: WakeLockApiLike | null;
  onStateChange?: (state: WakeLockState) => void;
}

export class ScreenWakeLock {
  private readonly deps: ScreenWakeLockDeps;
  private state: WakeLockState;
  private sentinel: WakeLockSentinelLike | null = null;
  private wantHeld = false;

  constructor(deps: ScreenWakeLockDeps) {
    this.deps = deps;
    this.state = deps.api === null ? 'unsupported' : 'off';
  }

  getState(): WakeLockState {
    return this.state;
  }

  /** True when the browser simply cannot keep the screen awake. */
  isUnsupported(): boolean {
    return this.state === 'unsupported';
  }

  async acquire(): Promise<void> {
    if (this.deps.api === null) return;
    this.wantHeld = true;
    if (this.sentinel !== null && !this.sentinel.released) return;
    try {
      const sentinel = await this.deps.api.request('screen');
      this.sentinel = sentinel;
      this.setState('held');
    } catch {
      this.sentinel = null;
      this.setState('failed');
    }
  }

  release(): void {
    this.wantHeld = false;
    const sentinel = this.sentinel;
    this.sentinel = null;
    if (sentinel !== null && !sentinel.released) {
      void sentinel.release().catch(() => undefined);
    }
    this.setState('off');
  }

  /** Called when the page becomes visible: ask for the lock again. */
  async handleVisible(): Promise<void> {
    if (this.wantHeld) await this.acquire();
  }

  /** Called when the page is hidden; browsers drop the lock themselves. */
  handleHidden(): void {
    const sentinel = this.sentinel;
    this.sentinel = null;
    if (sentinel !== null && !sentinel.released) {
      void sentinel.release().catch(() => undefined);
    }
    if (this.state === 'held') this.setState('off');
  }

  private setState(next: WakeLockState): void {
    if (this.state === next) return;
    this.state = next;
    this.deps.onStateChange?.(next);
  }
}