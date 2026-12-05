#!/usr/bin/env node

/**
 * Keeps the extension popup palette in sync with the site design tokens.
 *
 * The extension cannot import TypeScript at runtime, so its stylesheet carries a
 * generated token block. Run `pnpm sync:extension` after editing src/server/theme.ts;
 * test/theme.test.ts fails if the committed popup.css drifts from the source.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const themeSource = readFileSync(join(root, 'src/server/theme.ts'), 'utf8');

function tokenBlock(name) {
  const match = themeSource.match(new RegExp(`export const ${name} = \`([\\s\\S]*?)\`;`));
  if (!match) throw new Error(`${name} not found in src/server/theme.ts`);
  return match[1].replace(/^\n/, '').replace(/\n$/, '');
}

const light = tokenBlock('LIGHT_TOKENS');
const dark = tokenBlock('DARK_TOKENS');

/** Build the palette shared by every surface, plus the two extension-only aliases. */
export function extensionTokenCss() {
  return `/* BEGIN GENERATED TOKENS — do not edit; run pnpm sync:extension */
:root {
${light}
  /* The popup uses a neutral accent instead of a colored one. */
  --accent: var(--ink);
  --accent-ink: var(--bg);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${dark}
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
${dark}
}
/* END GENERATED TOKENS */`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cssPath = join(root, 'extension/popup.css');
  const css = readFileSync(cssPath, 'utf8');
  const begin = '/* BEGIN GENERATED TOKENS';
  const end = '/* END GENERATED TOKENS */';
  const startIndex = css.indexOf(begin);
  const endIndex = css.indexOf(end);
  if (startIndex < 0 || endIndex < 0) throw new Error('Token markers not found in extension/popup.css');
  const updated = css.slice(0, startIndex) + extensionTokenCss() + css.slice(endIndex + end.length);
  writeFileSync(cssPath, updated);
  console.log('extension/popup.css tokens synced with src/server/theme.ts');
}
