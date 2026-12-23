import { describe, expect, it } from 'vitest';
import { isActiveFill, monthOfSheet } from './parse-excel-direct';

describe('Masterplan-Import: Monatsblätter', () => {
  it.each([
    ['Jan.', 0], ['Feb. ', 1], ['Mär.', 2], ['März', 2], ['Mar', 2], ['Apr.', 3], ['Mai', 4],
    ['Jun.', 5], ['Jul.', 6], ['Jui.', 6], ['Juli', 6], ['Aug.', 7], ['Sep.', 8], ['Sept.', 8],
    ['Okt.', 9], ['Nov.', 10], ['Dez.', 11], ['Dec', 11],
  ])('%s → %i', (name, idx) => expect(monthOfSheet(name)).toBe(idx));

  it.each(['Häufigkeit', 'Monatliche verteilung', 'Tabelle1', ''])('%s ist kein Monatsblatt', name => {
    expect(monthOfSheet(name)).toBeNull();
  });
});

describe('Masterplan-Import: Füllfarben', () => {
  it('bekannte und neue kräftige Farben sind aktiv', () => {
    for (const c of ['FF0432FF', 'FF006AFF', 'FF009051', 'FFFFC000', 'THEME_1', 'FF000000', 'FFC00000']) {
      expect(isActiveFill(c)).toBe(true);
    }
  });
  it('Hintergrund (Weiß, Hellgrau, Theme 0, keine Füllung) ist inaktiv', () => {
    for (const c of ['', 'THEME_0', 'FFFFFFFF', 'FFF2F2F2', 'FFE7E6E6']) expect(isActiveFill(c)).toBe(false);
  });
});
