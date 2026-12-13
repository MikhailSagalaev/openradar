import { describe, expect, it } from 'vitest';
import { FREEZE_GRACE_MS, createFreezeWatch } from '../src/core/memory.ts';

/**
 * A timer of the loop's own: the proxy's circuit breaker stopped counting the timeouts of a
 * frozen loop against the proxy, and needs to know when the loop stood still.
 */
describe('the freeze watch', () => {
  it('sees a standstill of the loop, and forgets it after the grace', () => {
    let now = 1_000_000;
    const watch = createFreezeWatch({ now: () => now });
    watch.tick();
    now += 500;
    watch.tick();
    // An ordinary turn of the loop.
    expect(watch.frozeJustBefore(now)).toBe(false);
    now += 26_000;
    watch.tick();
    expect(watch.frozeJustBefore(now)).toBe(true);
    expect(watch.frozeJustBefore(now + FREEZE_GRACE_MS - 1)).toBe(true);
    expect(watch.frozeJustBefore(now + FREEZE_GRACE_MS)).toBe(false);
  });

  it('is not set off by a slow turn under the freeze, nor by its very first tick', () => {
    let now = 0;
    const watch = createFreezeWatch({ now: () => now });
    now = 120_000;
    watch.tick();
    expect(watch.frozeJustBefore(now)).toBe(false);
    now += 1_900;
    watch.tick();
    expect(watch.frozeJustBefore(now)).toBe(false);
    now += 2_000;
    watch.tick();
    expect(watch.frozeJustBefore(now)).toBe(true);
  });
});
