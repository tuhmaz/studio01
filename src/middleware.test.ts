import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from './middleware';

const req = (path: string, host: string) => new NextRequest(`http://internal:3000${path}`, { headers: { host } });
const rewriteOf = (res: Response) => res.headers.get('x-middleware-rewrite');

describe('Marketing-Domain', () => {
  beforeEach(() => {
    process.env.MARKETING_HOST = 'demo.mbj.news';
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.de';
  });
  afterEach(() => {
    delete process.env.MARKETING_HOST;
    delete process.env.NEXT_PUBLIC_APP_URL;
  });

  it('liefert die Produktseiten unter der Marketing-Domain aus', () => {
    expect(rewriteOf(middleware(req('/', 'demo.mbj.news')))).toMatch(/\/m$/);
    expect(rewriteOf(middleware(req('/impressum', 'demo.mbj.news')))).toMatch(/\/m\/impressum$/);
    expect(rewriteOf(middleware(req('/robots.txt', 'demo.mbj.news:443')))).toMatch(/\/api\/marketing\/robots$/);
  });

  it('leitet App-Pfade zur App und www zur Hauptdomain weiter', () => {
    const demo = middleware(req('/demo?x=1', 'demo.mbj.news'));
    expect(demo.status).toBe(307);
    expect(demo.headers.get('location')).toBe('https://app.example.de/demo?x=1');
    const www = middleware(req('/', 'www.demo.mbj.news'));
    expect(www.headers.get('location')).toBe('https://demo.mbj.news/');
    const dup = middleware(req('/m/impressum', 'demo.mbj.news'));
    expect(dup.headers.get('location')).toBe('https://demo.mbj.news/impressum');
  });

  it('lässt die App-Domain unverändert; Vorschau /m wird nicht indexiert', () => {
    const app = middleware(req('/', 'app.example.de'));
    expect(rewriteOf(app)).toBeNull();
    expect(app.headers.get('location')).toBeNull();
    expect(middleware(req('/m', 'app.example.de')).headers.get('x-robots-tag')).toBe('noindex');
  });

  it('ohne MARKETING_HOST bleibt alles wie bisher', () => {
    delete process.env.MARKETING_HOST;
    expect(rewriteOf(middleware(req('/', 'demo.mbj.news')))).toBeNull();
  });
});

describe('Sicherheit', () => {
  const post = (origin: string | null, host = 'app.example.test', extra: Record<string, string> = {}) =>
    middleware(new NextRequest('http://localhost/api/data', {
      method: 'POST', headers: { host, ...(origin ? { origin } : {}), ...extra },
    }));

  it('lehnt schreibende Anfragen fremder Seiten ab (CSRF)', () => {
    expect(post('https://boese.example').status).toBe(403);
    expect(post('https://app.example.test').status).not.toBe(403);       // eigene Seite
    expect(post(null).status).not.toBe(403);                              // App, Cron, Webhook
  });

  it('begrenzt die Anfragegröße', () => {
    expect(post(null, 'app.example.test', { 'content-length': String(100 * 1024 * 1024) }).status).toBe(413);
  });

  it('setzt Sicherheits-Header auch auf Seiten', () => {
    const res = middleware(new NextRequest('http://localhost/dashboard', { headers: { host: 'app.example.test' } }));
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });
});
