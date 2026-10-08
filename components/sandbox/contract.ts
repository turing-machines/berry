import {isObject} from '../../utils/object.ts'

export type SandboxConfiguration = Readonly<{image: string; memoryMB?: number; cpus?: number; pids?: number; temporaryMB?: number; fileMB?: number; processes?: number; workspaceMB?: number}>
export type ResolvedSandboxConfiguration = Required<Omit<SandboxConfiguration, 'workspaceMB'>> & Pick<SandboxConfiguration, 'workspaceMB'>

// These defaults participate in both execution identity and host admission.
// Their one owner must supply exactly the same normalized bytes to both.
export function sandboxConfiguration(input: SandboxConfiguration): ResolvedSandboxConfiguration {
  if (!isObject(input) || Object.keys(input).some(key => !['image', 'memoryMB', 'cpus', 'pids', 'temporaryMB', 'fileMB', 'processes', 'workspaceMB'].includes(key))
    || typeof input.image !== 'string' || !/^(?:sha256:|[^\s@]+@sha256:)[a-f0-9]{64}$/.test(input.image)) throw new Error('Sandbox requires a local immutable image ID or repository@sha256 digest')
  const configuration = {memoryMB: 512, cpus: 1, pids: 64, temporaryMB: 64, fileMB: 64, processes: 4, ...input}
  for (const key of ['memoryMB', 'pids', 'temporaryMB', 'fileMB', 'processes'] as const)
    if (!Number.isSafeInteger(configuration[key]) || configuration[key] < 1 || configuration[key] > (key === 'processes' ? 8 : 65536)) throw new Error('Invalid sandbox resource allowance: ' + key)
  if (!Number.isFinite(configuration.cpus) || configuration.cpus < 0.1 || configuration.cpus > 8) throw new Error('Sandbox cpus must be from 0.1 through 8')
  return Object.freeze(configuration)
}

// The daemon may retain an allocated subject; failure is not proof of cleanup.
export class SandboxUncertain extends Error {}
