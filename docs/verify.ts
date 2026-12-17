import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client'
import {isCollection, parseDocument, visit} from 'yaml'
import {frontmatter} from '../utils/markdown.ts'
import {nativeOperations} from '../runtime/native-operations.ts'
import {routes} from '../server/routes.ts'
import {Parser} from 'htmlparser2'
import {parseMarkdownRoutine} from '../adapters/runners/md-v1.ts'
import {parseArgs} from 'node:util'
import {each} from '../adapters/distribution/concurrency.ts'
import type {PublicationOrigins} from '../deploy/public/environment.ts'

/** The same public contract runs against the local package and deployed image. */
export async function verifyPublication(origin: string, revision?: string, localArtifact = false, sourceLinks: readonly string[] = []) {
  if (revision !== undefined) assert.match(revision, /^[a-f0-9]{40}$/)
  const read = async (path: string) => {
    const response = await fetch(new URL(path, origin), {signal: AbortSignal.timeout(10000)})
    assert.equal(response.status, 200, path)
    if (path.startsWith('/markdown/')) {
      const canonical = new URL(path.slice('/markdown'.length), publication.documentationOrigin)
      assert.equal(response.headers.get('link'), '<' + canonical.href + '>; rel="canonical"', path)
    }
    return response.text()
  }
  const publication = JSON.parse(await read('/publication.json')) as PublicationOrigins & {runtime: string}
  assert.match(publication.runtime, /^[a-f0-9]{40}$/)
  if (revision) assert.equal(publication.runtime, revision, 'Documentation must serve the selected source')
  if (!localArtifact) assert.equal(publication.documentationOrigin, new URL(origin).origin, 'Documentation must serve its selected environment')
  const index = await read('/llms.txt')
  const paths = [...new Set([...index.matchAll(/\]\((\/[^)\s]*)\)/g)].map(match => match[1]!))]
  assert.deepEqual(paths.slice(0, 2), ['/overview', '/quickstart'], 'Lead readers from purpose to a complete run')
  for (const path of ['/sdk', '/recovery', '/performance', '/reference/patterns/react']) assert.ok(paths.includes(path), path)
  await Promise.all(['/', '/markdown'].map(async root => {
    const home = await fetch(new URL(root, origin), {signal: AbortSignal.timeout(10000)})
    const destination = root === '/' ? '/overview' : '/markdown/overview'
    assert.equal(home.url, new URL(destination, origin).href)
    assert.equal(home.status, 200)
    await home.body?.cancel()
  }))
  const links = new Set(sourceLinks)
  const pages = new Map<string, string>()
  const anchors = new Map<string, Set<string>>()
  // Page and link verification is read-only; bounded concurrency avoids
  // serializing hundreds of HTTPS round trips across the public origin.
  await each(paths, 8, undefined, async path => {
    const [html, markdown] = await Promise.all([read(path), read('/markdown' + (path === '/' ? '' : path))])
    assert.match(html, /<h1/)
    const ids = new Set<string>()
    const metadata = new Map<string, string>()
    new Parser({onopentag(tag, attributes) {
      if (attributes.id) ids.add(attributes.id)
      if (tag === 'link' && attributes.rel === 'canonical') metadata.set('canonical', attributes.href!)
      if (tag === 'meta' && attributes.content) metadata.set(attributes.property ?? attributes.name!, attributes.content)
    }}).end(html)
    const canonical = new URL(path, publication.documentationOrigin).href
    assert.equal(metadata.get('canonical'), canonical, path)
    assert.equal(metadata.get('og:url'), canonical, path)
    assert.equal(metadata.get('twitter:card'), 'summary_large_image', path)
    const image = new URL(metadata.get('og:image')!)
    assert.equal(image.origin, publication.documentationOrigin)
    assert.equal(metadata.get('twitter:image'), image.href)
    if (path === '/reference/patterns/react') {
      const card = await fetch(new URL(image.pathname, origin), {signal: AbortSignal.timeout(10000)})
      assert.equal(card.headers.get('content-type'), 'image/png')
      const png = Buffer.from(await card.arrayBuffer())
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630])
    }
    anchors.set(path, ids)
    pages.set(path, markdown)
    for (const block of markdown.matchAll(/^([ \t]*)(`{3,}|~{3,})([\w-]*)[^\n]*\n([\s\S]*?)^\1\2[ \t]*$/gm)) {
      const [, indent, , language, raw] = block
      const source = indent ? raw!.split('\n').map(line => line.startsWith(indent) ? line.slice(indent.length) : line).join('\n') : raw!
      if (language === 'json') {
        const trimmed = source.trimEnd()
        assert.equal(trimmed, JSON.stringify(JSON.parse(trimmed), null, 2), path + ' must use multiline JSON in examples')
        continue
      }
      const header = frontmatter(source)
      if (header) assert.doesNotThrow(() => parseMarkdownRoutine(source, 'example'), path + ': ' + header.yaml)
      const yaml = header?.yaml ?? (language === 'yaml' || language === 'yml' ? source : undefined)
      if (yaml === undefined) continue
      const document = parseDocument(yaml)
      assert.equal(document.errors.length, 0, path + ': ' + document.errors.join('\n'))
      visit(document, (_, node) => {
        if (isCollection(node) && node.items.length) assert.ok(!node.flow, path + ' must use block YAML in examples')
      })
    }
    assert.doesNotMatch(markdown, /`tools:[ \t]*\[[^\]\n]+\]`/, path + ' must list tools one per line')
    assert.ok(markdown.includes(publication.runtime), path + ' must identify the same publication')
    assert.doesNotMatch(markdown, /<\/?(?:Callout|Tabs|Tab|Steps|Step|Cards|Card)\b/, 'Components must retain readable text')
    for (const match of markdown.matchAll(/\]\(([\/#][^)\s]*)\)/g)) {
      const target = new URL(match[1]!, new URL(path, origin))
      links.add(target.pathname + target.hash)
    }
  })
  const sdkDownloads = [...(pages.get('/reference/sdk') ?? '').matchAll(/\]\((\/downloads\/[a-f0-9]{64}\/[^)\s]+)\)/g)].map(match => match[1]!)
  assert.deepEqual(sdkDownloads.map(path => path.slice(path.lastIndexOf('.'))).sort(), ['.tgz', '.whl'])
  await each([...links], 8, undefined, async target => {
    const {pathname: link, hash} = new URL(target, origin)
    if (hash) assert.ok(anchors.get(link)?.has(decodeURIComponent(hash.slice(1))), 'Missing anchor: ' + target)
    if (anchors.has(link) || link === '/api/mcp') return
    if (!link.startsWith('/downloads/')) {await read(link); return}
    const response = await fetch(new URL(link, origin), {signal: AbortSignal.timeout(10000)})
    assert.equal(response.status, 200, link)
    assert.equal(createHash('sha256').update(new Uint8Array(await response.arrayBuffer())).digest('hex'), link.split('/')[2], link)
  })
  const tools = pages.get('/tools')!
  const ids = [...tools.matchAll(/^\| `([^`]+)` \|/gm)].map(([, id]) => id)
  assert.deepEqual(ids.sort(), [...nativeOperations.values()].map(tool => tool.id).sort(),
    'The published tools must match the runtime catalog')
  const [search, sitemap, robots] = await Promise.all([
    read('/api/search?query=request%20identity').then(JSON.parse) as Promise<unknown[]>,
    read('/sitemap.xml'),
    read('/robots.txt'),
    ...['/CONTRIBUTING', '/markdown/CONTRIBUTING', '/reference/removed-operation'].map(async path => {
      const response = await fetch(new URL(path, origin), {signal: AbortSignal.timeout(10000)})
      assert.equal(response.status, 404, path)
      await response.body?.cancel()
    }),
  ])
  const api = pages.get('/reference/http')
  assert.ok(api, 'Runtime HTTP reference must be discoverable')
  const published = [...api.matchAll(/^\| `([^`]+)` \| ([A-Z]+) \| `([^`]+)` \|/gm)]
    .map(([, id, method, path]) => [id, method, path])
  const expected = Object.entries(routes).map(([id, {method, path}]) => [id, method, path])
  assert.deepEqual(published.sort(), expected.sort(), 'Each listener operation must appear exactly once with its method and path')
  assert.ok(search.length > 0, 'Search must find the documented recovery contract')
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]!)
  assert.deepEqual(urls.sort(), paths.map(path => new URL(path, publication.documentationOrigin).href).sort(),
    'The agent index and sitemap must cover the same canonical pages')
  assert.ok(robots.includes(new URL('/sitemap.xml', publication.documentationOrigin).href))
  const client = new Client({name: 'berry-documentation-check', version: '1.0.0'}, {capabilities: {}})
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL('/api/mcp', origin)))
    const tools = await client.listTools()
    assert.deepEqual(tools.tools.map(tool => tool.name).sort(), ['get_page', 'list_pages', 'search'])
    for (const [query, expected] of [['How do I resume an AI agent after a crash?', '/recovery'],
      ['berry.skills', '/packages'], ['Choose an execution pattern', '/use-cases']] as const) {
      const found = await client.callTool({name: 'search', arguments: {query}})
      const result = found.content[0]
      assert.ok(!found.isError && result?.type === 'text', query)
      const hits = JSON.parse(result.text) as {type: string; url: string}[]
      assert.ok(hits.filter(hit => hit.type === 'page').slice(0, 3).some(hit => hit.url === expected), query)
    }
    const page = await client.callTool({name: 'get_page', arguments: {url: '/quickstart'}})
    assert.notEqual(page.isError, true)
    assert.ok(JSON.stringify(page.content).includes(publication.runtime))
    const quickstart = pages.get('/quickstart')!
    const [, agent, manual] = quickstart.split(/^## /m)
    assert.ok(agent && agent.startsWith('Set up with your coding agent') && manual?.startsWith('Install Berry'),
      'Quickstart must lead with agent setup followed by manual installation')
    const skillURL = publication.documentationOrigin + '/skills/runtime/SKILL.md'
    const prompt = /^```text title="Copy for agent"\n([^\n]+)\n```$/m.exec(agent)?.[1]
    assert.ok(prompt?.includes(skillURL) && JSON.stringify(page.content).includes(skillURL), 'The agent setup prompt must link to the runtime skill')
    const skill = await read(new URL(skillURL).pathname)
    assert.match(skill, /^---\r?\nname: runtime\r?\n/)
    assert.ok(skill.includes('## Set up access'))
    for (const guide of [quickstart, skill]) {
      assert.ok(guide.includes('curl -fsSL ' + publication.repositoryOrigin + '/install.sh | sh'))
      assert.ok(guide.includes('irm ' + publication.repositoryOrigin + '/install.ps1 | iex'))
    }
    assert.match(quickstart, /^```sh\nberry\n```$/m)
    for (const match of skill.matchAll(/\]\(([^)\s]+)\)/g)) {
      const href = match[1]!
      const url = new URL(href)
      assert.equal(url.origin, publication.documentationOrigin, href)
      if (['/llms.txt', '/api/mcp', '/publication.json'].includes(url.pathname)) continue
      const path = url.pathname.replace(/^\/markdown\//, '/')
      assert.ok(anchors.has(path), href)
      if (url.hash) assert.ok(anchors.get(path)?.has(decodeURIComponent(url.hash.slice(1))), href)
    }
    assert.equal((await client.callTool({name: 'get_page', arguments: {url: '/CONTRIBUTING'}})).isError, true)
    console.log(JSON.stringify({documentation: 'passed', pages: paths.length, localLinks: links.size, runtime: publication.runtime, mcp: 'list, search, read'}))
  } finally {await client.close()}
}

if (import.meta.main) {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {'local-artifact': {type: 'boolean'}, 'source-link': {type: 'string', multiple: true}}})
  if (!positionals[0] || positionals.length > 2) throw new Error('Usage: node verify.mjs ORIGIN [COMMIT] [--local-artifact]')
  await verifyPublication(positionals[0], positionals[1], values['local-artifact'], values['source-link'])
}
