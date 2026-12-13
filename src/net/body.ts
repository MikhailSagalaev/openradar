/**
 * Bounded reads of HTTP response bodies. A broken or hostile feed must not be able to
 * fill the node's memory: the body is streamed and the read stops past the limit.
 */

/** Ten megabytes: far above any real page or feed we parse. */
export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

export class ResponseTooLargeError extends Error {
  constructor(readonly limit: number) {
    super(`Response body exceeds ${limit} bytes`);
    this.name = 'ResponseTooLargeError';
  }
}

/** The part of a fetch Response we use; global fetch and undici both fit. */
interface ReadableResponse {
  headers: { get(name: string): string | null };
  body: {
    getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> };
    cancel(): Promise<void>;
  } | null;
  text(): Promise<string>;
}

export async function readTextLimited(response: ReadableResponse, limit: number = MAX_RESPONSE_BYTES): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => {});
    throw new ResponseTooLargeError(limit);
  }
  // Test doubles and some fetch implementations have no stream; their bodies are in memory already.
  if (!response.body) return response.text();

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  const chunks: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    received += value.byteLength;
    if (received > limit) {
      await reader.cancel().catch(() => {});
      throw new ResponseTooLargeError(limit);
    }
    // Chunks are joined once: repeated concat copies the whole body on every read.
    chunks.push(decoder.decode(value, { stream: true }));
  }
  chunks.push(decoder.decode());
  return chunks.join('');
}

export async function readJsonLimited<T = unknown>(response: ReadableResponse, limit: number = MAX_RESPONSE_BYTES): Promise<T> {
  return JSON.parse(await readTextLimited(response, limit)) as T;
}

/**
 * A string that stands on its own. A piece cut out of a large body (a regex capture, a
 * substring) keeps the whole body in memory for as long as the piece lives. The addresses a
 * sitemap adapter keeps of the pages it has read are such pieces: the set held on to every
 * sitemap it had been cut from, megabytes each, until the process ran out of heap.
 */
export function ownString(value: string): string {
  return Buffer.from(value, 'utf8').toString('utf8');
}
