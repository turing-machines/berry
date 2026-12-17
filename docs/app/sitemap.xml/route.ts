import {publication, source} from '@/lib/source'

export function GET() {
  const origin = publication.documentationOrigin
  const urls = source.getPages().map(page => {
    const modified = page.data.updated ? '<lastmod>' + page.data.updated + '</lastmod>' : ''
    return '<url><loc>' + new URL(page.url, origin).href.replaceAll('&', '&amp;') + '</loc>' + modified + '</url>'
  }).join('')
  return new Response('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls + '</urlset>',
    {headers: {'content-type': 'application/xml; charset=utf-8'}})
}
