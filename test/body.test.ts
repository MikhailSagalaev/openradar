import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ownString, readTextLimited } from '../src/net/body.ts';

/** A body that arrives in pieces, as a fetch Response hands it over. */
const response = (pieces: string[], declared?: number): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        for (const piece of pieces) controller.enqueue(encoder.encode(piece));
        controller.close();
      },
    }),
    { headers: declared === undefined ? {} : { 'content-length': String(declared) } },
  );

describe('a bounded read of a body', () => {
  it('reads the pieces into one text, a character split between two pieces included', async () => {
    await expect(readTextLimited(response(['<feed><item>Разра', 'ботчик</item></fe', 'ed>']))).resolves.toBe('<feed><item>Разработчик</item></feed>');
  });

  it('stops at the limit and says so', async () => {
    await expect(readTextLimited(response(['a'.repeat(20), 'b'.repeat(20), 'c'.repeat(20)]), 30)).rejects.toThrow('exceeds 30 bytes');
    await expect(readTextLimited(response(['a'.repeat(20), 'b'.repeat(10)]), 30)).resolves.toBe('a'.repeat(20) + 'b'.repeat(10));
  });

  it('does not read a body that says it is too large', async () => {
    await expect(readTextLimited(response(['a'.repeat(20)], 100), 50)).rejects.toThrow('exceeds 50 bytes');
  });
});

describe('a string that stands on its own', () => {
  it('is the same text, with what cannot be encoded replaced', () => {
    expect(ownString('Вакансия разработчика')).toBe('Вакансия разработчика');
    expect(ownString('Разра\u{d83d}чик')).toBe('Разра\u{fffd}чик');
  });

  // Measured in a process of its own, on an empty stack: inside a test runner the collector
  // still finds references on the stack, and they keep the page whatever the string is.
  it('does not keep the page it was cut out of', () => {
    const script = [
      'const { ownString } = await import(process.argv[1]);',
      "const cut = (mb) => new RegExp('<loc>(https://jobs\\.example/vacancies/[^<]+)</loc>').exec(",
      "  '<urlset><url><loc>https://jobs.example/vacancies/38781301?from=sitemap</loc></url>' +",
      "  '<url><loc>https://jobs.example/old</loc></url>'.repeat((mb * 1048576) / 43) + '</urlset>')[1];",
      'const used = () => { global.gc(); global.gc(); return process.memoryUsage().heapUsed; };',
      'const before = used();',
      'const view = cut(48);',
      'const copy = ownString(cut(48));',
      "/x/.exec('x'); // the isolate keeps the subject of the last match until the next one",
      'const grown = used() - before;',
      "process.stdout.write(JSON.stringify({ grown, same: copy === view, view }));",
    ].join('\n');
    const out = execFileSync(
      process.execPath,
      ['--expose-gc', '--experimental-transform-types', '--input-type=module', '-e', script, new URL('../src/net/body.ts', import.meta.url).href],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const { grown, same, view } = JSON.parse(out) as { grown: number; same: boolean; view: string };
    expect(view).toBe('https://jobs.example/vacancies/38781301?from=sitemap');
    expect(same).toBe(true);
    const sitemap = 48 * 1048576;
    // On production the sitemap adapter kept the addresses of the pages it had read, and with
    // them every sitemap they had been cut from: megabytes per poll, for the life of the process,
    // until the process ran out of heap twice a day. The view keeps its sitemap, the copy does
    // not: one sitemap stays. Should a view stop keeping its page, the lower bound fails and the
    // copy is no longer needed.
    expect(grown).toBeGreaterThan(sitemap * 0.7);
    expect(grown).toBeLessThan(sitemap * 1.4);
  });
});
