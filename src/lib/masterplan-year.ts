/**
 * Jahr eines geladenen Masterplans erkennen (Objekte-Seite).
 */
import * as XLSX from 'xlsx';

/** Jahr eines Masterplans: „2027“ in Dateiname, Blattnamen oder den ersten Zeilen (z. B. „Masterplan 2027“). */
export function detectPlanYear(fileName: string, workbook: XLSX.WorkBook): number | null {
  const pick = (text: string) => {
    const years = [...text.matchAll(/(?:^|\D)(20\d{2})(?!\d)/g)].map(m => Number(m[1]));
    const unique = [...new Set(years)];
    return unique.length === 1 ? unique[0] : null; // mehrdeutig → nachfragen
  };
  const fromName = pick(fileName);
  if (fromName) return fromName;
  const fromSheets = pick(workbook.SheetNames.join(' '));
  if (fromSheets) return fromSheets;
  const first = workbook.Sheets[workbook.SheetNames[0]];
  if (first) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(first, { header: 1, range: 0, blankrows: false }).slice(0, 5);
    const head = rows.flat().filter(v => typeof v === 'string').join(' ');
    const m = /masterplan\D{0,5}(20\d{2})/i.exec(head);
    if (m) return Number(m[1]);
  }
  return null;
}

/** Jahr abfragen; Vorschlag ab Oktober das Folgejahr. */
export function askPlanYear(): number | null {
  const now = new Date();
  const suggestion = now.getMonth() >= 9 ? now.getFullYear() + 1 : now.getFullYear();
  const answer = window.prompt('Für welches Jahr gilt dieser Masterplan?', String(suggestion));
  if (answer == null) return null;
  const year = Number(answer.trim());
  return Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : null;
}
