/**
 * Schutz der Anmeldung (Web und App) gegen Passwort-Raten.
 *
 *  - je IP + Adresse: 5 Fehlversuche in 10 Minuten
 *  - je Adresse (egal von wo): 20 Fehlversuche je Stunde – verteilte Angriffe
 *    auf ein Konto laufen damit ebenfalls ins Leere
 *  - je IP: 50 Fehlversuche in 10 Minuten (viele Adressen durchprobieren)
 *
 * Unbekannte Adressen kosten gleich viel Rechenzeit wie bekannte (bcrypt gegen
 * einen Platzhalter), damit die Antwortzeit nicht verrät, ob es ein Konto gibt.
 * Zähler im Speicher je Server-Prozess.
 */
import bcrypt from 'bcryptjs';

declare global {
  // eslint-disable-next-line no-var
  var __loginFailures: Map<string, { count: number; resetAt: number }> | undefined;
}
const failures = globalThis.__loginFailures ?? (globalThis.__loginFailures = new Map());

const LIMITS = [
  { key: (ip: string, email: string) => `ipmail:${ip}:${email}`, max: 5, windowMs: 10 * 60_000 },
  { key: (_ip: string, email: string) => `mail:${email}`, max: 20, windowMs: 60 * 60_000 },
  { key: (ip: string) => `ip:${ip}`, max: 50, windowMs: 10 * 60_000 },
];

const live = (k: string, now: number) => {
  const e = failures.get(k);
  return e && e.resetAt > now ? e : null;
};

/** true, wenn für diese Kombination gerade keine Anmeldung versucht werden darf. */
export function loginBlocked(ip: string | null, email: string): boolean {
  const now = Date.now();
  const addr = ip ?? 'unknown';
  return LIMITS.some(l => (live(l.key(addr, email), now)?.count ?? 0) >= l.max);
}

export function recordLoginFailure(ip: string | null, email: string): void {
  const now = Date.now();
  const addr = ip ?? 'unknown';
  for (const l of LIMITS) {
    const k = l.key(addr, email);
    const e = live(k, now);
    if (e) e.count += 1;
    else failures.set(k, { count: 1, resetAt: now + l.windowMs });
  }
  if (failures.size > 100_000) for (const [k, v] of failures) if (v.resetAt <= now) failures.delete(k);
}

/** Nach erfolgreicher Anmeldung: Zähler für IP + Adresse zurücksetzen (nicht die Konto- und IP-Zähler). */
export function clearLoginFailures(ip: string | null, email: string): void {
  failures.delete(LIMITS[0].key(ip ?? 'unknown', email));
}

/** Nur für Tests. */
export function resetLoginFailures(): void {
  failures.clear();
}

// Fester Platzhalter-Hash (Kosten 12 wie echte Hashes), passt zu keinem Passwort.
const DUMMY_HASH = '$2b$12$/vGKI62Q9pPY.XcShsi3EelTzLa4SpkyIcpkeQUzk4mJyO4QIRrp2';

/** Passwort prüfen – auch ohne Konto mit gleicher Rechenzeit. */
export async function checkPassword(password: string, hash: string | null | undefined): Promise<boolean> {
  const ok = await bcrypt.compare(password.slice(0, 200), hash || DUMMY_HASH);
  return !!hash && ok;
}
