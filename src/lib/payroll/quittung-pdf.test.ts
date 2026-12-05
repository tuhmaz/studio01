import { describe, expect, it } from 'vitest';
import { betragInWorten, zahlInWorten } from './quittung-pdf';

describe('Betrag in Worten', () => {
  it.each([
    [1, 'eins'], [16, 'sechzehn'], [21, 'einundzwanzig'], [100, 'einhundert'], [101, 'einhunderteins'],
    [289, 'zweihundertneunundachtzig'], [603, 'sechshundertdrei'], [1000, 'eintausend'],
    [1517, 'eintausendfünfhundertsiebzehn'], [12345, 'zwölftausenddreihundertfünfundvierzig'],
  ])('%i → %s', (n, w) => expect(zahlInWorten(n)).toBe(w));

  it('mit Cent', () => {
    expect(betragInWorten(289.2)).toBe('zweihundertneunundachtzig Euro 20/100');
    expect(betragInWorten(603)).toBe('sechshundertdrei Euro 00/100');
  });
});
