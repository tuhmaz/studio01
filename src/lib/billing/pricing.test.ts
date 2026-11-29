import { describe, expect, it } from 'vitest';
import { addInterval, minSeats, periodPrice, upgradeCharge } from './pricing';

describe('Preise', () => {
  it('Monatlich: 45 € inkl. 4, je weiterer 6 €; netto + 19 %', () => {
    expect(periodPrice('month', 4)).toMatchObject({ netCents: 4500, vatCents: 855, grossCents: 5355, extraSeats: 0 });
    expect(periodPrice('month', 10)).toMatchObject({ netCents: 8100, vatCents: 1539, grossCents: 9639, extraSeats: 6 });
    expect(periodPrice('month', 1).netCents).toBe(4500);
  });

  it('Jährlich: 810 € inkl. 10, je weiterer 60 € = 10 Monatspreise', () => {
    expect(periodPrice('year', 10).netCents).toBe(81000);
    expect(periodPrice('year', 15).netCents).toBe(81000 + 5 * 6000);
    expect(periodPrice('year', 12).netCents).toBe(periodPrice('month', 12).netCents * 10);
  });

  it('Mindestpaket', () => {
    expect(minSeats('month', 2)).toBe(4);
    expect(minSeats('year', 13)).toBe(13);
  });

  it('Laufzeiten am Monatsende', () => {
    expect(addInterval('2026-01-31', 'month')).toBe('2026-02-28');
    expect(addInterval('2028-01-31', 'month')).toBe('2028-02-29');
    expect(addInterval('2026-11-29', 'year')).toBe('2027-11-29');
    expect(addInterval('2028-02-29', 'year')).toBe('2029-02-28');
  });

  it('Upgrade anteilig für die Resttage', () => {
    // 30-Tage-Monat, 15 Tage übrig, +2 Mitarbeiter = 12 € netto → 6 € anteilig
    const c = upgradeCharge('month', 10, 12, '2026-11-16', '2026-11-01', '2026-12-01');
    expect(c).toMatchObject({ days: 15, totalDays: 30, netCents: 600, vatCents: 114, grossCents: 714 });
    expect(upgradeCharge('month', 4, 3, '2026-11-16', '2026-11-01', '2026-12-01').netCents).toBe(0);
  });
});
