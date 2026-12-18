import {readdir, readFile} from 'node:fs/promises'
import {basename, dirname, join, posix} from 'node:path'
import {splitTarget, type RunnerEnvironment} from '../adapters/runners/contract.ts'
import {parseMarkdownRoutine} from '../adapters/runners/md-v1.ts'
import {replayPosition} from '../adapters/runners/replay.ts'
import type {StartSession} from '../runtime/control/access.ts'
import {defaultModelSlot, pinnedSlotPrefix, type ModelResolutionSource, type SessionSlotView} from '../runtime/control/call/telemetry.ts'
import type {BindingDefinition} from '../runtime/linking/binding.ts'
import type {Operation} from '../runtime/linking/contract.ts'
import {InvalidCallInput} from '../runtime/linking/invalid-call-input.ts'
import type {Value} from '../runtime/memory/value.ts'
import {mergeModelConfig, modelBindingSlot} from '../runtime/models/config.ts'
import type {ModelKind} from '../runtime/models/kind.ts'
import {settleConcurrent} from '../utils/promise.ts'
import {evaluationDirectory} from './package-manifest.ts'
import type {OpenedPackage} from './package-store.ts'
import {SessionResolver, type ResolverOptions} from './resolver.ts'
import type {RunnerRegistry} from './runners.ts'

export const packageExecutionFormat = 'package-v2'
const relativeTargetRefPattern = /['"](\.\.?\/[^'"\s]+#[^'"\s]+)['"]/g

export type PackagePin = Readonly<{
  package: string
  target: string
  workspace?: Readonly<{root: string; version: string}>
  runner?: string
  tools?: readonly string[]
  deferredTools?: readonly string[]
  modelSlot?: string
  modelKind?: ModelKind
  modelImport?: string
  modelPinned?: true
  modelSource?: ModelResolutionSource
  modelDescription?: string
  modelConfig?: Readonly<Record<string, Value>>
}>

async function listMarkdownRoutines(rootDir: string, uiDir?: string): Promise<string[]> {
  const results: string[] = []
  const skipUi = uiDir ? uiDir.replace(/^\.\/+/, '').replace(/\/+$/, '') : undefined
  const walk = async (rel: string): Promise<void> => {
    const entries = await readdir(rel ? join(rootDir, rel) : rootDir, {withFileTypes: true}).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || !rel && entry.name === evaluationDirectory) continue
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (skipUi && (next === skipUi || next.startsWith(`${skipUi}/`))) continue
      if (entry.isDirectory()) await walk(next)
      else if (entry.isFile() && entry.name.endsWith('.md')) results.push(next)
    }
  }
  await walk('')
  return results
}

export function pinPackageId(opened: OpenedPackage): string {
  return opened.ref.kind === 'digest' ? opened.ref.sha256 : opened.rootDir
}

export function localBindingId(pkgId: string, target: string): string {
  return `package/${pkgId}/${target}`
}

function dependencyBindingId(depPkgId: string, name: string, entry?: string): string {
  return entry ? `${depPkgId}#entry/${entry}` : `${depPkgId}#main/${name}`
}

function extractRelativeCodeTargets(source: string): string[] {
  const found = new Set<string>()
  for (const match of source.matchAll(relativeTargetRefPattern)) {
    if (match[1]) found.add(match[1])
  }
  return [...found]
}

export type DescriptionOptions = {
  runners: RunnerRegistry
  describeCache?: Map<string, Operation>
  environment?(pkg: OpenedPackage): Promise<RunnerEnvironment | undefined>
}

