import {WebError} from '../adapters/http/web-url.ts'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer, request as requestHTTP} from 'node:http'
import {webLookup} from '../adapters/http/web-lookup.ts'
import {gzipSync} from 'node:zlib'
import {join} from 'node:path'
import {PublicHttp, publicAddress, type WebReader, type WebResponse} from '../adapters/http/client.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {pageMetadata} from '../adapters/web/html.ts'
import {readableHTML} from '../adapters/http/html.ts'
import {LinkPreviews} from '../adapters/web/link-previews.ts'
import {webReads, webLimits} from '../adapters/web/reads.ts'
import {assembleControl} from '../runtime/runtime.ts'
import {History} from '../runtime/history/history.ts'
import {checkpointLimits} from '../runtime/control/session/checkpoint.ts'
import {SQLiteStore} from '../adapters/storage/sqlite.ts'
import {sqliteWriterTimeoutMs} from '../host/execution-limits.ts'
import {interrupted} from '../utils/promise.ts'
import {testLog} from './diagnostics.ts'
import {storageDirectory} from './fixtures/storage-directory.ts'
import type {Value} from '../runtime/memory/value.ts'

const signal = () => AbortSignal.timeout(5000)
const reply = (text: string | Buffer, type = 'text/html', status = 200, url = 'https://example.com/page'): WebResponse => ({url, status, headers: {'content-type': type}, bytes: Buffer.from(text)})

test('public egress validates every DNS answer and redirect, pins connections, bounds encoded and decoded bodies', async t => {
  const server = createServer((req, res) => {
    if (req.url === '/post') {res.writeHead(req.headers['content-length'] ? 200 : 411); req.pipe(res); return}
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
  let synthetic = false, v6: string | undefined
  const resolving = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const queries: string[] = []
  const lookup = webLookup({async read(raw, _maximum, active, request) {
    const url = new URL(raw)
    assert.equal(url.protocol, 'https:')
    assert.deepEqual(request, {redirects: false})
    assert.deepEqual([...url.searchParams.keys()], ['name', 'type'])
    const type = url.searchParams.get('type') === 'A' ? 1 : 28
    const name = url.searchParams.get('name') + '.'
    queries.push(name)
    resolving.resolve()
    await interrupted(finish.promise, active)
    const data = type === 1 ? '93.184.216.34' : v6
    return reply(JSON.stringify({Status: 0, TC: false, Question: [{name, type}], Answer: data ? [{type, name, data}] : []}), 'application/json')
  }}, undefined, async host => {
    lookups.push(host)
    if (host === 'berry.invalid.' && !synthetic) throw Object.assign(new Error(), {code: 'ENOTFOUND'})
    if (host === 'mixed.example.org') return [{address: '198.18.0.7', family: 4}, {address: '10.0.0.1', family: 4}]
    if (host === 'berry.invalid.' || host === 'cdn.example.org' || host === 'host.local') return [{address: '198.18.0.7', family: 4}]
    return [{address: host === 'private.test' ? '127.0.0.1' : '93.184.216.34', family: 4}]
  })
  const http = new PublicHttp({lookup,
    request: (url, options) => {
      opened++
      options.lookup!(url.hostname, {}, (error, address) => { assert.equal(error, null); assert.equal(address, '93.184.216.34') })
      return requestHTTP({ ...options, host: '127.0.0.1', port, path: url.pathname, lookup: undefined})
    }})
  const response = await http.read('https://public.test/', 100, signal())
  assert.equal(response.bytes.toString(), 'hello'); assert.equal(response.headers['set-cookie'], undefined)
  await assert.rejects(http.read('https://public.test/redirect', 100, signal()), /private, local/)
  await assert.rejects(http.read('https://private.test/', 100, signal()), /private, local/)
  assert.deepEqual(lookups.slice(0, 3), ['public.test', 'public.test', 'private.test'])
  assert.equal(opened, 2, 'denied addresses never open a connection')
  const asset = 'https://cdn.example.org/file?token=private'
  await assert.rejects(http.read(asset, 100, signal()), /private, local/)
  synthetic = true
  for (const host of ['198.18.0.7', 'host.local', 'mixed.example.org']) {
    await assert.rejects(http.read('https://' + host, 100, signal()), /private, local/)
  }
  assert.deepEqual(queries, [])
  const stop = new AbortController()
  const first = http.read(asset, 100, stop.signal)
  const second = http.read(asset, 100, signal())
  await interrupted(resolving.promise, signal())
  stop.abort()
  await assert.rejects(first, {name: 'AbortError'})
  finish.resolve()
  assert.equal((await second).bytes.toString(), 'hello')
  assert.deepEqual(queries, ['cdn.example.org.', 'cdn.example.org.'])
  v6 = '::1'
  await assert.rejects(http.read(asset, 100, signal()), /private, local/)
  assert.equal(opened, 3, 'a private record in either family refuses the entire destination')
  for (const body of ['{"value":"caf\u00e9"}', Buffer.from([0, 255, 128])]) {
    const sent = await http.read('https://public.test/post', 100, signal(), {method: 'POST', body})
    assert.equal(sent.status, 200, 'Finite provider bodies retain their known length')
    assert.deepEqual(sent.bytes, Buffer.from(body))
  }
  await assert.rejects(http.read('http://public.test/loop', 100, signal()), /five redirects/)
  await assert.rejects(http.read('http://public.test/gzip', 100, signal()), /exceeds 100 bytes/)
  await assert.rejects(http.read('http://public.test/cut', 100, signal()))
  await assert.rejects(http.read('http://public.test/slow', 100, AbortSignal.timeout(30)))
  await assert.rejects(http.read('http://public.test/loop', 100, signal(), {method: 'POST'}), /must not redirect/)
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '0.0.0.0', '224.0.0.1', '2001:db8::1', '2002:7f00:1::']) assert.equal(publicAddress(address), false, address)
  assert.equal(publicAddress('8.8.8.8'), true); assert.equal(publicAddress('2606:4700:4700::1111'), true)
  const mixed = new PublicHttp({lookup: async () => [{address: '8.8.8.8', family: 4}, {address: '10.1.1.1', family: 4}]})
  await assert.rejects(mixed.read('https://mixed.test', 100, signal()), /private, local/)
  const slowDNS = new PublicHttp({lookup: () => new Promise(() => {})})
  await assert.rejects(slowDNS.read('https://slow.test', 100, AbortSignal.timeout(30)))
})

