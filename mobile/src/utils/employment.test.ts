import { describe, expect, it } from 'vitest';
import { isEmployedOn } from './employment';

describe('isEmployedOn (App)', () => {
  it('Grenzen einschließlich, leer = offen', () => {
    expect(isEmployedOn({}, '2026-12-01')).toBe(true);
    expect(isEmployedOn({ contract_end: '2026-11-30' }, '2026-11-30')).toBe(true);
    expect(isEmployedOn({ contract_end: '2026-11-30T00:00:00.000Z' }, '2026-12-01')).toBe(false);
    expect(isEmployedOn({ contract_start: '2026-12-15' }, '2026-12-14')).toBe(false);
  });
});
