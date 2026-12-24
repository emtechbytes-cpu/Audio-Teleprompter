/** Recorded lines, kept in this browser so filming needs nothing else open. */

export interface Clip {
  blob: Blob;
  /** Length at normal speed. */
  ms: number;
  savedAt: number;
}

export interface ClipStore {
  keys(): Promise<string[]>;
  get(key: string): Promise<Clip | undefined>;
  put(key: string, clip: Clip): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

/** One recording per voice and exact text. */
export function clipKey(voiceId: string, text: string): string {
  return `${voiceId}\n${text}`;
}

const DB_NAME = 'audio-teleprompter-audio';
const STORE = 'clips';

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Storage failed.'));
  });
}

export function createClipStore(): ClipStore {
  let opening: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    if (opening === null) {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      opening = result(request);
      // A failed open must not be remembered for ever.
      opening.catch(() => {
        opening = null;
      });
    }
    return opening;
  };
  const write = async (change: (store: IDBObjectStore) => void): Promise<void> => {
    const tx = (await open()).transaction(STORE, 'readwrite');
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Storage failed.'));
      change(tx.objectStore(STORE));
    });
  };
  const reader = async (): Promise<IDBObjectStore> =>
    (await open()).transaction(STORE, 'readonly').objectStore(STORE);

  return {
    keys: async () => (await result((await reader()).getAllKeys())).map(String),
    get: async (key) => (await result((await reader()).get(key))) as Clip | undefined,
    put: (key, clip) => write((store) => store.put(clip, key)),
    remove: (keys) => write((store) => keys.forEach((key) => store.delete(key))),
  };
}
