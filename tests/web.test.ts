import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createServer, request as requestHTTP} from 'node:http'
import type {lookup} from 'node:dns/promises'
import {gzipSync} from 'node:zlib'
import {mkdtempSync, mkdirSync, rmSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {PublicHttp, publicAddress, webFailure, type WebReader, type WebResponse, WebError} from '../adapters/http/client.ts'
import {DuckDuckGoSearch, SerperSearch, duckResults} from '../components/web/search.ts'
import {readableHTML, pageMetadata} from '../components/web/html.ts'
import {LinkPreviews} from '../components/web/preview.ts'
import {SearchComponent} from '../components/web/search-component.ts'
import {webTools, webLimits} from '../components/web/tools.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {buildComposition} from '../native/build.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {stringify} from 'yaml'
import {readContent} from '../machine/ports/content.ts'
import type {Json} from '../machine/memory/value.ts'

const signal = () => AbortSignal.timeout(5000)
const reply = (text: string | Buffer, type = 'text/html', status = 200, url = 'https://example.com/page'): WebResponse => ({url, status, headers: {'content-type': type}, bytes: Buffer.from(text)})
const reader = (response: WebResponse): WebReader => ({async read() { return response }})
const directory = (t: TestContext): string => {
  const path = mkdtempSync(join(tmpdir(), 'berry-web-'))
  t.after(() => rmSync(path, {recursive: true, force: true})); return path
}
const bindings = (http: WebReader, workspace?: Workspace) => {
  class ControlledSearch extends SearchComponent {
    readonly provider = 'duckduckgo'
    readonly #search = new DuckDuckGoSearch(http)
    search(query: string, limit: number, signal: AbortSignal) {return this.#search.search(query, limit, signal)}
  }
  return [...webTools(http, workspace), ...new ControlledSearch('search').start().bindings!]
}
async function call(http: WebReader, name: string, args: Json, workspace?: Workspace) {
  const binding = bindings(http, workspace).find(item => item.id === name)!
  assert.ok('tool' in binding)
  return binding.tool.execute(args, {id: 'web-test', signal: signal()})
}

test('public egress validates every DNS answer and redirect, pins connections, bounds encoded and decoded bodies', async t => {
  const server = createServer((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, {location: 'https://127.0.0.1/secret'}).end(); return }
    if (req.url === '/loop') { res.writeHead(302, {location: '/loop'}).end(); return }
    if (req.url === '/gzip') { res.writeHead(200, {'content-encoding': 'gzip'}).end(gzipSync('x'.repeat(10000))); return }
    if (req.url === '/cut') { res.writeHead(200, {'content-length': 20}); res.write('abc'); setImmediate(() => res.destroy()); return }
    if (req.url === '/slow') return
    res.writeHead(200, {'content-type': 'text/plain', 'set-cookie': 'private=yes'}).end('hello')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const port = (server.address() as {port: number}).port
  let opened = 0
  const lookups: string[] = []
  const http = new PublicHttp({lookup: (async (host: string) => { lookups.push(host); return [{address: host === 'private.test' ? '127.0.0.1' : '93.184.216.34', family: 4}] }) as unknown as typeof lookup,
    request: (url, options, receive) => {
      opened++
      options.lookup!(url.hostname, {}, (error, address) => { assert.equal(error, null); assert.equal(address, '93.184.216.34') })
      return requestHTTP({ ...options, host: '127.0.0.1', port, path: url.pathname, lookup: undefined}, receive)
    }})
  const response = await http.read('https://public.test/', 100, signal())
  assert.equal(response.bytes.toString(), 'hello'); assert.equal(response.headers['set-cookie'], undefined)
  await assert.rejects(http.read('https://public.test/redirect', 100, signal()), /private, local/)
  await assert.rejects(http.read('https://private.test/', 100, signal()), /private, local/)
  assert.deepEqual(lookups.slice(0, 3), ['public.test', 'public.test', 'private.test'])
  assert.equal(opened, 2, 'denied addresses never open a connection')
  await assert.rejects(http.read('http://public.test/loop', 100, signal()), /five redirects/)
  await assert.rejects(http.read('http://public.test/gzip', 100, signal()), /exceeds 100 bytes/)
  await assert.rejects(http.read('http://public.test/cut', 100, signal()))
  await assert.rejects(http.read('http://public.test/slow', 100, AbortSignal.timeout(30)))
  await assert.rejects(http.read('http://public.test/loop', 100, signal(), {method: 'POST'}), /must not redirect/)
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '0.0.0.0', '224.0.0.1', '2001:db8::1', '2002:7f00:1::']) assert.equal(publicAddress(address), false, address)
  assert.equal(publicAddress('8.8.8.8'), true); assert.equal(publicAddress('2606:4700:4700::1111'), true)
  const mixed = new PublicHttp({lookup: (async () => [{address: '8.8.8.8', family: 4}, {address: '10.1.1.1', family: 4}]) as unknown as typeof lookup})
  await assert.rejects(mixed.read('https://mixed.test', 100, signal()), /private, local/)
  const slowDNS = new PublicHttp({lookup: (() => new Promise(() => {})) as unknown as typeof lookup})
  await assert.rejects(slowDNS.read('https://slow.test', 100, AbortSignal.timeout(30)))
})

