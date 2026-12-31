import { describe, expect, it } from 'vitest';
import { LibraryStore, createMemoryStore } from './libraryStore';
import type { OnlineScript, OnlineScripts, SyncStatus } from './scriptSync';
import { OfflineError, ScriptSync, leaveDevice, noteDeleted } from './scriptSync';
import type { TinyStore } from './takeLog';

/** The online copy, with the same version check as the database rules. */
class FakeOnline implements OnlineScripts {
  readonly docs = new Map<string, OnlineScript>();
  readonly watchers = new Set<(scripts: Map<string, OnlineScript>) => void>();
  offline = false;
  writes = 0;
  watch(onScripts: (scripts: Map<string, OnlineScript>) => void): () => void {
    this.watchers.add(onScripts);
    onScripts(new Map(this.docs));
    return () => this.watchers.delete(onScripts);
  }
  async write(id: string, script: OnlineScript) {
    await Promise.resolve();
    if (this.offline) throw new OfflineError();
    const current = this.docs.get(id) ?? null;
    if ((current?.version ?? 0) + 1 !== script.version) return { ok: false as const, current };
    this.writes++;
    this.docs.set(id, structuredClone(script));
    for (const tell of this.watchers) tell(new Map(this.docs));
    return { ok: true as const };
  }
  live() {
    return [...this.docs.values()].filter((d) => !d.deleted);
  }
}

let clock = 1000;
let ids = 0;

function device(online: FakeOnline, uid = 'me') {
  const kept = createMemoryStore();
  const memory: TinyStore = { getItem: (k) => kept.get(k), setItem: (k, v) => kept.set(k, v) };
  const library = new LibraryStore({
    storage: kept,
    now: () => ++clock,
    makeId: () => `s${++ids}`,
    setTimer: () => 0,
    clearTimer: () => undefined,
    onDelete: (id) => noteDeleted(memory, id),
  });
  const status: SyncStatus[] = [];
  const replaced: string[] = [];
  const connect = (as = uid, afresh = false): ScriptSync => {
    const sync = new ScriptSync(
      {
        uid: as,
        library,
        online,
        memory,
        now: () => ++clock,
        setTimer: () => 0,
        clearTimer: () => undefined,
        isExample: (s) => s.text === 'EXAMPLE',
        onStatus: (s) => status.push(s),
        onReplaced: (r) => replaced.push(...r),
      },
      afresh,
    );
    sync.start();
    return sync;
  };
  const texts = (): string[] => library.listScripts().map((s) => s.text).sort();
  return { library, memory, connect, status, replaced, texts };
}

/** Let both devices talk until nothing is left to say. */
async function settle(...syncs: ScriptSync[]): Promise<void> {
  for (let i = 0; i < 4; i++) for (const sync of syncs) await sync.run();
}

async function pair() {
  const online = new FakeOnline();
  const computer = device(online);
  const phone = device(online);
  const script = computer.library.createScript('Launch', 'Hello.');
  const a = computer.connect();
  const b = phone.connect();
  await settle(a, b);
  return { online, computer, phone, a, b, id: script.id };
}

