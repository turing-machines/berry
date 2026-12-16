import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash, randomBytes} from 'node:crypto'
import {createServer} from 'node:http'
import {once} from 'node:events'
import fs, {mkdtemp, readFile, rm, stat, utimes, writeFile, type FileHandle} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {downloadDistribution} from '../adapters/distribution/download.ts'

test('a progressing distribution can outlive the connection inactivity budget', {timeout: 10000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-distribution-progress-')), bytes = Buffer.from('abcd')
  t.after(() => rm(root, {recursive: true, force: true}))
  t.mock.timers.enable({apis: ['setTimeout']})
  // AbortSignal's native timer is outside MockTimers; give both deadline forms
  // the same controlled clock so the former fixed-duration request fails here.
  t.mock.method(AbortSignal, 'timeout', (duration: number) => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new DOMException('Controlled timeout', 'TimeoutError')), duration)
    return controller.signal
  })
  let stream: ReadableStreamDefaultController<Uint8Array>, requestSignal: AbortSignal
  const expected = createHash('sha256').update(bytes).digest('hex'), file = join(root, 'archive')
  await downloadDistribution('controlled', expected, file, {signal: t.signal, size: bytes.length,
    request: async (_url, options) => {
      requestSignal = options!.signal!
      return new Response(new ReadableStream<Uint8Array>({start(controller) {
        stream = controller
        requestSignal.addEventListener('abort', () => controller.error(requestSignal.reason), {once: true})
      }}), {headers: {'Content-Length': String(bytes.length)}})
    },
    progress(received) {
      if (received === bytes.length) return
      t.mock.timers.tick(90000)
      assert.equal(requestSignal.aborted, false, 'Each received chunk renews the inactivity budget')
      stream.enqueue(bytes.subarray(received, received + 1))
      if (received + 1 === bytes.length) stream.close()
    },
  })
  assert.deepEqual(await readFile(file), bytes)
})

test('distribution acquisition resumes dropped bodies and retains a verified cache', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-distribution-')), bytes = randomBytes(65536)
  t.after(() => rm(root, {recursive: true, force: true}))
  const offsets: number[] = [], checksum = createHash('sha256').update(bytes).digest('hex')
  const server = createServer((request, response) => {
    const offset = Number(request.headers.range?.match(/^bytes=(\d+)-$/)?.[1] ?? 0)
    offsets.push(offset)
    response.writeHead(offset ? 206 : 200, {'Content-Length': bytes.length - offset,
      ...offset ? {'Content-Range': `bytes ${offset}-${bytes.length - 1}/${bytes.length}`} : {}})
    if (offsets.length < 3) {
      response.write(bytes.subarray(offset, offset + 16384))
      setTimeout(() => response.destroy(), 50)
    } else response.end(bytes.subarray(offset))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {server.closeAllConnections(); server.close()})
  // Native Windows SQLite needs a namespaced path for its journal as well as
  // the database when a selected workspace exceeds the old MAX_PATH limit.
  const url = `http://127.0.0.1:${(server.address() as {port: number}).port}/archive`, file = join(root, 'a'.repeat(100), 'b'.repeat(100), 'archive')
  await downloadDistribution(url, checksum, file)
  assert.deepEqual(offsets, [0, 16384, 32768])
  assert.deepEqual(await readFile(file), bytes)
  await utimes(file, 1, 1)
  await downloadDistribution(url, checksum, file)
  assert.ok((await stat(file)).mtimeMs > 1000, 'Verified reuse renews cache retention before extraction')
  assert.equal(offsets.length, 3)
  await assert.rejects(stat(file + '.' + checksum + '.partial'), {code: 'ENOENT'})
})

