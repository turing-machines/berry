import type {HostChannel} from '../server/channel.ts'
import type {Clock} from '../machine/control/clock.ts'
import {RealtimeAudioResource, realtimeAudioBinding} from '../machine/realtime-audio.ts'
import {targetOf} from '../machine/control/step.ts'
import type {Machine} from '../machine/machine.ts'
import type {AudioAttachments} from '../machine/audio-attachment.ts'
import {address} from '../machine/memory/value.ts'
import {ServiceRefusal, type Services} from '../machine/services.ts'
import type {Json} from '../machine/memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {recordedOutput, outputRecords, type OutputSource} from './recorded-output.ts'

// Resolve authority from the sender's frozen invocation, not a supplied service
// ID or root-instance membership. The supplier still owns the live connection.
export function audioAttachments(machine: Machine, resources: readonly RealtimeAudioResource[]): AudioAttachments {
  return async (scope, signal) => {
    signal.throwIfAborted()
    const [sender, invocation] = await Promise.all([machine.queries.atCall(scope.sender), machine.queries.atCall(scope.invocation)])
    let source = sender.calls.find(call => call.id === scope.source && !call.rejected && !call.outcome)
    const consumer = sender.calls.find(call => call.id === scope.invocation && !call.rejected && !call.outcome)
    if (sender.id !== invocation.id || !consumer?.target)
      throw new Error('Audio attachment requires a live child consumer owned by its admitted sender')
    // A composition may lend its own source to its immediate child through
    // that child's original input. Frozen call provenance bounds the loan;
    // shared roots, mutable messages and arbitrary ancestors confer nothing.
    if (!source && sender.parentCallId && sender.input) {
      const input = await machine.value(sender.input)
      if (isObject(input) && isObject(input.audio) && input.audio.call === scope.source
        && Number.isSafeInteger(input.audio.milliseconds) && Number(input.audio.milliseconds) >= scope.milliseconds) {
        const parent = await machine.queries.atCall(sender.parentCallId)
        source = parent.calls.find(call => call.id === scope.source && !call.rejected && !call.outcome)
      }
    }
    if (!source?.target) throw new Error('Audio source is neither an owned live child nor an explicitly lent immediate-parent call')
    const resource = resources.find(resource => address(targetOf(realtimeAudioBinding(resource))) === address(source.target))
    const connection = resource?.connection(scope.source)
    if (!connection) throw new Error('The original audio Target or opened use is unavailable; no replacement was selected')
    signal.throwIfAborted()
    return connection.attach(scope, signal)
  }
}

