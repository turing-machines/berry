import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {Agents} from '../machine/agents.ts'
import {Server} from '../server/http.ts'
import type {HostChannel} from '../server/channel.ts'
import {matchRoute, routes, transferLimits, requestHeaders, responseHeaders, type Route} from '../server/routes.ts'
import {bundleLimits} from '../machine/memory/bundle.ts'
import {fileLimits} from '../machine/files.ts'
import {ServiceRefusal} from '../machine/services.ts'

const service = 'service%3A' + 'a'.repeat(64)
// One concrete request path per template; parameters are placeholders the
// handler resolves or refuses on its own terms.
function concrete(route: Route): string {
  return route.path.replace(/:([a-z]+)/g, (_, name: string) => name === 'service' ? service : name === 'incarnation' ? '0'
    : name === 'resource' ? 'probe' : 'missing-' + name).replace(/\/\*$/, '/application/page')
}

test('the published route table is unambiguous, typed by its bodies and marks host operations', () => {
  assert.equal(new Set(routes.map(route => route.id)).size, routes.length)
  assert.equal(new Set(routes.map(route => route.method + ' ' + route.path)).size, routes.length)
  for (const route of routes) {
    assert.match(route.path, /^(?:\/(?:[a-z][a-z-]*|:[a-z]+))+(?:\/\*)?$/, route.id)
    assert.equal(route.request === 'none', ['GET', 'HEAD', 'OPTIONS'].includes(route.method), route.id)
    assert.ok(route.method === 'GET' || !route.query.length, route.id)
    assert.equal(matchRoute(route.method, concrete(route))?.route.id, route.id, route.id)
  }
  // No path is served by two operations of one method: no two templates unify.
  const shape = (route: Route) => {
    const parts = route.path.split('/').slice(1), prefix = parts.at(-1) === '*'
    return {fixed: prefix ? parts.slice(0, -1) : parts, prefix}
  }
  const agree = (x: readonly string[], y: readonly string[]) => x.every((segment, i) => segment.startsWith(':') || y[i]!.startsWith(':') || segment === y[i])
  for (const [index, a] of routes.entries()) for (const b of routes.slice(index + 1)) {
    if (a.method !== b.method) continue
    const x = shape(a), y = shape(b), n = Math.min(x.fixed.length, y.fixed.length)
    const unify = !x.prefix && !y.prefix ? x.fixed.length === y.fixed.length && agree(x.fixed, y.fixed)
      : x.prefix && y.prefix ? agree(x.fixed.slice(0, n), y.fixed) : (x.prefix ? y : x).fixed.length > n && agree(x.fixed.slice(0, n), y.fixed)
    assert.ok(!unify, `${a.id} overlaps ${b.id}`)
  }
  assert.deepEqual(routes.filter(route => !route.remote).map(route => route.id), ['machine.work', 'machine.history', 'machine.stop'])
  assert.deepEqual(transferLimits, {json: 8_388_608, event: 2_097_152, bundle: bundleLimits.bytes, file: fileLimits.bytes,
    application: 8_388_608, applicationResponse: 67_108_864})
  assert.deepEqual([...requestHeaders, ...responseHeaders].filter(name => name !== name.toLowerCase()), [])
  // Literals match as sent, parameters decode, and a prefix needs a remainder.
  assert.deepEqual(matchRoute('GET', '/threads/a%2Fb/history')?.params, {thread: 'a/b'})
  assert.equal(matchRoute('GET', '/thre%61ds/a/history'), undefined)
  assert.equal(matchRoute('GET', '/threads//history'), undefined)
  assert.equal(matchRoute('GET', `/services/${service}/0`), undefined)
  assert.equal(matchRoute('GET', `/services/${service}/0/a/b`)?.rest, '/a/b')
  assert.throws(() => matchRoute('GET', '/threads/%zz/history'), URIError)
})

