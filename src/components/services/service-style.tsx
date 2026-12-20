/** Farben und Symbole der Leistungen (Klassen stehen hier aus, damit Tailwind sie findet). */
import React from 'react';
import { Building2, ClipboardCheck, Leaf, TreePine, Waves, type LucideIcon } from 'lucide-react';
import type { ServiceColor } from '@/lib/services';

const CLASSES: Record<ServiceColor, string> = {
  blue:    'bg-blue-50 text-blue-700 border-blue-200',
  cyan:    'bg-cyan-50 text-cyan-800 border-cyan-200',
  slate:   'bg-slate-100 text-slate-800 border-slate-300',
  green:   'bg-green-50 text-green-700 border-green-200',
  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  yellow:  'bg-yellow-50 text-yellow-700 border-yellow-200',
  amber:   'bg-amber-100 text-amber-900 border-amber-300',
  orange:  'bg-orange-50 text-orange-700 border-orange-200',
  red:     'bg-red-50 text-red-700 border-red-200',
  violet:  'bg-violet-50 text-violet-700 border-violet-200',
};

export const SWATCHES: Record<ServiceColor, { name: string; className: string }> = {
  blue:    { name: 'Blau',       className: 'bg-blue-500' },
  cyan:    { name: 'Türkis',     className: 'bg-cyan-500' },
  slate:   { name: 'Grau',       className: 'bg-slate-500' },
  green:   { name: 'Grün',       className: 'bg-green-500' },
  emerald: { name: 'Smaragd',    className: 'bg-emerald-500' },
  yellow:  { name: 'Gelb',       className: 'bg-yellow-400' },
  amber:   { name: 'Bernstein',  className: 'bg-amber-600' },
  orange:  { name: 'Orange',     className: 'bg-orange-500' },
  red:     { name: 'Rot',        className: 'bg-red-500' },
  violet:  { name: 'Violett',    className: 'bg-violet-500' },
};

export const serviceColorClass = (color?: ServiceColor) => CLASSES[color ?? 'violet'] ?? CLASSES.violet;

const ICONS: Record<string, LucideIcon> = {
  AR_Oeffen: Building2, AR_Hof: Building2, Gullis: Waves, Ablaufrinnen: Waves, AR_Laub: Leaf, VEG_Laub: Leaf,
  Rasen_Fl1: TreePine, Rasen_Fl2: TreePine, Gittersteine: TreePine, Gartenpflege: TreePine, Baeume_Pruefen: TreePine,
};

export function ServiceIcon({ code, className = 'w-3 h-3' }: { code: string; className?: string }) {
  const Icon = ICONS[code] ?? ClipboardCheck;
  return <Icon className={className} />;
}
