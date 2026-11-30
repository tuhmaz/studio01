/**
 * @fileOverview Gemeinsame Konstanten, Typen und Hilfsfunktionen für die Tourplan-Analyse.
 * Optimiert für die Erkennung von Häufigkeiten (z.B. 4xJ, 1xW) und Monats-Markierungen.
 */

export const GERMAN_MONTHS = [
  'Jan.', 'Feb. ', 'Mär.', 'Apr.', 'Mai', 'Jun.',
  'Jul.', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.'
] as const;
export type GermanMonth = typeof GERMAN_MONTHS[number];

export const SERVICE_CODES = [
  'AR_Oeffen',        // Außengehwege (Blau)
  'AR_Hof',           // Hofbereich (Blau)
  'Gullis',           // Gullis (Schwarz)
  'Ablaufrinnen',     // Ablaufrinnen (Schwarz)
  'AR_Laub',          // Laub (Gelb)
  'Rasen_Fl1',        // Rasen 01 (Grün)
  'Rasen_Fl2',        // Rasen 02 (Grün)
  'Gittersteine',     // Gitterst. (Grün)
  'Gartenpflege',     // VEG Pflege (Rot)
  'Baeume_Pruefen',   // Bäumeprüf. (Braun)
  'VEG_Laub'          // Laub (Gelb)
] as const;
export type ServiceCode = typeof SERVICE_CODES[number];

export interface ServiceDetail {
  /** True, wenn eine Markierung oder Frequenz vorhanden ist. */
  isActive: boolean;
  /** Frequenz-Angabe, z. B. „4 X Jähr.“ */
  frequency: string | null;
  annualCount: number | null;
  /** Monate, in denen die Leistung erbracht wird. */
  months: string[];
}

export interface JobSiteFromPlan {
  id: string;
  region: 'LR-39' | 'LR-38';
  city: string;
  postalCode?: string;
  address: string;
  name: string;
  /** True, wenn > 95 km entfernt. */
  isRemote: boolean;
  services: Record<string, ServiceDetail>;
}

export interface ParseExcelPlanOutput {
  sites: JobSiteFromPlan[];
}

export function normalizeMonth(m: string): GermanMonth | null {
  if (!m) return null;
  const cleaned = m.trim().toLowerCase();
  for (const month of GERMAN_MONTHS) {
    if (month.toLowerCase().startsWith(cleaned.substring(0, 3))) {
      return month;
    }
  }
  return null;
}

export function calculateAnnualCount(freq: string | null): number | null {
  if (!freq) return null;
  const normalized = freq.toLowerCase().replace(/\s/g, '').replace(',', '.');
  
  const matchNum = normalized.match(/(\d+(\.\d+)?)/);
  const num = matchNum ? parseFloat(matchNum[1]) : 1;

  // J = Jährlich, M = Monatlich, W = Wöchentlich
  if (normalized.includes('j')) return num;
  if (normalized.includes('m')) return num * 12;
  if (normalized.includes('w')) return num * 52;
  
  return num;
}