export function packageDescriptions(options: DescriptionOptions, signal: AbortSignal) {
  const localDescriptions = new Map<string, Operation>()
  const environments = new Map<string, Promise<RunnerEnvironment | undefined>>()
  const environmentFor = (pkg: OpenedPackage) => {
    const key = pinPackageId(pkg)
    let env = environments.get(key)
    if (!env) {
      env = Promise.resolve(options.environment?.(pkg))
      environments.set(key, env)
    }
    return env
  }

  const descriptions = (pkg: OpenedPackage) => pkg.ref.kind === 'digest' && options.describeCache ? options.describeCache : localDescriptions
  const descriptionKey = (pkg: OpenedPackage, {file, exportName}: ReturnType<typeof splitTarget>) => JSON.stringify([pinPackageId(pkg), file, exportName])
  const description = (pkg: OpenedPackage, target: string, fallback: string) =>
    descriptions(pkg).get(descriptionKey(pkg, splitTarget(target))) ?? {id: fallback, description: '', input: {}, output: {}}

  // A JS/Python description launches a sandbox. Inspect all known exports of one
  // module there, and let independent modules overlap without changing traversal order.
  async function describe(targets: readonly {pkg: OpenedPackage; target: string}[]) {
    const groups = new Map<string, {pkg: OpenedPackage; file: string; exports: Map<string, string>}>()
    for (const {pkg, target} of targets) {
      const parsed = splitTarget(target)
      const key = descriptionKey(pkg, parsed)
      if (descriptions(pkg).has(key)) continue
      const {file, exportName} = parsed
      const module = JSON.stringify([pinPackageId(pkg), file])
      let group = groups.get(module)
      if (!group) groups.set(module, group = {pkg, file, exports: new Map()})
      group.exports.set(exportName, key)
    }
    const modules = [...groups.values()]
    const settled = await settleConcurrent(modules.length, 4, async index => {
      signal.throwIfAborted()
      const {pkg, file, exports} = modules[index]!
      const runner = await options.runners.resolve(file, pkg.manifest.runner, signal)
      if (!runner.describe) return
      const metadata = await runner.describe(pkg.rootDir, file, [...exports.keys()], signal, await environmentFor(pkg))
      let i = 0
      for (const key of exports.values()) descriptions(pkg).set(key, metadata[i++]!)
    })
    for (const result of settled) if (result.status === 'rejected') throw result.reason
  }

  return {describe, description, environmentFor}
}

// A suspended routine can adopt a new package version only when its execution
// kind matches and the replacement exports the saved explicit continuation.
// Imperative replay stacks stay pinned to their admitted package digest.
export async function canResumeEntry(
  opened: OpenedPackage,
  target: string,
  previousTarget: string | undefined,
  position: string | null,
  signal: AbortSignal,
  options: DescriptionOptions,
): Promise<boolean> {
  if (!position || position === replayPosition || position.includes('#')) return false
  const nextMd = target.endsWith('.md')
  const prevMd = typeof previousTarget === 'string' && previousTarget.endsWith('.md')
  if (nextMd !== prevMd) return false
  if (nextMd) {
    const routine = parseMarkdownRoutine(await readFile(join(opened.rootDir, target), 'utf8'), basename(target, '.md'))
    return routine.kind === 'generation' && routine.interactive
  }
  const {file} = splitTarget(target)
  const runner = await options.runners.resolve(file, opened.manifest.runner, signal)
  if (!runner.describe) return false
  const {describe} = packageDescriptions(options, signal)
  await describe([{pkg: opened, target: `${file}#${position}`}])
  return true
}

