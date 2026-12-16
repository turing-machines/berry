import {refusalValue} from '../runtime/control/outcome.ts'
import {CommitRefused} from '../runtime/history/store.ts'
import {Contract, type Schema} from '../runtime/linking/contract.ts'
import type {Value} from '../runtime/memory/value.ts'
import {modelKinds, type ModelKind} from '../runtime/models/kind.ts'
import {PermissionDenied} from '../runtime/permissions/permissions.ts'
import {Facilities} from './facilities.ts'
import {ModelAccessRequired} from './models.ts'
import type {ModelChoice, ModelSettings} from '../server/model-settings.ts'
import type {RuntimeConfiguration} from './runtime-configuration.ts'

type Filter = {kind?: ModelKind; provider?: string}
type Host = {
  config: RuntimeConfiguration
  modelSettings(signal: AbortSignal, options?: Filter & {choice?: ModelChoice}): Promise<ModelSettings>
  sessionHasGrant(session: string, binding: string, signal: AbortSignal, manage?: boolean): Promise<boolean>
}

const kind = {enum: modelKinds}
const name = {type: 'string', minLength: 1, pattern: '\\S'}
const object = {type: 'object', additionalProperties: false} as const

function setting<Input, Result extends Value>(id: string, write: boolean, description: string, input: Schema,
  apply: (host: Host, args: Input, signal: AbortSignal) => Promise<Result>) {
  const read = Contract.inputValidator(input)
  function run(host: Host, args: Value, signal: AbortSignal) {return apply(host, args as Input, signal)}
  async function authorize(host: Host, session: string, signal: AbortSignal) {
    if (!await host.sessionHasGrant(session, id, signal, write)) throw new PermissionDenied('Session has no grant for ' + id)
  }
  return {id, write, read, run, authorize, bind(host: () => Host) {
    return Facilities.bind(id, {description, input, output: {type: 'object'}, executor: {async execute(ctx) {
      try {
        const owner = host()
        await authorize(owner, ctx.sessionId, ctx.signal)
        return {status: 'completed', value: await run(owner, ctx.input, ctx.signal)}
      } catch (error) {
        const refused = error instanceof PermissionDenied || error instanceof CommitRefused || error instanceof TypeError || error instanceof ModelAccessRequired
        return {status: write && !refused ? 'unknown' : 'failed', value: refusalValue(error)}
      }
    }}})[1]
  }}
}

export const runtimeSettings = {
  readRuntimeConfig: setting('runtime.config.read', false, 'Read the current runtime configuration and revision.', {...object, properties: {}},
    (host, _, signal) => host.config.read(signal)),
  updateRuntimeConfig: setting('runtime.config.update', true, 'Apply a partial runtime configuration at the revision you observed.',
    {...object, required: ['expected', 'config'], properties: {expected: {type: 'integer', minimum: 0}, config: {type: 'object'}}},
    (host, args: {expected: number; config: Value}, signal) => host.config.update(args.expected, args.config, signal)),
  listModels: setting('runtime.models.list', false, 'List providers and runtime defaults by model kind. Supply a kind to see available models for that role.',
    {...object, properties: {kind, provider: name}}, (host, filter: Filter, signal) => host.modelSettings(signal, filter)),
  setDefaultModel: setting('runtime.models.select', true, 'Select the runtime default model or default model config for one role. Applies to new admissions.',
    {...object, properties: {kind, model: name, provider: name, config: {type: 'object'}},
      required: ['kind']},
    (host, choice: ModelChoice, signal) => host.modelSettings(signal, {choice})),
}
