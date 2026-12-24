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
 * Cross-origin requests (the voice and Whisper models on the Hugging Face
 * CDN) are left alone: they are large, and the app keeps them itself.
 */

const SHELL_PREFIX = 'audio-teleprompter-shell-';
const SHELL_CACHE = SHELL_PREFIX + 'v4';
/* The phone loads the app from the user's computer. With that computer off,
 * a request can hang for a minute, so a saved copy is shown after this long. */
const WAIT_FOR_NETWORK_MS = 2500;
const SHELL_URLS = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './maskable-icon-512.png'];

/*
 * The script, stylesheet and font have hashed names and were loaded before
 * this worker existed, so on a first visit nothing would have cached them.
 * Read their names from the page (and the stylesheet) and store them too.
 * Large on-demand files (the speech recogniser) are not named there.
 */
async function cacheBuiltAssets(cache, page) {
  const urls = [...page.matchAll(/(?:src|href)="([^"]*assets\/[^"]+)"/g)].map(
    (match) => new URL(match[1], self.registration.scope).href,
  );
  for (const url of urls.filter((u) => u.endsWith('.css'))) {
    const css = await (await fetch(url)).text();
    for (const match of css.matchAll(/url\(["']?([^"')]+latin-(?:standard|wdth|wght)-normal[^"')]*)["']?\)/g)) {
      urls.push(new URL(match[1], url).href);
    }
  }
  const missing = [];
  for (const url of new Set(urls)) {
    if (!(await cache.match(url))) missing.push(url);
  }
  await cache.addAll(missing);
}

self.addEventListener('install', (event) => {
  // Precache the shell, then STOP: the new worker waits until the user asks
  // for the update (SKIP_WAITING below). That is what keeps a session from
  // ever being reloaded under the user's feet.
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then(async (cache) => {
        // The files first: a page saved without them would open blank. If
        // anything fails, the browser tries the whole installation again.
        await cacheBuiltAssets(cache, await (await fetch('./index.html')).text());
        await cache.addAll(SHELL_URLS);
      }),
  );
});

self.addEventListener('activate', (event) => {
  // Only old copies of the app: the voice and speech models live in caches of
  // their own, and are far too large to download again after every update.
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith(SHELL_PREFIX) && key !== SHELL_CACHE).map((key) => caches.delete(key))))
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

/* The newest page when it comes quickly, else the saved one. */
async function openPage(event, request) {
  const cache = await caches.open(SHELL_CACHE);
  const fresh = fetch(request);
  // Keep the newest page for next time, also when it came too late for now.
  // Its files go first: until they are all here, the old page must stay, or
  // the next opening without a connection would be blank.
  event.waitUntil(
    fresh
      .then(async (response) => {
        if (!isCacheable(response)) return;
        const copy = response.clone();
        await cacheBuiltAssets(cache, await response.clone().text());
        await cache.put(request, copy);
      })
      .catch(() => undefined),
  );
  const saved =
    (await cache.match(request)) ||
    (await cache.match('./index.html')) ||
    (await cache.match('./'));
  if (!saved) {
    return fresh.catch(() => new Response('Offline', { status: 503, statusText: 'Offline' }));
  }
  const late = new Promise((resolve) => setTimeout(() => resolve(saved), WAIT_FOR_NETWORK_MS));
  return Promise.race([fresh.catch(() => saved), late]);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // let the model CDN through

  // Scripts sent to the phone: always fresh, and kept by the app itself.
  if (url.pathname.startsWith(new URL('phone/', self.registration.scope).pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(openPage(event, request));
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