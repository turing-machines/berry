import {dirname, basename, posix, win32} from 'node:path'
import {capture, encode} from '../../runtime/memory/value.ts'
import {documentValidator} from '../../utils/schema-document.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {inspectRuntime, type RuntimeCandidate, type RuntimeProfile} from '../discovery/executables.ts'

export type ACPConfiguration = Readonly<{
  runtime: Readonly<{candidate: RuntimeCandidate; integrity: string}>
  cwd: string
  home: string
  session: ACPSessionCapabilities
}> & (Readonly<{seconds: number; timeouts?: never}> | Readonly<{timeouts: ACPTimeouts; seconds?: never}>)
export type ACPTimeouts = Readonly<{setup: number; work: number; human: number}>
export type ACPSessionCapabilities = Readonly<{interaction: boolean; authentication: boolean}>

const acpConfiguration = encode({type: 'object', properties: {
  runtime: {type: 'object', description: 'The exact candidate and integrity returned by explicit runtime byte review. This borrows the program; it neither installs nor upgrades it.'},
  cwd: {type: 'string', description: 'Absolute directory in this runtime workspace. The harness may load its configuration and packages. This is not an OS sandbox.'},
  home: {type: 'string', description: 'Explicit native profile home. The harness owns its credentials and saved sessions there; Berry does not import or delete them.'},
  session: {type: 'object', description: 'Interaction this operator grants the reviewed ACP account.', properties: {
    interaction: {type: 'boolean', description: 'Negotiate bounded forms and external consent requests.'},
    authentication: {type: 'boolean', description: 'Allow native sign-in only after an explicit authentication-required response; requires interaction.'},
  }, required: ['interaction', 'authentication'], additionalProperties: false},
  seconds: {type: 'integer', minimum: 5, maximum: 300, description: 'Maximum duration of the native process and of each use, including startup and permission waits.'},
  timeouts: {type: 'object', properties: {
    setup: {type: 'integer', minimum: 5, maximum: 300, description: 'Cumulative setup and session-restore allowance in seconds, excluding explicit human questions.'},
    work: {type: 'integer', minimum: 5, maximum: 3600, description: 'Seconds a native prompt may pass without any native progress. Every native update renews it and human questions pause it; the process lifetime bounds the whole turn.'},
    human: {type: 'integer', minimum: 5, maximum: 1800, description: 'Seconds each human question or native login interaction stays open. Expiry declines only that question; the turn continues.'},
  }, required: ['setup', 'work', 'human'], additionalProperties: false},
}, required: ['runtime', 'cwd', 'home', 'session'], additionalProperties: false,
  oneOf: [{type: 'object', required: ['seconds']}, {type: 'object', required: ['timeouts']}]})

// A phased use lives as long as it progresses, bounded by its process lifetime.
export const acpProcessLifetime = 21600000

export function acpTimeout(configuration: ACPConfiguration): number {
  return configuration.timeouts ? acpProcessLifetime : configuration.seconds * 1000
}

export function readACPConfiguration(input: unknown): ACPConfiguration {
  const value = capture(input, 32768)
  const invalid = documentValidator(acpConfiguration)(value)
  if (invalid) throw new Error('Invalid ACP configuration: ' + invalid)
  const config = value as unknown as ACPConfiguration
  if (config.session.authentication && !config.session.interaction) throw new Error('ACP native authentication requires explicit interaction capability')
  if (!isObject(config.runtime) || !hasKeys(config.runtime, ['candidate', 'integrity'])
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

export async function verifyACPRuntime(configuration: ACPConfiguration, workspace: string, signal: AbortSignal, profile?: RuntimeProfile): Promise<ACPRuntime> {
  const {candidate, integrity} = configuration.runtime
  if (candidate.platform !== process.platform) throw new Error('Runtime verification requires its original execution host')
  const observed = await inspectRuntime(candidate, {platform: candidate.platform, paths: [dirname(candidate.path)], workspace},
    [profile ?? {id: candidate.profile, title: candidate.title, commands: {[candidate.platform]: [basename(candidate.path)]}, args: candidate.args}], signal)
  if (observed.integrity !== integrity) throw new Error('ACP runtime bytes changed; review the selected installation before new work')
  return configuration.runtime
}
