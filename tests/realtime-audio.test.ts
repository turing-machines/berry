import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {Services, ServiceUncertain, type ServiceDriver, type Service} from '../machine/services.ts'
import {WebRTCAudioComponent} from '../components/webrtc/component.ts'
import {RealtimeAudioChannel} from '../composition/realtime-audio.ts'
import type {Json} from '../machine/memory/value.ts'
import {buildAssembly, openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {realtimeAudioBinding} from '../machine/realtime-audio.ts'
import type {Port} from '../machine/ports/port.ts'
const clock = new SystemClock()

const host = {clock: new SystemClock(), environment: {}}
const configuration = {iceServers: [], relay: false, maxSeconds: 20, maxConnections: 1}
const component = (settings: Json = configuration) => new WebRTCAudioComponent(host, {id: 'rtc', version: 1,
  selection: {package: WebRTCAudioComponent.package, enabled: true, dependencies: {}, configuration: settings}})
const available = (() => {try {createRequire(import.meta.url).resolve(`@roamhq/wrtc-${process.platform}-${process.arch}`); return true} catch {return false}})()

test('transport configuration refuses embedded ICE credentials and incomplete relay settings before use', () => {
  for (const iceServers of [[{url: 'turn:user:password@example.com'}], [{url: 'turn:example.com'}],
    [{url: 'stun:example.com', secret: 'unexpected'}], [{url: 'https://example.com'}]]) {
    assert.throws(() => component({...configuration, iceServers}), /ICE endpoints/)
  }
  assert.throws(() => component({...configuration, relay: true}), /TURN endpoint/)
  const first = component(), second = component({...configuration, maxSeconds: 10})
  assert.notEqual(first.resource.identity, second.resource.identity)
  assert.notEqual(first.resource.version, second.resource.version)
  assert.equal('recover' in first.resource, false)
})

test('service terminal evidence survives stop, retry and reopening without replay or a second store', async () => {
  const store = new MemoryStore(), history = await History.open(store, () => 'rtc-evidence')
  let starts = 0, closed = false
  const driver: ServiceDriver = {name: 'media', version: '1', validate: async () => {},
    start: async () => {starts++; return {read: () => ({closed}), close: async () => {closed = true}, result: () => ({release: closed ? 'confirmed' : 'unknown', finalReport: null})}}}
  const services = new Services(new State(history), [driver], clock)
  try {
    const opened = await services.start('Audio', 'media', {}, 'one')
    const stopped = await services.stop(opened.id)
    assert.deepEqual(stopped.result, {release: 'confirmed', finalReport: null})
    assert.deepEqual(await services.start('Audio', 'media', {}, 'one'), stopped)
    await services.close()
    const reopenedHistory = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused')
    const reopened = new Services(new State(reopenedHistory), [driver], clock)
    try {
      assert.deepEqual(await reopened.record(stopped.id), stopped, 'Inspection does not rewrite retained terminal evidence')
      assert.deepEqual((await reopened.list())[0], {...stopped, incarnation: 0})
      assert.equal(starts, 1)
    }
    finally {await reopened.close(); await reopenedHistory.close()}
  } finally {await services.close(); await history.close()}
})

test('a missing terminal report remains uncertain; invalid diagnostics do not erase confirmed cleanup', async () => {
  const history = await History.open(new MemoryStore(), () => 'rtc-failure'), completion = Promise.withResolvers<void>()
  const driver: ServiceDriver = {name: 'media', version: '1', validate: async () => {},
    start: async () => ({read: () => null, close: async () => {}, done: completion.promise, result: () => {throw new Error('Private native text')}})}
  const services = new Services(new State(history), [driver], clock)
  try {
    const opened = await services.start('Media', 'media', {}, 'fault')
    completion.reject(new ServiceUncertain('No final report'))
    for (let i = 0; i < 100 && (services.observe('fault') as {status: string}).status === 'running'; i++) await delay(1)
    const result = (await services.list())[0] as Service
    assert.equal(result.status, 'unknown'); assert.match(JSON.stringify(result.result), /unavailable/)
    assert.doesNotMatch(JSON.stringify(result), /Private native text/)
    assert.equal((await services.stop(opened.id)).status, 'stopped')
  } finally {await services.close(); await history.close()}
})

test('native use has bounded output, cut fencing, joined stop, ephemeral signaling and no retry reopen', {skip: !available, timeout: 15000}, async () => {
  const owner = component(), resource = owner.resource
  owner.start()
  const history = await History.open(new MemoryStore(), () => 'rtc-lifecycle')
  const services = new Services(new State(history), [resource], clock), channel = new RealtimeAudioChannel(services, [resource], host.clock)
  const signal = AbortSignal.timeout(12000)
  const request = {action: 'open', component: 'rtc', resource: resource.id, identity: resource.identity, requestId: 'native-one', name: 'Audio', seconds: 10}
  try {
    await assert.rejects(channel.send({...request, identity: 'stale'}, signal), /scope/)
    assert.deepEqual(await services.list(), [])
    const opened = await channel.send(request, signal) as Service
    assert.equal(opened.status, 'running')
    const connection = resource.connection(opened.id)!
    assert.ok(connection)
    const offer = await channel.send({action: 'offer', service: opened.id}, signal) as {sdp: string; mid: string}
    assert.match(offer.sdp, /opus\/48000/); assert.equal(offer.mid, '0')
    assert.doesNotMatch(JSON.stringify(await services.list()), /ice-pwd|fingerprint|m=audio/)
    const frame = new Int16Array(480)
    for (let i = 0; i < 20; i++) assert.equal(connection.write(frame, 0).status, 'accepted')
    assert.equal(connection.write(frame, 0).status, 'full')
    const cancellation = new AbortController()
    const waiting = connection.writable(0, cancellation.signal)
    cancellation.abort(new Error('Producer cancelled'))
    await assert.rejects(waiting, /Producer cancelled/)
    const draining = assert.rejects(connection.drain(0, signal), /original queue was released/)
    const cut = connection.cut()
    assert.equal(connection.write(frame, 0).status, 'stale')
    assert.deepEqual(await cut, {generation: 1})
    await draining
    assert.equal(connection.write(frame, 1).status, 'accepted')
    await connection.drain(1, signal)
    assert.equal(connection.write(frame, 1).status, 'accepted', 'The IPC view must be valid for native audio submission')
    await assert.rejects(resource.start('other', {seconds: 10}, signal), /capacity/)
    const read = connection.receive(signal)
    await assert.rejects(connection.receive(signal), /reader/)
    const stopped = await channel.send({action: 'stop', service: opened.id}, signal) as Service
    assert.equal(await read, undefined)
    assert.equal(stopped.status, 'stopped')
    assert.equal((stopped.result as {release: string}).release, 'confirmed')
    assert.equal(connection.write(frame, 1).status, 'closed')
    assert.equal(resource.connection(opened.id), undefined)
    assert.deepEqual(await channel.send(request, signal), stopped)
    await assert.rejects(channel.send({action: 'offer', service: opened.id}, signal), /not running/)
  } finally {await services.close(); await owner.close(); await history.close()}
})

test('duration expiry completes the original service and never restores it', {skip: !available, timeout: 8000}, async () => {
  const owner = component(), history = await History.open(new MemoryStore(), () => 'rtc-expiry')
  const services = new Services(new State(history), [owner.resource], clock)
  try {
    const opened = await services.start('Short use', owner.resource.name, {seconds: 1}, 'short')
    const connection = owner.resource.connection(opened.id)!
    await connection.done
    for (let i = 0; i < 100 && (services.observe('short') as {status: string}).status === 'running'; i++) await delay(1)
    const completed = (await services.list())[0] as Service
    assert.equal(completed.status, 'completed')
    assert.equal((completed.result as {terminal: {reason: string}}).terminal.reason, 'duration-limit')
    assert.equal(owner.resource.connection(opened.id), undefined)
  } finally {await services.close(); await owner.close(); await history.close()}
})

test('task audio retains final native failure and joined release in its original result', {skip: !available, timeout: 10000}, async () => {
  const owner = component(), ready = Promise.withResolvers<void>(), id = 'failed-audio-use'
  const binding = realtimeAudioBinding(owner.resource)
  assert.ok('tool' in binding)
  const port: Port = {emit: async () => {ready.resolve(); return 1}, emitBatch: async () => [], receive: () => new Promise(() => {})}
  const task = binding.tool.execute({seconds: 5}, {id, port, signal: AbortSignal.timeout(8000)})
  try {
    await ready.promise
    const connection = owner.resource.connection(id)!
    await connection.offer()
    await assert.rejects(connection.answer('m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:0\r\na=sendrecv\r\n'), /negotiation failed/)
    const result = await task
    assert.equal(result.isError, true)
    const value = result.content as any
    assert.match(value.error, /negotiation-failed/)
    assert.equal(value.cleanup, null)
    assert.equal(value.observation.release, 'confirmed')
    assert.equal(value.observation.terminal.reason, 'negotiation-failed')
    assert.equal(value.observation.forced, false)
    assert.equal(owner.resource.connection(id), undefined)
  } finally {await owner.close(); await task}
})

test('the actual native connection owns one exclusive attachment and fences released writers', {skip: !available, timeout: 10000}, async () => {
  const owner = component(), signal = AbortSignal.timeout(8000)
  try {
    const connection = await owner.resource.start('owned-call', {seconds: 5}, signal)
    const scope = {invocation: 'model-call', sender: 'sender-call', source: 'owned-call', milliseconds: 20}
    const attached = connection.attach(scope, signal)
    assert.throws(() => connection.attach(scope, signal), /consumer/)
    await assert.rejects(connection.receive(signal), /exclusive/)
    assert.throws(() => connection.write(new Int16Array(480), connection.generation), /exclusive/)
    await connection.cut()
    await assert.rejects(attached.play(new Int16Array(240)), /stale/)
    await attached.close()
    assert.equal((attached.observation() as any).native_cut, 'confirmed')
    const next = connection.attach({...scope, sender: 'next-sender'}, signal)
    await connection.close()
    await next.close()
    assert.equal((next.observation() as any).native_cut, 'unconfirmed')
    assert.equal((connection.result() as any).release, 'confirmed')
  } finally {await owner.close()}
})

test('ordinary package activation publishes owner signaling without granting agent tools', {skip: !available, timeout: 15000}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-rtc-assembly-'))
  let owner: HostComponents | undefined, machine: Awaited<ReturnType<typeof openAssembly>>['machine'] | undefined
  try {
    const declaration = join(directory, 'assembly.yaml'), state = join(directory, 'machine.sqlite')
    const workspace = join(directory, 'workspace'); await mkdir(workspace)
    const configuration = {packages: [{package: 'berry/webrtc-audio@1'}], capabilities: []}
    await writeFile(declaration, "packages:\n  berry/webrtc-audio:\n    version: \"1\"\nentry: null\npermissions: []\ncapabilities: []\nlimits:\n  calls: 4\n  steps: 8\n  concurrency: 1\n  timeout: 10000\n")
    owner = await new HostComponents({workspace, state, environment: {}}, undefined, configuration).open()
    const opened = await openAssembly(state, await buildAssembly(declaration), owner, {}, async () => {throw new Error('Unexpected network inference')}, owner.code)
    machine = opened.machine
    const channel = owner.channels(machine).find(channel => channel.name === 'realtime-audio')!
    assert.ok(channel)
    const observed = await channel.read(new AbortController().signal) as {resources: {component: string; id: string; identity: string}[]}
    assert.equal(observed.resources.length, 1)
    const resource = observed.resources[0]!
    const service = await channel.send({action: 'open', component: resource.component, resource: resource.id, identity: resource.identity,
      requestId: 'assembled-use', name: 'Audio', seconds: 2}, new AbortController().signal) as Service
    assert.equal(service.status, 'running')
    await channel.send({action: 'stop', service: service.id}, new AbortController().signal)
  } finally {await machine?.close(); await owner?.close(); await rm(directory, {recursive: true, force: true})}
})
