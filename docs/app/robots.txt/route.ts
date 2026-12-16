import {publication} from '@/lib/source'

export function GET() {
  return new Response('User-agent: *\nAllow: /\nSitemap: ' + new URL('/sitemap.xml', publication.documentationOrigin).href + '\n',
    {headers: {'content-type': 'text/plain; charset=utf-8'}})
}
