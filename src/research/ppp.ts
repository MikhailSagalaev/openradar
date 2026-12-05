/**
 * Purchasing-power-parity conversion factors, versioned rather than hardcoded in the
 * econometrics. The table is checked in so a report stays reproducible: no live network
 * call at build time, and the vintage used is published next to every comparison.
 */

export interface PppVintage {
  /** First day this factor applies to. */
  from: string;
  /** RUB per international $ of the consumption basket, relative to the US/WE basket. */
  factor: number;
  source: string;
  label: string;
}

/**
 * The 2026 vintage keeps the factor used by report version 3 (2.55) so historical and
 * live figures stay comparable. New vintages are appended, never edited in place.
 */
export const PPP_SERIES: readonly PppVintage[] = [
  {
    from: '2024-01-01',
    factor: 2.55,
    source: 'IMF World Economic Outlook / World Bank ICP, Russia consumption basket vs US',
    label: 'IMF/WB 2026 vintage',
  },
];

/** The factor in force on a given day; earlier days get the oldest known vintage. */
export function pppVintageOf(day: string): PppVintage {
  let current = PPP_SERIES[0]!;
  for (const entry of PPP_SERIES) {
    if (day >= entry.from) current = entry;
    else break;
  }
  return current;
}