export async function preparePackageBindings(opened: OpenedPackage, target: string, entryId: string, signal: AbortSignal,
  options: ResolverOptions & DescriptionOptions & {
    namespace?: string
    workspace?: PackagePin['workspace']
    inherited?: Readonly<Record<string, SessionSlotView>> | undefined
    keepSessionSlots?: boolean | undefined
    model(choice: {kind: ModelKind; provider?: string; model?: string}): Promise<string>
    defaultConfig?(kind: ModelKind, bindingId: string): Promise<Readonly<Record<string, Value>> | undefined>
  }, startModels?: StartSession['models']) {
  const resolver = new SessionResolver(options)
  const definitions = new Map<string, BindingDefinition>()
  const importsByModule = new Map<string, Record<string, string>>()
  const selectedModels = new Map<string, string>()
  const usedSlots = new Map<string, ModelKind>()
  const slotConfigs: Record<string, Readonly<Record<string, Value>>> = {}
  const visited = new Set<string>()
  const routinesByDirectory = new Map<string, readonly string[]>()
  type Child = {id: string; pkg: OpenedPackage; target: string}
  const {describe, description, environmentFor} = packageDescriptions(options, signal)

  const localRoutines = async (pkg: OpenedPackage) => {
    let cached = routinesByDirectory.get(pkg.rootDir)
    if (!cached) {
      cached = await listMarkdownRoutines(pkg.rootDir, pkg.manifest.ui)
      routinesByDirectory.set(pkg.rootDir, cached)
    }
    return cached
  }

  const visit = async (bindingId: string, pkg: OpenedPackage, target: string): Promise<void> => {
    if (visited.has(bindingId)) return
    visited.add(bindingId)
    const pkgId = pinPackageId(pkg)
    const codeFile = target.endsWith('.md') ? '' : splitTarget(target).file
    const moduleKey = codeFile && JSON.stringify([pkgId, codeFile])
    const sharedImports = moduleKey ? importsByModule.get(moduleKey) : undefined
    const imports: Record<string, string> = sharedImports ?? {}
    const pending: Child[] = []
    const publicToolIds: string[] = []
    const deferredToolIds: string[] = []
    let slotMeta: Pick<PackagePin, 'modelSlot' | 'modelKind' | 'modelImport' | 'modelPinned' | 'modelSource' | 'modelDescription' | 'modelConfig'> | undefined

    const registerChild = (alias: string, childId: string, childPkg: OpenedPackage, target: string) => {
      if (options.namespace) childId = options.namespace + '/' + childId
      imports[alias] = childId
      if (!visited.has(childId)) pending.push({id: childId, pkg: childPkg, target})
      return childId
    }

    const [environment, runner] = await Promise.all([
      environmentFor(pkg),
      options.runners.resolve(target, pkg.manifest.runner, signal),
    ])
    const executor = await runner.executor(pkg.rootDir, target, signal, environment)

    if (!codeFile) {
      const raw = await readFile(join(pkg.rootDir, target), 'utf8')
      const routine = parseMarkdownRoutine(raw, basename(target, '.md'))
      // Exact 3-level model resolution: Session override > Agent slot/pin > Runtime default.
      const {kind} = routine
      const pinned = routine.provider !== undefined && routine.model !== undefined
      const slotId = pinned ? pinnedSlotPrefix + bindingId : routine.modelSlot ?? (kind === 'generation' ? defaultModelSlot : kind)
      const slot = pinned ? undefined : pkg.manifest.models?.[slotId]
      if (!pinned && routine.modelSlot && slotId !== defaultModelSlot && !slot) {
        throw new InvalidCallInput(`Routine "${target}" references undeclared modelSlot "${slotId}". Declare it under "models" in berry.json.`)
      }
      if (slot?.kind && slot.kind !== kind) throw new InvalidCallInput('Model slot kind does not match ' + kind + ' routine: ' + slotId)
      const requested = startModels?.[slotId]
      const declared = pinned ? routine : slot
      const parent = options.inherited?.[slotId]
      const inherited = !requested?.model && (options.keepSessionSlots || !declared?.model) && parent && !parent.pinned
        && (parent.source === 'session' || parent.source === 'runtime' && parent.config)
        && (parent.kind ?? 'generation') === kind ? parent : undefined
      const override = requested?.model ? requested : inherited
      const choice = override ?? (declared?.provider && declared.model ? declared : undefined)
      const source: ModelResolutionSource = override ? 'session' : choice ? 'agent' : 'runtime'
      const key = JSON.stringify([kind, choice?.provider, choice?.model])
      let model = selectedModels.get(key)
      if (!model) {
        model = await options.model({kind, ...(choice?.provider && {provider: choice.provider}), ...(choice?.model && {model: choice.model})})
        selectedModels.set(key, model)
      }
      if (!usedSlots.has(slotId)) {
        usedSlots.set(slotId, kind)
        const base = source === 'runtime' ? await options.defaultConfig?.(kind, model) : inherited?.config
        const config = mergeModelConfig(base, requested?.config)
        if (config) slotConfigs[slotId] = config
      } else if (usedSlots.get(slotId) !== kind) throw new InvalidCallInput('Conflicting model kinds for slot: ' + slotId)
      imports[modelBindingSlot] = model
      slotMeta = {
        modelSlot: slotId,
        ...(routine.kind !== 'generation' && {modelKind: routine.kind}),
        modelImport: modelBindingSlot,
        ...(pinned && {modelPinned: pinned}),
        modelSource: source,
        ...(slot?.description && {modelDescription: slot.description}),
        ...(slot?.config && {modelConfig: slot.config}),
      }
      const eagerToolIds = new Set<string>()
      const linkTools = async (specifiers: readonly string[], deferred: boolean) => {
        if (!specifiers.length) return
        const tools = await Array.fromAsync(resolver.tools(specifiers, pkg, signal))
        await describe(tools.flatMap(tool => !tool.id && tool.resolved ? [tool.resolved] : []))
        for (const tool of tools) {
          const resolved = tool.resolved
          let id = tool.id
          if (resolved && !id) {
            id = description(resolved.pkg, resolved.target, resolved.name).id
          }
          const name = id ?? tool.specifier
          if (deferred) {
            if (eagerToolIds.has(name)) {
              throw new InvalidCallInput(`Routine "${target}" declares tool "${name}" as both eager and deferred.`)
            }
            if (!deferredToolIds.includes(name)) deferredToolIds.push(name)
          } else {
            eagerToolIds.add(name)
          }
          publicToolIds.push(name)
          const hostTarget = options.imports[tool.specifier]
          if (!resolved || hostTarget) {
            imports[name] = hostTarget!
            continue
          }
          const childPkg = resolved.pkg
          const childPkgId = pinPackageId(childPkg)
          const samePackage = childPkgId === pkgId
          const childId = samePackage
            ? localBindingId(pkgId, resolved.target)
            : dependencyBindingId(childPkgId, resolved.name, resolved.entry)
          registerChild(name, childId, childPkg, resolved.target)
        }
      }
      await linkTools(routine.tools, false)
      await linkTools(routine.deferredTools, true)
    } else if (!sharedImports) {
      Object.assign(imports, options.imports)
      for (const rel of await localRoutines(pkg)) {
        const registered = registerChild(`./${rel}`, localBindingId(pkgId, rel), pkg, rel)
        const stem = basename(rel, '.md')
        if (!imports[stem]) imports[stem] = registered
      }
      for (const [entryKey, entryTarget] of Object.entries(pkg.manifest.entries ?? {})) {
        registerChild(entryKey, localBindingId(pkgId, entryTarget), pkg, entryTarget)
      }
      // Resolve explicit relative `./file#export` references inside JS/TS modules.
      if (/\.(?:mjs|js|cjs|ts|mts)$/.test(codeFile)) {
        const src = await readFile(join(pkg.rootDir, codeFile), 'utf8').catch(() => '')
        const baseDir = dirname(codeFile) === '.' ? '' : dirname(codeFile)
        for (const rawRef of extractRelativeCodeTargets(src)) {
          const hash = rawRef.indexOf('#')
          const relFile = posix.normalize(baseDir ? `${baseDir}/${rawRef.slice(0, hash)}` : rawRef.slice(0, hash))
          const exportName = rawRef.slice(hash + 1)
          const normalizedTarget = `${relFile}#${exportName}`
          registerChild(rawRef, localBindingId(pkgId, normalizedTarget), pkg, normalizedTarget)
        }
      }
      for (const depName of Object.keys(pkg.manifest.dependencies ?? {})) {
        const depPkg = await resolver.openDependency(depName, pkg, signal)
        if (!depPkg) continue
        const depId = pinPackageId(depPkg)
        if (depPkg.manifest.main) {
          registerChild(depName, dependencyBindingId(depId, depName), depPkg, depPkg.manifest.main)
        }
        for (const [entryKey, entryTarget] of Object.entries(depPkg.manifest.entries ?? {})) {
          registerChild(`${depName}/${entryKey}`, dependencyBindingId(depId, entryKey, entryKey), depPkg, entryTarget)
        }
      }
      importsByModule.set(moduleKey, imports)
    }

    await describe([{pkg, target}, ...pending])
    const meta = description(pkg, target, bindingId)
    const bodyPin: PackagePin = Object.freeze({
      package: pkgId, target, ...(options.workspace && {workspace: options.workspace}),
      ...(pkg.manifest.runner && {runner: pkg.manifest.runner}),
      ...(publicToolIds.length ? {tools: Object.freeze([...new Set(publicToolIds)])} : {}),
      ...(deferredToolIds.length ? {deferredTools: Object.freeze(deferredToolIds)} : {}),
      ...(slotMeta ?? {}),
    })
    definitions.set(bindingId, {
      id: bindingId,
      description: meta.description,
      execution: packageExecutionFormat,
      ...(pkg.ref.kind === 'digest' && pkg.manifest.name && {packageOrigin: {name: pkg.manifest.name, root: pkg.ref.sha256}}),
      body: bodyPin,
      input: meta.input,
      output: meta.output,
      imports,
      executor,
    })
    for (const next of pending) await visit(next.id, next.pkg, next.target)
  }

  await visit(entryId, opened, target)
  for (const slot of Object.keys(startModels ?? {})) {
    if (!usedSlots.has(slot)) throw new InvalidCallInput(`Unknown model slot "${slot}" for package entry "${entryId}".`)
  }
  return {bindings: [...definitions.values()], slotConfigs: Object.keys(slotConfigs).length ? slotConfigs : undefined}
}
