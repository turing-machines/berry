import {dirname, basename, posix, win32} from 'node:path'
import {immutable, encode, type Json} from '../../machine/memory/value.ts'
import {validateValue, type Schema} from '../../machine/control/tool-definition.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {inspectRuntime, type RuntimeCandidate} from '../../adapters/discovery/executables.ts'

export type ACPConfiguration = Readonly<{
  runtime: Readonly<{candidate: RuntimeCandidate; integrity: string}>
  cwd: string
  home: string
  session: ACPSessionCapabilities
}> & (Readonly<{seconds: number; timeouts?: never}> | Readonly<{timeouts: ACPTimeouts; seconds?: never}>)
export type ACPTimeouts = Readonly<{setup: number; work: number; human: number}>
export type ACPSessionCapabilities = Readonly<{interaction: boolean; authentication: boolean; workspace: boolean; tools: boolean; attachments: boolean}>

export const acpConfiguration: Schema = {type: 'object', properties: {
  runtime: {type: 'object', description: 'The exact candidate and integrity returned by explicit runtime byte review. This borrows the program; it neither installs nor upgrades it.'},
  cwd: {type: 'string', description: 'Absolute directory in this machine workspace. The harness may load its configuration and plugins. This is not an OS sandbox.'},
  home: {type: 'string', description: 'Explicit native profile home. The harness owns its credentials and saved sessions there; Berry does not import or delete them.'},
  session: {type: 'object', description: 'Explicit capability profile captured by this installation. Changing it requires a new exact Tool binding and permission review.', properties: {
    interaction: {type: 'boolean', description: 'Negotiate bounded forms and external consent requests.'},
    authentication: {type: 'boolean', description: 'Allow native sign-in only after an explicit authentication-required response; requires interaction.'},
    workspace: {type: 'boolean', description: 'Negotiate native file and terminal callbacks within the selected Computer workspace.'},
    tools: {type: 'boolean', description: 'Accept this caller’s explicitly captured Tool catalog and delegate only through admitted Control calls.'},
    attachments: {type: 'boolean', description: 'Deliver scoped retained file attachments as verified native workspace files.'},
  }, required: ['interaction', 'authentication', 'workspace', 'tools', 'attachments'], additionalProperties: false},
  seconds: {type: 'integer', minimum: 5, maximum: 300, description: 'Maximum duration of one turn, including startup and permission waits. Idle conversations hold no process.'},
  timeouts: {type: 'object', properties: {
    setup: {type: 'integer', minimum: 5, maximum: 300, description: 'Cumulative setup and session-restore allowance in seconds, excluding explicit human questions.'},
    work: {type: 'integer', minimum: 5, maximum: 3600, description: 'Seconds a native prompt may pass without any native progress. Every native update renews it and human questions pause it; the process lifetime bounds the whole turn.'},
    human: {type: 'integer', minimum: 5, maximum: 1800, description: 'Seconds each human question or native login interaction stays open. Expiry declines only that question; the turn continues.'},
  }, required: ['setup', 'work', 'human'], additionalProperties: false},
}, required: ['runtime', 'cwd', 'home', 'session'], additionalProperties: false,
  oneOf: [{type: 'object', required: ['seconds']}, {type: 'object', required: ['timeouts']}]}

// A phased use lives as long as it progresses, bounded by its process lifetime.
export const acpProcessLifetime = 21600000

export function acpTimeout(configuration: ACPConfiguration): number {
  return configuration.timeouts ? acpProcessLifetime : configuration.seconds * 1000
}

// A warm process is reused only while it can still hold one ordinary use.
export function acpReuseAllowance(configuration: ACPConfiguration): number {
  return configuration.timeouts ? (configuration.timeouts.setup + configuration.timeouts.work + configuration.timeouts.human) * 1000
    : configuration.seconds * 1000
}

export function readACPConfiguration(input: Json): ACPConfiguration {
  const value = immutable(input)
  validateValue(value, acpConfiguration)
  const config = value as unknown as ACPConfiguration
  if (config.session.authentication && !config.session.interaction) throw new Error('ACP native authentication requires explicit interaction capability')
  if (Buffer.byteLength(encode(value)) > 32768 || !isObject(config.runtime) || !hasKeys(config.runtime, ['candidate', 'integrity'])
    || typeof config.runtime.integrity !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(config.runtime.integrity)
    || !isObject(config.runtime.candidate)) throw new Error('ACP requires exact reviewed runtime bytes and absolute working/profile directories')
  const candidate = config.runtime.candidate
  const isAbsolute = candidate.platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  if (!isAbsolute(config.cwd) || !isAbsolute(config.home)) throw new Error('ACP requires absolute paths in its original execution scope')
  if (!hasKeys(candidate, ['id', 'profile', 'title', 'platform', 'path', 'resolved', 'args', 'observation'], ['link', 'interpreter'])
    || candidate.interpreter !== undefined && candidate.interpreter !== 'node'
    || ![candidate.id, candidate.profile, candidate.title, candidate.platform, candidate.path, candidate.resolved].every(value => typeof value === 'string' && !!value)
    || !isAbsolute(candidate.path) || !isAbsolute(candidate.resolved) || !Array.isArray(candidate.args)
    || !isObject(candidate.observation)) throw new Error('ACP runtime must be an unchanged discovery candidate')
  return config
}

export type ACPRuntime = ACPConfiguration['runtime']

export async function verifyACPRuntime(configuration: ACPConfiguration, workspace: string, signal: AbortSignal): Promise<ACPRuntime> {
  const {candidate, integrity} = configuration.runtime
  if (candidate.platform !== process.platform) throw new Error('Runtime verification requires its original execution host')
  const observed = await inspectRuntime(candidate, {platform: candidate.platform, paths: [dirname(candidate.path)], workspace},
    [{id: candidate.profile, title: candidate.title, commands: {[candidate.platform]: [basename(candidate.path)]}, args: candidate.args}], signal)
  if (observed.integrity !== integrity) throw new Error('ACP runtime bytes changed; review the selected installation before new work')
  return configuration.runtime
}
