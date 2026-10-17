import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer, request as requestHTTP} from 'node:http'
import type {lookup} from 'node:dns/promises'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {PublicHttp, WebError, type WebStream, type WebHead} from '../adapters/http/client.ts'
import {downloadTool} from '../components/web/download.ts'
import {fileBytes, readFile} from '../machine/files.ts'
import type {Tool} from '../machine/control/tool.ts'

test('public downloads retain complete bytes, recover lost acknowledgment and reopen without network or generation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-download-')), path = join(directory, 'history.sqlite')
  let machine = await compose(path, [], 1), reads = 0, lose = true
  t.after(async () => {await machine.close(); await rm(directory, {recursive: true, force: true})})
  const clock = new SystemClock(), access = () => new ComponentAccess(machine, clock, 'web')
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 31, 71)
  const http: WebStream = {stream: async (url, signal, receive, options) => {
    signal.throwIfAborted(); reads++; assert.equal(options, undefined, 'No headers, cookies or POST are introduced')
    assert.equal(url, 'https://assets.example.com/original.mp4')
    // The body arrives in pieces; none of them is the whole file.
    return receive({url, status: 200, headers: {'content-type': 'video/mp4'}}, (async function* () {
      for (let offset = 0; offset < bytes.length; offset += 65536) yield bytes.subarray(offset, offset + 65536)
    })())
  }}
  const context = access(), originalSet = context.state.set
  const binding = downloadTool('web', http, {...context, state: {...context.state, set: async (...args) => {
    const result = await originalSet(...args)
    if (lose) {lose = false; throw Error('Lost durable write acknowledgement')}
    return result
  }}})
  assert.ok('tool' in binding)
  const input = {url: 'https://assets.example.com/original.mp4', filename: 'original.mp4'}
  const call = {id: 'original-download', signal: AbortSignal.timeout(10000)}
  const result = await binding.tool.execute(input, call)
  assert.equal(result.isError, false)
  const output = result.content as {file: {$ref: string}; bytes: number; sha256: string}
  const manifest = readFile(await machine.value(output.file.$ref))
  assert.deepEqual(Buffer.concat(await Array.fromAsync(fileBytes({get: machine.value.bind(machine)}, manifest))), bytes)
  assert.equal(output.bytes, bytes.length)
  assert.equal(output.sha256, manifest.sha256)
  assert.ok(JSON.stringify(result).length < 512, 'Large bytes stay outside the Tool result and scoped State record')
  await machine.close(); machine = await compose(path, [], 1)
  const reopened = downloadTool('web', http, access()); assert.ok('tool' in reopened)
  assert.deepEqual(await reopened.tool.recover!(input, call), result)
  assert.equal(reads, 1)
  await assert.rejects(reopened.tool.recover!({...input, url: 'https://different.example.com/replacement'}, call), /retained request/)
  assert.equal(reads, 1)
})

test('download refusal, cancellation and transient recovery cannot admit partial files or bypass public HTTP policy', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-download-refusal-'))
  const machine = await compose(join(directory, 'history.sqlite'), [], 1)
  t.after(async () => {await machine.close(); await rm(directory, {recursive: true, force: true})})
  const context = new ComponentAccess(machine, new SystemClock(), 'web'), input = {url: 'https://example.com/file', filename: 'file.bin'}
  let received = 0, status = 503
  const http: WebStream = {stream: async (url, _signal, receive) => {
    received++
    return receive({url, status, headers: {}} satisfies WebHead, (async function* () {yield Buffer.from('complete')})())
  }}
  const binding = downloadTool('web', http, context); assert.ok('tool' in binding)
  const call: Parameters<Tool['execute']>[1] = {id: 'read', signal: AbortSignal.timeout(10000)}
  const failure = await binding.tool.execute(input, call)
  assert.equal(failure.isError, true)
  assert.deepEqual(failure.retry, {kind: 'transient', mode: 'recover'})
  assert.deepEqual(context.state.keys('downloads'), [])
  status = 200
  assert.equal((await binding.tool.recover!(input, call))?.isError, false)
  assert.equal(received, 2)
  await assert.rejects(binding.tool.execute(input, {id: 'cancelled', signal: AbortSignal.abort()}))
  assert.equal(received, 2)
  const guarded = downloadTool('web', new PublicHttp(), context); assert.ok('tool' in guarded)
  const denied = await guarded.tool.execute({...input, url: 'http://127.0.0.1/private'}, {...call, id: 'denied'})
  assert.equal(denied.isError, true); assert.equal(denied.retry, undefined)
  assert.match(JSON.stringify(denied), /private, local/)
  const incomplete = downloadTool('web', {stream: async () => {throw new WebError('response_incomplete', 'Incomplete response')}}, context)
  assert.ok('tool' in incomplete)
  const failed = await incomplete.tool.execute(input, {...call, id: 'partial'})
  assert.equal(failed.isError, true)
  assert.equal(context.state.keys('downloads').length, 1, 'Only the successful complete file was published')
})

test('a download of any size streams through public HTTP into retained pages', async t => {
  const machine = await compose(new MemoryStore(), [], 1); t.after(() => machine.close())
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 17)
  for (let index = 0; index < bytes.length; index++) bytes[index] = index % 241
  const server = createServer((_req, res) => {
    res.writeHead(200, {'content-type': 'video/mp4', 'content-length': String(bytes.length)})
    for (let offset = 0; offset < bytes.length; offset += 100_000) res.write(bytes.subarray(offset, offset + 100_000))
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {server.closeAllConnections(); server.close()})
  const port = (server.address() as {port: number}).port
  const http = new PublicHttp({lookup: (async () => [{address: '93.184.216.34', family: 4}]) as unknown as typeof lookup,
    request: (url, options, receive) => requestHTTP({...options, host: '127.0.0.1', port, path: url.pathname, lookup: undefined}, receive)})
  const binding = downloadTool('web', http, new ComponentAccess(machine, new SystemClock(), 'web')); assert.ok('tool' in binding)
  const result = await binding.tool.execute({url: 'http://assets.example.com/large.mp4', filename: 'large.mp4'}, {id: 'large', signal: AbortSignal.timeout(20000)})
  assert.equal(result.isError, false, JSON.stringify(result))
  const manifest = readFile(await machine.value((result.content as {file: {$ref: string}}).file.$ref))
  assert.equal(manifest.chunks.length, 4)
  assert.deepEqual(Buffer.concat(await Array.fromAsync(fileBytes({get: machine.value.bind(machine)}, manifest))), bytes)
})
