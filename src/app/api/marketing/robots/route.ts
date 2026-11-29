/** robots.txt der Marketing-Domain (die App-Domain bleibt über public/robots.txt gesperrt). */
import { marketingUrl } from '@/lib/marketing';

export function GET() {
  const body = `User-agent: *\nAllow: /\n\nSitemap: ${marketingUrl('/sitemap.xml')}\n`;
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
}
