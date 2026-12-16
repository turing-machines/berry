export const sandboxContract = 'berry-sandbox-v3'

export function sandboxUUID(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
}

export type SandboxAllocation = Readonly<{cpus: number; memoryMiB: number}>
export function sandboxAllocation(value: unknown): value is SandboxAllocation {
  return typeof value === 'object' && value !== null && Object.keys(value).length === 2
    && 'cpus' in value && typeof value.cpus === 'number' && Number.isSafeInteger(value.cpus) && value.cpus > 0
    && 'memoryMiB' in value && typeof value.memoryMiB === 'number' && Number.isSafeInteger(value.memoryMiB) && value.memoryMiB > 0
}

export type SandboxProgram = {language: 'js' | 'python'; digest: string}

export function sandboxProgram(value: unknown): value is SandboxProgram {
  return typeof value === 'object' && value !== null && Object.keys(value).length === 2
    && 'language' in value && (value.language === 'js' || value.language === 'python')
    && 'digest' in value && typeof value.digest === 'string' && /^[a-f0-9]{64}$/.test(value.digest)
}
