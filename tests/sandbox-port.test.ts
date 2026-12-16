import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {connect, createServer, Server} from 'node:net'
import {ReversePort} from '../adapters/sandbox/port.ts'

test('closing a reverse port during bind settles its opening and prevents reopening', {timeout: 10000}, async t => {
  const owner = new ReversePort(() => {})
  t.after(() => owner.close())
  const opening = assert.rejects(owner.open(), /closed/), closing = owner.close()
  assert.equal(owner.close(), closing)
  await Promise.all([opening, closing, owner.done])
  await assert.rejects(owner.open(), /closed/)
})

test('a failed reverse port bind joins and releases the other opening listener', {timeout: 10000}, async t => {
  const servers: Server[] = [], listen = Server.prototype.listen
  t.mock.method(Server.prototype, 'listen', function(this: Server, ...args: Parameters<typeof listen>) {
    servers.push(this)
    if (servers.length > 1) return listen.apply(this, args)
    queueMicrotask(() => this.emit('error', Object.assign(new Error('Bind failed'), {code: 'EADDRINUSE'})))
    return this
  })
  const owner = new ReversePort(() => {})
  t.after(() => owner.close())
  await assert.rejects(owner.open(), {code: 'EADDRINUSE'})
  await owner.done
  assert.equal(servers.length, 2)
  assert.ok(servers.every(server => !server.listening && server.address() === null))
})

test('reverse port pairs a token once, preserves coalesced bytes and rejects unrelated peers', {timeout: 10000}, async t => {
  const token = Promise.withResolvers<string>(), owner = new ReversePort(token.resolve), ports = await owner.open()
  t.after(() => owner.close())
  const socket = (port: number) => {
    const value = connect({host: '127.0.0.1', port, signal: t.signal})
    t.after(() => value.destroy())
    return value
  }
  const incoming = socket(ports.port), key = await token.promise
  const unrelated = socket(ports.pairing), refused = once(unrelated, 'close', {signal: t.signal})
  unrelated.write('x'.repeat(37))
  await refused
  assert.equal(incoming.destroyed, false)
  const paired = socket(ports.pairing), received = once(incoming, 'data', {signal: t.signal})
  paired.write(key.slice(0, 10)); paired.write(key.slice(10) + '\nfirst payload')
  assert.equal((await received)[0].toString(), 'first payload')
  const replay = socket(ports.pairing), rejected = once(replay, 'close', {signal: t.signal})
  replay.write(key + '\n')
  await rejected
  const response = once(paired, 'data', {signal: t.signal})
  incoming.write('original pair')
  assert.equal((await response)[0].toString(), 'original pair')
  const pending = socket(ports.port), incomplete = socket(ports.pairing)
  await Promise.all([once(pending, 'connect', {signal: t.signal}), once(incomplete, 'connect', {signal: t.signal})])
  incomplete.write('partial token')
  const closed = [incoming, paired, pending, incomplete].map(socket => new Promise<void>((resolve, reject) => {
    socket.once('close', () => resolve())
    // Closing an incomplete request may reset unread TCP bytes.
    socket.once('error', (error: NodeJS.ErrnoException) => {if (error.code !== 'ECONNRESET') reject(error)})
  }))
  await owner.close()
  await Promise.all(closed)
  for (const port of [ports.port, ports.pairing]) {
    const replacement = createServer()
    t.after(() => new Promise<void>(resolve => replacement.close(() => resolve())))
    await new Promise<void>((resolve, reject) => {
      replacement.once('error', reject); replacement.listen(port, '127.0.0.1', resolve)
    })
  }
})
