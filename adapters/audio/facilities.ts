import type {InvocationContext} from '../../runtime/control/executor.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {resultObject, type Schema} from '../../runtime/linking/contract.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {MicrophoneSource} from './microphone-contract.ts'
import {deviceReferenceSchema, type DeviceReference} from './device.ts'

// A stable facility selects the exact live device supplied by discovery. Each
// activation owns its pending hardware uses and joins only the requested Call.
export function audioFacilities(owner: MicrophoneSource, scope: string, maximum: Readonly<{samples?: number; seconds?: number}>) {
  const facilities = new Map<string, BindingDefinition>()
  const capture = {status: {const: 'complete'}, reason: {type: 'string'}, stop: {type: 'string'}, drain: {type: 'string'},
    discardedTailSamples: {type: 'integer', minimum: 0}} as const
  function supply(operation: string, description: string, properties: Schema, output: Schema,
    perform: (ctx: InvocationContext) => Promise<Outcome>) {
    const kind = 'microphone.' + operation
    const requirement = new Content({kind}, 4096)
    facilities.set(requirement.ref, {id: owner.id + '.' + operation, body: {kind, scope}, description,
      input: {type: 'object', properties, required: Object.keys(properties), additionalProperties: false}, output,
      executor: {async execute(ctx) {
        ctx.signal.throwIfAborted()
        return perform(ctx)
      }}})
  }
  supply('devices', 'Observe the current inputs and their exact device references without opening a recording.', {},
    resultObject({package: {type: 'string'}, at: {type: 'number'}, complete: {type: 'boolean'}, refresh: {const: 'explicit'}, devices: {type: 'array'}, detail: {type: 'string'}}),
    async ctx => ({status: 'completed', value: await owner.discover(ctx.signal)}))
  const refused = {status: 'refused', reason: 'The selected device is unavailable or lacks this operation',
    stop: 'not-started', drain: 'not-started', discardedTailSamples: 0} as const
  if (maximum.samples !== undefined) supply('capture', 'Capture finite mono PCM16 at 16000 Hz from the exact input.',
    {device: deviceReferenceSchema, samples: {type: 'integer', minimum: 1, maximum: maximum.samples}}, resultObject({...capture, segment: {type: 'object'}}), async ctx => {
      const {device, samples} = ctx.input as {device: DeviceReference; samples: number}
      const source = owner.microphone(device)
      const value = source?.capture ? await source.capture(samples, ctx) : {...refused, segment: null}
      return {status: value.status === 'complete' ? 'completed' : 'failed', value}
    })
  if (maximum.seconds !== undefined) supply('record', 'Record once from the exact input. Send {stop: true} and drain its original PCM segments.',
    {device: deviceReferenceSchema, seconds: {type: 'integer', minimum: 1, maximum: maximum.seconds}}, resultObject({...capture, samples: {type: 'integer'}, segments: {type: 'integer'}}), async ctx => {
      const {device, seconds} = ctx.input as {device: DeviceReference; seconds: number}
      const source = owner.microphone(device)
      const value = source?.record ? await source.record(seconds, ctx) : {...refused, samples: 0, segments: 0}
      return {status: value.status === 'complete' ? 'completed' : 'failed', value}
    })
  return facilities
}