describe('ScriptSync', () => {
  it('brings a script, its settings and its place to another device', async () => {
    const { online, computer, phone, a, b, id } = await pair();
    expect(phone.library.getScript(id)).toEqual(computer.library.getScript(id));
    computer.library.updateScript(id, { text: 'Hello again.', lastPosition: { chapter: 0, paragraph: 1, sentence: 2 } });
    await settle(a, b);
    expect(phone.library.getScript(id)).toMatchObject({ text: 'Hello again.', lastPosition: { paragraph: 1 } });
    expect(phone.replaced).toContain(id);
    expect(phone.status.at(-1)).toBe('saved');
    const { writes } = online;
    await settle(a, b);
    expect(online.writes).toBe(writes); // nothing changed, nothing sent
  });

  it('keeps both versions when the words were changed on both devices', async () => {
    const { online, computer, phone, a, b, id } = await pair();
    online.offline = true;
    computer.library.updateScript(id, { text: 'From the computer.' });
    phone.library.updateScript(id, { text: 'From the phone.' });
    await settle(a, b);
    expect(computer.status.at(-1)).toBe('offline');
    online.offline = false;
    await settle(a, b);
    expect(computer.texts()).toEqual(['From the computer.', 'From the phone.']);
    expect(phone.texts()).toEqual(computer.texts());
    // What is on the phone's screen was not swapped under the user.
    expect(phone.library.getScript(id)?.text).toBe('From the phone.');
    expect(online.live()).toHaveLength(2);
  });

  it('makes only one copy when the connection drops during a clash', async () => {
    const { online, computer, phone, a, b, id } = await pair();
    b.hold(true);
    phone.library.updateScript(id, { text: 'From the phone.' });
    computer.library.updateScript(id, { text: 'From the computer.' });
    await a.run();
    online.offline = true;
    b.hold(false);
    await settle(b, b);
    online.offline = false;
    await settle(b, a);
    expect(phone.texts()).toEqual(['From the computer.', 'From the phone.']);
    expect(computer.texts()).toEqual(phone.texts());
  });

  it('does not make a copy for settings or place alone', async () => {
    const { computer, phone, a, b, id } = await pair();
    const { settings } = computer.library.getScript(id)!;
    b.hold(true);
    computer.library.updateScript(id, { settings: { ...settings, speed: 1.2 } });
    phone.library.updateScript(id, { settings: { ...settings, speed: 0.8 } });
    await a.run();
    b.hold(false);
    await settle(b, a);
    expect(computer.library.listScripts()).toHaveLength(1);
    expect(computer.library.getScript(id)?.settings.speed).toBe(0.8); // the later one
  });

  it('deletes everywhere, and undo brings it back everywhere', async () => {
    const { computer, phone, a, b, id } = await pair();
    computer.library.deleteScript(id);
    await settle(a, b);
    expect(phone.texts()).toEqual([]);
    computer.library.undoDelete();
    await settle(a, b);
    expect(phone.texts()).toEqual(['Hello.']);
  });

  it('keeps a script that was edited after another device deleted it', async () => {
    const { computer, phone, a, b, id } = await pair();
    b.hold(true);
    phone.library.updateScript(id, { text: 'Still working on this.' });
    computer.library.deleteScript(id);
    await a.run();
    b.hold(false);
    await settle(b, a);
    expect(computer.texts()).toEqual(['Still working on this.']);
  });

  it('never takes a script missing from this device for a deleted one', async () => {
    const { online, computer, a, id } = await pair();
    a.stop();
    computer.library.removeSynced(id); // lost storage, say
    await settle(computer.connect());
    expect(computer.texts()).toEqual(['Hello.']);
    expect(online.live()).toHaveLength(1);
  });

  it('changes nothing while a script is being performed', async () => {
    const { computer, phone, a, b, id } = await pair();
    b.hold(true);
    computer.library.updateScript(id, { text: 'New words.' });
    await settle(a, b);
    expect(phone.library.getScript(id)?.text).toBe('Hello.');
    b.hold(false);
    await settle(b);
    expect(phone.library.getScript(id)?.text).toBe('New words.');
  });

  it('shows new words at once, even while another script is still being sent', async () => {
    const { online, computer, phone, a, b, id } = await pair();
    b.hold(true);
    computer.library.updateScript(id, { text: 'New words.' });
    await a.run();
    phone.library.createScript('Mine', 'Being sent.');
    phone.replaced.length = 0;
    let shownBeforeSending = false;
    const write = online.write.bind(online);
    online.write = (sent, script) => {
      shownBeforeSending = phone.replaced.includes(id);
      return write(sent, script);
    };
    b.hold(false);
    await settle(b);
    expect(shownBeforeSending).toBe(true);
  });

  it('does not send blank scripts, and drops the example beside real ones', async () => {
    const { online, phone, b } = await pair();
    const tablet = device(online);
    tablet.library.createScript('My first script', 'EXAMPLE');
    tablet.library.createScript('Untitled script', '');
    const c = tablet.connect();
    await settle(c, b);
    expect(tablet.texts()).toEqual(['Hello.']);
    tablet.library.createScript('Untitled script', ''); // New was pressed
    await settle(c, b);
    expect(tablet.texts()).toEqual(['', 'Hello.']);
    expect(phone.texts()).toEqual(['Hello.']);
  });

  it('takes sent scripts off the device at log out, for the next account too', async () => {
    const { online, computer, phone, a, b, id } = await pair();
    a.stop();
    const unsent = computer.library.createScript('New', 'Not sent yet.');
    expect(leaveDevice('me', computer.library, computer.memory)).toEqual([id]);
    expect(computer.library.listScripts()).toEqual([unsent]);
    await settle(b);
    expect(phone.texts()).toEqual(['Hello.']);
    await settle(computer.connect(), b);
    expect(computer.texts()).toEqual(['Hello.', 'Not sent yet.']);
    expect(online.live()).toHaveLength(2);
  });

  it('loses nothing when it cannot trust what it remembers', async () => {
    const { computer, phone, a, b, id } = await pair();
    a.stop();
    phone.library.updateScript(id, { text: 'Newer.' });
    await settle(b);
    await settle(computer.connect('me', true), b); // still holds the old words
    expect(computer.texts()).toEqual(['Hello.', 'Newer.']);
    expect(phone.texts()).toEqual(computer.texts());
  });
});
