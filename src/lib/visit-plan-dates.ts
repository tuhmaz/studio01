/**
 * Termine eines Dauerplans und gesetzliche Feiertage je Bundesland.
 * Reine Datumslogik (YYYY-MM-DD), gemeinsam für Browser und Server.
 */
export const STATES = {
  BW: 'Baden-Württemberg', BY: 'Bayern', BE: 'Berlin', BB: 'Brandenburg', HB: 'Bremen', HH: 'Hamburg', HE: 'Hessen',
  MV: 'Mecklenburg-Vorpommern', NI: 'Niedersachsen', NW: 'Nordrhein-Westfalen', RP: 'Rheinland-Pfalz', SL: 'Saarland',
  SN: 'Sachsen', ST: 'Sachsen-Anhalt', SH: 'Schleswig-Holstein', TH: 'Thüringen',
} as const;
export type State = keyof typeof STATES;

export const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'] as const;

const DAY = 86_400_000;
const ms = (date: string) => Date.parse(`${date}T12:00:00Z`);
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);

export const addDays = (date: string, days: number) => iso(ms(date) + days * DAY);

/** 1 = Montag … 7 = Sonntag */
export const weekdayOf = (date: string) => new Date(ms(date)).getUTCDay() || 7;

export function isDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(ms(value)) && iso(ms(value)) === value;
}

/** Ostersonntag (Gaußsche Formel in der Fassung von Meeus/Jones/Butcher). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return `${year}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
}

const cache = new Map<string, Map<string, string>>();

function holidaysOf(year: number, state: State): Map<string, string> {
  const key = `${year}${state}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const easter = easterSunday(year);
  const days = new Map<string, string>();
  const add = (date: string, name: string, states?: State[]) => { if (!states || states.includes(state)) days.set(date, name); };
  add(`${year}-01-01`, 'Neujahr');
  add(`${year}-01-06`, 'Heilige Drei Könige', ['BW', 'BY', 'ST']);
  add(`${year}-03-08`, 'Internationaler Frauentag', ['BE', 'MV']);
  add(addDays(easter, -2), 'Karfreitag');
  add(easter, 'Ostersonntag', ['BB']);
  add(addDays(easter, 1), 'Ostermontag');
  add(`${year}-05-01`, 'Tag der Arbeit');
  add(addDays(easter, 39), 'Christi Himmelfahrt');
  add(addDays(easter, 49), 'Pfingstsonntag', ['BB']);
  add(addDays(easter, 50), 'Pfingstmontag');
  add(addDays(easter, 60), 'Fronleichnam', ['BW', 'BY', 'HE', 'NW', 'RP', 'SL']);
  add(`${year}-08-15`, 'Mariä Himmelfahrt', ['SL']);
  add(`${year}-09-20`, 'Weltkindertag', ['TH']);
  add(`${year}-10-03`, 'Tag der Deutschen Einheit');
  add(`${year}-10-31`, 'Reformationstag', ['BB', 'HB', 'HH', 'MV', 'NI', 'SN', 'ST', 'SH', 'TH']);
  add(`${year}-11-01`, 'Allerheiligen', ['BW', 'BY', 'NW', 'RP', 'SL']);
  // Mittwoch vor dem 23. November
  add(addDays(`${year}-11-22`, -((weekdayOf(`${year}-11-22`) + 4) % 7)), 'Buß- und Bettag', ['SN']);
  add(`${year}-12-25`, '1. Weihnachtstag');
  add(`${year}-12-26`, '2. Weihnachtstag');
  cache.set(key, days);
  return days;
}

/** Name des landesweiten gesetzlichen Feiertags, sonst null. */
export function holidayName(date: string, state: State): string | null {
  return holidaysOf(Number(date.slice(0, 4)), state).get(date) ?? null;
}

export interface Rhythm {
  weekdays: number[];
  intervalWeeks: number;
  startDate: string;
  endDate: string | null;
}

/** Alle Termine im Zeitraum [from, to]; der Rhythmus zählt ab der Kalenderwoche des Beginns. */
export function occurrences(plan: Rhythm, from: string, to: string): string[] {
  const monday = ms(plan.startDate) - (weekdayOf(plan.startDate) - 1) * DAY;
  const first = from > plan.startDate ? from : plan.startDate;
  const last = plan.endDate && plan.endDate < to ? plan.endDate : to;
  const out: string[] = [];
  for (let t = ms(first); t <= ms(last); t += DAY) {
    const date = iso(t);
    const week = Math.floor((t - monday) / (7 * DAY));
    if (week % plan.intervalWeeks === 0 && plan.weekdays.includes(weekdayOf(date))) out.push(date);
  }
  return out;
}

export function rhythmLabel(plan: Pick<Rhythm, 'weekdays' | 'intervalWeeks'>): string {
  const days = [...plan.weekdays].sort((a, b) => a - b).map(d => WEEKDAYS[d - 1]).join(', ');
  return plan.intervalWeeks === 1 ? `jede Woche ${days}` : `alle ${plan.intervalWeeks} Wochen ${days}`;
}

/**
 * Vorschlag für das Bundesland aus der Postleitzahl – nur für eindeutige
 * Bereiche in Sachsen-Anhalt und Niedersachsen, sonst null. PLZ-Gebiete folgen
 * den Ländergrenzen nicht genau; das Büro prüft die Auswahl.
 */
export function suggestState(postalCode: string | null | undefined): State | null {
  const plz = String(postalCode ?? '').trim();
  if (!/^\d{5}$/.test(plz)) return null;
  if (/^(39|388|066|068)/.test(plz)) return 'ST';
  if (/^(26|30|31|380|381|382|383|384[4-7])/.test(plz)) return 'NI';
  return null;
}
