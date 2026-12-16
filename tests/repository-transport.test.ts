import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {test} from 'node:test'
import {RepositoryTransport} from '../adapters/distribution/transport.ts'

for (const method of ['GET', 'PUT'] as const) for (const phase of ['headers', 'body']) test(`a ${method} disconnected during ${phase} repeats the exact request once`, {timeout: 10000}, async t => {
  const received: {path: string | undefined; method: string | undefined; body: string}[] = []
  const reading = Promise.withResolvers<void>()
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    received.push({path: request.url, method: request.method, body})
    if (received.length === 1) {
      if (phase === 'body') {
        response.writeHead(200, {'content-length': '100'})
        response.write('{"partial":')
        await reading.promise
      }
      request.socket.destroy()
    }
    else response.end('{}')
  })
  t.after(() => {reading.resolve(); server.closeAllConnections(); server.close()})
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const transport = new RepositoryTransport('http://127.0.0.1:' + address.port, undefined, async (input, init) => {
    const response = await fetch(input, init)
    reading.resolve()
    return response
  })
  const path = method === 'GET' ? '/metadata/timestamp.json' : '/v1/publications/example'
  assert.deepEqual(await transport.json(path, t.signal, method, method === 'PUT' ? {build: 1} : undefined), {})
  assert.deepEqual(received, Array.from({length: 2}, () => ({path, method, body: method === 'PUT' ? '{"build":1}' : ''})))
})

test('a timed-out connection and a temporary server outage can recover in one download', async t => {
  let calls = 0
  const transport = new RepositoryTransport('http://127.0.0.1:1', undefined, async () => {
    if (++calls === 1) throw new TypeError('fetch failed', {cause: Object.assign(new Error(), {code: 'ETIMEDOUT'})})
    if (calls === 2) return new Response(null, {status: 503, headers: {'Retry-After': '0'}})
    return new Response('verified')
  })
  assert.equal((await transport.read('/chunk', 8, t.signal)).toString(), 'verified')
  assert.equal(calls, 3)
})

test('a repository response that delivers bytes keeps its inactivity budget', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const transport = new RepositoryTransport('http://127.0.0.1:1', undefined, async (_input, init) => {
    let sent = 0
    return new Response(new ReadableStream({pull(controller) {
      t.mock.timers.tick(90000)
      init!.signal!.throwIfAborted()
      controller.enqueue(Uint8Array.of(++sent))
      if (sent === 4) controller.close()
    }}, {highWaterMark: 0}))
  })
  assert.deepEqual(await transport.read('/chunk', 4, t.signal), Buffer.from([1, 2, 3, 4]))
})

test('repository recovery is bounded and preserves cancellation, refusals and other methods', async t => {
  for (const phase of ['headers', 'body']) await Promise.all(([
    ['PUT', 'ECONNRESET', 4], ['PUT', 'EPIPE', 4], ['PUT', 'CERT_HAS_EXPIRED', 1], ['POST', 'ECONNRESET', 1],
    ['GET', 'UND_ERR_CONNECT_TIMEOUT', 4], ['GET', 'ECONNRESET', 4], ['GET', 'UND_ERR_SOCKET', 4], ['GET', 'CERT_HAS_EXPIRED', 1],
  ] as const).map(async ([method, code, maximum]) => {
    const failure = new TypeError('fetch failed', {cause: Object.assign(new Error(code), {code})})
    let calls = 0
    const transport = new RepositoryTransport('http://127.0.0.1:1', undefined, async () => {
      calls++
      if (phase === 'headers') throw failure
      return new Response(new ReadableStream({pull() {throw failure}}))
    })
    await assert.rejects(transport.json('/request', t.signal, method), error => error === failure || maximum > 1 && error instanceof Error && error.cause === failure)
    assert.equal(calls, maximum)
  }))
  for (const method of ['GET', 'PUT']) {
    const cancelled = new AbortController()
    let calls = 0
    const transport = new RepositoryTransport('http://127.0.0.1:1', undefined, async () => {
      calls++; cancelled.abort()
      throw new TypeError('fetch failed', {cause: Object.assign(new Error('reset'), {code: 'ECONNRESET'})})
    })
    await assert.rejects(transport.json('/request', cancelled.signal, method))
    assert.equal(calls, 1)
    const refused = new RepositoryTransport('http://127.0.0.1:1', undefined, async () => {
      calls++
      return new Response(new ReadableStream({cancel() {
        throw new TypeError('terminated', {cause: {code: 'UND_ERR_SOCKET'}})
      }}), {status: 403})
    })
    await assert.rejects(refused.json('/request', t.signal, method), /access was refused/)
    assert.equal(calls, 2)
  }
})