test('HTML extraction keeps readable text and absolute source links without scripts or data payloads', async () => {
  const html = `<html><head><title>Plain &amp; simple</title><meta property="og:description" content="Description"><link rel="alternate" type="application/json+oembed" href="/oembed"></head><body><nav>menu</nav><script>secret()</script><p>Hello <img alt="meal" src="data:image/png;base64,${'a'.repeat(2000)}"> <a href="/more">More</a></p><pre>a   b</pre></body></html>`
  const text = readableHTML(html, 'https://example.com/start')
  assert.match(text, /Hello meal/); assert.match(text, /https:\/\/example.com\/more/); assert.match(text, /a   b/)
  assert.doesNotMatch(text, /secret|menu|base64|data:/)
  assert.deepEqual(pageMetadata(html, 'https://example.com'), {title: 'Plain & simple', description: 'Description', oembed: 'https://example.com/oembed'})
  const result = await call(reader(reply('x'.repeat(webLimits.maxTextChars + 10), 'text/plain')), 'web_fetch', {url: 'https://example.com'})
  assert.equal(result.isError, false); assert.equal((result.content as {truncated: boolean}).truncated, true)
  assert.equal((result.content as {text: string}).text.length, webLimits.maxTextChars)
  const failed = await call(reader(reply('<h1>Missing page</h1>', 'text/html', 404)), 'web_fetch', {url: 'https://example.com/missing'})
  assert.equal(failed.isError, true); assert.match(JSON.stringify(failed.content), /Missing page/i)
  const gated = await call(reader(reply('<title>Just a moment...</title>', 'text/html', 200)), 'web_fetch', {url: 'https://example.com'})
  assert.equal(gated.isError, true); assert.match(JSON.stringify(gated.content), /challenged/)
  const binary = Buffer.from([0, 255, 4])
  const media = await call(reader(reply(binary, 'image/png')), 'web_fetch', {url: 'https://example.com', format: 'media'})
  assert.equal(media.isError, false); assert.deepEqual(readContent(media.content)!.parts[1], {mediaType: 'image/png', raw: binary.toString('base64')})
})

test('downloads use existing workspace publication, exact bytes and version conflicts; errors never save bodies', async t => {
  const path = directory(t), workspace = new Workspace(path)
  t.after(() => workspace.close())
  const bytes = Buffer.from([0, 255, 128]), http = reader(reply(bytes, 'application/octet-stream'))
  const first = await call(http, 'web_fetch', {url: 'https://example.com', to: 'downloads/image.bin'}, workspace)
  assert.equal(first.isError, false); assert.deepEqual(readFileSync(join(path, 'downloads/image.bin')), bytes)
  assert.equal((await call(http, 'web_fetch', {url: 'https://example.com', to: 'downloads/image.bin'}, workspace)).isError, true)
  const version = (first.content as {file: {version: string}}).file.version
  const second = await call(reader(reply('next', 'text/plain')), 'web_fetch', {url: 'https://example.com', to: 'downloads/image.bin', version}, workspace)
  assert.equal(second.isError, false)
  assert.equal((await call(http, 'web_fetch', {url: 'https://example.com', to: 'downloads/image.bin', version}, workspace)).isError, true)
  assert.equal((await call(http, 'web_fetch', {url: 'https://example.com', to: '../escape'}, workspace)).isError, true)
  assert.equal((await call(reader(reply('not found', 'text/plain', 404)), 'web_fetch', {url: 'https://example.com', to: 'downloads/image.bin'}, workspace)).isError, true)
  assert.equal(readFileSync(join(path, 'downloads/image.bin'), 'utf8'), 'next')
  const binding = bindings(http, workspace).find(item => item.id === 'web_fetch')!
  assert.ok('tool' in binding)
  const tool = binding.tool
  assert.equal(await tool.recover!({url: 'https://example.com', to: 'downloads/new.bin'}, {id: 'lost', signal: signal()}), undefined, 'downloads are not replayed after unknown effects')
})

