import { developmentAccess } from './development.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseYaml } from '../utils/yaml.ts'
import { address, immutable } from '../machine/memory/value.ts'
import { Memory, reference, isReference, type Reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { targetOf, type Binding } from '../machine/control/step.ts'
import { Bindings } from '../machine/control/bindings.ts'
import type { Target } from '../machine/control/call.ts'
import { validateInput } from '../machine/control/tool-definition.ts'
import { validateLimits, type Limits } from '../machine/control/limits.ts'
import type { Machine } from '../machine/machine.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { buildComposition, readComposition } from '../routines/build.ts'
import { compositionLoader, loadComposition } from '../routines/load.ts'
import type { CompositionLoader, Entry } from '../machine/installations.ts'
import type { CodeRuntime } from '../routines/code.ts'
import { loadSources, loadResources } from './load.ts'
import { models, parseModelCatalog, readModelCatalog, connectModels } from './models.ts'
import { compose } from './compose.ts'
import { developmentTools, developmentNames, type BuildFiles } from '../routines/development.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { InterfaceOffer } from '../routines/interfaces.ts'

type Declaration = Readonly<{
  models?: Readonly<{ catalog: string; connections: readonly string[] }>
  components?: readonly string[]
  routines?: readonly string[]
  exports?: readonly string[]
  imports?: readonly Readonly<{ name: string; bundle: string; export: string }>[]
  resources?: readonly Readonly<{ uri: string; mimeType: string; path: string }>[]
  interfaces?: readonly InterfaceOffer[]
  entry: string
  startup?: true
  permissions: readonly string[]
  limits: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>
}>

export type Assembly = Readonly<{
  bundle: Uint8Array
  catalog: ModelCatalog
  code?: CodeRuntime
  load: CompositionLoader
  bindings: readonly Binding[]
  entry: Readonly<{ target: string; permissions: readonly string[]; conversation?: true }>
  exports: readonly Entry[]
  startup?: true
  permissions: readonly string[]
  limits: Declaration['limits']
}>

type AssemblyDefinition = Readonly<{
  implementation: 'assembly-v1'
  models?: Reference
  components: readonly string[]
  composition: Reference
  entry: string
  startup?: true
  permissions: readonly string[]
  limits: Declaration['limits']
}>

const strings = (value: unknown): value is readonly string[] => Array.isArray(value)
  && value.every(item => typeof item === 'string' && item.trim()) && new Set(value).size === value.length

function validateConfiguration(data: Pick<Declaration, 'entry' | 'startup' | 'permissions' | 'limits'>): void {
  if (typeof data.entry !== 'string' || !data.entry.trim() || !strings(data.permissions)
    || data.startup !== undefined && data.startup !== true
    || !data.limits || !hasKeys(data.limits, ['calls', 'concurrency', 'steps', 'timeout'])) throw new Error('Invalid assembly declaration')
  const { timeout, ...limits } = data.limits
  validateLimits({ ...limits, deadline: timeout }, 0)
}

export function buildAssembly(path: string): Uint8Array {
  const data = immutable(parseYaml(readFileSync(path, 'utf8'), 'Invalid assembly YAML')) as Declaration
  if (!isObject(data)
    || Object.keys(data).some(key => !['models', 'components', 'routines', 'exports', 'imports', 'resources', 'interfaces', 'entry', 'startup', 'permissions', 'limits'].includes(key))
    || data.components !== undefined && !strings(data.components)
    || data.routines !== undefined && !strings(data.routines)
    || data.exports !== undefined && !strings(data.exports)) throw new Error('Invalid assembly declaration')
  validateConfiguration(data)
  if (data.resources !== undefined && (!Array.isArray(data.resources) || data.resources.some(item => !item
    || !hasKeys(item, ['mimeType', 'path', 'uri']) || [item.uri, item.mimeType, item.path].some(value => typeof value !== 'string' || !value)))) {
    throw new Error('Invalid assembly resources')
  }
  if (data.imports !== undefined && (!Array.isArray(data.imports) || data.imports.some(item => !item
    || !hasKeys(item, ['bundle', 'export', 'name']) || [item.name, item.bundle, item.export].some(value => typeof value !== 'string' || !value)))) {
    throw new Error('Invalid assembly imports')
  }
  if (data.models !== undefined && (!data.models || !hasKeys(data.models, ['catalog', 'connections'])
    || typeof data.models.catalog !== 'string' || !data.models.catalog.trim()
    || !strings(data.models.connections) || !data.models.connections.length)) throw new Error('Invalid assembly model selection')

  const memory = new Memory()
  const relative = (file: string) => resolve(dirname(path), file)
  const catalog = data.models ? parseModelCatalog(readFileSync(relative(data.models.catalog), 'utf8'), data.models.connections) : undefined
  const composition = importBundle(buildComposition((data.routines ?? []).flatMap(file => loadSources(relative(file))),
    data.entry, data.exports ?? [], [...(data.components ?? []), ...(catalog?.models.map(model => model.connection) ?? [])],
    (data.imports ?? []).map(item => ({ ...item, bundle: readFileSync(relative(item.bundle)) })),
    loadResources((data.resources ?? []).map(item => ({ ...item, path: relative(item.path) }))), data.interfaces ?? []))
  memory.prepare(Array.from(composition.memory.closure(composition.root), ref => composition.memory.get(ref))).publish()
  const entry = readComposition(ref => memory.get(ref), composition.root).definition.entry ?? data.entry
  const root = memory.put({ implementation: 'assembly-v1',
    ...(catalog ? { models: reference(memory.put(catalog)) } : {}),
    components: data.components ?? [], composition: reference(composition.root), entry,
    ...(data.startup ? { startup: true } : {}), permissions: data.permissions, limits: data.limits })
  return exportBundle(memory, root)
}

export function loadAssembly(path: string, installed: readonly Binding[], keys: Parameters<typeof models>[1], send: typeof fetch, runtime?: CodeRuntime,
  environment: ReadonlyMap<string, string> = new Map()): Assembly {
  return loadBundle(buildAssembly(path), installed, keys, send, runtime, environment)
}

export function loadBundle(bytes: Uint8Array, installed: readonly Binding[], keys: Parameters<typeof models>[1], send: typeof fetch, runtime?: CodeRuntime,
  environment: ReadonlyMap<string, string> = new Map()): Assembly {
  return bindAssembly(bytes, readAssembly(bytes), installed, keys, send, runtime, environment)
}

function readAssembly(bytes: Uint8Array) {
  const { memory, root } = importBundle(bytes)
  const data = memory.get(root) as AssemblyDefinition
  if (!isObject(data) || data.implementation !== 'assembly-v1'
    || Object.keys(data).some(key => !['implementation', 'models', 'components', 'composition', 'entry', 'startup', 'permissions', 'limits'].includes(key))
    || !strings(data.components) || !isReference(data.composition)
    || data.models !== undefined && !isReference(data.models)) throw new Error('Bundle root is not an assembly')
  validateConfiguration(data)
  return { memory, data }
}

// Machine-bound capabilities receive the actual owner before native binding or
// installation recovery. No placeholder Tool can enter an accepted composition.
export async function openAssembly(path: string, bytes: Uint8Array, installed: readonly Binding[] | ((machine: Machine, grants: readonly string[]) => readonly Binding[]), keys: Parameters<typeof models>[1], send: typeof fetch, runtime?: CodeRuntime,
  environment: ReadonlyMap<string, string> = new Map(), files?: BuildFiles) {
  const content = readAssembly(bytes), { data, memory } = content
  const snapshot = new Map(environment)
  if (typeof installed !== 'function' && !data.components.some(id => developmentNames.includes(id))) {
    const assembly = bindAssembly(bytes, content, installed, keys, send, runtime, snapshot)
    const machine = await compose(path, assembly.bindings, data.limits.concurrency, { load: assembly.load })
    return { machine, assembly }
  }
  let assembly!: Assembly
  const bind = (machine: Machine) => {
    const supplied = typeof installed === 'function' ? installed(machine, data.permissions) : installed
    const external = new Set([...supplied.filter(binding => 'tool' in binding).map(binding => binding.id),
      ...(data.models ? readModelCatalog(memory.get(data.models.$ref)).models.map(model => model.connection) : [])])
    const permissions = data.permissions.filter(id => external.has(id) && !developmentNames.includes(id))
    const tools = data.components.some(id => developmentNames.includes(id))
      ? developmentTools(developmentAccess(machine), permissions, data.limits, new SystemClock(), permissions, files) : []
    assembly = bindAssembly(bytes, content, [...supplied, ...tools], keys, send, runtime, snapshot)
    return assembly.bindings
  }
  const options = { load: (...args: Parameters<CompositionLoader>) => assembly.load(...args) }
  // Factories only assemble bindings. Validate their actual contracts using an
  // in-memory Machine before opening user storage; then bind the real owner.
  const candidate = await compose(new MemoryStore(), bind, data.limits.concurrency, options)
  await candidate.close()
  const machine = await compose(path, bind, data.limits.concurrency, options)
  return { machine, assembly }
}

function bindAssembly(bytes: Uint8Array, { memory, data }: ReturnType<typeof readAssembly>, installed: readonly Binding[],
  keys: Parameters<typeof models>[1], send: typeof fetch, runtime?: CodeRuntime,
  environment: ReadonlyMap<string, string> = new Map()): Assembly {

  const supplied = new Map(installed.map(binding => [binding.id, binding]))
  if (supplied.size !== installed.length) throw new Error('Duplicate installed component ID')
  const code = (data.components ?? []).map(id => {
    const binding = supplied.get(id)
    if (!binding) throw new Error(`Component is not installed: ${id}`)
    return binding
  })
  const catalog = data.models ? connectModels(readModelCatalog(memory.get(data.models.$ref)), keys, send, true) : new ModelCatalog([])
  // Reuse the native compiler's dependency and grant checks; no YAML flow engine.
  const steps = new Set(code.filter(binding => !('tool' in binding)).map(binding => binding.id))
  const native = loadComposition(ref => memory.get(ref), data.composition.$ref, catalog, code.filter(binding => 'tool' in binding),
    data.permissions.filter(id => !steps.has(id)), runtime, false, environment)
  const configured = new Bindings([...code, ...catalog.bindings])
  configured.prepare(native.bindings)()
  const bindings = configured.implementations
  if (data.permissions.some(id => !configured.has(id))) throw new Error('Assembly permission names an unavailable binding')
  const entry = configured.get(data.entry)?.target
  if (entry?.kind !== 'step') throw new Error('Assembly entry must name a configured step')
  if (data.startup) validateInput(entry.definition, undefined)
  const exported = native.exports.find(entry => entry.target === data.entry)
  return Object.freeze({ bundle: bytes.slice(), catalog, ...(runtime ? { code: runtime } : {}),
    load: compositionLoader(catalog, data.permissions, runtime, environment), bindings: Object.freeze(bindings), exports: native.exports,
    entry: immutable({ target: data.entry, permissions: exported?.permissions ?? data.permissions,
      ...(exported?.conversation ? { conversation: true as const } : {}) }),
    // Native binding already checked external grants. Its own content/resource
    // readers are composition capabilities too, and must survive host reopen.
    permissions: [...new Set([...data.permissions, ...native.bindings.map(binding => binding.id)])],
    limits: data.limits, ...(data.startup ? { startup: true as const } : {}) })
}

// Startup is host composition policy; its identity and continuation stay in History.
export async function startAssembly(machine: Machine, assembly: Assembly, now: number, updateConversations = false): Promise<string | undefined> {
  // An application update may retire its startup and exported conversations.
  // Keep their terminal tips; only a user message requests continuation.
  if (updateConversations) {
    const entries = new Set([...(assembly.startup ? [assembly.entry.target] : []),
      ...assembly.exports.filter(entry => entry.conversation).map(entry => entry.target)])
    for (const execution of [...activeExecutions(machine)]) {
      const entry = assembly.bindings.find(binding => binding.id === execution.target.id)
      if (!execution.outcome && execution.parentCallId === null && entries.has(execution.target.id)
        && entry && 'step' in entry && entry.resume
        && (execution.requestId?.startsWith('startup:') || execution.requestId?.startsWith('conversation:')
          || execution.requestId?.startsWith('instance:') || execution.previousExecutionId)
        && address(execution.target) !== address(targetOf(entry))) await machine.cancel(execution.id)
    }
  }
  checkAssembly(machine, assembly)
  await machine.admit(assembly.bundle)
  if (!assembly.startup) return undefined
  let initial: string | undefined, cursor = 0
  for (;;) {
    const page = machine.queries.list({ target: assembly.entry.target, roots: true, after: cursor, limit: 128 })
    for (const execution of page.items) if (execution.requestId?.startsWith('startup:')) initial = execution.id
    if (!page.more) break
    cursor = page.cursor
  }
  const existing = initial === undefined ? undefined : machine.inspect(machine.queries.latest(initial))
  const resumable = assembly.bindings.some(binding => binding.id === assembly.entry.target && 'step' in binding && binding.resume)
  // Continuing conversations retain their terminal tip until the next user
  // message requests fresh work. Opening an app never renews a work budget.
  if (existing && resumable) return existing.id
  if (existing && !existing.outcome && existing.limits.deadline > now) return existing.id
  const { timeout, ...limits } = assembly.limits
  return await machine.start(assembly.entry.target, undefined, assembly.entry.permissions,
    { ...limits, deadline: now + timeout }, `startup:${machine.revision}`)
}

// Check before the first reconciliation pass. Refusal must leave history intact.
export function checkAssembly(machine: Machine, assembly: Assembly): void {
  const targets = new Map(machine.targets.map(target => [target.id, address(target)]))
  for (const binding of assembly.bindings) {
    if (targets.get(binding.id) !== address(targetOf(binding))) throw new Error(`Assembly binding is unavailable or changed: ${binding.id}`)
  }
  const granted = new Set(assembly.permissions)
  const check = (target: Target) => {
    if (targets.get(target.id) !== address(target)) throw new Error(`Active binding is unavailable or changed: ${target.id}`)
  }
  for (const execution of activeExecutions(machine)) {
    const root = machine.inspect(execution.rootId)
    // Control terminates these trees before dispatch, preserving old outcomes
    // and unresolved attempts. An absent installation must not block its peers.
    if (machine.installations.some(item => !item.available && item.installation.bindings.some(target =>
      target.id === root.target.id && address(target) === address(root.target)))) continue
    check(execution.target)
    const installed = machine.installations.find(item => item.installation.bindings.some(target =>
      target.id === execution.target.id && address(target) === address(execution.target)))?.installation
    const permitted = installed ? new Set(installed.bindings.map(target => target.id)) : granted
    for (const id of execution.permissions) {
      if (!targets.has(id) || !permitted.has(id)) throw new Error(`Active execution permission is no longer granted: ${id}`)
    }
    for (const call of execution.calls) if (!call.outcome && call.target) check(call.target)
  }
}

function* activeExecutions(machine: Machine) {
  let cursor = 0
  for (;;) {
    const page = machine.queries.list({ active: true, after: cursor, limit: 128 })
    yield* page.items
    if (!page.more) return
    cursor = page.cursor
  }
}
