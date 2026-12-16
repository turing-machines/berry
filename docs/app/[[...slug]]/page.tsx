import {notFound} from 'next/navigation'
import defaultComponents from 'fumadocs-ui/mdx'
import {DocsBody, DocsDescription, DocsPage, DocsTitle} from 'fumadocs-ui/layouts/docs/page'
import {source, publication} from '@/lib/source'
import {AgentSetupPrompt} from '../agent-setup-prompt'

const components: typeof defaultComponents = {
  ...defaultComponents,
  pre: props => props.title === 'Copy for agent'
    ? <AgentSetupPrompt label={props.title}>{props.children}</AgentSetupPrompt>
    : defaultComponents.pre(props),
}

export const dynamicParams = false
export function generateStaticParams() { return source.generateParams() }

export async function generateMetadata({params}: {params: Promise<{slug?: string[]}>}) {
  const page = source.getPage((await params).slug)
  return page ? {title: page.data.title, description: page.data.description} : {}
}

export default async function Page({params}: {params: Promise<{slug?: string[]}>}) {
  const page = source.getPage((await params).slug)
  if (!page) notFound()
  const Content = page.data.body
  const markdown = '/markdown/' + page.slugs.join('/')
  return <DocsPage toc={page.data.toc} full={page.data.full}>
    <DocsTitle>{page.data.title}</DocsTitle>
    <DocsDescription>{page.data.description}</DocsDescription>
    <div className="mb-6 flex flex-wrap items-center justify-between gap-2 border-b pb-4 text-xs text-fd-muted-foreground">
      <span>Source reference · {publication.runtime.slice(0, 12)}</span>
      <a href={markdown} className="text-fd-primary underline underline-offset-4">Read Markdown</a>
    </div>
    <DocsBody><Content components={components} /></DocsBody>
  </DocsPage>
}
