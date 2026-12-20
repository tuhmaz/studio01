"use client";

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuth } from '@/db/provider';
import { Loader2 } from 'lucide-react';
import { UserRole } from '@/lib/types';

// Seiten ohne Anmeldung. Wer angemeldet ist, wird von hier zur App weitergeleitet.
const PUBLIC_PATHS = ['/', '/register', '/passwort-vergessen', '/demo'];
// Ziele der Links aus Konto-E-Mails: immer anzeigen, auch wenn jemand angemeldet ist
// (z. B. Bestätigungslink aus der laufenden Sitzung, Einladung auf einem Firmen-PC).
const LINK_PATHS = ['/passwort-zuruecksetzen', '/einladung', '/email-bestaetigen'];
const AUTH_TIMEOUT_MS = 8000;

const ROUTE_ROLE_ACCESS: Record<string, UserRole[]> = {
  '/dashboard':  ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT', 'LEADER', 'WORKER'],
  '/schedule':   ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT', 'LEADER', 'WORKER'],
  '/tracking':   ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT', 'LEADER', 'WORKER'],
  '/deployment': ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'LEADER'],
  '/dauerplan':  ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'LEADER'],
  '/jobs':       ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'LEADER'],
  '/history':    ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'LEADER'],
  '/winter':     ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'LEADER'],
  '/leistungsnachweis': ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT'],
  '/team':       ['SUPER_ADMIN', 'ADMIN'],
  '/reports':    ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT'],
  '/payroll':    ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT'],
  '/settings':   ['SUPER_ADMIN', 'ADMIN'],
  '/plattform':  ['SUPER_ADMIN'],
  '/kunden':     ['SUPER_ADMIN', 'ADMIN', 'MANAGER'],
  '/import':     ['SUPER_ADMIN', 'ADMIN', 'MANAGER'],
  '/abonnement': ['SUPER_ADMIN', 'ADMIN', 'ACCOUNTANT'],
  '/portal':     ['CLIENT'],
};

function getDefaultRouteForRole(role: UserRole | null): string {
  if (role === 'CLIENT') return '/portal';
  if (role === 'WORKER') return '/tracking';
  if (role === 'LEADER') return '/deployment';
  if (role === 'ACCOUNTANT') return '/payroll';
  return '/dashboard';
}

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const { userProfile, isUserLoading } = useAuth();
  const router   = useRouter();
  const pathname = usePathname();

  const isPublicPath = PUBLIC_PATHS.includes(pathname);
  const isLinkPath = LINK_PATHS.includes(pathname);
  const userRole     = userProfile?.role as UserRole | null ?? null;

  const allowedRoles = Object.entries(ROUTE_ROLE_ACCESS)
    .find(([route]) => pathname.startsWith(route))?.[1] ?? null;
  // Kundenportal-Zugänge dürfen ausschließlich /portal öffnen – auch keine
  // Seiten, die (noch) nicht in ROUTE_ROLE_ACCESS stehen.
  const isRoleAllowed = userRole === 'CLIENT'
    ? pathname.startsWith('/portal')
    : !allowedRoles || (userRole !== null && allowedRoles.includes(userRole));

  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (!isUserLoading) { setTimedOut(false); return; }
    if (isPublicPath || isLinkPath) return;
    const id = setTimeout(() => setTimedOut(true), AUTH_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [isUserLoading, isPublicPath, isLinkPath]);

  useEffect(() => {
    if (isLinkPath) return;
    if (timedOut && !isPublicPath) { router.replace('/'); return; }
    if (!isUserLoading && !userProfile && !isPublicPath) { router.replace('/'); return; }
    if (!isUserLoading && userProfile && !isPublicPath && !isRoleAllowed) {
      router.replace(getDefaultRouteForRole(userRole)); return;
    }
    if (!isUserLoading && userProfile && isPublicPath) {
      router.replace(getDefaultRouteForRole(userRole));
    }
  }, [userProfile, userRole, isRoleAllowed, isUserLoading, isPublicPath, isLinkPath, router, timedOut]);

  if (isLinkPath) return <>{children}</>;
  if (isPublicPath) {
    if (!isUserLoading && userProfile) return <LoadingScreen message="Weiterleitung..." />;
    return <>{children}</>;
  }
  if (timedOut)      return <LoadingScreen message="Sitzung abgelaufen — Weiterleitung..." />;
  if (isUserLoading) return <LoadingScreen message="Authentifizierung läuft..." />;
  if (!userProfile)  return <LoadingScreen message="Kein Zugriff — Weiterleitung..." />;
  if (!isRoleAllowed)return <LoadingScreen message="Keine Berechtigung — Weiterleitung..." />;

  return <>{children}</>;
}

function LoadingScreen({ message }: { message: string }) {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-background">
      <Loader2 className="animate-spin w-10 h-10 text-primary" />
      <p className="text-xs font-black text-muted-foreground uppercase tracking-widest">{message}</p>
    </div>
  );
}
