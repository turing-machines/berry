import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createServer, request as requestHTTP} from 'node:http'
import type {lookup} from 'node:dns/promises'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {retainFile} from '../machine/files.ts'
import {PublicHttp, type WebReader} from '../adapters/http/client.ts'
import {uploadTool, uploadLimits} from '../components/web/upload.ts'
import type {Tool} from '../machine/control/tool.ts'

test('upload retains exact file receipt across lost State acknowledgement and reopen without sending again', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-upload-')), path = join(directory, 'machine.sqlite')
  let machine = await compose(path, [], 1)
  t.after(async () => {await machine.close(); await rm(directory, {recursive: true, force: true})})
  const bytes = Buffer.alloc(1048583, 129)
  const {file, manifest} = await retainFile(machine.retain.bind(machine), (async function* () {yield bytes})(), {filename: 'reference.png', mediaType: 'image/png'})
  let requests = 0, lose = true
  const http: WebReader = {read: async (url, maximum, signal, options) => {
    signal.throwIfAborted(); assert.equal(maximum, uploadLimits.responseBytes)
    assert.equal(options?.method, 'PUT'); assert.equal(options?.redirects, false)
    assert.deepEqual(options?.headers, {'content-type': 'image/png', 'content-length': String(bytes.length)})
    assert.deepEqual(options?.body, bytes)
    await options!.dispatch!(); requests++
    return {url, status: 200, headers: {etag: 'original-etag'}, bytes: Buffer.alloc(0)}
  }}
  const access = new ComponentAccess(machine, new SystemClock(), 'web'), originalSet = access.state.set
  const binding = uploadTool('web', http, {...access, state: {...access.state, set: async (...args) => {
    const result = await originalSet(...args)
    if (lose) {lose = false; throw Error('Lost original claim acknowledgement')}
    return result
  }}})
  assert.ok('tool' in binding)
  const input = {url: 'https://uploads.example.com/object?signature=private-upload-grant', file}
  const call = () => ({id: 'original-upload', signal: AbortSignal.timeout(10000), memory: {get: machine.value.bind(machine)}})
  const result = await binding.tool.execute(input, call())
  assert.equal(result.isError, false)
  assert.deepEqual(result.content, {file, bytes: bytes.length, sha256: manifest.sha256, status: 200, accepted: true, etag: 'original-etag'})
  assert.doesNotMatch(JSON.stringify(result), /private-upload-grant/)
  await machine.close(); machine = await compose(path, [], 1)
  const reopened = uploadTool('web', http, new ComponentAccess(machine, new SystemClock(), 'web')); assert.ok('tool' in reopened)
  assert.deepEqual(await reopened.tool.recover!(input, call()), result)
  await assert.rejects(reopened.tool.recover!({...input, url: 'https://uploads.example.com/replacement'}, call()), /retained request/)
  assert.equal(requests, 1)
})

test('pre-dispatch transport failures may retry while an uncertain upload remains original and independent work continues', async t => {
  const machine = await compose(new MemoryStore(), [], 1); t.after(() => machine.close())
  const {file} = await retainFile(machine.retain.bind(machine), (async function* () {yield Buffer.from('reference')})(), {filename: 'reference.png', mediaType: 'image/png'})
  let attempts = 0, sent = 0
  const http: WebReader = {read: async (url, _maximum, _signal, options) => {
    attempts++
    if (attempts === 1) throw Object.assign(Error('Private DNS detail'), {code: 'EAI_AGAIN'})
    await options!.dispatch!(); sent++
    if (attempts === 2) throw Object.assign(Error('Private grant must not be reported'), {code: 'ECONNRESET'})
    return {url, status: 200, headers: {}, bytes: Buffer.alloc(0)}
  }}
  const binding = uploadTool('web', http, new ComponentAccess(machine, new SystemClock(), 'web')); assert.ok('tool' in binding)
  const input = {url: 'https://uploads.example.com/original', file}, call = {id: 'original', signal: AbortSignal.timeout(10000), memory: {get: machine.value.bind(machine)}}
  const first = await binding.tool.execute(input, call)
  assert.deepEqual(first.retry, {kind: 'transient', mode: 'recover'})
  const second = await binding.tool.recover!(input, call)
  assert.equal(second?.isError, true); assert.equal((second?.content as any).uploadUnknown, true)
  assert.equal(second?.retry, undefined)
  assert.doesNotMatch(JSON.stringify(second), /Private grant/)
  assert.deepEqual(await binding.tool.recover!(input, call), second)
  assert.equal(sent, 1)
  assert.equal((await binding.tool.execute({...input, url: 'https://uploads.example.com/independent'}, {...call, id: 'independent'})).isError, false)
  assert.equal(sent, 2)
})

