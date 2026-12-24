/**
 * The way from this computer to the phone. Part of the dev server.
 *
 * Two sides, kept apart on purpose:
 *  - The computer's own page (localhost) can put a script in the outbox.
 *  - A second, READ-ONLY server gives the phone the built app and that
 *    outbox. Only that one is shared with the user's own devices, through
 *    `tailscale serve`; it listens on this computer only.
 *
 * It runs inside the dev server, so nothing here may throw into it.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Plugin } from 'vite';

/** Why the phone cannot reach this computer yet. */
export type LinkProblem = 'not-built' | 'port' | 'no-tailscale' | 'not-shared';

export interface LinkInfo {
  /** The address to open on the phone, or null with a reason. */
  url: string | null;
  problem: LinkProblem | null;
  port: number;
  /** By script id. */
  sent: Record<string, { sentAt: number; receivedAt: number | null }>;
}

interface Sent {
  key: string;
  id: string;
  sentAt: number;
  size: number;
}

export interface PhoneLinkOptions {
  /** Where sent scripts wait. Private: ignored by git. */
  outbox: string;
  /** The built app. */
  dist: string;
  port: number;
  /** Runs the Tailscale command and gives its output. */
  tailscale(args: string[]): Promise<string>;
  now(): number;
  /** True when the phone's server could not start. */
  failed(): boolean;
}

const MAX_PACKAGE_BYTES = 200_000_000;
const MAX_HEADER_BYTES = 4_000_000;
const KEEP = 20;
const LOOKUP_MS = 5_000;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

const hostNameOf = (host: string | undefined): string =>
  (host ?? '').toLowerCase().replace(/:\d+$/, '');
const isThisComputer = (name: string): boolean =>
  name === 'localhost' || name === '127.0.0.1' || name === '[::1]';

