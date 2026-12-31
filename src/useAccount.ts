/** Logging in, and keeping scripts in step while logged in. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Person } from './cloud';
import type { StoredScript } from './library';
import { DEFAULT_LIBRARY_KEY } from './libraryStore';
import type { LibraryStore } from './libraryStore';
import type { SyncStatus } from './scriptSync';
import { ScriptSync, leaveDevice } from './scriptSync';
import type { TinyStore } from './takeLog';

/** Who was last logged in here: their scripts may be on this device. */
const PERSON_KEY = 'audio-teleprompter.account';
const LOCK = 'audio-teleprompter.sync';
const LAST_SEND_MS = 6000;

type Cloud = typeof import('./cloud');

export interface AccountState {
  /** 'unknown' until Firebase has answered. */
  login: 'out' | 'unknown' | 'in';
  email: string;
  /** False for a Google account that cannot log in where Google is not offered. */
  hasPassword: boolean;
  sync: SyncStatus;
  /** Something went wrong with logging in or out. */
  problem: string | null;
  /** Something went right that cannot be seen otherwise. */
  note: string | null;
  busy: boolean;
}

export interface AccountActions {
  /** Get ready to log in: the account panel was opened. */
  prepare(): void;
  logIn(email: string, password: string): void;
  createAccount(email: string, password: string): void;
  logInWithGoogle(): void;
  resetPassword(email: string): void;
  addPassword(password: string): void;
  logOut(): void;
}

export interface UseAccountOptions {
  library: LibraryStore;
  memory: TinyStore;
  /** A script is being performed: nothing may change under it. */
  held: boolean;
  isExample(script: StoredScript): boolean;
  onReplaced(ids: string[]): void;
}

