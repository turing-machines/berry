import {constants} from 'node:fs'
import {open} from 'node:fs/promises'
import {sandboxConfiguration, type SandboxConfiguration} from '../adapters/sandbox/contract.ts'
import {isDigest} from '../runtime/memory/reference.ts'
import {readRuntimeConfig, runtimeDefaults, type RuntimeConfig} from '../runtime/config.ts'
import type {Language} from './local-code.ts'
import type {Value} from '../runtime/memory/value.ts'
import {isObject, hasKeys} from '../utils/object.ts'

export type WorkerSelection = Readonly<Partial<Record<Language, string>>>
export type HostConfiguration = Readonly<{modules: readonly unknown[]; trust: ReadonlyMap<string, string>; appOrigins?: ReadonlyMap<string, string>; runtime: RuntimeConfig; workers?: WorkerSelection; sandbox?: SandboxConfiguration}>

// Only an operator-selected file can authorize native code. Package manifests
// describe exports and cannot supply this file or widen its grants.
export async function readHostConfiguration(signal: AbortSignal, file = process.env.BERRY_HOST_CONFIG): Promise<HostConfiguration> {
  signal.throwIfAborted()
  if (!file) return {modules: [], trust: new Map(), runtime: runtimeDefaults}
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
  let data: unknown
  try {
    const limit = 262144, bytes = Buffer.alloc(limit + 1)
    const info = await handle.stat()
    if (!info.isFile() || info.size > limit) throw new Error('Invalid host configuration file')
    let size = 0
    while (size < bytes.length) {
      const read = await handle.read(bytes, size, bytes.length - size, size)
      signal.throwIfAborted()
      if (!read.bytesRead) break
      size += read.bytesRead
    }
    if (size > limit) throw new Error('Host configuration exceeds the byte limit')
    data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(0, size)))
  } finally {await handle.close()}
  if (!isObject(data) || !hasKeys(data, [], ['modules', 'trust', 'appOrigins', 'runtime', 'sandbox', 'workers']) || ('modules' in data) !== ('trust' in data))
    throw new Error('Expected host modules and exact trust grants')
  const {modules = [], trust: grants = {}, workers} = data
  if (workers !== undefined && (!isObject(workers) || !hasKeys(workers, [], ['python', 'javascript']) || Object.values(workers).some(id => typeof id !== 'string' || !id)))
    throw new Error('Invalid language worker configuration')
  if (!Array.isArray(modules) || modules.length > 256 || !isObject(grants)) throw new Error('Invalid host modules or trust grants')
  const trust = new Map<string, string>()
  for (const [id, root] of Object.entries(grants)) {
    if (!id.trim() || !isDigest(root)) throw new Error('Invalid host trust grant')
    trust.set(id, root)
  }
  const appOrigins = new Map<string, string>(), hostnames = new Set<string>()
  if (data.appOrigins !== undefined) {
    if (!isObject(data.appOrigins)) throw new Error('Expected installation names and HTTPS origins')
    for (const [name, input] of Object.entries(data.appOrigins)) {
      const url = new URL(String(input))
      if (url.protocol !== 'https:' || url.origin !== input || !name || hostnames.has(url.hostname)
        || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost'))
        throw new Error('Expected a unique public HTTPS origin per installation')
      hostnames.add(url.hostname)
      appOrigins.set(name, url.origin)
    }
  }
  return {modules, trust, appOrigins, ...(workers !== undefined && {workers: workers as WorkerSelection}), runtime: readRuntimeConfig(data.runtime as Value | undefined),
    ...(data.sandbox !== undefined && {sandbox: sandboxConfiguration(data.sandbox as SandboxConfiguration)})}
}
