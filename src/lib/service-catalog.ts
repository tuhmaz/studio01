/** Leistungskatalog einer Firma: laden, prüfen, speichern (serverseitig). */
import type { Db } from '@/lib/db';
import {
  CUSTOM_CATEGORY, DEFAULT_ITEMS, SERVICE_CATALOG, SERVICE_COLORS, SYSTEM_CODES, newServiceCode, serviceLabel,
  type CatalogItem, type ServiceColor,
} from '@/lib/services';

export class CatalogError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'CatalogError';
  }
}

export interface Catalog {
  /** 0 = Standardkatalog; steigt mit jedem Speichern. */
  version: number;
  items: CatalogItem[];
}

const MAX_ITEMS = 200;
const MAX_LABEL = 60;
const MAX_CATEGORY = 40;

const isStandard = (code: string, label: string) => SERVICE_CATALOG[code]?.label === label;

/**
 * Gespeicherter Katalog (oder Standard) plus alles, was an einem Objekt aktiv
 * ist, aber nicht im Katalog steht – z. B. eine am Objekt ergänzte „Eigene
 * Leistung“. So ist sie sofort bei allen Objekten wählbar.
 */
export async function loadCatalog(db: Db, companyId: string): Promise<Catalog> {
  const [company] = await db`SELECT service_catalog FROM companies WHERE id = ${companyId}`;
  const stored = company?.service_catalog as { version: number; items: Omit<CatalogItem, 'standard'>[] } | null | undefined;
  const items: CatalogItem[] = stored
    ? stored.items.map(i => ({ ...i, standard: isStandard(i.code, i.label) }))
    : [...DEFAULT_ITEMS];

  const onSites = await db`
    SELECT s.key AS code, min(nullif(trim(s.value->>'label'), '')) AS label
      FROM job_sites j, jsonb_each(CASE WHEN jsonb_typeof(j.services) = 'object' THEN j.services ELSE '{}'::jsonb END) s
     WHERE j.company_id = ${companyId} AND jsonb_typeof(s.value) = 'object' AND s.value->>'isActive' = 'true'
     GROUP BY s.key ORDER BY s.key
  `;
  const known = new Set(items.map(i => i.code));
  for (const { code, label } of onSites) {
    if (known.has(code) || SYSTEM_CODES.has(code)) continue;
    const entry = SERVICE_CATALOG[code];
    items.push({
      code,
      label: entry?.label ?? label ?? serviceLabel(code),
      category: entry?.category ?? CUSTOM_CATEGORY,
      color: entry?.color ?? 'violet',
      hidden: false,
      standard: !!entry,
      fromSite: true,
    });
  }
  return { version: stored?.version ?? 0, items };
}

export interface Usage { sites: number; visits: number }

/** Wie oft eine Leistung verwendet wird (aktive Objekte, geplante und frühere Einsätze). */
export async function loadUsage(db: Db, companyId: string): Promise<Record<string, Usage>> {
  const usage: Record<string, Usage> = {};
  const add = (code: string, part: Partial<Usage>) => { usage[code] = { ...(usage[code] ?? { sites: 0, visits: 0 }), ...part }; };
  (await db`
    SELECT s.key AS code, count(*)::int AS n
      FROM job_sites j, jsonb_each(CASE WHEN jsonb_typeof(j.services) = 'object' THEN j.services ELSE '{}'::jsonb END) s
     WHERE j.company_id = ${companyId} AND jsonb_typeof(s.value) = 'object' AND s.value->>'isActive' = 'true'
     GROUP BY s.key
  `).forEach(r => add(r.code, { sites: r.n }));
  (await db`
    SELECT c AS code, count(*)::int AS n FROM job_assignments a, unnest(a.categories) c
     WHERE a.company_id = ${companyId} GROUP BY c
  `).forEach(r => add(r.code, { visits: r.n }));
  return usage;
}

const text = (value: unknown, max: number) =>
  (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '').slice(0, max + 1);

/**
 * Speichert den ganzen Katalog. `version` ist der Stand, den die Person
 * bearbeitet hat: hat inzwischen jemand anderes gespeichert, geht nichts verloren.
 */
export async function saveCatalog(db: Db, companyId: string, version: unknown, input: unknown): Promise<Catalog> {
  await db`SELECT id FROM companies WHERE id = ${companyId} FOR UPDATE`;
  const current = await loadCatalog(db, companyId);
  if (version !== current.version) {
    throw new CatalogError('Der Katalog wurde inzwischen geändert. Bitte neu laden und noch einmal versuchen.', 409);
  }
  if (!Array.isArray(input)) throw new CatalogError('Ungültige Daten');
  if (input.length > MAX_ITEMS) throw new CatalogError(`Höchstens ${MAX_ITEMS} Leistungen möglich.`);

  const usage = await loadUsage(db, companyId);
  const known = new Map(current.items.map(i => [i.code, i]));
  const taken = new Set([...known.keys(), ...Object.keys(usage), ...SYSTEM_CODES, ...Object.keys(SERVICE_CATALOG)]);
  const labels = new Set<string>();
  const seen = new Set<string>();

  const items = input.map((raw): Omit<CatalogItem, 'standard'> => {
    const row = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const label = text(row.label, MAX_LABEL);
    if (!label) throw new CatalogError('Jede Leistung braucht einen Namen.');
    if (label.length > MAX_LABEL) throw new CatalogError(`„${label.slice(0, 30)}…“ ist zu lang (höchstens ${MAX_LABEL} Zeichen).`);
    if (labels.has(label.toLowerCase())) throw new CatalogError(`„${label}“ kommt doppelt vor.`);
    labels.add(label.toLowerCase());
    const category = text(row.category, MAX_CATEGORY);
    if (category.length > MAX_CATEGORY) throw new CatalogError(`Die Gruppe von „${label}“ ist zu lang (höchstens ${MAX_CATEGORY} Zeichen).`);

    let code: string;
    if (row.code == null || row.code === '') {
      code = newServiceCode(label, taken);
      taken.add(code);
    } else {
      code = String(row.code);
      if (!known.has(code)) throw new CatalogError('Unbekannte Leistung. Bitte neu laden.', 409);
    }
    if (seen.has(code)) throw new CatalogError('Eine Leistung kommt doppelt vor. Bitte neu laden.');
    seen.add(code);
    return {
      code,
      label,
      category: category || CUSTOM_CATEGORY,
      color: SERVICE_COLORS.includes(row.color as ServiceColor) ? (row.color as ServiceColor) : 'violet',
      hidden: row.hidden === true,
    };
  });

  for (const [code, item] of known) {
    if (!seen.has(code) && usage[code]) {
      throw new CatalogError(`„${item.label}“ wird bereits verwendet und kann nur ausgeblendet werden.`, 409);
    }
  }

  const next = { version: current.version + 1, items };
  await db`UPDATE companies SET service_catalog = ${db.json(next as never)} WHERE id = ${companyId}`;
  return loadCatalog(db, companyId);
}