test('HTML extraction keeps readable text and absolute source links without scripts or data payloads', async () => {
  const html = `<html><head><title>Plain &amp; simple</title><meta property="og:description" content="Description"><link rel="alternate" type="application/json+oembed" href="/oembed"></head><body><nav>menu</nav><script>secret()</script><p>Hello <img alt="meal" src="data:image/png;base64,${'a'.repeat(2000)}"> <a href="/more">More</a></p><pre>a   b</pre></body></html>`
  const text = readableHTML(html, 'https://example.com/start')
  assert.match(text, /Hello meal/); assert.match(text, /https:\/\/example.com\/more/); assert.match(text, /a   b/)
  assert.doesNotMatch(text, /secret|menu|base64|data:/)
  assert.deepEqual(pageMetadata(html, 'https://example.com'), {title: 'Plain & simple', description: 'Description', oembed: 'https://example.com/oembed'})
})

test('web reads enforce grants and input bounds before HTTP, preserve media bytes and classify unsuccessful reads', async t => {
  let calls = 0, resets = 0
  let response = reply('x'.repeat(webLimits.maxBytes + 10), 'text/plain')
  const http: WebReader = {async read(_url, maximum) {
    calls++
    if (resets > 0) {resets--; throw Object.assign(new Error('private'), {code: 'ECONNRESET'})}
    if (response.bytes.length > maximum) throw new WebError('response_too_large', 'Response exceeds the byte allowance')
    return response
  }}
  const bindings = webReads(http).map(([, definition]) => definition)
  const runtime = assembleControl({id: 'web', identify: randomUUID, clock: new SystemClock(), bindings,
    limits: {sessions: 8, calls: 16, dispatches: 2, receipts: 32, cleanupMs: 1000, valueBytes: 8 << 20, io: {messages: 8, bytes: 65536}}})
  t.after(() => runtime.close())
  let id = 0
  const run = async (args: Record<string, Value>, permissions = ['web.fetch']) => {
    const receipt = await runtime.start('web.fetch', {url: 'https://example.com', ...args},
      {id: 'read-' + ++id, permissions, deadline: Date.now() + 5000})
    return (await receipt.attachment!.done).thread.call.outcome
  }
  await assert.rejects(run({}, []))
  await assert.rejects(run({to: 'downloads/file'}))
  await assert.rejects(run({method: 'HEAD', find: 'needle'}))
  await assert.rejects(run({format: 'media', offset: 1}))
  assert.equal(calls, 0)
  assert.partialDeepStrictEqual(await run({}), {status: 'completed', value: {
    truncated: true, nextOffset: webLimits.maxBytes, text: 'x'.repeat(webLimits.maxBytes), characters: webLimits.maxBytes + 10}})
  const prefix = 'İ'.repeat(webLimits.maxBytes / 2 - 1) + '🍓'
  response = reply('<body><script>' + ' '.repeat(1500000) + '</script><p>' + prefix + ' See C++. [source]</p></body>')
  const first = await run({})
  assert.equal(first?.status, 'completed')
  const continuation = (first!.value as {nextOffset: number}).nextOffset
  assert.equal(continuation, webLimits.maxBytes / 2 - 1)
  assert.partialDeepStrictEqual(await run({offset: continuation}), {status: 'completed', value: {text: '🍓 See C++. [source]', truncated: false}})
  const found = await run({find: 'c++.'})
  assert.partialDeepStrictEqual(found, {status: 'completed', value: {matchOffset: prefix.length + 5}})
  assert.match((found!.value as {text: string}).text, /See C\+\+\. \[source\]$/)
  assert.partialDeepStrictEqual(await run({find: 'C++.', offset: prefix.length + 6}), {status: 'completed', value: {matchOffset: null, text: ''}})
  response = reply(Buffer.from([0, 255, 4]), 'image/png')
  const media = await run({format: 'media'})
  assert.equal(media?.status, 'completed')
  assert.deepEqual((media!.value as {parts: Value[]}).parts[1], {mediaType: 'image/png', raw: 'AP8E'})
  const {projectResult} = await import('../runtime/context/page.ts')
  const {generationMedia} = await import('../adapters/models/generation-media.ts')
  const {userContent} = await import('../adapters/models/openai/content.ts')
  response = reply(Buffer.alloc(4096, 3), 'image/jpeg')
  const photo = (await run({format: 'media'}))!
  const outcome = projectResult('photo', photo, 512)
  const projected = await generationMedia({input: 'Describe', instructions: '', tools: [], turns: [], output: {}, config: {},
    notifications: [{id: 'photo', outcome}]}, ['text', 'image'], 8192, {signal: t.signal, content: {async open() {throw Error('Unexpected file')}}}, userContent)
  const receipt = projected.input.notifications[0]!
  assert.deepEqual(projected.media.get(receipt), [{type: 'input_image', image_url: 'data:image/jpeg;base64,' + response.bytes.toString('base64')}])
  assert.doesNotMatch(JSON.stringify(receipt), /"raw"|AwMDAwMD/)
  assert.equal(outcome, photo, 'native projection must preserve the original receipt')
  response = reply('<title>Just a moment...</title>')
  assert.partialDeepStrictEqual(await run({}), {status: 'failed', value: {error: {type: 'challenged'}}})
  response = reply('Missing page', 'text/plain', 404)
  assert.partialDeepStrictEqual(await run({format: 'media'}), {status: 'failed', value: {status: 404, text: 'Missing page'}})
  assert.partialDeepStrictEqual(await run({method: 'HEAD'}), {status: 'failed', value: {status: 404, error: {type: 'http_error', message: 'HTTP 404 Not Found'}}})
  response = reply('<title>Vercel Security Checkpoint</title>', 'text/html', 429)
  response = {...response, headers: {...response.headers, 'retry-after': '120'}}
  const beforeChallenge = calls
  assert.partialDeepStrictEqual(await run({}), {status: 'failed', value: {status: 429, retryAfterMs: 120000, error: {type: 'challenged'}}})
  assert.equal(calls, beforeChallenge + 1)
  response = reply('Recovered', 'text/plain')
  resets = 1
  assert.partialDeepStrictEqual(await run({}), {status: 'completed', value: {text: 'Recovered'}})
  resets = 3
  const exhausted = await run({})
  assert.equal(resets, 1)
  assert.partialDeepStrictEqual(exhausted, {status: 'failed', value: {error: {type: 'transport_error', code: 'ECONNRESET'}}})
  assert.doesNotMatch(JSON.stringify(exhausted), /private/)
})

