import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseDocument } from 'yaml'
import { address, immutable } from '../machine/memory/value.ts'
import { Memory, reference, isReference, type Reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { targetOf, type Binding } from '../machine/control/step.ts'
import type { Target } from '../machine/control/call.ts'
import { validateDefinition, validateInput } from '../machine/control/tool-definition.ts'
import { validateLimits, type Limits } from '../machine/control/limits.ts'
import { validatePort } from '../machine/ports/port.ts'
import type { Machine } from '../machine/machine.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { buildComposition, readComposition } from '../routines/build.ts'
import { compositionLoader, loadComposition } from '../routines/load.ts'
import type { CompositionLoader } from '../machine/installations.ts'
import { javascript } from '../adapters/code/javascript.ts'
import { loadSources } from './load.ts'
import { models, parseModelCatalog, readModelCatalog, connectModels } from './models.ts'

type Declaration = Readonly<{
  models?: Readonly<{ catalog: string; connections: readonly string[] }>
  components?: readonly string[]
  routines?: readonly string[]
  exports?: readonly string[]
  imports?: readonly Readonly<{ name: string; bundle: string; export: string }>[]
  entry: string
  startup?: true
  permissions: readonly string[]
  limits: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>
}>

export type Assembly = Readonly<{
  bundle: Uint8Array
  catalog: ModelCatalog
  load: CompositionLoader
  bindings: readonly Binding[]
  entry: Readonly<{ target: string; permissions: readonly string[]; conversation?: true }>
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
    || !data.limits || Object.keys(data.limits).sort().join() !== 'calls,concurrency,steps,timeout') throw new Error('Invalid assembly declaration')
  const { timeout, ...limits } = data.limits
  validateLimits({ ...limits, deadline: timeout }, 0)
}

export function buildAssembly(path: string): Uint8Array {
  const document = parseDocument(readFileSync(path, 'utf8'), { version: '1.2', uniqueKeys: true, stringKeys: true, merge: false })
  if (document.errors.length || document.warnings.length) throw new Error('Invalid assembly YAML')
  const data = immutable(document.toJS({ maxAliasCount: 0 })) as Declaration
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || Object.keys(data).some(key => !['models', 'components', 'routines', 'exports', 'imports', 'entry', 'startup', 'permissions', 'limits'].includes(key))
    || data.components !== undefined && !strings(data.components)
    || data.routines !== undefined && !strings(data.routines)
    || data.exports !== undefined && !strings(data.exports)) throw new Error('Invalid assembly declaration')
  validateConfiguration(data)
  if (data.imports !== undefined && (!Array.isArray(data.imports) || data.imports.some(item => !item
    || Object.keys(item).sort().join() !== 'bundle,export,name' || [item.name, item.bundle, item.export].some(value => typeof value !== 'string' || !value)))) {
    throw new Error('Invalid assembly imports')
  }
  if (data.models !== undefined && (!data.models || Object.keys(data.models).sort().join() !== 'catalog,connections'
    || typeof data.models.catalog !== 'string' || !data.models.catalog.trim()
    || !strings(data.models.connections) || !data.models.connections.length)) throw new Error('Invalid assembly model selection')

  const memory = new Memory()
  const relative = (file: string) => resolve(dirname(path), file)
  const catalog = data.models ? parseModelCatalog(readFileSync(relative(data.models.catalog), 'utf8'), data.models.connections) : undefined
  const composition = importBundle(buildComposition((data.routines ?? []).flatMap(file => loadSources(relative(file))),
    data.entry, data.exports ?? [], [...(data.components ?? []), ...(catalog?.models.map(model => model.connection) ?? [])],
    (data.imports ?? []).map(item => ({ ...item, bundle: readFileSync(relative(item.bundle)) }))))
  memory.prepare(composition.memory.closure(composition.root).map(ref => composition.memory.get(ref))).publish()
  const entry = readComposition(ref => memory.get(ref), composition.root).definition.entry ?? data.entry
  const root = memory.put({ implementation: 'assembly-v1',
    ...(catalog ? { models: reference(memory.put(catalog)) } : {}),
    components: data.components ?? [], composition: reference(composition.root), entry,
    ...(data.startup ? { startup: true } : {}), permissions: data.permissions, limits: data.limits })
  return exportBundle(memory, root)
}

