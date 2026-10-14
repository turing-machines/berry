import {test} from 'node:test'
import assert from 'node:assert/strict'
import {request as httpRequest} from 'node:http'
import {Listener} from '../server/listener.ts'
import {HTTPError} from '../server/request.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {History} from '../machine/history/history.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {Control} from '../machine/control/control.ts'
import {hostAgentMachine} from './fixtures/host-agent.ts'
import {ask, configuration} from './fixtures/server-bindings.ts'
import {compose} from '../composition/compose.ts'
import {Api} from '../clients/shared/api.ts'
import type {HostChannel} from '../server/channel.ts'
import {setTimeout as delay} from 'node:timers/promises'

test('listener bind failure and close during opening retain exact socket ownership', {timeout: 5000}, async t => {
  const first = new Listener(async (_request, response) => {response.end('original')})
  const address = await first.listen(), port = Number(new URL(address).port)
  const collision = new Listener(async (_request, response) => {response.end('must-not-serve')})
  t.after(async () => {await collision.close(); await first.close()})
  await assert.rejects(collision.listen(port), /EADDRINUSE/)
  await collision.close()
  assert.equal(await (await fetch(address)).text(), 'original')
  const opening = new Listener(async (_request, response) => {response.end('closing')})
  const bound = opening.listen(), stopped = opening.close()
  await Promise.all([bound, stopped])
  await opening.closed
  await assert.rejects(fetch(await bound, {signal: AbortSignal.timeout(1000)}))
})

test('one authority shares metadata streams and releases only removed interests', {timeout: 10000}, async t => {
  const opened: string[] = [], closed: string[] = [], requests: string[] = []
  const channels: HostChannel[] = ['alpha', 'beta'].map(name => ({name,
    read: async () => ({name}), send: async () => ({}),
    async *subscribe(signal) {
      opened.push(name)
      try {yield {name}; await delay(60000, undefined, {signal})} finally {closed.push(name)}
    },
  }))
  const machine = await compose(new MemoryStore(), [], 1), token = 'controlled-metadata-owner'.repeat(2)
  const host = new Host(machine, {token, limits: {calls: 2, steps: 4, concurrency: 1, timeout: 5000}}, new SystemClock(), channels)
  t.after(() => host.close())
  const url = await host.listen(), api = new Api({url, token}, async (url, init) => {requests.push(String(url)); return fetch(url, init)})
  const controls = Array.from({length: 4}, () => new AbortController())
  t.after(() => {for (const control of controls) control.abort()})
  const readers = [api.observeInfo(controls[0]!.signal), api.observe('alpha', controls[1]!.signal),
    api.observe('alpha', controls[2]!.signal), api.observe('beta', controls[3]!.signal)]
  const first = await Promise.all(readers.map(reader => reader.next()))
  assert.equal((first[0]!.value as {machineId: string}).machineId, machine.id)
  assert.deepEqual(first.slice(1).map(value => value.value), [{name: 'alpha'}, {name: 'alpha'}, {name: 'beta'}])
  assert.equal(requests.length, 1); assert.deepEqual(opened.sort(), ['alpha', 'beta'])
  controls[1]!.abort(); await readers[1]!.return(undefined)
  assert.equal(requests.length, 1, 'Another reader retains the same source and connection')
  controls[2]!.abort(); await readers[2]!.return(undefined)
  assert.deepEqual((await readers[3]!.next()).value, {name: 'beta'})
  assert.equal(requests.length, 2)
  assert.ok(closed.includes('alpha'))
  const foreign = new Api({url, token: 'foreign-metadata-owner'.repeat(2)}, fetch)
  await assert.rejects(foreign.observe('beta', AbortSignal.timeout(1000)).next())
  assert.equal((await api.info(AbortSignal.timeout(1000))).machineId, machine.id)
  for (const query of ['topics=machine,machine', 'topics=machine&after=0']) {
    const response = await fetch(url + '/observations?' + query, {headers: {authorization: 'Bearer ' + token}})
    assert.ok([400, 404].includes(response.status))
  }
  await assert.rejects(api.observe('missing', AbortSignal.timeout(1000)).next(), /unavailable/)
  assert.deepEqual((await readers[3]!.next()).value, {name: 'beta'})
  controls[0]!.abort(); controls[3]!.abort()
  await Promise.all([readers[0]!.return(undefined), readers[3]!.return(undefined)])
})

