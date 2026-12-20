/**
 * Service catalog (Leistungsverzeichnis), shared by server and browser code.
 *
 * A site's services live in job_sites.services as
 *   { [code]: { isActive, frequency, months, label? } }
 * Each company has its own catalog (companies.service_catalog, loaded by
 * service-catalog.ts): name, group, color, order and visibility per code.
 * SERVICE_CATALOG is the standard one a company starts with. Codes never
 * change; services a company adds get a code starting with "custom_".
 */

export const SERVICE_COLORS = ['blue', 'cyan', 'slate', 'green', 'emerald', 'yellow', 'amber', 'orange', 'red', 'violet'] as const;
export type ServiceColor = typeof SERVICE_COLORS[number];

export interface CatalogEntry {
  label: string;
  category: string;
  color: ServiceColor;
}

/** One line of a company's catalog, as served by GET /api/services. */
export interface CatalogItem extends CatalogEntry {
  code: string;
  /** Not offered for new sites any more; keeps its name where it is in use. */
  hidden: boolean;
  /** Still the standard name: the app may show it in the worker's language. */
  standard: boolean;
  /** Only defined on a site ("Eigene Leistung"), not yet saved in the catalog. */
  fromSite?: boolean;
}

export const SERVICE_CATALOG: Record<string, CatalogEntry> = {
  AR_Oeffen:      { label: 'Außengehwege',  category: 'Reinigung', color: 'blue' },
  AR_Hof:         { label: 'Hofbereich',    category: 'Reinigung', color: 'blue' },
  Gullis:         { label: 'Gullis',        category: 'Infrastruktur', color: 'slate' },
  Ablaufrinnen:   { label: 'Ablaufrinnen',  category: 'Infrastruktur', color: 'slate' },
  AR_Laub:        { label: 'Laub AR',       category: 'Saison', color: 'yellow' },
  Rasen_Fl1:      { label: 'Rasen Fl. 1',   category: 'Grünpflege', color: 'green' },
  Rasen_Fl2:      { label: 'Rasen Fl. 2',   category: 'Grünpflege', color: 'green' },
  Gittersteine:   { label: 'Gittersteine',  category: 'Grünpflege', color: 'emerald' },
  Gartenpflege:   { label: 'Gartenpflege',  category: 'Garten', color: 'red' },
  Baeume_Pruefen: { label: 'Bäume Prüfen',  category: 'Sicherheit', color: 'amber' },
  VEG_Laub:       { label: 'Laub VEG',      category: 'Saison', color: 'yellow' },
  // Aufgaben aus Mängelmeldungen des Kundenportals (nicht für Objekte wählbar).
  MAENGEL:        { label: 'Mängelbeseitigung', category: 'Mängel', color: 'orange' },
};

/** Kategorie der Tourplan-Aufgaben, die aus einer Mängelmeldung entstehen. */
export const DEFECT_CATEGORY = 'MAENGEL';

/** Kategorie der Winterdienst-Einsätze (dokumentiert im Streuprotokoll, nicht in der Checkliste). */
export const WINTER_CATEGORY = 'WINTERDIENST';

/** Categories that are documented elsewhere and are not part of the checklist. */
export const NON_CHECKLIST_CATEGORIES = new Set([WINTER_CATEGORY]);

/** Codes the app assigns itself; they are never part of an editable catalog. */
export const SYSTEM_CODES = new Set([DEFECT_CATEGORY, WINTER_CATEGORY]);

export const CUSTOM_CATEGORY = 'Eigene Leistung';

export const DEFAULT_ITEMS: CatalogItem[] = Object.entries(SERVICE_CATALOG)
  .filter(([code]) => !SYSTEM_CODES.has(code))
  .map(([code, entry]) => ({ code, ...entry, hidden: false, standard: true }));

export interface SiteService {
  isActive?: boolean;
  frequency?: string | null;
  months?: string[];
  label?: string;
}

export const CUSTOM_PREFIX = 'custom_';

export function isCustomService(code: string) {
  return code.startsWith(CUSTOM_PREFIX);
}

const UMLAUTS: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };

/** Code for a company-defined service: "Treppenhaus reinigen" → "custom_treppenhaus_reinigen". */
export function customServiceCode(label: string): string {
  const slug = label
    .toLowerCase()
    .replace(/[äöüß]/g, ch => UMLAUTS[ch])
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return `${CUSTOM_PREFIX}${slug || 'leistung'}`;
}

/** Like customServiceCode, but never one that already belongs to another service. */
export function newServiceCode(label: string, taken: { has(code: string): boolean }): string {
  const base = customServiceCode(label);
  let code = base;
  for (let n = 2; taken.has(code); n++) code = `${base}_${n}`;
  return code;
}

/**
 * Human-readable name of a service. The company's catalog wins; a service that
 * exists only on the site keeps the name given there.
 */
export function serviceLabel(
  code: string,
  siteServices?: Record<string, SiteService> | null,
  catalog?: readonly CatalogItem[] | null,
): string {
  const item = catalog?.find(i => i.code === code);
  if (item && !item.fromSite) return item.label;
  const own = siteServices?.[code]?.label;
  if (own) return own;
  if (item) return item.label;
  if (SERVICE_CATALOG[code]) return SERVICE_CATALOG[code].label;
  if (code === WINTER_CATEGORY) return 'Winterdienst';
  if (isCustomService(code)) return code.slice(CUSTOM_PREFIX.length).replace(/_/g, ' ');
  return code;
}

/** The checklist items of a visit: its categories minus those documented elsewhere. */
export function checklistCodes(categories: string[] | null | undefined): string[] {
  return (categories ?? []).filter(code => !NON_CHECKLIST_CATEGORIES.has(code));
}