export function useAccount(options: UseAccountOptions) {
  const { library, memory, held } = options;
  const latest = useRef(options);
  latest.current = options;
  const cloudRef = useRef<Promise<Cloud> | null>(null);
  const syncRef = useRef<ScriptSync | null>(null);
  /** Another tab saved something this tab did not take in. */
  const missedRef = useRef(false);
  const [wanted, setWanted] = useState(() => (memory.getItem(PERSON_KEY) ?? '') !== '');
  const [person, setPerson] = useState<Person | null>(null);
  const [state, setState] = useState<Omit<AccountState, 'email' | 'hasPassword'>>({
    login: wanted ? 'unknown' : 'out',
    sync: 'syncing',
    problem: null,
    note: null,
    busy: false,
  });
  const change = useCallback((patch: Partial<AccountState>) => setState((old) => ({ ...old, ...patch })), []);

  const cloud = useCallback((): Promise<Cloud> => {
    cloudRef.current ??= import('./cloud').catch((error: unknown) => {
      cloudRef.current = null;
      throw error;
    });
    return cloudRef.current;
  }, []);

  // Who is logged in.
  useEffect(() => {
    if (!wanted) return;
    let stop = (): void => undefined;
    let gone = false;
    const watch = (): void => {
      cloud().then(
        ({ watchPerson }) => {
          if (gone) return;
          stop();
          stop = watchPerson((found) => {
            if (found !== null) {
              const before = memory.getItem(PERSON_KEY) ?? '';
              if (before !== '' && before !== found.uid) {
                // Somebody else's scripts do not belong in this account.
                latest.current.onReplaced(leaveDevice(before, library, memory));
              }
              memory.setItem(PERSON_KEY, found.uid);
            }
            setPerson(found);
            change({ login: found === null ? 'out' : 'in', busy: false, sync: 'syncing' });
          });
        },
        () => change({ login: 'out', problem: 'There is no connection. Check the internet, then try again.' }),
      );
    };
    watch();
    const online = (): void => {
      if (cloudRef.current === null) watch();
    };
    window.addEventListener('online', online);
    return () => {
      gone = true;
      stop();
      window.removeEventListener('online', online);
    };
  }, [change, cloud, library, memory, wanted]);

  // Keep the scripts in step. One tab does it for all of them.
  const uid = person?.uid;
  useEffect(() => {
    if (uid === undefined) return;
    let end = (): void => undefined;
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    let gone = false;
    const run = async (afresh: boolean): Promise<void> => {
      const { onlineScripts } = await cloud();
      if (gone) return;
      const sync = new ScriptSync(
        {
          uid,
          library,
          memory,
          online: onlineScripts(uid),
          now: () => Date.now(),
          setTimer: (fn, ms) => window.setTimeout(fn, ms),
          clearTimer: (id) => window.clearTimeout(id as number),
          isExample: (script) => latest.current.isExample(script),
          onStatus: (status) => change({ sync: status }),
          onReplaced: (ids) => latest.current.onReplaced(ids),
        },
        afresh,
      );
      sync.hold(latest.current.held);
      syncRef.current = sync;
      sync.start();
      const again = (): void => void sync.run();
      const hide = (): void => {
        // The app may not come back: send what is waiting.
        if (document.visibilityState === 'hidden') again();
      };
      window.addEventListener('online', again);
      document.addEventListener('visibilitychange', hide);
      await ended;
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', hide);
      sync.stop();
      if (syncRef.current === sync) syncRef.current = null;
    };
    const { locks } = navigator;
    if (locks === undefined) void run(false);
    else {
      const abort = new AbortController();
      void ended.then(() => abort.abort());
      void locks
        .request(LOCK, { ifAvailable: true }, async (lock) => {
          if (lock === null) return false;
          await run(false);
          return true;
        })
        .then(async (ran) => {
          if (ran || gone) return;
          change({ sync: 'saved' });
          await locks.request(LOCK, { signal: abort.signal }, () => run(missedRef.current));
        })
        .catch(() => undefined);
    }
    return () => {
      gone = true;
      end();
    };
  }, [change, cloud, library, memory, uid]);

  useEffect(() => syncRef.current?.hold(held), [held]);

  // Another tab saved the scripts: show its version here too.
  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== DEFAULT_LIBRARY_KEY) return;
      const before = library.listScripts().map((s) => s.id);
      if (latest.current.held || !library.reload()) missedRef.current = true;
      else latest.current.onReplaced([...before, ...library.listScripts().map((s) => s.id)]);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [library]);

  const attempt = (work: (cloud: Cloud) => Promise<void>, note: string | null = null): void => {
    change({ busy: true, problem: null, note: null });
    void (async () => {
      let ready: Cloud;
      try {
        ready = await cloud();
      } catch {
        change({ busy: false, problem: 'There is no connection. Check the internet, then try again.' });
        return;
      }
      try {
        await work(ready);
        change({ busy: false, note });
      } catch (error) {
        change({ busy: false, problem: ready.loginProblem(error) });
      }
    })();
  };

  const actions: AccountActions = {
    prepare: () => {
      change({ problem: null, note: null });
      setWanted(true);
    },
    logIn: (email, password) => attempt((c) => c.logIn(email, password)),
    createAccount: (email, password) => attempt((c) => c.createAccount(email, password)),
    logInWithGoogle: () => attempt((c) => c.logInWithGoogle()),
    resetPassword: (email) =>
      attempt((c) => c.resetPassword(email), 'If there is an account with that email, a link to set a new password is on its way.'),
    addPassword: (password) =>
      attempt(async (c) => {
        await c.addPassword(password);
        setPerson((old) => old && { ...old, hasPassword: true });
      }, 'Your password is set. On your phone, log in with this email and that password.'),
    logOut: () =>
      attempt(async (c) => {
        const sync = syncRef.current;
        if (sync !== null) {
          await Promise.race([sync.run(), new Promise((resolve) => window.setTimeout(resolve, LAST_SEND_MS))]);
          // Before anything is removed here, so that nothing is removed online.
          sync.stop();
        }
        await c.logOut();
        if (uid !== undefined) latest.current.onReplaced(leaveDevice(uid, library, memory));
        memory.setItem(PERSON_KEY, '');
      }),
  };

  return {
    state: { ...state, email: person?.email ?? '', hasPassword: person?.hasPassword ?? true } satisfies AccountState,
    actions,
    /** A script changed here. */
    changed: useCallback((): void => syncRef.current?.localChanged(), []),
  };
}