/** Reads the script's id out of a package (see src/phonePackage.ts). */
async function idOfPackage(file: string): Promise<string | null> {
  const handle = await open(file, 'r');
  try {
    const start = Buffer.alloc(8);
    await handle.read(start, 0, 8, 0);
    const size = start.readUInt32LE(4);
    if (start.toString('latin1', 0, 4) !== 'ATP1' || size > MAX_HEADER_BYTES) return null;
    const header = Buffer.alloc(size);
    const { bytesRead } = await handle.read(header, 0, size, 8);
    if (bytesRead !== size) return null;
    const id: unknown = JSON.parse(header.toString('utf8'))?.script?.id;
    return typeof id === 'string' && id !== '' ? id : null;
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export function createPhoneLink(options: PhoneLinkOptions): { computer: Handler; phone: Handler } {
  const { outbox, dist } = options;
  const received = new Map<string, number>();

  /** Asked for every few seconds while the panel is open; the answer is kept briefly. */
  const remember = <T>(ask: () => Promise<T>): (() => Promise<T>) => {
    let at = Number.NEGATIVE_INFINITY;
    let answer: Promise<T> | null = null;
    return () => {
      if (answer === null || options.now() - at > LOOKUP_MS) {
        at = options.now();
        answer = ask();
      }
      return answer;
    };
  };
  /** Where `tailscale serve` shares our port, if it does. */
  const sharedAt = remember(async (): Promise<{ url: string | null; found: boolean }> => {
    try {
      const status = JSON.parse(await options.tailscale(['serve', 'status', '--json'])) as {
        Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
      };
      for (const [host, { Handlers }] of Object.entries(status.Web ?? {})) {
        const target = Handlers?.['/']?.Proxy ?? '';
        if (/^http:\/\/(127\.0\.0\.1|localhost):(\d+)\/?$/.exec(target)?.[2] === String(options.port)) {
          return { url: `https://${host.replace(/:443$/, '')}/`, found: true };
        }
      }
      return { url: null, found: true };
    } catch {
      return { url: null, found: false };
    }
  });

  const listSent = async (): Promise<Sent[]> => {
    const names = await readdir(outbox).catch(() => [] as string[]);
    const all = await Promise.all(
      names
        .filter((name) => name.endsWith('.json'))
        .map((name) =>
          readFile(path.join(outbox, name), 'utf8')
            .then((text) => JSON.parse(text) as Sent)
            .catch(() => null),
        ),
    );
    return all.filter((s) => s !== null).sort((a, b) => b.sentAt - a.sentAt);
  };

  const receive: Handler = async (req, res) => {
    await mkdir(outbox, { recursive: true });
    const now = options.now();
    const temp = path.join(outbox, `${now}-${Math.random().toString(36).slice(2)}.part`);
    try {
      let size = 0;
      const cap = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length;
          done(size > MAX_PACKAGE_BYTES ? new Error('too large') : null, chunk);
        },
      });
      await pipeline(req, cap, createWriteStream(temp));
      const id = await idOfPackage(temp);
      if (id === null) {
        await rm(temp, { force: true });
        sendJson(res, 400, { error: 'This is not a script package.' });
        return;
      }
      const key = createHash('sha256').update(id).digest('hex').slice(0, 32);
      await rename(temp, path.join(outbox, `${key}.atp`));
      const entry: Sent = { key, id, sentAt: now, size };
      await writeFile(path.join(outbox, `${key}.json`), JSON.stringify(entry));
      received.delete(key);
      for (const old of (await listSent()).slice(KEEP)) {
        await rm(path.join(outbox, `${old.key}.json`), { force: true });
        await rm(path.join(outbox, `${old.key}.atp`), { force: true });
      }
      sendJson(res, 200, { sentAt: now });
    } finally {
      await rm(temp, { force: true }).catch(() => undefined);
    }
  };

  /** Requests from the app on this computer; the path has no /phone in front. */
  const computer: Handler = async (req, res) => {
    const host = req.headers.host ?? '';
    const url = (req.url ?? '').split('?')[0];
    if (!isThisComputer(hostNameOf(host))) {
      sendJson(res, 403, { error: 'Only from this computer.' });
    } else if (req.method === 'GET' && url === '/link') {
      const shared = await sharedAt();
      const built = await stat(path.join(dist, 'index.html')).then(
        () => true,
        () => false,
      );
      const problem: LinkProblem | null = options.failed()
        ? 'port'
        : !built
          ? 'not-built'
          : !shared.found
            ? 'no-tailscale'
            : shared.url === null
              ? 'not-shared'
              : null;
      const info: LinkInfo = {
        url: problem === null ? shared.url : null,
        problem,
        port: options.port,
        sent: Object.fromEntries(
          (await listSent()).map((s) => [
            s.id,
            { sentAt: s.sentAt, receivedAt: received.get(s.key) ?? null },
          ]),
        ),
      };
      sendJson(res, 200, info);
    } else if (req.method === 'POST' && url === '/send') {
      // Another website open in this browser must not be able to send.
      if (req.headers.origin !== `http://${host}`) {
        sendJson(res, 403, { error: 'Only from the app itself.' });
        return;
      }
      await receive(req, res);
    } else {
      sendJson(res, 404, { error: 'Not found.' });
    }
  };

  const giveFile = async (
    req: IncomingMessage,
    res: ServerResponse,
    file: string,
    headers: Record<string, string>,
  ): Promise<boolean> => {
    const info = await stat(file).catch(() => null);
    if (info === null || !info.isFile()) return false;
    res.writeHead(200, {
      ...headers,
      'Content-Length': info.size,
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') res.end();
    else await pipeline(createReadStream(file), res);
    return true;
  };

  /** Requests from the phone. Reading only. */
  const phone: Handler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Reading only.' });
      return;
    }
    const name = hostNameOf(req.headers.host);
    if (!isThisComputer(name)) {
      const { url } = await sharedAt();
      if (url === null || new URL(url).hostname !== name) {
        sendJson(res, 403, { error: 'Unknown address.' });
        return;
      }
    }
    let url: string;
    try {
      url = decodeURIComponent((req.url ?? '/').split('?')[0]);
    } catch {
      sendJson(res, 400, { error: 'Bad address.' });
      return;
    }
    if (url === '/phone/scripts') {
      const sent = await listSent();
      sendJson(res, 200, { scripts: sent.map(({ key, id, sentAt, size }) => ({ key, id, sentAt, size })) });
      return;
    }
    const key = /^\/phone\/scripts\/([0-9a-f]{32})$/.exec(url)?.[1];
    if (key !== undefined) {
      const given = await giveFile(req, res, path.join(outbox, `${key}.atp`), {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      if (!given) sendJson(res, 404, { error: 'Not found.' });
      else if (req.method === 'GET') received.set(key, options.now());
      return;
    }
    if (url.startsWith('/phone') || url.includes('\0') || url.includes('\\')) {
      sendJson(res, 404, { error: 'Not found.' });
      return;
    }
    const root = path.resolve(dist);
    const file = path.resolve(root, `.${url === '/' ? '/index.html' : url}`);
    const inside = file.startsWith(root + path.sep);
    const given =
      inside &&
      (await giveFile(req, res, file, {
        'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        // Built files carry their version in the name; the rest must be
        // checked every time, or the phone would keep an old app.
        'Cache-Control': url.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      }));
    if (!given) sendJson(res, 404, { error: 'Not found.' });
  };

  /** A failed request must never reach the dev server as an exception. */
  const safely =
    (handler: Handler): Handler =>
    async (req, res) => {
      try {
        await handler(req, res);
      } catch {
        if (res.headersSent) res.destroy();
        else sendJson(res, 500, { error: 'This did not work. Try again.' });
      }
    };
  return { computer: safely(computer), phone: safely(phone) };
}

// ---------------------------------------------------------------------------

const TAILSCALE = [
  'tailscale',
  'C:\\Program Files\\Tailscale\\tailscale.exe',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
];

async function runTailscale(args: string[]): Promise<string> {
  let last: unknown;
  for (const program of TAILSCALE) {
    try {
      return await new Promise<string>((resolve, reject) => {
        execFile(program, args, { timeout: 4000, windowsHide: true }, (error, out) =>
          error === null ? resolve(out) : reject(error),
        );
      });
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

/** Survives the dev server restarting itself after a settings change. */
interface Shared {
  server: Server | null;
  handler: Handler;
  failed: boolean;
}
const SHARED = Symbol.for('audio-teleprompter.phone-link');

export function phoneLink(): Plugin {
  return {
    name: 'audio-teleprompter-phone-link',
    apply: 'serve',
    // Scripts arriving in the outbox are not source code.
    config: () => ({ server: { watch: { ignored: ['**/.phone-link/**'] } } }),
    configureServer(server) {
      if (process.env.VITEST !== undefined) return;
      const port = Number(process.env.PHONE_LINK_PORT ?? 5210);
      const { root } = server.config;
      const world = globalThis as unknown as Record<symbol, Shared | undefined>;
      const link = createPhoneLink({
        outbox: process.env.PHONE_LINK_FOLDER ?? path.join(root, '.phone-link'),
        dist: path.join(root, 'dist'),
        port,
        tailscale: runTailscale,
        now: () => Date.now(),
        failed: () => world[SHARED]?.failed ?? true,
      });
      server.middlewares.use('/phone', (req, res) => void link.computer(req, res));

      const shared: Shared = world[SHARED] ?? { server: null, handler: link.phone, failed: false };
      world[SHARED] = shared;
      shared.handler = link.phone;
      if (shared.server !== null) return;
      const phoneServer = createServer((req, res) => void shared.handler(req, res));
      phoneServer.on('listening', () => {
        shared.failed = false;
      });
      // Usually: another copy of the app already runs. This one still works,
      // it only cannot talk to the phone.
      phoneServer.on('error', () => {
        shared.failed = true;
        shared.server = null;
      });
      shared.server = phoneServer;
      phoneServer.listen(port, '127.0.0.1');
      phoneServer.unref();
    },
  };
}
