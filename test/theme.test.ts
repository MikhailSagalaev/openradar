import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DARK_TOKENS, LIGHT_TOKENS, themeStyleBlock } from '../src/server/theme.ts';
import { STYLE } from '../src/server/ui.ts';

function tokenNames(block: string): Set<string> {
  return new Set([...block.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((match) => match[1]!));
}

describe('shared design tokens', () => {
  it('defines the same keys in light and dark themes', () => {
    expect([...tokenNames(LIGHT_TOKENS)].sort()).toEqual([...tokenNames(DARK_TOKENS)].sort());
  });

  it('defines every token that the stylesheets use', () => {
    const defined = tokenNames(themeStyleBlock());
    for (const source of [STYLE, readFileSync('extension/popup.css', 'utf8')]) {
      const used = new Set([...source.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]!));
      expect([...used].filter((name) => !defined.has(name) && name !== '--accent' && name !== '--accent-ink')).toEqual([]);
    }
  });

  it('guards the dark semantic tones against an explicit light theme', () => {
    const block = themeStyleBlock();
    const darkMedia = block.match(/@media \(prefers-color-scheme: dark\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(darkMedia).toContain(':root:not([data-theme="light"])');
    expect(darkMedia).not.toMatch(/^\s{2}:root \{/m);
    for (const name of ['--ok-ink', '--warn-ink', '--bad-ink', '--danger']) {
      expect(LIGHT_TOKENS).toContain(`${name}:`);
      expect(DARK_TOKENS).toContain(`${name}:`);
    }
  });

  it('keeps readable ink tokens for text instead of decorative accents', () => {
    // #10b981 on white is 2.54:1 and #ef4444 is 3.76:1 — below WCAG AA for text.
    expect(STYLE).not.toMatch(/color:\s*var\(--(emerald|rose)\)/);
    expect(STYLE).not.toMatch(/color:\s*#(10b981|ef4444|059669|16a34a)\b/i);
    expect(STYLE).toContain('color: var(--ok-ink)');
    expect(STYLE).toContain('color: var(--bad-ink)');
  });

  it('keeps the extension popup tokens generated from the shared source', () => {
    const css = readFileSync('extension/popup.css', 'utf8');
    const begin = css.match(/\/\* BEGIN GENERATED TOKENS[^\n]*/)?.[0] ?? '';
    const end = '/* END GENERATED TOKENS */';
    const actual = css.slice(css.indexOf(begin), css.indexOf(end) + end.length);
    const expected = `${begin}
:root {
${LIGHT_TOKENS.replace(/^\n/, '').replace(/\n$/, '')}
  /* The popup uses a neutral accent instead of a colored one. */
  --accent: var(--ink);
  --accent-ink: var(--bg);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${DARK_TOKENS.replace(/^\n/, '').replace(/\n$/, '')}
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
${DARK_TOKENS.replace(/^\n/, '').replace(/\n$/, '')}
}
${end}`;
    expect(actual).toBe(expected);
    expect(css).not.toMatch(/color:\s*#(059669|dc2626)\b/i);
  });

  it('uses one wordmark asset across the site and the extension', () => {
    const site = readFileSync('assets/logo.svg', 'utf8');
    const popup = readFileSync('extension/assets/logo.svg', 'utf8');
    expect(popup).toBe(site);
    expect(readFileSync('extension/popup.css', 'utf8')).toContain('url(assets/logo.svg)');
    expect(readFileSync('extension/popup.html', 'utf8')).not.toContain('<svg class="brand-logo-svg"');
  });

  it('uses the shared token block in the standalone research embed', () => {
    const source = readFileSync('src/research/pages.ts', 'utf8');
    expect(source).toContain('${themeStyleBlock()}');
    expect(source).not.toMatch(/--ok-ink:\s*#15803d/);
    expect(themeStyleBlock()).toContain('--ok-ink: #15803d');
  });
});