test('concurrent acquisition waits for the owner, cancels independently, and resumes its retained bytes', {timeout: 10000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-distribution-')), bytes = randomBytes(65536)
  t.after(() => rm(root, {recursive: true, force: true}))
  const checksum = createHash('sha256').update(bytes).digest('hex'), offsets: number[] = []
  const server = createServer((request, response) => {
    const offset = Number(request.headers.range?.match(/^bytes=(\d+)-$/)?.[1] ?? 0)
    offsets.push(offset)
    response.writeHead(offset ? 206 : 200, {'Content-Length': bytes.length - offset,
      ...offset ? {'Content-Range': `bytes ${offset}-${bytes.length - 1}/${bytes.length}`} : {}})
    if (offset) response.end(bytes.subarray(offset))
    else response.write(bytes.subarray(0, 16384))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {server.closeAllConnections(); server.close()})
  const url = `http://127.0.0.1:${(server.address() as {port: number}).port}/archive`, file = join(root, 'archive')
  const controller = new AbortController(), acquiring = downloadDistribution(url, checksum, file, {signal: controller.signal})
  t.after(() => controller.abort())
  const partial = file + '.' + checksum + '.partial'
  for (let attempt = 0; attempt < 200 && (await stat(partial).catch(() => ({size: 0}))).size === 0; attempt++) await delay(10)
  assert.equal((await stat(partial)).size, 16384)
  const waiting = new AbortController()
  const cancelled = assert.rejects(downloadDistribution(url, checksum, file, {signal: waiting.signal}), /aborted/)
  await delay(75)
  assert.deepEqual(offsets, [0], 'A waiting caller cannot write or download the same archive')
  waiting.abort()
  await cancelled
  controller.abort(new Error('Controlled cancellation'))
  await assert.rejects(acquiring, /Controlled cancellation|aborted/)
  await assert.rejects(stat(file), {code: 'ENOENT'})
  await downloadDistribution(url, checksum, file)
  assert.deepEqual(offsets, [0, 16384])
  assert.deepEqual(await readFile(file), bytes)
})

test('local acquisition failures release the request and file before another invocation', async t => {
  for (const failure of ['open', 'progress', 'sync']) await t.test(failure, {timeout: 10000}, async t => {
    const root = await mkdtemp(join(tmpdir(), 'berry-distribution-local-')), bytes = Buffer.from('controlled archive')
    const checksum = createHash('sha256').update(bytes).digest('hex'), file = join(root, 'archive'), partial = file + '.' + checksum + '.partial'
    const lifetime = new AbortController()
    let retry = false, requests = 0, closed: Promise<unknown> | undefined, signal: AbortSignal | undefined
    let held: FileHandle | undefined, syncs = 0
    const server = createServer((_request, response) => {
      requests++
      closed = once(response, 'close')
      response.writeHead(200, {'Content-Length': bytes.length})
      if (retry || failure === 'sync') response.end(bytes)
      else response.flushHeaders()
    }).listen(0, '127.0.0.1')
    t.after(async () => {
      lifetime.abort()
      server.closeAllConnections(); server.close()
      if (held && held.fd !== -1) await held.close()
      await rm(root, {recursive: true, force: true})
    })
    await once(server, 'listening')
    const url = `http://127.0.0.1:${(server.address() as {port: number}).port}`, originalOpen = fs.open
    fs.open = async (...args: Parameters<typeof fs.open>) => {
      if (args[0] !== partial) return originalOpen(...args)
      if (failure === 'open') throw Object.assign(new Error('Controlled local refusal'), {code: 'EACCES'})
      held = await originalOpen(...args)
      if (failure === 'sync') held.sync = async () => {syncs++; throw Object.assign(new Error('Controlled flush refusal'), {code: 'EIO'})}
      return held
    }
    syncBuiltinESMExports()
    try {
      await assert.rejects(downloadDistribution(url, checksum, file, {signal: lifetime.signal,
        request: async (url, options) => {signal = options!.signal!; return fetch(url, options)},
        progress: () => {if (failure === 'progress') throw new Error('Controlled progress refusal')},
      }), failure === 'progress' ? /Controlled progress refusal/ : {code: failure === 'open' ? 'EACCES' : 'EIO'})
      assert.ok(!held || held.fd === -1, 'A failed flush cannot retain an open file')
      assert.equal(signal?.aborted, true, 'Every returned attempt releases its request lifetime')
      await closed
      assert.equal(requests, 1, 'Local failures do not retry network acquisition')
      if (failure === 'sync') assert.equal(syncs, 1, 'The failed flush is not repeated by another cleanup path')
      await assert.rejects(stat(file), {code: 'ENOENT'})
    } finally {fs.open = originalOpen; syncBuiltinESMExports()}
    retry = true
    await downloadDistribution(url, checksum, file, {signal: lifetime.signal})
    assert.deepEqual(await readFile(file), bytes)
    assert.equal(requests, failure === 'sync' ? 1 : 2, 'Retained complete bytes are verified and reused')
  })
})

test('acquisition refuses a changed range, authorization and checksum without publishing bytes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-distribution-')), bytes = randomBytes(65536)
  t.after(() => rm(root, {recursive: true, force: true}))
  const counts = new Map<string, number>(), checksum = createHash('sha256').update(bytes).digest('hex')
  const server = createServer((request, response) => {
    const route = request.url!
    counts.set(route, (counts.get(route) ?? 0) + 1)
    if (route === '/denied') {response.writeHead(403); response.end(); return}
    response.writeHead(200, {'Content-Length': bytes.length})
    if (route === '/range' && !request.headers.range) {
      response.write(bytes.subarray(0, 16384))
      setTimeout(() => response.destroy(), 50)
    } else response.end(route === '/checksum' ? Buffer.alloc(bytes.length) : bytes)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {server.closeAllConnections(); server.close()})
  const url = `http://127.0.0.1:${(server.address() as {port: number}).port}`
  for (const route of ['range', 'denied', 'checksum']) {
    await assert.rejects(downloadDistribution(url + '/' + route, checksum, join(root, route)), /range|403|checksum/)
    await assert.rejects(stat(join(root, route)), {code: 'ENOENT'})
  }
  assert.deepEqual(Object.fromEntries(counts), {'/range': 2, '/denied': 1, '/checksum': 1})
})

test('cached distributions reject same-size corruption before reuse', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-distribution-')), bytes = randomBytes(1024)
  t.after(() => rm(root, {recursive: true, force: true}))
  let requests = 0
  const server = createServer((_request, response) => {
    requests++
    response.writeHead(200, {'Content-Length': bytes.length})
    response.end(bytes)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {server.closeAllConnections(); server.close()})
  const url = `http://127.0.0.1:${(server.address() as {port: number}).port}`, file = join(root, 'archive')
  const expected = createHash('sha256').update(bytes).digest('hex')
  await downloadDistribution(url, expected, file)
  await downloadDistribution(url, expected, file)
  assert.equal(requests, 1)
  await writeFile(file, Buffer.alloc(bytes.length))
  await assert.rejects(downloadDistribution(url, expected, file), /checksum/)
  assert.equal(requests, 1)
})

test('declared lengths bound streamed bytes before a distribution is admitted', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-distribution-length-')), bytes = Buffer.from('bounded')
  t.after(() => rm(root, {recursive: true, force: true}))
  const expected = createHash('sha256').update(bytes).digest('hex')
  for (const declared of [bytes.length - 1, bytes.length + 1]) {
    const file = join(root, String(declared))
    await assert.rejects(downloadDistribution('controlled', expected, file,
      {size: declared, request: async () => new Response(bytes)}), /length|checksum/)
    await assert.rejects(stat(file), {code: 'ENOENT'})
  }
})
