import { describe, expect, it } from 'vitest';
import { isFarSite, sumDeduction, travelDeductionByDay } from './travel';

describe('Fahrtabzug', () => {
  it('Fernobjekt = als remote markiert oder ab 95 km', () => {
    expect(isFarSite({ isRemote: true, distanceFromHQ: 10 })).toBe(true);
    expect(isFarSite({ distanceFromHQ: 95 })).toBe(true);
    expect(isFarSite({ distanceFromHQ: '94.9' })).toBe(false);
    expect(isFarSite({ distanceFromHQ: 60 })).toBe(false);   // früher 50-km-Grenze der App
    expect(isFarSite(null)).toBe(false);
  });

  it('höchstens 60 Min. je Tag, Tage ohne Fernobjekt ohne Abzug', () => {
    const entries = [
      { day: '2026-12-03', site: { distanceFromHQ: 60 } },
      { day: '2026-12-03', site: { distanceFromHQ: 70 } },
      { day: '2026-12-04', site: { distanceFromHQ: 120 } },
      { day: '2026-12-04', site: { isRemote: true } },
      { day: '2026-12-04', site: { distanceFromHQ: 5 } },
    ];
    const m = travelDeductionByDay(entries, e => e.day, e => e.site);
    expect([...m]).toEqual([['2026-12-04', -60]]);
    expect(sumDeduction(m)).toBe(-60);
  });
});
