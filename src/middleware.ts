import { NextRequest, NextResponse } from 'next/server';

function getAllowedOrigins(): string[] {
  const configured = process.env.ALLOWED_ORIGINS
    ?.split(',')
    .map(o => o.trim())
    .filter(Boolean) ?? [];

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_BASE_URL;
  const devOrigins = process.env.NODE_ENV === 'production'
    ? []
    : ['http://localhost:3000', 'http://localhost:9002'];

  return Array.from(new Set([
    ...configured,
    ...(appUrl ? [appUrl] : []),
    ...devOrigins,
  ]));
}

// ─── Marketing-Domain ─────────────────────────────────────────────────────────
// Die Produktseite läuft auf demselben Server unter einer eigenen Domain
// (MARKETING_HOST, z. B. demo.mbj.news). Dort werden nur die Marketing-Seiten
// ausgeliefert; alles andere (Anmeldung, Demo, Registrierung) leitet zur App.

const MARKETING_PAGES: Record<string, string> = {
  '/': '/m',
  '/impressum': '/m/impressum',
  '/datenschutz': '/m/datenschutz',
};
const MARKETING_FILES: Record<string, string> = {
  '/robots.txt': '/api/marketing/robots',
  '/sitemap.xml': '/api/marketing/sitemap',
};
const PASS_THROUGH = ['/_next/', '/marketing/', '/fonts/', '/favicon.ico'];

function requestHost(req: NextRequest) {
  const raw = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? '';
  return raw.split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
}

/** Anfrage von der eigenen Seite (gleicher Host, auch hinter dem Reverse Proxy). */
function sameHost(origin: string, req: NextRequest): boolean {
  try {
    const raw = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? '';
    return new URL(origin).host.toLowerCase() === raw.split(',')[0].trim().toLowerCase();
  } catch {
    return false;
  }
}

function marketingResponse(req: NextRequest, host: string, marketingHost: string): NextResponse {
  const { pathname, search } = req.nextUrl;
  if (host === `www.${marketingHost}`) {
    return NextResponse.redirect(`https://${marketingHost}${pathname}${search}`, 308);
  }
  if (PASS_THROUGH.some(p => pathname.startsWith(p))) return NextResponse.next();
  const page = MARKETING_PAGES[pathname] ?? MARKETING_FILES[pathname];
  if (page) {
    const url = req.nextUrl.clone();
    url.pathname = page;
    return NextResponse.rewrite(url);
  }
  // /m/... nicht doppelt unter der Marketing-Domain
  if (pathname === '/m' || pathname.startsWith('/m/')) {
    const clean = pathname.slice(2) || '/';
    return NextResponse.redirect(`https://${marketingHost}${clean}${search}`, 308);
  }
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (!appUrl) return new NextResponse('Not found', { status: 404 });
  return NextResponse.redirect(`${appUrl.replace(/\/$/, '')}${pathname}${search}`, 307);
}

// Sicherheits-Header für jede Antwort (Seiten und API).
function secure(res: NextResponse): NextResponse {
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.headers.set('X-Frame-Options', 'DENY');
  // Kein Einbetten in fremde Seiten (Clickjacking), keine Plugins, keine fremden Formularziele.
  res.headers.set('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'");
  res.headers.set('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self), payment=(), usb=()');
  res.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (process.env.NODE_ENV === 'production') {
    res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  return res;
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Größte erlaubte Anfrage (Fotos kommen als Data-URL, max. 15 MB je Datei). */
const MAX_BODY_BYTES = Number(process.env.MAX_REQUEST_BYTES) || 25 * 1024 * 1024;

export function middleware(req: NextRequest) {
  return secure(route(req));
}

function route(req: NextRequest): NextResponse {
  const { pathname } = req.nextUrl;
  const origin = req.headers.get('origin') ?? '';

  const marketingHost = process.env.MARKETING_HOST?.trim().toLowerCase();
  if (marketingHost) {
    const host = requestHost(req);
    if (host === marketingHost || host === `www.${marketingHost}`) return marketingResponse(req, host, marketingHost);
  }

  if (!pathname.startsWith('/api/')) {
    // Vorschau der Marketing-Seiten auf der App-Domain nicht indexieren (Original: MARKETING_HOST)
    if (pathname === '/m' || pathname.startsWith('/m/')) {
      const res = NextResponse.next();
      res.headers.set('X-Robots-Tag', 'noindex');
      return res;
    }
    return NextResponse.next();
  }

  const allowedOrigins = getAllowedOrigins();
  const isAllowed = !origin || allowedOrigins.includes(origin) || sameHost(origin, req);

  // CSRF: Schreibende Anfragen aus fremden Browser-Ursprüngen ablehnen. Ohne
  // Origin-Header (App, Cron, Zahlungsanbieter) gilt die normale Anmeldung.
  if (UNSAFE_METHODS.has(req.method) && !isAllowed) {
    return NextResponse.json({ error: 'Ursprung nicht erlaubt' }, { status: 403 });
  }
  const length = Number(req.headers.get('content-length') ?? 0);
  if (length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Anfrage zu groß' }, { status: 413 });
  }

  if (req.method === 'OPTIONS') {
    if (!isAllowed) {
      return new NextResponse(null, { status: 403 });
    }

    return new NextResponse(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin':  origin,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Health-Secret',
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin',
      },
    });
  }

  const res = NextResponse.next();

  if (isAllowed && origin) {
    res.headers.set('Access-Control-Allow-Origin', origin);
    res.headers.set('Access-Control-Allow-Credentials', 'true');
    res.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Health-Secret');
    res.headers.set('Vary', 'Origin');
  }

  return res;
}

export const config = {
  // Alle Pfade außer statischen Build-Dateien (für die Marketing-Domain nötig)
  matcher: ['/((?!_next/static|_next/image).*)'],
};