test('web search admits one anonymous query and returns distinct ranked sources or an explicit upstream failure', async t => {
  const requests: URL[] = []
  const json = (data: unknown) => reply(JSON.stringify(data), 'application/json')
  let response = json({results: [
    {url: 'javascript:void(0)', title: 'Bad link'}, {url: 'https://user:pass@example.org/', title: 'Credentials'},
    {url: 'https://example.org/one#top', title: 'C++ & Rust', content: 'A library.'},
    {url: 'https://example.org/one', title: 'Duplicate'}, {url: 'https://example.org/two', title: 'Another result on the same host'},
    {url: 'https://example.net/', title: 'Third'},
  ]})
  const bindings = webReads({async read(url, _bytes, _signal, request) {
    assert.equal(request?.redirects, false)
    requests.push(new URL(url))
    return response
  }}).map(([, binding]) => binding)
  const runtime = assembleControl({id: 'search', identify: randomUUID, clock: new SystemClock(), bindings,
    limits: {sessions: 16, calls: 16, dispatches: 2, receipts: 32, cleanupMs: 1000, valueBytes: 65536, io: {messages: 8, bytes: 65536}}})
  t.after(() => runtime.close())
  const query = 'site:example.org "C++ café" & q=a#b'
  const run = async (input: Value, permissions = ['web.search']) => {
    const receipt = await runtime.start('web.search', input, {id: randomUUID(), permissions, deadline: Date.now() + 5000})
    return (await receipt.attachment!.done).thread.call.outcome
  }
  await assert.rejects(run({query}, ['web.fetch']))
  for (const input of [{query: ' \t'}, {query: 'x'.repeat(4097)}, {query, limit: 0}, {query, limit: 1.5}, {query, limit: 21}]) {
    await assert.rejects(run(input))
  }
  assert.equal(requests.length, 0)
  assert.deepEqual(await run({query, limit: 2}), {status: 'completed', value: {results: [
    {title: 'C++ & Rust', url: 'https://example.org/one', snippet: 'A library.'},
    {title: 'Another result on the same host', url: 'https://example.org/two', snippet: ''},
  ]}})
  assert.equal(requests[0]!.origin + requests[0]!.pathname, 'https://api.mwmbl.org/api/v2/search/')
  assert.deepEqual([...requests[0]!.searchParams], [['q', query]])
  response = json({results: []})
  assert.partialDeepStrictEqual(await run({query}), {status: 'completed', value: {results: []}})
  for (const [page, type] of [
    [reply('wait', 'text/plain', 429), 'rate_limited'], [reply('{', 'application/json'), 'invalid_response'],
    [reply('upstream down', 'text/plain', 503), 'upstream_error'], [reply('[]', 'application/json'), 'invalid_response'],
    [reply('<title>Search</title>'), 'invalid_response'],
  ] as const) {
    response = page
    assert.partialDeepStrictEqual(await run({query}), {status: 'failed', value: {error: {type}}})
  }
  assert.equal(requests.length, 7)
})

