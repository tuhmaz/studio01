import { NextRequest } from 'next/server';
import { getSession, verifyTokenString, type SessionPayload } from '@/lib/auth-server';

export interface SessionOptions {
  /** Nur die Portal-Routen setzen das: sonst gilt ein Kunden-Login als nicht angemeldet. */
  allowClient?: boolean;
}

export function isClientSession(session: SessionPayload | null | undefined): boolean {
  return String(session?.role ?? '').toUpperCase() === 'CLIENT';
}

/**
 * Sitzung aus Cookie (Web) oder Bearer-Token (Mobile).
 *
 * Kunden-Logins (Hausverwaltung, role CLIENT) werden standardmäßig abgewiesen:
 * jede interne API behandelt sie wie "nicht angemeldet". So kann keine
 * bestehende oder künftige Route versehentlich interne Daten an das Portal geben.
 */
export async function getRequestSession(req: NextRequest, options: SessionOptions = {}): Promise<SessionPayload | null> {
  const authHeader = req.headers.get('authorization') ?? '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  const session = await (bearerToken ? verifyTokenString(bearerToken) : getSession());
  if (session && isClientSession(session)) {
    if (!options.allowClient || !session.clientId) return null;
  }
  return session;
}

/**
 * Client-IP für Begrenzungen und Protokoll.
 *
 * Der erste Eintrag von X-Forwarded-For stammt vom Client und lässt sich
 * beliebig fälschen – damit ließe sich jede Begrenzung umgehen. Verwendet wird
 * daher X-Real-IP (vom Reverse Proxy aus der Verbindung gesetzt, z. B. nginx
 * `proxy_set_header X-Real-IP $remote_addr;`), sonst der letzte Eintrag von
 * X-Forwarded-For, den der eigene Proxy angehängt hat.
 * TRUSTED_PROXY_HOPS (Standard 1): Anzahl eigener Proxys hintereinander.
 */
export function getRequestIp(req: NextRequest): string | null {
  const real = req.headers.get('x-real-ip')?.trim();
  if (real) return real;
  const chain = (req.headers.get('x-forwarded-for') ?? '').split(',').map(s => s.trim()).filter(Boolean);
  if (!chain.length) return null;
  const hops = Math.max(1, Number(process.env.TRUSTED_PROXY_HOPS) || 1);
  return chain[Math.max(0, chain.length - hops)];
}

export function getUserAgent(req: NextRequest): string | null {
  return req.headers.get('user-agent');
}
