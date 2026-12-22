/*
 * Audio Teleprompter service worker (Prompt 5).
 *
 * Goals, in order of importance:
 *  1. The app opens offline after the first visit.
 *  2. A new version is offered, never forced: this worker never calls
 *     skipWaiting() on its own. The app posts SKIP_WAITING only when the
 *     user asks for the update, and only offers it outside a session.
 *  3. Navigations are network-first, so a returning visitor self-heals to
 *     the newest shell; assets are cache-first with background refresh.
 *
 * Cross-origin requests (the Whisper model on the Hugging Face CDN) are left
 * alone: they are large, versioned by the library, and not needed for the
 * offline prompter, which uses the browser's own voices.
 */

const SHELL_CACHE = 'audio-teleprompter-shell-v1';
const SHELL_URLS = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './maskable-icon-512.png'];

self.addEventListener('install', (event) => {
  // Precache the shell, then STOP: the new worker waits until the user asks
  // for the update (SKIP_WAITING below). That is what keeps a session from
  // ever being reloaded under the user's feet.
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS))
      .catch(() => undefined),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== SHELL_CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isCacheable(response) {
  return response !== undefined && response.ok && response.type === 'basic';
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // let the model CDN through

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          if (isCacheable(fresh)) {
            const cache = await caches.open(SHELL_CACHE);
            await cache.put(request, fresh.clone());
          }
          return fresh;
        } catch {
          const cache = await caches.open(SHELL_CACHE);
          return (
            (await cache.match(request)) ||
            (await cache.match('./index.html')) ||
            (await cache.match('./')) ||
            new Response('Offline', { status: 503, statusText: 'Offline' })
          );
        }
      })(),
    );
    return;
  }

  // Hashed assets and icons: cache-first, refresh in the background.
  event.respondWith(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      const cached = await cache.match(request);
      if (cached) {
        event.waitUntil(
          fetch(request)
            .then(async (fresh) => {
              if (isCacheable(fresh)) await cache.put(request, fresh);
            })
            .catch(() => undefined),
        );
        return cached;
      }
      try {
        const fresh = await fetch(request);
        if (isCacheable(fresh)) await cache.put(request, fresh.clone());
        return fresh;
      } catch {
        return new Response('', { status: 503, statusText: 'Offline' });
      }
    })(),
  );
});