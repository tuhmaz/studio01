/**
 * Fahrtabzug für Fernobjekte – eine Regel für alle Ansichten (Berichte,
 * Lohnabrechnung, Arbeitszeitnachweis) und für jedes Teammitglied gleich:
 *
 *   Ein Tag mit mindestens einem Einsatz an einem Fernobjekt (als „remote“
 *   markiert oder ≥ 95 km von der Zentrale) kostet 60 Minuten, mehr nicht.
 *
 * Der früher beim Ausstempeln gespeicherte Wert (travel_bonus_minutes) zählt
 * nicht mehr: die App hat ihn nur für die ausstempelnde Person und mit anderen
 * Grenzen (50 km / 60 Min.) gesetzt – Teamleiter bekamen so Abzüge, die ihr
 * Team am selben Objekt nicht hatte.
 */
export const REMOTE_KM = 95;
export const TRAVEL_DEDUCTION_PER_DAY = -60;

export interface TravelSite {
  isRemote?: boolean | null;
  distanceFromHQ?: number | string | null;
}

export function isFarSite(site?: TravelSite | null): boolean {
  if (!site) return false;
  return !!site.isRemote || Number(site.distanceFromHQ ?? 0) >= REMOTE_KM;
}

/** Abzug je Tag (Schlüssel = Tag) aus den Einsätzen dieses Tages. */
export function travelDeductionByDay<T>(entries: T[], dayOf: (e: T) => string | null | undefined, siteOf: (e: T) => TravelSite | null | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of entries) {
    const day = dayOf(e);
    if (!day || !isFarSite(siteOf(e))) continue;
    out.set(day, TRAVEL_DEDUCTION_PER_DAY);
  }
  return out;
}

export const sumDeduction = (m: Map<string, number>) => Array.from(m.values()).reduce((s, v) => s + v, 0);
