/**
 * A gzip file written from JSON in parts.
 *
 * The live report is 121 MB of JSON. As one string, gzipped synchronously, it froze the whole
 * process for seconds every hour, and every request waiting for a database connection ran
 * into its five-second timeout in the same moment. In parts the compression runs off the main
 * thread, and no string longer than one record is ever held.
 */
import { createWriteStream } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

/**
 * Writes `{file}.tmp` through a gzip stream and renames it over `file`, so a reader never
 * sees a half-written snapshot. `parts` is consumed as the stream takes it, never all at once.
 */
export async function writeGzipJson(file: string, parts: () => Iterable<string>): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await pipeline(Readable.from(parts(), { objectMode: false, encoding: 'utf8' }), createGzip({ level: 6 }), createWriteStream(tmp));
  await rename(tmp, file);
}