export function loadAssembly(path: string, installed: readonly Binding[], keys: Parameters<typeof models>[1], send: typeof fetch): Assembly {
  return loadBundle(buildAssembly(path), installed, keys, send)
}

export function loadBundle(bytes: Uint8Array, installed: readonly Binding[], keys: Parameters<typeof models>[1], send: typeof fetch): Assembly {
  const { memory, root } = importBundle(bytes)
  const data = memory.get(root) as AssemblyDefinition
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.implementation !== 'assembly-v1'
    || Object.keys(data).some(key => !['implementation', 'models', 'components', 'composition', 'entry', 'startup', 'permissions', 'limits'].includes(key))
    || !strings(data.components) || !isReference(data.composition)
    || data.models !== undefined && !isReference(data.models)) throw new Error('Bundle root is not an assembly')
  validateConfiguration(data)

  const supplied = new Map(installed.map(binding => [binding.id, binding]))
  if (supplied.size !== installed.length) throw new Error('Duplicate installed component ID')
  const code = (data.components ?? []).map(id => {
    const binding = supplied.get(id)
    if (!binding) throw new Error(`Component is not installed: ${id}`)
    return binding
  })
  const catalog = data.models ? connectModels(readModelCatalog(memory.get(data.models.$ref)), keys, send, true) : new ModelCatalog([])
  const definitions = readComposition(ref => memory.get(ref), data.composition.$ref).routines
  // Reuse the native compiler's dependency and grant checks; no YAML flow engine.
  const steps = new Set(code.filter(binding => !('tool' in binding)).map(binding => binding.id))
  const native = loadComposition(ref => memory.get(ref), data.composition.$ref, catalog, code.filter(binding => 'tool' in binding),
    data.permissions.filter(id => !steps.has(id)), javascript, false)
  const bindings = [...code, ...catalog.bindings, ...native.bindings.filter(binding => !('tool' in binding))]
  const targets = new Map<string, Target>()
  for (const binding of bindings) {
    if (!binding.id || !binding.version || targets.has(binding.id)) throw new Error('Invalid or duplicate assembly binding')
    const target = immutable(targetOf(binding))
    validateDefinition(target.definition)
    if (target.port) validatePort(target.port)
    targets.set(binding.id, target)
  }
  if (data.permissions.some(id => !targets.has(id))) throw new Error('Assembly permission names an unavailable binding')
  if (targets.get(data.entry)?.kind !== 'step') throw new Error('Assembly entry must name a configured step')
  if (data.startup) validateInput(targets.get(data.entry)!.definition, undefined)
  return Object.freeze({ bundle: bytes.slice(), catalog, load: compositionLoader(catalog, data.permissions, javascript), bindings: Object.freeze(bindings),
    entry: immutable({ target: data.entry, permissions: native.exports.find(entry => entry.target === data.entry)?.permissions ?? data.permissions,
      ...(definitions.some(source => source.definition.name === data.entry && 'conversation' in source && source.conversation) ? { conversation: true as const } : {}) }),
    permissions: [...new Set([...data.permissions, ...native.bindings.filter(binding => !('tool' in binding)).map(binding => binding.id)])],
    limits: data.limits, ...(data.startup ? { startup: true as const } : {}) })
}

// Startup is host composition policy; its identity and continuation stay in History.
export async function startAssembly(machine: Machine, assembly: Assembly, now: number, updateEntry = false): Promise<string | undefined> {
  // A desktop application update may retire its old startup composition. Keep
  // the terminal chat tip; only a subsequent user message requests continuation.
  const entry = assembly.bindings.find(binding => binding.id === assembly.entry.target)
  if (updateEntry && assembly.startup && entry && 'step' in entry && entry.resume) {
    for (const execution of machine.executions) {
      if (!execution.outcome && execution.parentCallId === null && execution.target.id === entry.id
        && (execution.requestId?.startsWith('startup:') || execution.previousExecutionId)
        && address(execution.target) !== address(targetOf(entry))) await machine.cancel(execution.id)
    }
  }
  checkAssembly(machine, assembly)
  await machine.admit(assembly.bundle)
  if (!assembly.startup) return undefined
  const existing = machine.executions.findLast(execution => execution.parentCallId === null
    && (execution.requestId?.startsWith('startup:') || execution.previousExecutionId) && execution.target.id === assembly.entry.target)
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
  for (const execution of machine.executions) {
    if (execution.outcome) continue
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