test('cold observation joins a restoring resource while already readable topics remain available', {timeout: 10000}, async t => {
  const initialized = Promise.withResolvers<void>(), channels: HostChannel[] = []
  const machine = await compose(new MemoryStore(), [], 1), token = 'controlled-cold-owner'.repeat(2)
  const host = new Host(machine, {token, limits: {calls: 2, steps: 4, concurrency: 1, timeout: 5000}}, new SystemClock(),
    () => channels, undefined, undefined, undefined, undefined, initialized.promise)
  const stop = new AbortController()
  t.after(async () => {stop.abort(); initialized.resolve(); await host.close()})
  const api = new Api({url: await host.listen(), token}, fetch)
  const info = api.observeInfo(stop.signal), resource = api.observe('restoring', stop.signal)
  let received = false
  const pending = resource.next().then(value => {received = true; return value})
  assert.equal((await info.next()).value!.machineId, machine.id)
  assert.equal(received, false, 'A missing resource is pending until its original initialization completes')
  channels.push({name: 'restoring', read: async () => ({restored: true}), send: async () => ({}),
    async *subscribe(signal) {yield {restored: true}; await delay(60000, undefined, {signal})}})
  initialized.resolve()
  assert.deepEqual((await pending).value, {restored: true})
  stop.abort(); await Promise.all([info.return(undefined), resource.return(undefined)])
})

test('shared HTTP retains per-machine authority, callbacks and independent streaming shutdown', {timeout: 10000}, async t => {
  const routes = new Map<string, Host>(), closed = new Map<string, boolean>(), callbacks: string[] = []
  const listener = new Listener(async (request, response, port) => {
    const match = /^\/([ab])(\/.*)$/.exec(request.url ?? ''), host = match && routes.get(match[1]!)
    if (!host) {response.writeHead(404).end(); return}
    await host.server.handle(request, response, {port, path: match![2]!})
  }, 'loopback', 0)
  const address = await listener.listen(), ended = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
  const token = (id: string) => id.repeat(48)
  t.after(async () => {await Promise.allSettled([...routes.values()].map(host => host.close())); await listener.close()})
  for (const id of ['a', 'b']) {
    const history = await History.open(new MemoryStore(), () => id), bindings = new Bindings([ask]), clock = new SystemClock()
    const control = await Control.open(history, bindings, clock, 2)
    const machine = await hostAgentMachine({history, control, bindings}, configuration.entry)
    const completion = Promise.withResolvers<void>()
    ended.set(id, completion)
    const host = new Host(machine, {...configuration, token: token(id)}, clock, [{name: 'events',
      read: async () => ({id}), send: async () => ({}),
      callback: async parameters => {
        if (parameters.state !== id) throw new HTTPError(400, 'Wrong original state')
        callbacks.push(id)
      },
      async *subscribe(signal) {
        const stopped = Promise.withResolvers<void>(), abort = () => stopped.resolve()
        signal.addEventListener('abort', abort, {once: true})
        try {
          yield {id}
          if (!signal.aborted) await stopped.promise
        } finally {signal.removeEventListener('abort', abort); closed.set(id, true); completion.resolve()}
      },
    }])
    routes.set(id, host)
    await host.open(async () => address + '/' + id)
  }
  const request = (id: string, path = '/machine', bearer = token(id)) => fetch(address + '/' + id + path,
    {headers: {authorization: 'Bearer ' + bearer}, signal: AbortSignal.timeout(5000)})
  assert.equal((await request('a')).status, 200)
  assert.equal((await request('a', '/machine', token('b'))).status, 401)
  assert.equal((await fetch(address + '/a/machine', {headers: {origin: 'https://attacker.example', authorization: 'Bearer ' + token('a')}})).status, 403)
  const hostStatus = await new Promise<number>((resolve, reject) => {
    httpRequest(address + '/a/machine', {headers: {host: 'attacker.example', authorization: 'Bearer ' + token('a')},
      signal: AbortSignal.timeout(5000)}, response => {response.resume(); resolve(response.statusCode!)}).on('error', reject).end()
  })
  assert.equal(hostStatus, 403)
  assert.equal((await fetch(address + '/a/resources/events/callback?state=b')).status, 400)
  assert.equal((await fetch(address + '/a/resources/events/callback?state=a')).status, 200)
  assert.deepEqual(callbacks, ['a'])
  const a = await request('a', '/resources/events/events'), b = await request('b', '/resources/events/events')
  assert.equal(a.status, 200); assert.equal(b.status, 200)
  const ar = a.body!.getReader(), br = b.body!.getReader()
  await Promise.all([ar.read(), br.read()])
  await routes.get('a')!.close()
  await ended.get('a')!.promise
  assert.equal(closed.get('b'), undefined, 'Closing one machine must leave the other original stream open')
  assert.equal((await request('a')).status, 503)
  assert.equal((await request('b')).status, 200)
  await br.cancel()
  await ended.get('b')!.promise
  await ar.cancel().catch(() => {})
})
