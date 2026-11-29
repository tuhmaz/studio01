'use client';

/** Preisrechner: Mitarbeiterzahl wählen → Kosten monatlich vs. jährlich. */
import { useId, useState } from 'react';
import type { PlanView } from '@/lib/marketing';

const eur = (n: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 }).format(n);

function cost(plan: PlanView, seats: number) {
  return plan.baseEuro + Math.max(0, seats - plan.includedSeats) * plan.extraSeatEuro;
}

export function PriceCalculator({ month, year, vatRate }: { month: PlanView; year: PlanView; vatRate: number }) {
  const [seats, setSeats] = useState(8);
  const id = useId();
  const monthly = cost(month, seats);
  const yearly = cost(year, seats);
  const yearlyPerMonth = yearly / 12;
  const saving = monthly * 12 - yearly;

  return (
    <div className="rounded-3xl bg-slate-950 text-white p-6 md:p-8 grid gap-6 md:grid-cols-[1.1fr_1fr] items-center">
      <div className="space-y-4">
        <p className="text-sm font-bold text-sky-300 uppercase tracking-widest">Preisrechner</p>
        <label htmlFor={id} className="block text-2xl font-black">
          {seats} {seats === 1 ? 'Mitarbeiter' : 'Mitarbeiter'} im Team
        </label>
        <input
          id={id} type="range" min={1} max={60} value={seats} onChange={e => setSeats(Number(e.target.value))}
          className="w-full accent-sky-400 h-2 cursor-pointer" aria-valuetext={`${seats} Mitarbeiter`}
        />
        <p className="text-sm text-slate-400">Administratoren und Zugänge für Hausverwaltungen (Kundenportal) sind kostenlos.</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-white/5 p-4">
          <p className="text-xs text-slate-400 font-bold uppercase tracking-wider">Monatlich</p>
          <p className="text-2xl font-black mt-1 tabular-nums">{eur(monthly)}</p>
          <p className="text-xs text-slate-400">pro Monat</p>
        </div>
        <div className="rounded-2xl bg-sky-500/15 ring-1 ring-sky-400/40 p-4">
          <p className="text-xs text-sky-300 font-bold uppercase tracking-wider">Jährlich</p>
          <p className="text-2xl font-black mt-1 tabular-nums">{eur(yearlyPerMonth)}</p>
          <p className="text-xs text-slate-400">pro Monat ({eur(yearly)} / Jahr)</p>
        </div>
        <p className="col-span-2 text-sm text-slate-300">
          {saving > 0
            ? <>Mit jährlicher Zahlung sparen Sie <b className="text-white">{eur(saving)}</b> im Jahr.</>
            : <>Bei dieser Teamgröße ist die monatliche Zahlung günstiger.</>}
          <span className="block text-xs text-slate-500 mt-1">Netto zzgl. {vatRate} % USt.</span>
        </p>
      </div>
    </div>
  );
}
