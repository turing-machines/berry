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