test('independent runtimes release only their own web request for the same saved session ID', {timeout: 15000}, async t => {
  const directory = await storageDirectory(t, 'berry-web-release-')
  // Each request stays open until its gate is released, across the durable stop receipt.
  const clock = new SystemClock()
  t.mock.method(clock, 'now', () => 1000)
  const limits = {sessions: 1, receipts: 8, calls: 8, dispatches: 1, cleanupMs: 1000, valueBytes: 8192, io: {messages: 2, bytes: 1024}}
  const storage = {...checkpointLimits(limits), pending: 8, timeoutMs: sqliteWriterTimeoutMs}
  const gate = () => ({entered: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>()})
  const firstRequest = gate(), secondRequest = gate()
  const bindings = webReads({async read(url, _maximum, signal) {
    const request = url.endsWith('/first') ? firstRequest : secondRequest
    request.entered.resolve()
    await request.finish.promise
    signal.throwIfAborted()
    return reply('ok')
  }}).map(([, binding]) => binding)
  async function open(id: string, request: typeof firstRequest) {
    const store = await SQLiteStore.open(join(directory.path, id), storage, testLog())
    directory.after(() => store.close())
    const runtime = assembleControl({id, identify: randomUUID, clock, bindings, limits, history: new History(id, store, storage)})
    directory.after(async () => {request.finish.resolve(); await runtime.close()})
    const {attachment} = await runtime.start('web.fetch', {url: 'https://example.test/' + id}, {
      id: 'same', persist: true, permissions: ['web.fetch'], deadline: Number.MAX_SAFE_INTEGER})
    await interrupted(request.entered.promise, t.signal)
    return attachment!
  }
  const first = await open('first', firstRequest), second = await open('second', secondRequest)
  assert.equal(first.view.thread.call.id, second.view.thread.call.id)
  await first.stop()
  assert.notEqual(first.view.thread.call.release, 'released')
  firstRequest.finish.resolve()
  const {call} = (await first.done).thread
  assert.equal(call.release, 'released')
  assert.equal(call.cleanup, null)
  assert.equal(call.cancellation, 'cancelled')
  assert.equal(call.outcome?.status, 'unknown')
  assert.equal(second.view.thread.call.outcome, null)
  secondRequest.finish.resolve()
  assert.equal((await second.done).thread.call.outcome?.status, 'completed')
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

test('preview retains original file bytes and charset, and cancels abandoned reads', async () => {
  const bytes = Buffer.from('caf\xe9', 'latin1'), mime = 'text/markdown; charset=windows-1252'
  const previews = new LinkPreviews({async read(url) {return reply(bytes, mime, 200, url)}})
  const result = await previews.read('https://example.com/file', signal())
  assert.deepEqual(result.media, {mediaType: mime, raw: bytes.toString('base64'), filename: 'file'})
  const lifetime = new AbortController()
  const pending = new LinkPreviews({read: async (_url, _maximum, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), {once: true})
  })}).read('https://example.com/slow', lifetime.signal)
  lifetime.abort(new Error('Left link'))
  await assert.rejects(pending, /Left link/)
})

test('preview cache expires at the published time across fragment links', async t => {
  t.mock.timers.enable({apis: ['Date'], now: 1000})
  let reads = 0
  const previews = new LinkPreviews({async read() {return reply(`<title>Version ${++reads}</title>`)}})
  const first = await previews.read('https://example.com/page#first', signal())
  assert.equal(first.expiresAt, 61000)
  t.mock.timers.tick(59999)
  assert.deepEqual(await previews.read('https://example.com/page#second', signal()), first)
  assert.equal(reads, 1)
  t.mock.timers.tick(1)
  const next = await previews.read('https://example.com/page', signal())
  assert.equal(next.title, 'Version 2')
  assert.equal(next.expiresAt, 121000)
})
