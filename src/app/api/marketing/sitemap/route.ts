/** sitemap.xml der Marketing-Domain. */
import { marketingUrl } from '@/lib/marketing';

export function GET() {
  const urls = ['/', '/impressum', '/datenschutz'].map(p =>
    `  <url><loc>${marketingUrl(p)}</loc><changefreq>${p === '/' ? 'weekly' : 'yearly'}</changefreq><priority>${p === '/' ? '1.0' : '0.3'}</priority></url>`);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
}
