/**
 * Single source of truth for the openradar design tokens.
 *
 * The site CSS, the standalone research embed and the extension must agree on the
 * palette. Import these strings instead of copying hex values between stylesheets.
 * Decorative accents (--emerald, --rose, --amber) are for dots, chart strokes and
 * fills; readable text uses the semantic *-ink tokens, which have a much higher
 * contrast ratio against both surfaces.
 */

/** Light-theme values. Also the fallback when no theme preference is set. */
export const LIGHT_TOKENS = `
  --bg: #ffffff;
  --surface: #fafafa;
  --surface-hover: #f4f4f5;
  --ink: #09090b;
  --muted: #71717a;
  --line: #e4e4e7;
  --line-strong: #d4d4d8;
  --soft: #f4f4f5;
  /* Decorative accents only: never use these as body text. */
  --emerald: #10b981;
  --rose: #ef4444;
  --amber: #f59e0b;
  --info: #3b82f6;
  --dot-muted: #a1a1aa;
  /* Readable semantic text, surfaces and borders. */
  --ok-ink: #15803d;
  --ok-soft: rgba(34, 197, 94, .12);
  --ok-line: rgba(34, 197, 94, .38);
  --warn-ink: #b45309;
  --warn-soft: rgba(245, 158, 11, .14);
  --warn-line: rgba(245, 158, 11, .42);
  --bad-ink: #dc2626;
  --bad-soft: rgba(239, 68, 68, .10);
  --bad-line: rgba(239, 68, 68, .38);
  --danger: var(--bad-ink);
  /* Elevation and overlays. */
  --shadow-xs: 0 2px 4px rgba(0, 0, 0, .04);
  --shadow-sm: 0 2px 6px rgba(0, 0, 0, .05);
  --shadow-md: 0 10px 30px rgba(0, 0, 0, .12);
  --shadow-pop: 0 4px 14px rgba(0, 0, 0, .18);
  --shadow-dialog: 0 16px 40px rgba(0, 0, 0, .22);
  --backdrop: rgba(0, 0, 0, .45);
  /* QR codes must stay scannable in every theme. */
  --qr-bg: #ffffff;
  /* Form controls: one height, pill corners like the buttons, a soft grey ring on focus. */
  --control-h: 36px;
  --control-radius: 9999px;
  --focus-ring: 0 0 0 3px rgba(113, 113, 122, .22);
`;

/** Dark-theme values, applied for the system preference and for an explicit choice. */
export const DARK_TOKENS = `
  --bg: #09090b;
  --surface: #121215;
  --surface-hover: #1c1c22;
  --ink: #f4f4f5;
  --muted: #a1a1aa;
  --line: #27272a;
  --line-strong: #3f3f46;
  --soft: #18181b;
  --emerald: #34d399;
  --rose: #f87171;
  --amber: #fbbf24;
  --info: #60a5fa;
  --dot-muted: #71717a;
  --ok-ink: #4ade80;
  --ok-soft: rgba(52, 211, 153, .14);
  --ok-line: rgba(52, 211, 153, .40);
  --warn-ink: #fbbf24;
  --warn-soft: rgba(251, 191, 36, .14);
  --warn-line: rgba(251, 191, 36, .42);
  --bad-ink: #f87171;
  --bad-soft: rgba(248, 113, 113, .13);
  --bad-line: rgba(248, 113, 113, .40);
  --danger: var(--bad-ink);
  --shadow-xs: 0 2px 4px rgba(0, 0, 0, .30);
  --shadow-sm: 0 2px 6px rgba(0, 0, 0, .36);
  --shadow-md: 0 10px 30px rgba(0, 0, 0, .50);
  --shadow-pop: 0 4px 14px rgba(0, 0, 0, .60);
  --shadow-dialog: 0 16px 40px rgba(0, 0, 0, .66);
  --backdrop: rgba(0, 0, 0, .62);
  --qr-bg: #ffffff;
  /* Control metrics do not change between themes but stay in both blocks for parity. */
  --control-h: 36px;
  --control-radius: 9999px;
  --focus-ring: 0 0 0 3px rgba(113, 113, 122, 0.22);
`;

/**
 * Complete :root blocks for a stylesheet. The system-preference rule deliberately
 * excludes an explicit light choice so a visitor can override their OS setting.
 * Every semantic token follows the same guard — a previous version left the
 * --ok/--warn/--bad family unguarded, which produced light-green text on a light
 * background when the OS was dark and the visitor selected light.
 */
export function themeStyleBlock(): string {
  return `:root {
${LIGHT_TOKENS}
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${DARK_TOKENS}
  }
}
:root[data-theme="light"] {
  color-scheme: light;
}
:root[data-theme="dark"] {
  color-scheme: dark;
${DARK_TOKENS}
}`;
}