test('the listener serves exactly the published table', async t => {
  const code = new JavaScript(), clock = new SystemClock(), limits = {calls: 4, steps: 8, concurrency: 1, timeout: 10000}
  const machine = await compose(new MemoryStore(), [], 1, {load: compositionLoader(new ModelCatalog([]), [], code)})
  t.after(async () => {await machine.close(); await code.close()})
  async function* quiet(signal: AbortSignal) {yield {}; await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}))}
  const probe: HostChannel = {name: 'probe', read: async () => ({}), send: async value => value,
    subscribe: quiet, stream: (_value, signal) => quiet(signal), callback: async () => {}}
  const services: HostChannel = {name: 'services', read: async () => ({}), send: async value => value, subscribe: quiet,
    endpoint: async () => {throw new ServiceRefusal('No application in this witness')}}
  let stops = 0, resets = 0
  const token = 'published-route-witness-token-32-chars', server = new Server(machine, new Agents(machine, {limits}, clock), {token, limits}, clock,
    [probe, services], () => {resets++}, undefined, async () => {stops++; return false})
  const url = (await server.listen()).replace(/\/$/, '')
  t.after(() => server.close())
  // A refusal is read; any other answer, including an open stream, is left.
  const call = async (method: string, path: string, body?: string, headers: Record<string, string> = {}) => {
    const stop = new AbortController()
    const response = await fetch(url + path, {method, signal: stop.signal, headers: {authorization: 'Bearer ' + token, ...headers}, ...(body === undefined ? {} : {body})})
    const error = response.status >= 400 && method !== 'HEAD' ? (await response.json() as {error?: string}).error : (stop.abort(), undefined)
    return {status: response.status, media: response.headers.get('content-type') ?? '', error, exposed: response.headers.get('access-control-expose-headers')}
  }
  for (const route of routes) {
    const path = concrete(route) + (route.id === 'resources.callback' ? '?state=original' : route.id === 'observations.watch' ? '?topics=machine' : '')
    const body = route.request === 'none' ? undefined : route.request === 'file' ? 'bytes'
      : route.id === 'machine.reset' ? '{"generation":-1}' : route.id === 'machine.stop' ? JSON.stringify({machineId: machine.id, generation: machine.generation}) : '{}'
    const headers: Record<string, string> = route.request === 'file' ? {'content-type': 'text/plain', 'x-berry-filename': 'a.txt'}
      : route.request === 'none' ? {} : {'content-type': 'application/json'}
    const answer = await call(route.method, path, body, headers)
    assert.ok(answer.status !== 404 || route.method !== 'HEAD' && answer.error !== 'Unknown endpoint', `${route.id} is published but not served: ${JSON.stringify(answer)}`)
    if (route.response === 'events' && answer.status === 200) assert.match(answer.media, /^text\/event-stream/, route.id)
    if (route.response !== 'application') assert.equal(answer.exposed, responseHeaders.join(', '), route.id)
  }
  assert.equal(stops, 1); assert.equal(resets, 0)
  for (const [method, path] of [['GET', '/unpublished'], ['GET', '/machine/unknown'], ['GET', '/threads/x/history/extra'], ['HEAD', '/machine'],
    ['POST', '/observations'], ['GET', '/instances/x/history'], ['POST', '/executions/x/messages'], ['PROPFIND', `/services/${service}/0/a`]] as const) {
    const answer = await call(method, path, method === 'POST' ? '{}' : undefined, method === 'POST' ? {'content-type': 'application/json'} : {})
    assert.equal(answer.status, 404, method + ' ' + path)
    if (method !== 'HEAD') assert.equal(answer.error, 'Unknown endpoint', method + ' ' + path)
  }
  assert.equal((await call('GET', '/machine?after=0')).error, 'Unexpected query parameters')
  assert.equal((await call('GET', '/sessions?after=0&after=1')).error, 'Unexpected query parameters')
  assert.equal((await call('GET', '/sessions?after=0&limit=1')).status, 200)
})