const searchHTML = '<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fone">First <b>result</b></a><a class="result__snippet">Some &amp; useful text</a></div>'
test('search providers normalize results and refuse challenges/malformed replies without credential disclosure or fallback', async () => {
  assert.deepEqual(duckResults(searchHTML + searchHTML, 10), [{title: 'First result', url: 'https://example.com/one', snippet: 'Some & useful text'}])
  assert.equal((await new DuckDuckGoSearch(reader(reply(searchHTML))).search('test', 10, signal())).results.length, 1)
  await assert.rejects(new DuckDuckGoSearch(reader(reply('<form id="challenge-form">', 'text/html', 202))).search('test', 10, signal()), /challenge/)
  await assert.rejects(new DuckDuckGoSearch(reader(reply('unexpected'))).search('test', 10, signal()), /no recognized/)
  assert.deepEqual((await new DuckDuckGoSearch(reader(reply('<div class="no-results">Nothing</div>'))).search('test', 10, signal())).results, [])
  const http: WebReader = {async read(url, _max, _signal, options) {
    assert.equal(url, 'https://google.serper.dev/search'); assert.equal(options!.headers!['x-api-key'], 'test-key')
    assert.equal(options!.redirects, false); assert.deepEqual(JSON.parse(options!.body!), {q: 'test', num: 1})
    return reply(JSON.stringify({organic: [{link: 'https://example.com', title: 'Example', snippet: 'Source', date: 'Today'}], answerBox: {answer: '42', link: 'https://example.com'}}), 'application/json')
  }}
  const response = await new SerperSearch(http, 'test-key').search('test', 1, signal())
  assert.equal(response.provider, 'serper'); assert.equal(response.answer!.text, '42')
  const bad: WebReader = {async read() { throw new Error('secret-key https://private/query?token=secret') }}
  const result = await call(bad, 'web_fetch', {url: 'https://example.com'})
  assert.equal(result.isError, true); assert.doesNotMatch(JSON.stringify(result), /secret-key|private/)
  const failure = webFailure(Object.assign(new Error('private'), {code: 'ECONNRESET'}), signal())
  assert.equal(failure.error.code, 'ECONNRESET')
})

test('preview discovery reuses public HTTP, ignores active oEmbed HTML and validates thumbnail bytes', async () => {
  const urls: string[] = []
  const http: WebReader = {async read(url) {
    urls.push(url)
    if (url.endsWith('/page')) return reply('<head><title>Page</title><link rel="alternate" type="application/json+oembed" href="/embed"></head>')
    if (url.endsWith('/embed')) return reply(JSON.stringify({version: '1.0', title: 'Embed title', author_name: 'Author', html: '<script>steal()</script>', thumbnail_url: '/thumb'}), 'application/json', 200, url)
    return reply(Buffer.from('89504e470d0a1a0a', 'hex'), 'image/png', 200, url)
  }}
  const preview = await new LinkPreviews(http).read('https://example.com/page', signal())
  assert.equal(preview.title, 'Embed title'); assert.equal(preview.description, 'Author'); assert.match(preview.image!, /^data:image\/png;base64,/)
  assert.doesNotMatch(JSON.stringify(preview), /steal|<script/)
  assert.deepEqual(urls, ['https://example.com/page', 'https://example.com/embed', 'https://example.com/thumb'])
  const broken: WebReader = {async read(url) { if (url.endsWith('/thumb')) throw new WebError('address_refused', 'Not public'); return reply('<head><title>Still useful</title><meta property="og:image" content="/thumb"></head>') }}
  assert.equal((await new LinkPreviews(broken).read('https://example.com/page', signal())).title, 'Still useful')
})

test('ordinary native agents share web Tools under grants and retain accepted results after reopening', async t => {
  const path = directory(t), work = join(path, 'workspace'); mkdirSync(work)
  const workspace = new Workspace(work), code = new JavaScript()
  t.after(() => code.close()); t.after(() => workspace.close())
  let requests = 0
  const http: WebReader = {async read(url) { requests++; return url.includes('duckduckgo') ? reply(searchHTML) : reply('<h1>Shared source</h1>') }}
  const tools = bindings(http, workspace), catalog = new ModelCatalog([])
  const options = {load: compositionLoader(catalog, ['web_search', 'web_fetch'], code)}
  let machine = await compose(join(path, 'history.sqlite'), tools, 2, options)
  t.after(() => machine.close())
  const source = (name: string, tool: string) => ({path: `${name}.md`, content: `---\n${stringify({name, description: 'Web composition witness', language: 'javascript', tools: [tool]})}---\nexport default async function(input, tools) { return tools.${tool}(input) }`})
  const bundle = buildComposition([source('research', 'web_search'), source('reader', 'web_fetch')], 'research', ['reader'], ['web_search', 'web_fetch'])
  await assert.rejects(machine.prepare(bundle, ['web_search']), /denied|permission|grant/i)
  const root = await machine.prepare(bundle, ['web_search', 'web_fetch'])
  const budget = () => ({calls: 16, steps: 24, concurrency: 2, deadline: Date.now() + 10000})
  const search = await machine.invoke(root, 'research', {query: 'test'}, budget())
  const searchResult = await machine.run(search)
  assert.equal(searchResult.status, 'completed')
  const fetch = await machine.invoke(root, 'reader', {url: 'https://example.com/page'}, budget())
  const observed = await machine.run(fetch)
  assert.equal(observed.status, 'completed'); assert.match(JSON.stringify(observed), /Shared source/i)
  await machine.close()
  machine = await compose(join(path, 'history.sqlite'), tools, 2, options)
  assert.deepEqual(await machine.run(fetch), observed)
  assert.equal(requests, 2, 'terminal reads are never re-dispatched during restoration')
})