// A projection of existing owners, not a session/authority store. The enclosing
// server admits the machine bearer before any HostChannel method. Future guest
// participation needs a separate narrow authority contract, not a service ID.
export class RealtimeAudioChannel implements HostChannel {
  readonly name = 'realtime-audio'
  readonly #services: Services
  readonly #resources: readonly RealtimeAudioResource[]
  readonly #clock: Clock
  readonly #machine: Machine | undefined
  constructor(services: Services, resources: readonly RealtimeAudioResource[], clock: Clock, machine?: Machine) {
    this.#services = services; this.#resources = resources; this.#clock = clock; this.#machine = machine
  }
  async read(signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted()
    return {contract: 'webrtc-audio-v1', resources: this.#resources.map(resource => ({component: resource.component, id: resource.id,
      identity: resource.identity, interfaces: resource.interfaces, driver: resource.name, binding: resource.version})),
      services: (await this.#services.list()).filter(record => isObject(record) && this.#resources.some(resource => resource.name === record.driver))}
  }
  async send(value: Json, signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted()
    if (!isObject(value)) throw new ServiceRefusal('Expected a realtime audio operation')
    if (isObject(value.source)) {
      if (!['resolve', 'claim', 'offer', 'answer'].includes(String(value.action))
        || !hasKeys(value, ['action', 'source', ...(value.action === 'resolve' ? [] : ['participant']), ...(value.action === 'answer' ? ['sdp'] : [])])
        || !hasKeys(value.source, ['executionId', 'recordId'])
        || typeof value.source.executionId !== 'string' || typeof value.source.recordId !== 'string')
        throw new ServiceRefusal('Client audio requires its exact recorded invitation')
      const use = await this.#invitation(value.source as OutputSource)
      signal.throwIfAborted()
      if (value.action !== 'resolve' && (typeof value.participant !== 'string' || !/^[a-zA-Z0-9_-]{16,96}$/.test(value.participant)))
        throw new ServiceRefusal('Client negotiation requires its bounded participant identity')
      if (value.action === 'claim') return {executionId: use.executionId, call: use.call, deadline: use.deadline,
        ice: await use.connection.claimPeer(value.participant as string, signal)}
      if (value.action === 'resolve') return {executionId: use.executionId, call: use.call, deadline: use.deadline}
      if (use.connection.peerClaim !== value.participant) throw new ServiceRefusal('Audio negotiation belongs to another participant')
      if (value.action === 'offer') return use.connection.offer()
      if (typeof value.sdp !== 'string') throw new ServiceRefusal('Answer requires the original peer SDP')
      await use.connection.answer(value.sdp)
      return {status: 'accepted', call: use.call}
    }
    if (typeof value.call === 'string') {
      if (!['offer', 'answer', 'cut'].includes(String(value.action))
        || !hasKeys(value, ['action', 'call', 'component', 'resource', 'identity', ...(value.action === 'answer' ? ['sdp'] : [])]))
        throw new ServiceRefusal('Task signaling requires its exact call and resource reference')
      const resource = this.#resources.find(resource => resource.component === value.component && resource.id === value.resource && resource.identity === value.identity)
      const connection = resource?.connection(value.call)
      if (!connection || value.call.startsWith('service:')) throw new ServiceRefusal('The original task audio use is unavailable')
      if (value.action === 'offer') return connection.offer()
      if (value.action === 'cut') return connection.cut()
      if (typeof value.sdp !== 'string') throw new ServiceRefusal('Answer requires the original peer SDP')
      await connection.answer(value.sdp)
      return {status: 'accepted', call: value.call}
    }
    if (value.action === 'open') {
      if (!hasKeys(value, ['action', 'component', 'resource', 'identity', 'requestId', 'name', 'seconds'])
        || typeof value.requestId !== 'string' || typeof value.name !== 'string') throw new ServiceRefusal('Open requires the exact supplied resource, requestId, name and seconds')
      const resource = this.#resources.find(resource => resource.component === value.component && resource.id === value.resource && resource.identity === value.identity)
      if (!resource) throw new ServiceRefusal('Transport scope is unavailable or changed; inspect resources before opening')
      return await this.#services.start(value.name, resource.name, {seconds: value.seconds!}, false, value.requestId, signal)
    }
    if (!['offer', 'answer', 'cut', 'stop'].includes(String(value.action)) || typeof value.service !== 'string'
      || !hasKeys(value, ['action', 'service', ...(value.action === 'answer' ? ['sdp'] : [])])) throw new ServiceRefusal('Use offer, answer, cut or stop with the exact service ID')
    const record = await this.#services.record(value.service)
    if (!record) throw new ServiceRefusal('Unknown media service')
    const resource = this.#resources.find(resource => resource.name === record.driver && resource.version === record.binding)
    if (!resource) throw new ServiceRefusal('The original transport is unavailable; no replacement was selected')
    if (value.action === 'stop') return await this.#services.stop(value.service)
    if (record.desired !== 'running' || record.status !== 'running') throw new ServiceRefusal('Media service is not running; inspect its retained result')
    const connection = resource.connection(value.service)
    if (!connection) throw new ServiceRefusal('The original connection is no longer live')
    if (value.action === 'offer') return await connection.offer()
    if (value.action === 'cut') return await connection.cut()
    if (typeof value.sdp !== 'string') throw new ServiceRefusal('Answer requires the peer SDP')
    await connection.answer(value.sdp)
    return {status: 'accepted', service: value.service}
  }
  async #invitation(source: OutputSource) {
    const machine = this.#machine
    if (!machine) throw new ServiceRefusal('Recorded audio invitations are unavailable')
    const {executionId, record} = await recordedOutput(machine, source, message => new ServiceRefusal(message))
    const ready = record.content
    if (!isObject(ready) || !hasKeys(ready, ['type', 'call', 'component', 'resource', 'identity'])
      || ready.type !== 'audio.ready' || typeof ready.call !== 'string') throw new ServiceRefusal('This output is not an audio invitation')
    const accepted = await machine.queries.atCall(ready.call), owner = machine.inspect(accepted.id)
    const call = owner.calls.find(call => call.id === ready.call)
    if (owner.id !== executionId || owner.outcome || !owner.target.port?.input || !call?.dispatched || call.outcome || !call.target)
      throw new ServiceRefusal('Audio invitation requires its original live composition and child use')
    const resource = this.#resources.find(resource => resource.component === ready.component && resource.id === ready.resource
      && resource.identity === ready.identity && address(targetOf(realtimeAudioBinding(resource))) === address(call.target))
    const connection = resource?.connection(ready.call)
    if (!connection || !(await outputRecords(machine, ready.call)).some(item => item.id === 'audio:ready'
      && item.direction === 'output' && address(item.content) === address(ready)))
      throw new ServiceRefusal('The original audio Target or readiness is unavailable; no replacement was selected')
    return {executionId, call: ready.call, deadline: owner.limits.deadline, connection}
  }
  async *subscribe(signal: AbortSignal): AsyncIterable<Json> {
    while (!signal.aborted) {yield await this.read(signal); await this.#clock.wait(1000, signal)}
  }
}
