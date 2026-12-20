import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n', () => {
  const dict: Record<string, string> = { 'svc.Gullis': 'البالوعات', 'svc.AR_Hof': 'الفناء' };
  return { t: (k: string) => dict[k] ?? k, hasKey: (k: string) => k in dict };
});

import { catalogRevision, onCatalogChange, parseCatalog, serviceColors, setCatalog } from './catalog';
import { categoryLabel } from './constants';

const item = (code: string, label: string, standard = false, color = 'blue') => ({ code, label, standard, color });

beforeEach(() => setCatalog([]));

describe('Leistungsnamen in der App', () => {
  it('Standardname wird übersetzt, umbenannte und eigene Leistungen kommen vom Server', () => {
    setCatalog([item('Gullis', 'Gullis', true), item('AR_Hof', 'Innenhof'), item('custom_fenster', 'Fenster putzen')]);
    expect(categoryLabel('Gullis')).toBe('البالوعات');
    expect(categoryLabel('AR_Hof')).toBe('Innenhof');
    expect(categoryLabel('custom_fenster')).toBe('Fenster putzen');
  });

  it('ohne Katalog (älterer Server, erster Start ohne Netz) bleibt alles lesbar', () => {
    expect(categoryLabel('AR_Hof')).toBe('الفناء');
    expect(categoryLabel('custom_treppenhaus_reinigen', 'Treppenhaus reinigen')).toBe('Treppenhaus reinigen');
    expect(categoryLabel('custom_treppenhaus_reinigen')).toBe('Treppenhaus reinigen');
  });

  it('meldet nur echte Änderungen', () => {
    const changed = vi.fn();
    const stop = onCatalogChange(changed);
    const before = catalogRevision();
    setCatalog([item('Gullis', 'Abläufe')]);
    setCatalog([item('Gullis', 'Abläufe')]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(catalogRevision()).toBe(before + 1);
    stop();
  });

  it('verwirft unbrauchbare Antworten und unbekannte Farben', () => {
    expect(parseCatalog(null)).toBeNull();
    expect(parseCatalog({ error: 'x' })).toBeNull();
    expect(parseCatalog({ items: [{ code: 'A', label: 'Gut', color: 'red' }, { code: 'B', label: ' ' }, null] })).toEqual([item('A', 'Gut', false, 'red')]);
    setCatalog([item('A', 'a', false, 'unbekannt')]);
    expect(serviceColors('A')).toEqual(serviceColors('gibt-es-nicht'));
  });
});
