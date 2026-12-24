import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPhoneLink } from '../phone-link';
import type { Clip, ClipStore } from './clipStore';
import { clipKey } from './clipStore';
import { DEFAULT_SETTINGS } from './engine';
import { LibraryStore, createMemoryStore } from './libraryStore';
import { PhoneInbox } from './phoneInbox';
import type { PhonePackage } from './phonePackage';
import { packForPhone, unpackOnPhone } from './phonePackage';
import { qrCode } from './qr';
import { writeWav } from './wav';

const VOICE = 'voicestudio:abc';
const NAME = 'my-computer.tail0000.ts.net';

function packageOf(text: string, patch: Partial<PhonePackage['script']> = {}): PhonePackage {
  const lines = text.split('\n');
  return {
    script: { id: 's-1', name: 'My talk', text, settings: { ...DEFAULT_SETTINGS, voiceId: VOICE }, ...patch },
    voiceName: 'Ada',
    clips: lines.map((line, i) => ({
      text: line,
      ms: 100 * (i + 1),
      blob: new Blob([writeWav(new Float32Array(2400 * (i + 1)).fill(0.1 * (i + 1)), 24000)]),
    })),
  };
}

describe('the package', () => {
  it('comes out as it went in, accents and all', async () => {
    const sent = packageOf('Déjà vu — 你好\nA second line');
    const got = unpackOnPhone(await packForPhone(sent).arrayBuffer());
    expect(got.script).toEqual(sent.script);
    expect(got.voiceName).toBe('Ada');
    expect(got.clips.map(({ text, ms }) => ({ text, ms }))).toEqual(
      sent.clips.map(({ text, ms }) => ({ text, ms })),
    );
    for (const [i, clip] of got.clips.entries()) {
      expect(new Uint8Array(await clip.blob.arrayBuffer())).toEqual(
        new Uint8Array(await sent.clips[i].blob.arrayBuffer()),
      );
    }
  });

  it('refuses a file that is cut short, padded or something else', async () => {
    const whole = await packForPhone(packageOf('One\nTwo')).arrayBuffer();
    expect(() => unpackOnPhone(whole.slice(0, -10))).toThrow('one piece');
    expect(() => unpackOnPhone(whole.slice(0, 40))).toThrow('one piece');
    expect(() => unpackOnPhone(new Uint8Array([...new Uint8Array(whole), 0]).buffer)).toThrow('one piece');
    expect(() => unpackOnPhone(new TextEncoder().encode('<!doctype html>').buffer as ArrayBuffer)).toThrow(
      'different version',
    );
  });
});

