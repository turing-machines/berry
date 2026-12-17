import {source, docsLlms, docsUrl} from '@/lib/source'

export const dynamic = 'force-static'
export const dynamicParams = false
export function generateStaticParams() { return source.generateParams() }

export async function GET(_request: Request, {params}: {params: Promise<{slug?: string[]}>}) {
  const page = source.getPage((await params).slug)
  if (!page) return new Response('Page not found', {status: 404})
  return new Response(await docsLlms.page(page), {headers: {
    'content-type': 'text/markdown; charset=utf-8',
    link: '<' + docsUrl(page.url) + '>; rel="canonical"',
  }})
}
