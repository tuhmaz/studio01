"use client";

/**
 * Leistungskatalog der angemeldeten Firma (GET /api/services), geteilt von
 * allen Seiten. Bis er geladen ist – und wenn das Laden scheitert – gelten die
 * Standardnamen. Nach dem Speichern ruft man refreshServiceCatalog() auf.
 */
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/db/provider';
import { DEFAULT_ITEMS, serviceLabel, type CatalogItem, type SiteService } from '@/lib/services';

const EVENT = 'service-catalog-updated';

let cached: { companyId: string; items: CatalogItem[] } | null = null;
let pending: { companyId: string; promise: Promise<void> } | null = null;

function load(companyId: string): Promise<void> {
  const promise = fetch('/api/services')
    .then(res => (res.ok ? res.json() : null))
    .then(data => {
      if (!data?.items || pending?.promise !== promise) return;
      cached = { companyId, items: data.items };
      window.dispatchEvent(new window.Event(EVENT));
    })
    .catch(() => {})
    // Fehlgeschlagen: die nächste Seite versucht es wieder.
    .finally(() => { if (pending?.promise === promise) pending = null; });
  pending = { companyId, promise };
  return promise;
}

export function refreshServiceCatalog() {
  const companyId = cached?.companyId ?? pending?.companyId;
  if (companyId) void load(companyId);
}

export type ServiceLabeler = (code: string, siteServices?: Record<string, SiteService> | null) => string;

export function useServiceCatalog() {
  const companyId = useAuth().userProfile?.companyId;
  const [, redraw] = useState(0);

  useEffect(() => {
    if (!companyId) return;
    const onUpdate = () => redraw(n => n + 1);
    window.addEventListener(EVENT, onUpdate);
    if (cached?.companyId !== companyId && pending?.companyId !== companyId) void load(companyId);
    return () => window.removeEventListener(EVENT, onUpdate);
  }, [companyId]);

  const items = cached && cached.companyId === companyId ? cached.items : DEFAULT_ITEMS;
  const label = useCallback<ServiceLabeler>((code, siteServices) => serviceLabel(code, siteServices, items), [items]);
  const item = useCallback((code: string) => items.find(i => i.code === code), [items]);
  return { items, label, item };
}
