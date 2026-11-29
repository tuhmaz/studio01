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
