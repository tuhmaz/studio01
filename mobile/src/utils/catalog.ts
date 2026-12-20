/**
 * Leistungskatalog der Firma im Speicher (ohne React Native, damit testbar).
 * Laden und Zwischenspeichern: sync/catalog.ts.
 */
export interface CatalogItem {
  code: string;
  label: string;
  color: string;
  /** Trägt noch den Standardnamen → darf übersetzt angezeigt werden. */
  standard: boolean;
}

let items = new Map<string, CatalogItem>();
let signature = '';
let revision = 0;
const listeners = new Set<() => void>();

/** Antwort des Servers (oder Zwischenspeicher) prüfen; null = unbrauchbar. */
export function parseCatalog(data: unknown): CatalogItem[] | null {
  const list = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(list)) return null;
  return list
    .filter(i => i && typeof i.code === 'string' && typeof i.label === 'string' && i.label.trim())
    .map(i => ({ code: i.code, label: i.label, color: String(i.color ?? ''), standard: i.standard === true }));
}

/** Setzt den Katalog und meldet es nur, wenn sich wirklich etwas geändert hat. */
export function setCatalog(next: CatalogItem[]): void {
  const key = JSON.stringify(next);
  if (key === signature) return;
  signature = key;
  items = new Map(next.map(i => [i.code, i]));
  revision += 1;
  listeners.forEach(fn => fn());
}

export function catalogItem(code: string): CatalogItem | undefined {
  return items.get(code);
}

export const catalogRevision = () => revision;

export function onCatalogChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

interface Colors { bg: string; text: string; border: string }

const PALETTE: Record<string, Colors> = {
  blue:    { bg: '#eff6ff', text: '#1d4ed8', border: '#bfdbfe' },
  cyan:    { bg: '#ecfeff', text: '#155e75', border: '#a5f3fc' },
  slate:   { bg: '#f8fafc', text: '#334155', border: '#cbd5e1' },
  green:   { bg: '#f0fdf4', text: '#15803d', border: '#bbf7d0' },
  emerald: { bg: '#ecfdf5', text: '#065f46', border: '#a7f3d0' },
  yellow:  { bg: '#fefce8', text: '#a16207', border: '#fde68a' },
  amber:   { bg: '#fffbeb', text: '#92400e', border: '#fcd34d' },
  orange:  { bg: '#fff7ed', text: '#c2410c', border: '#fed7aa' },
  red:     { bg: '#fff1f2', text: '#be123c', border: '#fecdd3' },
  violet:  { bg: '#f5f3ff', text: '#6d28d9', border: '#ddd6fe' },
};

export function serviceColors(code: string): Colors {
  return PALETTE[items.get(code)?.color ?? ''] ?? PALETTE.slate;
}
