import {dirname, basename, posix, win32} from 'node:path'
import {immutable, encode, type Json} from '../../machine/memory/value.ts'
import {validateValue, type Schema} from '../../machine/control/tool-definition.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {inspectRuntime, type RuntimeCandidate} from '../../adapters/discovery/executables.ts'

export type ACPConfiguration = Readonly<{
  runtime: Readonly<{candidate: RuntimeCandidate; integrity: string}>
  cwd: string
  home: string
  seconds: number
}>

export const acpConfiguration: Schema = {type: 'object', properties: {
  runtime: {type: 'object', description: 'The exact candidate and integrity returned by explicit runtime byte review. This borrows the program; it neither installs nor upgrades it.'},
  cwd: {type: 'string', description: 'Absolute directory in this machine workspace. The harness may load its configuration and plugins. This is not an OS sandbox.'},
  home: {type: 'string', description: 'Explicit native profile home. The harness owns its credentials and saved sessions there; Berry does not import or delete them.'},
  seconds: {type: 'integer', minimum: 5, maximum: 300, description: 'Maximum duration of one turn, including startup and permission waits. Idle conversations hold no process.'},
}, required: ['runtime', 'cwd', 'home', 'seconds'], additionalProperties: false}

export function readACPConfiguration(input: Json): ACPConfiguration {
  const value = immutable(input)
  validateValue(value, acpConfiguration)
  const config = value as unknown as ACPConfiguration
  if (Buffer.byteLength(encode(value)) > 32768 || !isObject(config.runtime) || !hasKeys(config.runtime, ['candidate', 'integrity'])
    || typeof config.runtime.integrity !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(config.runtime.integrity)
    || !isObject(config.runtime.candidate)) throw new Error('ACP requires exact reviewed runtime bytes and absolute working/profile directories')
  const candidate = config.runtime.candidate
  const isAbsolute = candidate.platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  if (!isAbsolute(config.cwd) || !isAbsolute(config.home)) throw new Error('ACP requires absolute paths in its original execution scope')
  if (!hasKeys(candidate, ['id', 'profile', 'title', 'platform', 'path', 'resolved', 'args', 'observation'], ['link'])
    || ![candidate.id, candidate.profile, candidate.title, candidate.platform, candidate.path, candidate.resolved].every(value => typeof value === 'string' && !!value)
    || !isAbsolute(candidate.path) || !isAbsolute(candidate.resolved) || !Array.isArray(candidate.args)
    || !isObject(candidate.observation)) throw new Error('ACP runtime must be an unchanged discovery candidate')
  return config
}

export async function verifyACPRuntime(configuration: ACPConfiguration, workspace: string, signal: AbortSignal): Promise<void> {
  const {candidate, integrity} = configuration.runtime
  if (candidate.platform !== process.platform) throw new Error('Runtime verification requires its original execution host')
  const observed = await inspectRuntime(candidate, {platform: candidate.platform, paths: [dirname(candidate.path)], workspace},
    [{id: candidate.profile, title: candidate.title, commands: {[candidate.platform]: [basename(candidate.path)]}, args: candidate.args}], signal)
  if (observed.integrity !== integrity) throw new Error('ACP runtime bytes changed; review the selected installation before new work')
}
