import { afterEach, describe, expect, it } from 'vitest';
import { dayOf, dayStart } from '../src/core/time';

describe('dayOf / dayStart DST behavior', () => {
  const originalTz = process.env.TZ;

  afterEach(() => {
    if (originalTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = originalTz;
    }
  });

  it('keeps rolloverHour exact on spring-forward DST transition day', () => {
    process.env.TZ = 'America/Chicago';
    const mar7 = dayOf(new Date(2026, 2, 7, 12, 0).getTime(), 4);
    const mar8 = mar7 + 1;

    // 2026-03-08 03:30 CDT is before 4am rollover -> still Mar 7
    expect(dayOf(new Date(2026, 2, 8, 3, 30).getTime(), 4)).toBe(mar7);
    // 2026-03-08 04:00 CDT is at 4am rollover -> Mar 8
    expect(dayOf(new Date(2026, 2, 8, 4, 0).getTime(), 4)).toBe(mar8);
    // 2026-03-08 04:30 CDT is after 4am rollover -> Mar 8
    expect(dayOf(new Date(2026, 2, 8, 4, 30).getTime(), 4)).toBe(mar8);

    expect(dayOf(dayStart(mar8, 4), 4)).toBe(mar8);
    expect(dayOf(dayStart(mar8, 4) - 1, 4)).toBe(mar7);
  });

  it('keeps rolloverHour exact on fall-back DST transition day', () => {
    process.env.TZ = 'America/Chicago';
    const oct31 = dayOf(new Date(2026, 9, 31, 12, 0).getTime(), 4);
    const nov1 = oct31 + 1;

    // 2026-11-01 03:30 CST is before 4am rollover -> still Oct 31
    expect(dayOf(new Date(2026, 10, 1, 3, 30).getTime(), 4)).toBe(oct31);
    // 2026-11-01 04:00 CST is at 4am rollover -> Nov 1
    expect(dayOf(new Date(2026, 10, 1, 4, 0).getTime(), 4)).toBe(nov1);
    // 2026-11-01 04:30 CST is after 4am rollover -> Nov 1
    expect(dayOf(new Date(2026, 10, 1, 4, 30).getTime(), 4)).toBe(nov1);

    expect(dayOf(dayStart(nov1, 4), 4)).toBe(nov1);
    expect(dayOf(dayStart(nov1, 4) - 1, 4)).toBe(oct31);
  });
});
