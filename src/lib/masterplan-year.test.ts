import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { detectPlanYear } from './masterplan-year';

const book = (sheetName: string, rows: unknown[][]) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheetName);
  return wb;
};

describe('Masterplan-Jahr', () => {
  it('aus dem Dateinamen', () => {
    expect(detectPlanYear('Masterplan_2027_v2.xlsx', book('Tabelle1', [['x']]))).toBe(2027);
  });
  it('aus dem Blattnamen', () => {
    expect(detectPlanYear('plan.xlsx', book('Tourplan 2027', [['x']]))).toBe(2027);
  });
  it('aus der Kopfzeile', () => {
    expect(detectPlanYear('plan.xlsx', book('Tabelle1', [['Masterplan 2027 – Hausmeisterservice'], ['Objekt']]))).toBe(2027);
  });
  it('mehrdeutig oder ohne Jahr → null (wird abgefragt)', () => {
    expect(detectPlanYear('plan_2026_2027.xlsx', book('Tabelle1', [['Objekt']]))).toBeNull();
    expect(detectPlanYear('plan.xlsx', book('Tabelle1', [['Objekt', 'Adresse']]))).toBeNull();
  });
});
