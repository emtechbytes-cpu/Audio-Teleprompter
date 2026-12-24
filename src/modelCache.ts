/**
 * Keeps the voice model in the browser's cache. Chrome refuses to store one
 * very large file ("Unexpected internal error" at 325 MB), so large files are
 * stored in parts. Shaped like the Web Cache API, as Transformers.js expects.
 */
export const MODEL_CACHE = 'kokoro-model';
const PART_BYTES = 64 * 1024 * 1024;
const PARTS_HEADER = 'x-parts';

export type CacheLike = Pick<Cache, 'match' | 'put'>;

const partUrl = (key: string, part: number): string => `${key}?part=${part}`;

export function createSplitCache(
  open: () => Promise<CacheLike> = () => caches.open(MODEL_CACHE),
  partBytes = PART_BYTES,
) {
  return {
    async match(key: string): Promise<Response | undefined> {
      const cache = await open();
      const head = await cache.match(key);
      const count = Number(head?.headers.get(PARTS_HEADER) ?? 0);
      if (head === undefined || count === 0) return head;
      const parts: Response[] = [];
      for (let i = 0; i < count; i++) {
        const part = await cache.match(partUrl(key, i));
        if (part === undefined) return undefined;
        parts.push(part);
      }
      let next = 0;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (next === parts.length) {
            controller.close();
            return;
          }
          controller.enqueue(new Uint8Array(await parts[next++].arrayBuffer()));
        },
      });
      return new Response(body, { headers: head.headers });
    },

    async put(key: string, response: Response): Promise<void> {
      const cache = await open();
      const bytes = await response.arrayBuffer();
      const headers = {
        'content-type': response.headers.get('content-type') ?? 'application/octet-stream',
        'content-length': String(bytes.byteLength),
      };
      if (bytes.byteLength <= partBytes) {
        await cache.put(key, new Response(bytes, { headers }));
        return;
      }
      const count = Math.ceil(bytes.byteLength / partBytes);
      for (let i = 0; i < count; i++) {
        await cache.put(
          partUrl(key, i),
          new Response(bytes.slice(i * partBytes, (i + 1) * partBytes)),
        );
      }
      // Last, so a half-stored file never counts as stored.
      await cache.put(key, new Response(null, { headers: { ...headers, [PARTS_HEADER]: String(count) } }));
    },
  };
}