describe('the link', () => {
  let folder: string;
  let computer: Server;
  let phone: Server;
  let shared: string;
  let now: number;

  const portOf = (server: Server): number => (server.address() as AddressInfo).port;

  function call(
    server: Server,
    url: string,
    options: { method?: string; headers?: Record<string, string>; body?: Uint8Array } = {},
  ): Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }> {
    return new Promise((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port: portOf(server), path: url, method: options.method, headers: options.headers },
        (res) => {
          const parts: Buffer[] = [];
          res.on('data', (part: Buffer) => parts.push(part));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) }),
          );
        },
      );
      req.on('error', reject);
      req.end(options.body);
    });
  }
  const json = (body: Buffer): Record<string, never> => JSON.parse(body.toString()) as Record<string, never>;
  const send = async (pack: PhonePackage, origin = `http://localhost:${portOf(computer)}`) =>
    call(computer, '/send', {
      method: 'POST',
      headers: { host: `localhost:${portOf(computer)}`, origin },
      body: new Uint8Array(await packForPhone(pack).arrayBuffer()),
    });

  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'phone-link-'));
    await mkdir(path.join(folder, 'dist', 'assets'), { recursive: true });
    await writeFile(path.join(folder, 'dist', 'index.html'), '<title>app</title>');
    await writeFile(path.join(folder, 'dist', 'assets', 'a-1.js'), 'let a');
    await writeFile(path.join(folder, 'secret.txt'), 'secret');
    now = 1000;
    computer = createServer((req, res) => void link.computer(req, res));
    phone = createServer((req, res) => void link.phone(req, res));
    await Promise.all(
      [computer, phone].map((s) => new Promise<void>((done) => s.listen(0, '127.0.0.1', done))),
    );
    shared = JSON.stringify({
      Web: {
        [`${NAME}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:9' } } },
        [`${NAME}:10443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${portOf(phone)}` } } },
      },
    });
    const link = createPhoneLink({
      outbox: path.join(folder, 'outbox'),
      dist: path.join(folder, 'dist'),
      port: portOf(phone),
      tailscale: async () => shared,
      now: () => (now += 1),
      failed: () => false,
    });
  });
  afterEach(async () => {
    computer.close();
    phone.close();
    await rm(folder, { recursive: true, force: true });
  });

  it('carries a script from the computer to the phone, and says when it got there', async () => {
    expect((await send(packageOf('One\nTwo'))).status).toBe(200);
    const list = json((await call(phone, '/phone/scripts', { headers: { host: `${NAME}:10443` } })).body);
    const [waiting] = list.scripts as Array<{ key: string; id: string }>;
    expect(waiting.id).toBe('s-1');
    let info = json((await call(computer, '/link', { headers: { host: 'localhost' } })).body);
    expect(info.url).toBe(`https://${NAME}:10443/`);
    expect((info.sent as Record<string, { receivedAt: unknown }>)['s-1'].receivedAt).toBeNull();

    const got = await call(phone, `/phone/scripts/${waiting.key}`);
    expect(unpackOnPhone(new Uint8Array(got.body).buffer).clips).toHaveLength(2);
    info = json((await call(computer, '/link', { headers: { host: 'localhost' } })).body);
    expect((info.sent as Record<string, { receivedAt: unknown }>)['s-1'].receivedAt).toBeGreaterThan(0);
  });

  it('gives the phone the app, freshly checked, and nothing outside it', async () => {
    const page = await call(phone, '/');
    expect(page.body.toString()).toContain('app');
    expect(page.headers['cache-control']).toBe('no-cache');
    expect((await call(phone, '/assets/a-1.js')).headers['cache-control']).toContain('immutable');
    for (const url of [
      '/../secret.txt',
      '/%2e%2e/secret.txt',
      '/..%2fsecret.txt',
      '/..%5csecret.txt',
      '/assets/../../secret.txt',
      '/outbox',
      '/phone',
      '/phone/other',
      '/phone/scripts/../../secret.txt',
      `/phone/scripts/${'0'.repeat(32)}`,
      '/missing.js',
    ]) {
      const got = await call(phone, url);
      expect([url, got.status]).toEqual([url, 404]);
      expect(got.body.toString()).not.toContain('secret');
    }
    expect((await call(phone, '/%zz')).status).toBe(400);
  });

  it('cannot be written to by the phone, or read under another name', async () => {
    expect((await call(phone, '/phone/send', { method: 'POST' })).status).toBe(405);
    expect((await call(phone, '/phone/scripts', { headers: { host: 'evil.example' } })).status).toBe(403);
    expect((await call(computer, '/link', { headers: { host: NAME } })).status).toBe(403);
  });

  it('accepts scripts only from the app’s own page, and only real ones', async () => {
    expect((await send(packageOf('One'), 'https://evil.example')).status).toBe(403);
    const junk = await call(computer, '/send', {
      method: 'POST',
      headers: { host: 'localhost', origin: 'http://localhost' },
      body: new TextEncoder().encode('not a package at all'),
    });
    expect(junk.status).toBe(400);
    expect((await readdir(path.join(folder, 'outbox'))).length).toBe(0);
  });

  it('keeps the newest twenty', async () => {
    for (let i = 0; i < 23; i++) await send(packageOf('One', { id: `s-${i}` }));
    const files = await readdir(path.join(folder, 'outbox'));
    expect(files.filter((f) => f.endsWith('.atp'))).toHaveLength(20);
    const list = json((await call(phone, '/phone/scripts')).body);
    expect((list.scripts as Array<{ id: string }>)[0].id).toBe('s-22');
  });

  it('says what is missing when the phone cannot be reached', async () => {
    shared = JSON.stringify({});
    let info = json((await call(computer, '/link', { headers: { host: 'localhost' } })).body);
    expect(info).toMatchObject({ url: null, problem: 'not-shared' });
    now += 60_000;
    shared = 'not json';
    info = json((await call(computer, '/link', { headers: { host: 'localhost' } })).body);
    expect(info).toMatchObject({ url: null, problem: 'no-tailscale' });
    await rm(path.join(folder, 'dist'), { recursive: true });
    info = json((await call(computer, '/link', { headers: { host: 'localhost' } })).body);
    expect(info).toMatchObject({ problem: 'not-built' });
  });
});