test('upload cancellation and competing claims never authorize a second dispatch', async t => {
  const machine = await compose(new MemoryStore(), [], 1); t.after(() => machine.close())
  const {file} = await retainFile(machine.retain.bind(machine), (async function* () {yield Buffer.from('reference')})(), {filename: 'reference.png', mediaType: 'image/png'})
  let sent = 0
  const cancelled = new AbortController()
  const http: WebReader = {read: async (_url, _maximum, _signal, options) => {
    await options!.dispatch!(); sent++; cancelled.abort(); throw Error('Original upload interrupted')
  }}
  const binding = uploadTool('web', http, new ComponentAccess(machine, new SystemClock(), 'web')); assert.ok('tool' in binding)
  const input = {url: 'https://uploads.example.com/original', file}
  const call: Parameters<Tool['execute']>[1] = {id: 'cancelled', signal: cancelled.signal, memory: {get: machine.value.bind(machine)}}
  await Promise.allSettled([binding.tool.execute(input, call), binding.tool.execute(input, call)])
  assert.equal(sent, 1)
  const recovery = await binding.tool.recover!(input, {...call, signal: AbortSignal.timeout(10000)})
  assert.equal(recovery?.isError, true); assert.equal((recovery?.content as any).uploadUnknown, true)
  assert.equal(sent, 1)
})

test('upload validates bytes and destination before dispatch and refuses redirects with a real HTTP transport', async t => {
  const machine = await compose(new MemoryStore(), [], 1); t.after(() => machine.close())
  const bytes = Buffer.from([0, 255, 23, 128])
  const {file, manifest} = await retainFile(machine.retain.bind(machine), (async function* () {yield bytes})(), {filename: 'reference.bin', mediaType: 'application/octet-stream'})
  const received: {path: string; body: Buffer; method: string | undefined}[] = []
  const server = createServer(async (req, res) => {
    received.push({path: req.url!, body: Buffer.concat(await Array.fromAsync(req)), method: req.method})
    if (req.url === '/redirect') res.writeHead(307, {location: 'https://elsewhere.example.com/private'}).end()
    else res.writeHead(200, {etag: 'exact-object'}).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {server.closeAllConnections(); server.close()})
  const port = (server.address() as {port: number}).port
  const http = new PublicHttp({lookup: (async () => [{address: '93.184.216.34', family: 4}]) as unknown as typeof lookup,
    request: (url, options, receive) => requestHTTP({...options, host: '127.0.0.1', port, path: url.pathname, lookup: undefined}, receive)})
  const access = new ComponentAccess(machine, new SystemClock(), 'web')
  const binding = uploadTool('web', http, access); assert.ok('tool' in binding)
  const call = (id: string) => ({id, signal: AbortSignal.timeout(10000), memory: {get: machine.value.bind(machine)}})
  await assert.rejects(binding.tool.execute({url: 'http://uploads.example.com/file', file}, call('http')), /HTTPS/)
  const bad = {$ref: await machine.retain({...manifest, sha256: 'sha256:' + '0'.repeat(64)})}
  await assert.rejects(binding.tool.execute({url: 'https://uploads.example.com/file', file: bad}, call('digest')), /digest/)
  const tooLarge = {$ref: await machine.retain({...manifest, bytes: uploadLimits.bytes + 1, chunks: Array(101).fill(manifest.chunks[0])})}
  await assert.rejects(binding.tool.execute({url: 'https://uploads.example.com/file', file: tooLarge}, call('size')), /100 MiB/)
  assert.equal(received.length, 0)
  const result = await binding.tool.execute({url: 'https://uploads.example.com/file', file}, call('exact'))
  assert.equal(result.isError, false); assert.deepEqual(received[0], {path: '/file', body: bytes, method: 'PUT'})
  const redirect = await binding.tool.execute({url: 'https://uploads.example.com/redirect', file}, call('redirect'))
  assert.equal(redirect.isError, true); assert.equal((redirect.content as any).uploadUnknown, true)
  assert.equal(received.length, 2, 'Redirect never forwards the retained bytes')
  const guarded = uploadTool('web', new PublicHttp(), access); assert.ok('tool' in guarded)
  const privateResult = await guarded.tool.execute({url: 'https://127.0.0.1/private', file}, call('private'))
  assert.equal(privateResult.isError, true); assert.equal(privateResult.retry, undefined)
  assert.match(JSON.stringify(privateResult), /private, local/)
})
