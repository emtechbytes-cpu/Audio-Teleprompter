/**
 * PWA update wiring (Prompt 5).
 *
 * The rule from the brief: when a new version is available, offer to update,
 * but never reload during a session. The service worker never calls
 * skipWaiting on its own; the app posts SKIP_WAITING only when the user asks
 * for the update, and only offers it when no session is running.
 *
 * The registration object is injected so the tests cover the waiting and
 * updatefound paths without a real service worker.
 */

export interface PwaWorkerLike {
  state: string;
  addEventListener(type: 'statechange', listener: () => void): void;
  postMessage(message: unknown): void;
}

export interface PwaRegistrationLike {
  waiting: PwaWorkerLike | null;
  installing: PwaWorkerLike | null;
  addEventListener(type: 'updatefound', listener: () => void): void;
}

/**
 * Offer the update only when it is safe: a version is waiting AND no session
 * is running. During a session the offer waits until the session ends.
 */
export function shouldOfferUpdate(updateWaiting: boolean, sessionBusy: boolean): boolean {
  return updateWaiting && !sessionBusy;
}

/**
 * Register the service worker and report when a new version is waiting.
 * Fires immediately for an update that is already waiting, and later through
 * the updatefound/statechange sequence for one that arrives during the visit.
 *
 * The path is relative so the app also works hosted under a sub-path.
 */
export function registerPwa(
  register: (url: string) => Promise<PwaRegistrationLike>,
  onWaitingUpdate: (registration: PwaRegistrationLike) => void,
): Promise<void> {
  return register('./sw.js')
    .then((registration) => {
      if (registration.waiting !== null) {
        onWaitingUpdate(registration);
        return;
      }
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (installing === null) return;
        installing.addEventListener('statechange', () => {
          // The new worker is installed; it becomes "waiting" once the old
          // one releases control. That is the moment to offer the update.
          if (installing.state === 'installed' && registration.waiting !== null) {
            onWaitingUpdate(registration);
          }
        });
      });
    })
    .catch(() => undefined);
}

/** Ask the waiting worker to take control; the app reloads after that. */
export function applyWaitingUpdate(registration: PwaRegistrationLike): void {
  registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
}