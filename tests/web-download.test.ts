import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer, request as requestHTTP} from 'node:http'
import {gzipSync} from 'node:zlib'
import {setImmediate as turn} from 'node:timers/promises'
import {PublicHttp} from '../adapters/http/client.ts'
import {outcomeMessage} from '../adapters/content/session-result.ts'
import {webTransfers} from '../adapters/web/transfers.ts'
import {Logger, type LogRecord} from '../utils/log.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {assembleControl} from '../runtime/runtime.ts'
import {randomUUID} from 'node:crypto'

test('download failures preserve the response, transport or storage cause without exposing the request', async t => {
  const records: LogRecord[] = []
  const log = new Logger({sink: {write(record) {records.push(record)}}, level: 'warn', timestamp: () => '2026-12-14T00:00:00.000Z', monotonic: () => 0})
  const transfers = webTransfers({
    async read() {throw new Error('No buffered reads')},
    async stream(url, _, receive) {
      const path = new URL(url).pathname
      if (path === '/dns') throw new TypeError('private URL', {cause: Object.assign(new Error(url), {code: 'ENOTFOUND'})})
      if (path === '/other') throw Object.assign(new Error(url), {code: 'PRIVATE_API_KEY'})
      const status = path === '/busy' ? 429 : 200
      const type = path === '/invalid' ? 'private content type' : 'application/octet-stream'
      return receive({url, status, headers: {'content-type': type, 'retry-after': '7'}}, (async function* () {
        if (path === '/body') throw Object.assign(new Error(url), {code: 'Z_BUF_ERROR'})
        if (path === '/storage') throw Object.assign(new Error(url), {code: 'ENOSPC'})
        yield Buffer.from('bytes')
      })())
    },
  }, log)
  const runtime = assembleControl({id: 'download', identify: randomUUID, clock: new SystemClock(),
    limits: {sessions: 8, receipts: 16, calls: 8, dispatches: 2, cleanupMs: 100, valueBytes: 16384, io: {bytes: 4096, messages: 2}},
    bindings: transfers.map(([, binding]) => binding)})
  t.after(() => runtime.close())
  const run = async (path: string, filename = 'file') => {
    const receipt = await runtime.start('web.download', {url: 'https://example.com/' + path + '?private=1', filename},
      {permissions: ['web.download', 'content_retain'], deadline: Date.now() + 5000})
    const outcome = (await receipt.attachment!.done).thread.call.outcome!
    assert.equal(outcome.status, 'failed')
    assert.doesNotMatch(JSON.stringify(outcome), /private|example\.com/i)
    return outcome.value
  }
  const busy = await run('busy')
  assert.partialDeepStrictEqual(busy, {status: 429, retryAfterMs: 7000, error: {type: 'http_error'}})
  assert.match((busy as {error: {message: string}}).error.message, /7 seconds/)
  const dns = await run('dns')
  assert.partialDeepStrictEqual(dns, {error: {phase: 'dns', code: 'ENOTFOUND'}})
  assert.equal(outcomeMessage(dns)?.match(/ENOTFOUND/g)?.length, 1)
  assert.partialDeepStrictEqual(await run('body'), {error: {phase: 'decode', code: 'Z_BUF_ERROR'}})
  assert.partialDeepStrictEqual(await run('storage'), {error: {type: 'storage_error', phase: 'retain', code: 'ENOSPC'}})
  const invalid = await run('invalid')
  assert.partialDeepStrictEqual(invalid, {error: {type: 'invalid_response'}})
  assert.match(JSON.stringify(invalid), /Content-Type/)
  assert.partialDeepStrictEqual(await run('filename', 'private/bad'), {error: {phase: 'retain', type: 'invalid_filename'}})
  const unknown = await run('other')
  assert.partialDeepStrictEqual(unknown, {error: {phase: 'request', type: 'request_failed'}})
  const {call} = unknown as {call: string}
  assert.ok(call && outcomeMessage(unknown)?.includes(call))
  assert.ok(records.some(record => record.attributes.callId === call && record.attributes.phase === 'request'
    && record.attributes.reason === 'request_failed' && record.attributes.errorType === 'Error'))
  assert.doesNotMatch(JSON.stringify(records), /private|example\.com/i)
})

test('public HTTP preserves delayed reads and releases a response when its receiver stops', async t => {
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 17)
  for (let index = 0; index < bytes.length; index++) bytes[index] = index % 241
  const compressed = gzipSync(bytes)
  const closed = Promise.withResolvers<void>()
  const server = createServer((request, response) => {
    if (request.url === '/unread') {
      request.socket.once('close', () => closed.resolve())
      response.writeHead(200).write('unread prefix')
      return
    }
    const gzip = request.url === '/gzip', body = gzip ? compressed : bytes
    response.writeHead(200, {'content-length': String(body.length), ...(gzip ? {'content-encoding': 'gzip'} : {})}).end(body)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {server.closeAllConnections(); server.close()})
  const port = (server.address() as {port: number}).port
  const http = new PublicHttp({lookup: async () => [{address: '93.184.216.34', family: 4}],
    request: (url, options) => requestHTTP({...options, host: '127.0.0.1', port, path: url.pathname, lookup: undefined})})
  for (const encoding of ['plain', 'gzip']) {
    const url = 'http://assets.example.com/' + encoding
    const received = await http.stream(url, AbortSignal.timeout(10000), async (_head, body) => {
      await turn()
      const chunks: Buffer[] = []
      for await (const chunk of body) {chunks.push(chunk); await turn()}
      return Buffer.concat(chunks)
    })
    assert.deepEqual(received, bytes, encoding)
    const stop = new AbortController()
    await assert.rejects(http.stream(url, stop.signal, async (_head, body) => {
      stop.abort(new Error('Receiver stopped before consuming the response'))
      await turn()
      return Array.fromAsync(body)
    }), /Receiver stopped before consuming the response/)
  }
  const signal = AbortSignal.timeout(10000)
  assert.equal(await http.stream('http://assets.example.com/unread', signal, async head => head.status), 200)
  await closed.promise
  assert.equal(signal.aborted, false, 'Receiver completion releases an unfinished response before the caller deadline')
})
