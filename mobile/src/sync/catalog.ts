/**
 * Hält den Leistungskatalog aktuell: zuerst der gespeicherte Stand (auch ohne
 * Netz), dann der vom Server – beim Start, wenn die App in den Vordergrund
 * kommt und alle fünf Minuten. Schlägt das Laden fehl, bleibt der letzte Stand.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { apiFetch } from '@/api/client';
import type { MobileUser } from '@/api/auth';
import { loadCache, saveCache } from '@/sync/cache';
import { catalogRevision, onCatalogChange, parseCatalog, setCatalog } from '@/utils/catalog';

const REFRESH_MS = 5 * 60_000;

export function useCatalogSync(user: MobileUser | null): void {
  const userId = user?.id;
  const companyId = user?.companyId;

  useEffect(() => {
    // Nach dem Abmelden keine Namen der vorigen Firma stehen lassen.
    if (!userId) { setCatalog([]); return; }
    let active = true;
    let fresh = false;
    const key = `catalog-${companyId}-${userId}`;

    void loadCache<unknown>(key).then(cached => {
      const items = parseCatalog(cached?.data);
      if (active && !fresh) setCatalog(items ?? []);
    });

    const refresh = async () => {
      try {
        const data = await apiFetch<unknown>('/api/services');
        const items = parseCatalog(data);
        if (!active || !items) return;
        fresh = true;
        setCatalog(items);
        await saveCache(key, data);
      } catch {
        // Kein Netz oder älterer Server: letzter bekannter Stand bzw. Standardnamen.
      }
    };

    void refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { active = false; clearInterval(timer); sub.remove(); };
  }, [userId, companyId]);
}

/** Zeichnet den Bildschirm neu, sobald sich Namen oder Farben ändern. */
export function useCatalog(): number {
  return useSyncExternalStore(onCatalogChange, catalogRevision);
}
