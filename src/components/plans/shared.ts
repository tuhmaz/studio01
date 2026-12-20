import type { EmploymentDates } from '@/lib/employment';
import type { SiteService } from '@/lib/services';
import type { State } from '@/lib/visit-plan-dates';

export interface Plan {
  id: string;
  siteId: string;
  weekdays: number[];
  intervalWeeks: number;
  startDate: string;
  endDate: string | null;
  workerIds: string[];
  serviceCodes: string[];
  monthlyCodes: string[];
  state: State;
  isActive: boolean;
  visits: Array<{ date: string; categories: string[]; workers: number; status: string }>;
}
export interface Holiday { planId: string; date: string; name: string }
export interface SiteRow { id: string; name: string; address?: string | null; postal_code?: string | null; services?: Record<string, SiteService> | null }
export interface WorkerRow extends EmploymentDates { id: string; name: string; role: string }

export async function planRequest<T>(method: 'GET' | 'POST' | 'DELETE', body?: unknown): Promise<T> {
  const res = await fetch('/api/visit-plans', {
    method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? 'Anfrage fehlgeschlagen');
  return data as T;
}

/** „Mo, 21.12.“ */
export const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`)
  .toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'Europe/Berlin' }).replace('.,', ',');
