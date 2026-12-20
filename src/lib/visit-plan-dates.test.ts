import { describe, expect, it } from 'vitest';
import { addDays, easterSunday, holidayName, isDate, occurrences, suggestState, weekdayOf } from './visit-plan-dates';

const plan = (weekdays: number[], intervalWeeks = 1, startDate = '2026-12-01', endDate: string | null = null) => ({ weekdays, intervalWeeks, startDate, endDate });

describe('Termine', () => {
  it('jede Woche Montag und Donnerstag', () => {
    expect(occurrences(plan([1, 4]), '2026-12-07', '2026-12-18')).toEqual(['2026-12-07', '2026-12-10', '2026-12-14', '2026-12-17']);
  });
  it('alle zwei und vier Wochen ab der Woche des Beginns, auch über den Jahreswechsel', () => {
    expect(occurrences(plan([1], 2, '2026-12-09'), '2026-12-01', '2027-01-31')).toEqual(['2026-12-21', '2027-01-04', '2027-01-18']);
    expect(occurrences(plan([3], 4, '2026-12-09'), '2026-12-01', '2027-02-28')).toEqual(['2026-12-09', '2027-01-06', '2027-02-03']);
  });
  it('das Ergebnis hängt nicht vom abgefragten Ausschnitt ab', () => {
    const p = plan([2, 5], 2, '2026-12-03');
    const all = occurrences(p, '2026-12-01', '2027-03-31');
    const pieces = Array.from({ length: 121 }, (_, i) => addDays('2026-12-01', i)).flatMap(d => occurrences(p, d, d));
    expect(pieces).toEqual(all);
  });
  it('hält Beginn und Ende ein; Zeitumstellung verschiebt nichts', () => {
    expect(occurrences(plan([7], 1, '2027-03-21', '2027-04-04'), '2027-01-01', '2027-12-31')).toEqual(['2027-03-21', '2027-03-28', '2027-04-04']);
  });
  it('prüft Datumsangaben', () => {
    expect([isDate('2026-02-28'), isDate('2026-02-30'), isDate('28.02.2026'), isDate(null)]).toEqual([true, false, false, false]);
    expect(weekdayOf('2026-12-20')).toBe(7);
  });
});

describe('Feiertage', () => {
  it('Ostern', () => {
    expect([2024, 2025, 2026, 2027, 2038].map(easterSunday)).toEqual(['2024-03-31', '2025-04-20', '2026-04-05', '2027-03-28', '2038-04-25']);
  });
  it('unterscheiden sich zwischen Sachsen-Anhalt und Niedersachsen', () => {
    expect(holidayName('2027-01-06', 'ST')).toBe('Heilige Drei Könige');
    expect(holidayName('2027-01-06', 'NI')).toBeNull();
    for (const s of ['ST', 'NI'] as const) {
      expect(holidayName('2027-03-26', s)).toBe('Karfreitag');
      expect(holidayName('2027-05-06', s)).toBe('Christi Himmelfahrt');
      expect(holidayName('2027-05-17', s)).toBe('Pfingstmontag');
      expect(holidayName('2027-10-31', s)).toBe('Reformationstag');
      expect(holidayName('2026-12-24', s)).toBeNull();
    }
  });
  it('Buß- und Bettag nur in Sachsen', () => {
    expect([holidayName('2025-11-19', 'SN'), holidayName('2026-11-18', 'SN'), holidayName('2027-11-17', 'SN'), holidayName('2026-11-18', 'ST')])
      .toEqual(['Buß- und Bettag', 'Buß- und Bettag', 'Buß- und Bettag', null]);
  });
});

describe('Vorschlag Bundesland', () => {
  it('nur bei eindeutiger Postleitzahl', () => {
    expect(['39218', '38820', '38440', '30159', '38486', '06556', '10115', '', null].map(suggestState))
      .toEqual(['ST', 'ST', 'NI', 'NI', null, null, null, null, null]);
  });
});
