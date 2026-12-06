import type { Deductions, EmployerCosts, PayrollWarning, PayslipCalc } from '@/lib/payroll/engine';
import type { PayslipSnapshot } from '@/lib/payroll/service';

export interface PayslipFigures {
  gross: number;
  net: number;
  payout: number;
  employerTotal: number;
  category: PayslipCalc['category'];
  hours: PayslipCalc['hours'];
  warnings: PayrollWarning[];
  abzuege: Deductions;
  arbeitgeber: EmployerCosts;
  pkvZuschuss: number;
  einzugsstelle: string;
  beitragsgruppe: string;
}

export interface StoredPayslip extends PayslipFigures {
  id: string;
  employeeId: string;
  status: 'DRAFT' | 'FINAL' | 'SUPERSEDED';
  version: number;
  paymentMethod: string;
  finalizedAt: string | null;
}

export interface OverviewEmployee {
  id: string;
  name: string;
  personalNr: string | null;
  contractType: 'MINIJOB' | 'MIDIJOB' | 'VOLLZEIT' | 'TEILZEIT';
  payType: 'HOURLY' | 'MONTHLY';
  paymentMethod: 'UEBERWEISUNG' | 'BAR';
  final: StoredPayslip | null;
  draft: StoredPayslip | null;
  preview: PayslipFigures | null;
}

export interface Overview {
  year: number;
  month: number;
  workWindow: { from: string; to: string };
  employees: OverviewEmployee[];
  unsupported: string | null;
  supportedYears: number[];
  legacyCount: number;
  /** Nach Übergangsregelung abgeschlossen, jetzt nach § 41c EStG zu korrigieren */
  transitionCorrections?: { id: string; month: number; name: string; papYear: number }[];
  yearStatus?: {
    year: number;
    minijobGrenze: number | null;
    provisional: { field: string; note: string }[];
    confirmed: { by: string; at: string } | null;
    pap: { source: 'bundled' | 'bmf' | 'upload'; stand: string | null } | null;
    transition: { papYear: number; reference: string; by: string; at: string } | null;
    ready: boolean;
    finalizable: boolean;
    missing: string[];
  };
}

export interface PayslipDetail {
  id: string | null;
  status: 'DRAFT' | 'FINAL' | 'SUPERSEDED' | 'PREVIEW';
  version?: number;
  finalizedAt?: string | null;
  snapshot: PayslipSnapshot;
}

export const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
export const CONTRACT_LABEL: Record<string, string> = { MINIJOB: 'Minijob', MIDIJOB: 'Midijob', VOLLZEIT: 'Vollzeit', TEILZEIT: 'Teilzeit' };

export const eur = (n: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(n || 0);
export const fmtHours = (min: number) => {
  const sign = min < 0 ? '−' : '';
  const a = Math.abs(Math.round(min));
  return `${sign}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')} h`;
};
export const dmy = (iso?: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '—');

/** Aktueller Stand je Mitarbeiter: Entwurf (z. B. Korrektur) › abgeschlossen › Vorschau. */
export function current(e: OverviewEmployee): { figures: PayslipFigures | null; state: 'OPEN' | 'DRAFT' | 'FINAL' } {
  if (e.draft) return { figures: e.draft, state: 'DRAFT' };
  if (e.final) return { figures: e.final, state: 'FINAL' };
  return { figures: e.preview, state: 'OPEN' };
}

export async function api<T = any>(body: unknown): Promise<T> {
  const res = await fetch('/api/payroll', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error ?? `Fehler ${res.status}`);
  return json.data as T;
}
