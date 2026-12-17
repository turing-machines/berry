import {notFound} from 'next/navigation'
import defaultComponents from 'fumadocs-ui/mdx'
import {DocsBody, DocsDescription, DocsPage, DocsTitle} from 'fumadocs-ui/layouts/docs/page'
import type {Metadata} from 'next'
import {source, publication, docsUrl} from '@/lib/source'
import {AgentSetupPrompt} from '../agent-setup-prompt'

const components: typeof defaultComponents = {
  ...defaultComponents,
  pre: props => props.title === 'Copy for agent'
    ? <AgentSetupPrompt label={props.title}>{props.children}</AgentSetupPrompt>
    : defaultComponents.pre(props),
}

export const dynamicParams = false
export function generateStaticParams() { return source.generateParams() }

type PageProps = {params: Promise<{slug?: string[]}>}

export async function generateMetadata({params}: PageProps): Promise<Metadata> {
  const page = source.getPage((await params).slug)
  if (!page) notFound()
  const {title, description = ''} = page.data
  const url = docsUrl(page.url)
  const image = {url: docsUrl('/preview' + page.url), width: 1200, height: 630, type: 'image/png', alt: title + ' · Berry Docs'}
  return {
    title, description,
    alternates: {canonical: url, types: {'text/markdown': docsUrl('/markdown' + page.url)}},
    openGraph: {title, description, url, siteName: 'Berry Docs', type: 'website', images: [image]},
    twitter: {card: 'summary_large_image', site: '@strawberrydotai', title, description, images: [image]},
  }
}

export default async function Page({params}: PageProps) {
  const page = source.getPage((await params).slug)
  if (!page) notFound()
  const Content = page.data.body
  const parents = page.url === '/overview' ? [] : ['/overview']
  if (page.url.startsWith('/reference/patterns/')) parents.push('/reference/patterns')
  const crumbs = [...parents.map(path => source.getPage(path.slice(1).split('/'))!), page]
  const schema = {
    '@context': 'https://schema.org', '@type': 'WebPage',
    name: page.data.title, description: page.data.description, url: docsUrl(page.url),
    image: docsUrl('/preview' + page.url), dateModified: page.data.updated,
    isPartOf: {'@type': 'WebSite', name: 'Berry Docs', url: docsUrl('/')},
    breadcrumb: crumbs.length < 2 ? undefined : {'@type': 'BreadcrumbList', itemListElement: crumbs.map((item, index) => ({
      '@type': 'ListItem', position: index + 1, name: item.data.title, item: docsUrl(item.url),
    }))},
  }
  return <DocsPage toc={page.data.toc} full={page.data.full}>
    <script type="application/ld+json" dangerouslySetInnerHTML={{__html: JSON.stringify(schema).replaceAll('<', '\\u003c')}} />
    <DocsTitle>{page.data.title}</DocsTitle>
    <DocsDescription>{page.data.description}</DocsDescription>
    <div className="mb-6 flex flex-wrap items-center justify-between gap-2 border-b pb-4 text-xs text-fd-muted-foreground">
      <a href={publication.sourceUrl}>Source on GitHub</a>
      <a href="https://strawberry.ai/">Berry Runtime</a>
      <a href={'/markdown' + page.url} className="text-fd-primary underline underline-offset-4">Read Markdown</a>
    </div>
    <DocsBody><Content components={components} /></DocsBody>
  </DocsPage>
}
