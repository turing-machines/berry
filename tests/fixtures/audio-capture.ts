import {randomUUID} from 'node:crypto'
import {Microphone} from '../../adapters/audio/microphone.ts'
import {captureFormat, type MicrophoneSource, type AudioCaptureResult} from '../../adapters/audio/microphone-contract.ts'
import {type DeviceInventory, type DeviceReference} from '../../adapters/audio/device.ts'
import {Extension} from '../../adapters/extension.ts'
import {audioFacilities} from '../../adapters/audio/facilities.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Runtime} from '../../runtime/runtime.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import type {SessionHandle} from '../../runtime/control/session/session.ts'
import type {Value} from '../../runtime/memory/value.ts'

const environment = {PATH: process.env.PATH ?? ''}

const call = (id = 'capture', signal = AbortSignal.timeout(10000)) => ({id, signal})

class IndependentDevice extends Microphone {
  readonly operations = Object.freeze({sharing: {device: 'single-call', environment: 'unspecified'} as const, capture: this.capture.bind(this)})
  constructor() {super({package: 'independent', id: 'microphone', identity: 'controlled-independent-scope', instance: 'first'},
    {kind: 'client', identity: 'controlled-client', description: 'Independent generated input'},
    {at: 1, name: 'Independent input', presence: 'present', permission: 'unknown', continuity: 'logical-endpoint', detail: 'Controlled source'})}
  async capture(samples: number, context: ReturnType<typeof call>): Promise<AudioCaptureResult> {
    context.signal.throwIfAborted()
    if (this.withdrawn || this.observation.presence !== 'present') return {status: 'refused', reason: 'Selected audio source is unavailable; no capture started', stop: 'not-started', drain: 'not-started', discardedTailSamples: 0, segment: null}
    return {status: 'complete', reason: 'Independent finite source', stop: 'confirmed', drain: 'confirmed', discardedTailSamples: 0,
      segment: {device: this.reference, name: this.observation.name, use: context.id, samples, pcm16: Buffer.alloc(samples * 2, 1).toString('base64'),
        format: captureFormat, packets: [{offset: 0, samples, position: '0', timestamp: '0', discontinuity: false, silent: false, timestampValid: true}], conversion: 'Independent generated PCM16',
        clocks: {offset: 'Retained sample at 16000 Hz', position: 'Controlled sample counter', timestamp: 'Controlled clock at 100-nanosecond units'}, bufferSamples: samples}}
  }
}

class IndependentAudio extends Extension<ReturnType<typeof audioFacilities>> implements MicrophoneSource {
  readonly #device = new IndependentDevice()
  microphone(reference: DeviceReference) {return this.#device.matches(reference) ? this.#device.operations : undefined}
  constructor() {super('independent')}
  async start() {return audioFacilities(this, 'independent', {samples: 240000})}
  async discover(): Promise<DeviceInventory> {return {package: this.id, at: 1, complete: true, refresh: 'explicit', devices: [this.#device.describe()], detail: 'Controlled observation'}}
  override async close() {this.#device.withdraw(2, 'Supplier closed')}
}

export {environment, call, IndependentAudio}

export async function audioCall(bindings: ReadonlyMap<string, BindingDefinition>, id: string, input: Value,
  consume?: (attachment: SessionHandle) => Promise<void>) {
  const runtime = new Runtime({id: 'audio-test', identify: randomUUID, clock: new SystemClock(), bindings: [...bindings.values()],
    limits: {sessions: 2, calls: 4, dispatches: 4, receipts: 32, cleanupMs: 5000, valueBytes: 1 << 20, io: {messages: 8, bytes: 1 << 20}}})
  const client = runtime.connect({scope: 'test', deadline: Date.now() + 10000, permissions: [id], entries: [id]})
  try {
    const admitted = await client.startSession({binding: id, input, requestId: 'capture'}, undefined, {attach: true})
    const attachment = admitted.attachment!
    await consume?.(attachment)
    return (await attachment.done).thread.call
  } finally {client.dispose(); await runtime.close()}
}

export function capture(owner: MicrophoneSource, input: Value) {
  return audioCall(audioFacilities(owner, 'test', {samples: 240000}), owner.id + '.capture', input)
}