describe('the inbox on the phone', () => {
  function phoneWith(packs: Array<{ sentAt: number; pack: PhonePackage }>) {
    const map = new Map<string, Clip>();
    const clips: ClipStore = {
      keys: async () => [...map.keys()],
      get: async (key) => map.get(key),
      put: async (key, clip) => void map.set(key, clip),
      remove: async (keys) => keys.forEach((key) => map.delete(key)),
    };
    let ids = 0;
    const library = new LibraryStore({
      storage: createMemoryStore(),
      makeId: () => `phone-${++ids}`,
      setTimer: () => 0,
      clearTimer: () => undefined,
    });
    const data = new Map<string, string>();
    const memory = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    };
    const calls: string[] = [];
    const inbox = new PhoneInbox({
      clips,
      library,
      memory,
      now: () => 5,
      get: async (url) => {
        calls.push(url);
        if (url === 'phone/scripts') {
          return Response.json({
            scripts: packs.map(({ sentAt, pack }, i) => ({ key: `k${i}`, id: pack.script.id, sentAt })),
          });
        }
        return new Response(packForPhone(packs[Number(url.slice(-1))].pack));
      },
    });
    return { inbox, library, map, calls };
  }

  it('keeps the script and its recordings, once', async () => {
    const { inbox, library, map, calls } = phoneWith([{ sentAt: 10, pack: packageOf('One\nTwo') }]);
    const arrival = await inbox.check();
    expect(arrival?.script.text).toBe('One\nTwo');
    expect(arrival?.voice).toEqual({ voiceId: VOICE, name: 'Ada' });
    expect([...map.keys()]).toEqual([clipKey(VOICE, 'One'), clipKey(VOICE, 'Two')]);
    expect(library.getScript('s-1')?.name).toBe('My talk');
    expect(await inbox.check()).toBeNull();
    expect(calls.filter((c) => c !== 'phone/scripts')).toHaveLength(1);
  });

  it('replaces an older version, but keeps what was edited on the phone', async () => {
    const packs = [{ sentAt: 10, pack: packageOf('One') }];
    const { inbox, library } = phoneWith(packs);
    await inbox.check();
    packs[0] = { sentAt: 20, pack: packageOf('One, better') };
    await inbox.check();
    expect(library.listScripts().map((s) => s.text)).toEqual(['One, better']);

    library.updateScript('s-1', { text: 'My own words' });
    packs[0] = { sentAt: 30, pack: packageOf('One, best') };
    await inbox.check();
    expect(library.listScripts().map((s) => [s.name, s.text])).toEqual([
      ['My talk', 'One, best'],
      ['My talk (edited on this phone)', 'My own words'],
    ]);
  });

  it('keeps the place only while the text is the same', async () => {
    const packs = [{ sentAt: 10, pack: packageOf('One') }];
    const { inbox, library } = phoneWith(packs);
    await inbox.check();
    const lastPosition = { chapter: 0, paragraph: 0, sentence: 0 };
    library.updateScript('s-1', { lastPosition });
    packs[0] = { sentAt: 20, pack: packageOf('One') };
    expect((await inbox.check())?.script.lastPosition).toEqual(lastPosition);
    packs[0] = { sentAt: 30, pack: packageOf('Two') };
    expect((await inbox.check())?.script.lastPosition).toBeNull();
  });

  it('is quiet when the computer is away or the address answers with a page', async () => {
    const { library } = phoneWith([]);
    const base = { clips: {} as ClipStore, library, now: () => 1 };
    const memory = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
    const off = new PhoneInbox({ ...base, memory, get: () => Promise.reject(new TypeError('offline')) });
    expect(await off.check()).toBeNull();
    const page = new PhoneInbox({
      ...base,
      memory,
      get: async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }),
    });
    expect(await page.check()).toBeNull();
  });

  it('reports a broken delivery once, not every five seconds', async () => {
    const { inbox, calls } = phoneWith([
      { sentAt: 10, pack: { ...packageOf('One'), clips: [{ text: 'One', ms: 1, blob: new Blob(['x']) }] } },
    ]);
    await expect(inbox.check()).rejects.toThrow('one piece');
    expect(await inbox.check()).toBeNull();
    expect(calls).toEqual(['phone/scripts', 'phone/scripts/k0', 'phone/scripts']);
  });
});

describe('qrCode', () => {
  // Checked with OpenCV's QR reader when written; this guards the shape.
  it('makes a square with three corner marks, or null when the text is too long', () => {
    const grid = qrCode('https://desktop-example.tail0000.ts.net:10443/');
    expect(grid).toHaveLength(29);
    const corner = (r: number, c: number): string =>
      Array.from({ length: 7 }, (_, i) => (grid?.[r][c + i] ? '#' : '.')).join('');
    expect([corner(0, 0), corner(0, 22), corner(22, 0)]).toEqual(Array(3).fill('#######'));
    expect([corner(1, 0), corner(1, 22), corner(23, 0)]).toEqual(Array(3).fill('#.....#'));
    expect(qrCode('x'.repeat(107))).toBeNull();
    expect(qrCode('x'.repeat(106))).toHaveLength(37);
  });
});
