import {ModelAccessRequired, ModelUnavailable} from './models.ts'
import type {DeploymentRecord, PackageDetails, PackagePage, PackageRecord} from '../server/routes.ts'
import type {Runner} from '../adapters/runners/contract.ts'
import type {OpenApplication} from './ui/application.ts'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {SystemClock} from '../adapters/clock/system.ts'
import {Extension, type ExtensionContext} from '../adapters/extension.ts'
import {PackageDirectory} from '../adapters/files/archive.ts'
import {searchHistory} from '../adapters/history/text-search.ts'
import {runtimeDefaults} from '../runtime/config.ts'
import type {StartSession} from '../runtime/control/access.ts'
import {activeModelFromBody, readModelSettingsSpec} from '../runtime/control/call/telemetry.ts'
import {SessionAuthority} from '../runtime/control/session/authority.ts'
import {confirmReleases} from '../runtime/control/session/resources.ts'
import {bindingSlotMeta, configurationOf, type SessionConfiguration} from '../runtime/control/session/model-slots.ts'
import type {Client} from '../runtime/control/client.ts'
import {Control, type ControlOptions, type IdleSessionEntry, type SessionEntryUpgrade} from '../runtime/control/control.ts'
import {SessionRefused} from '../runtime/control/session-refused.ts'
import type {Executor} from '../runtime/control/executor.ts'
import type {Outcome} from '../runtime/control/outcome.ts'
import {sessionMetadata} from '../runtime/control/session/checkpoint.ts'
import type {History} from '../runtime/history/history.ts'
import type {Binding, BindingDefinition, BindingSource} from '../runtime/linking/binding.ts'
import {RetainedBindingUnavailable} from '../runtime/linking/retained-binding-unavailable.ts'
import type {ContractDefinition, Operation} from '../runtime/linking/contract.ts'
import type {Linkage} from '../runtime/linking/linkage.ts'
import {pruneModelConfig} from '../runtime/models/config.ts'
import {modelRequirement} from '../runtime/models/requirement.ts'
import type {Attachments} from '../runtime/memory/attachment.ts'
import {Content} from '../runtime/memory/content.ts'
import {isDigest} from '../runtime/memory/reference.ts'
import type {Value} from '../runtime/memory/value.ts'
import {classification} from '../runtime/models/classification.ts'
import {generation} from '../runtime/models/generation.ts'
import {isModelKind, type ModelKind} from '../runtime/models/kind.ts'
import {nativeOperations} from '../runtime/native-operations.ts'
import {HTTPError} from '../server/request.ts'
import {logError, type Logger} from '../utils/log.ts'
import {isObject} from '../utils/object.ts'
import {interrupted} from '../utils/promise.ts'
import {executionLimits, historyLimits, sessionLimits} from './execution-limits.ts'
import {Host} from './host.ts'
import type {HostConfiguration} from './host-configuration.ts'
import {HostStorage, type HostDatabase} from './host-storage.ts'
import type {LocalModels} from './local-models.ts'
import {ModelDefaults} from './model-defaults.ts'
import type {ModelChoice} from '../server/model-settings.ts'
import {PackageEnvironment} from './package-env.ts'
import {hasWebInterface, packageTarget, terminalLaunch} from './package-manifest.ts'
import {packageLimits} from './package-limits.ts'
import {runtimeSettings} from './runtime-operations.ts'
import {packageOperations} from './package-operations.ts'
import {packageStorage, PackageRegistry, type GCResult} from './package-registry.ts'
import {PackageStore, type OpenedPackage, type PackageRef, type PackageStoreLimits} from './package-store.ts'
import {canResumeEntry, packageExecutionFormat, preparePackageBindings, type PackagePin} from './package-linker.ts'
import {RunnerRegistry} from './runners.ts'
import {RuntimeConfiguration} from './runtime-configuration.ts'
import {UIHost} from './ui/host.ts'
import {SessionViews} from './ui/session-views.ts'

export type RuntimeHostOptions = Readonly<{
  id: string
  stateDir: string
  custody?: string
  application?: OpenApplication
  packages?: {runners: readonly Runner[]; directories: boolean; environment: Pick<PackageEnvironment, 'prepare'>}
  database: HostDatabase | History
  sessions?: number
  recorder?: ControlOptions['recorder']
  releaseSession?: ControlOptions['releaseSession']
  limits?: PackageStoreLimits
  configuration?: HostConfiguration
  extensions?: readonly Extension<unknown>[]
  bindings?: readonly BindingDefinition[] | ((history: History, context: ExtensionContext) => readonly BindingDefinition[])
  models?: LocalModels
  generation?: BindingDefinition
  privateBindings?: readonly BindingDefinition[]
  log?: Logger
}>

function expose(bindings: readonly BindingDefinition[], imports: Record<string, string>) {
  for (const def of bindings) {
    imports[def.id] = def.id
    const kind = isObject(def.body) && typeof def.body.kind === 'string' ? def.body.kind : def.id
    for (const name of [kind, kind.replaceAll('.', '_')]) {
      if (Object.hasOwn(imports, name)) continue
      imports[name] = def.id
    }
  }
}



type PackageStart = Partial<Pick<StartSession<Attachments>, 'title' | 'requestId' | 'persist' | 'models' | 'files'>> & {
  entry?: string
  caller?: string
  signal?: AbortSignal
}

const deferredModelPrefix = 'runtime/default/'
const selectedModelExecution = 'selected-model-v1'
type SelectedModel = Readonly<{provider: string; model: string; credential: string | null}>
type ModelRequest = Readonly<{kind?: ModelKind; provider?: string; model?: string}>
type ResolveModel = (choice: ModelRequest | undefined, signal: AbortSignal, interactive?: boolean) => Promise<BindingDefinition>

function deferredModelContract(kind: ModelKind): ContractDefinition {
  if (kind === 'generation') return generation
  if (kind === 'classification') return classification
  return {
    input: {type: 'object', required: ['space', 'texts']},
    output: {type: 'object', required: ['space', 'vectors', 'usage']},
  }
}

export class RuntimeHost {
  readonly id: string
  readonly host: Host
  readonly store: PackageStore
  readonly registry: PackageRegistry
  readonly runners: RunnerRegistry
  readonly config: RuntimeConfiguration
  readonly views: SessionViews
  readonly #envs: Pick<PackageEnvironment, 'prepare'>
  readonly #modelDefaults: ModelDefaults
  readonly #resolveModelBinding: ResolveModel
  readonly #closeModelScope: () => Promise<void>
  readonly #packageIndex = new Map<string, PackageDetails>()
  readonly #describeCache = new Map<string, Operation>()
  readonly #history: History
  readonly #custody: string | undefined
  readonly #log: Logger | undefined
  readonly #baseBindings: readonly string[]
  readonly #baseImports: Readonly<Record<string, string>>

  private constructor(
    id: string,
    host: Host,
    store: PackageStore,
    registry: PackageRegistry,
    runners: RunnerRegistry,
    config: RuntimeConfiguration,
    views: SessionViews,
    envs: Pick<PackageEnvironment, 'prepare'>,
    modelDefaults: ModelDefaults,
    resolveModelBinding: ResolveModel,
    closeModelScope: () => Promise<void>,
    history: History,
    custody: string | undefined,
    log: Logger | undefined,
    extraBindings: readonly BindingDefinition[],
    baseImports: Readonly<Record<string, string>>,
  ) {
    this.id = id
    this.host = host
    this.store = store
    this.registry = registry
    this.runners = runners
    this.config = config
    this.views = views
    this.#envs = envs
    this.#modelDefaults = modelDefaults
    this.#resolveModelBinding = resolveModelBinding
    this.#closeModelScope = closeModelScope
    this.#history = history
    this.#custody = custody
    this.#log = log
    this.#baseBindings = extraBindings.map(binding => binding.id)
    this.#baseImports = baseImports
  }

  static async open(options: RuntimeHostOptions, signal: AbortSignal): Promise<RuntimeHost> {
    signal.throwIfAborted()
    const limits = options.limits ?? packageLimits
    const {path, store} = packageStorage(options.stateDir, limits, options.log, options.packages?.directories)
    const envs = options.packages?.environment ?? new PackageEnvironment(join(options.stateDir, 'envs'), options.log)
    const registry = new PackageRegistry(path, store, options.log)
    let runners!: RunnerRegistry
    runners = RunnerRegistry.builtins(async (runnerName, sig) => {
      const digest = registry.resolve(runnerName)
      if (!digest) return undefined
      const opened = await store.open({kind: 'digest', sha256: digest}, sig)
      const target = opened.manifest.main
      if (!target) throw new Error(`Runner package "${runnerName}" has no "main" entrypoint.`)
      const baseRunner = await runners.resolve(target, opened.manifest.runner, sig)
      return {rootDir: opened.rootDir, target, runner: baseRunner}
    }, options.packages?.runners)

    const clock = new SystemClock()
    const valueBytes = packageLimits.valueBytes
    const hLimits = historyLimits(valueBytes)
    const storage = new HostStorage(options.id, options.database, hLimits.valueBytes, options.log)
    const maxSession = sessionLimits(valueBytes)
    const seedConfig = options.configuration?.runtime ?? runtimeDefaults
    const configExtension = new class extends Extension<RuntimeConfiguration> {
      constructor() {super('runtime-config', [storage])}
      start(context: ExtensionContext, sig: AbortSignal) {
        return RuntimeConfiguration.open(context.get(storage), maxSession, seedConfig, sig, options.log)
      }
      async close() {}
    }()
    let config!: RuntimeConfiguration
    let history!: History
    let modelDefaults!: ModelDefaults

    const ui = new UIHost(async (_session, resource, sig) => {
      const ref = registry.installed(resource.installation)
      const opened = await store.open(ref, sig)
      const uiRoot = opened.manifest.ui ? join(opened.rootDir, opened.manifest.ui) : opened.rootDir
      return {root: ref.sha256, directory: new PackageDirectory(uiRoot)}
    }, (session, previous) => views.release(session, previous), options.application)

    let instance!: RuntimeHost
    const pkgOps = packageOperations({
      registry,
      descriptions: signal => instance.#descriptions(signal),
      list: (options, signal) => instance.listPackageDetails(options, signal),
      deploy: (name, source, sig) => instance.deploy(name, source, sig),
      rollback: (name, id, sig) => instance.rollback(name, id, sig),
      remove: name => instance.removePackage(name),
      run: async ({name, input = null, persist = true, ...settings}, ctx) => {
        const {sessionId} = await instance.startPackageSession(name, input, {
          ...settings, persist, caller: ctx.sessionId, requestId: ctx.id, signal: ctx.signal,
        })
        const url = await instance.views.browserURL(sessionId, ctx.signal)
        return {sessionId, ...(url && {url})}
      },
    })
    const extraBindings: BindingDefinition[] = []
    const baseImports: Record<string, string> = {}
    function linkFacilities(history: History, context: ExtensionContext) {
      extraBindings.push(
        ...(typeof options.bindings === 'function' ? options.bindings(history, context) : options.bindings ?? []),
        ...ui.facilities.values(),
        ...pkgOps,
        ...Object.values(runtimeSettings).map(operation => operation.bind(() => instance)),
      )
      for (const op of nativeOperations.values()) {
        baseImports[op.id] = op.id
      }
      expose(extraBindings, baseImports)

      // Dependencies participate in linkage and recovery without becoming package imports.
      if (options.privateBindings) extraBindings.push(...options.privateBindings)
    }

    const resolveModelBinding: ResolveModel = async (choice, sig, interactive) => {
      if (options.generation && (!choice?.kind || choice.kind === 'generation')) return options.generation
      if (!options.models) throw new Error('No model provider configured on this RuntimeHost')
      const kind = choice?.kind ?? 'generation'
      if (interactive) {
        const target = choice?.provider && choice?.model
          ? {provider: choice.provider, model: choice.model}
          : !choice?.provider && !choice?.model ? (await modelDefaults.preview(sig, kind)).model : null
        if (!choice?.provider && !choice?.model && !target) return deferredModelBinding(kind)
        if (target) {
          const credential = options.models.configuredAccess(target.provider)
          if (credential || !choice?.provider && !choice?.model) return deferredModelBinding(kind, {...target, credential})
        }
      }
      const requirement = choice?.model && choice.provider ? modelRequirement(kind, {model: choice.model, provider: choice.provider})
        : await modelDefaults.requirement(sig, kind, choice?.model, choice?.provider)
      const selectedId = options.models.select(requirement)
      const binding = selectedId && await options.models.open(selectedId, sig)
      if (!binding) throw new Error(`No ${kind} model available on this RuntimeHost`)
      return binding
    }
    const deferredModelBinding = (kind: ModelKind, selected?: SelectedModel): BindingDefinition => ({
      ...deferredModelContract(kind),
      id: selected ? 'runtime/selected/' + new Content({kind, ...selected}, valueBytes).ref : deferredModelPrefix + kind,
      ...(selected && {execution: selectedModelExecution}),
      body: {kind, deferred: true, ...selected},
      executor: {
        release: async () => {},
        execute: async ctx => {
          try {
            if (selected?.credential && selected.credential !== options.models?.configuredAccess(selected.provider))
              throw new ModelUnavailable('The provider connection changed. Send a new message to use the active connection.')
            const resolved = await resolveModelBinding({kind, ...selected}, ctx.signal)
            let callCtx = ctx
            if (isObject(ctx.input) && isObject(ctx.input.config) && isObject(resolved.input)
              && isObject(resolved.input.properties) && isObject(resolved.input.properties.config)) {
              const kept = pruneModelConfig(resolved.input.properties.config, ctx.input.config as Readonly<Record<string, Value>>)
              if (kept !== ctx.input.config) callCtx = {...ctx, input: {...ctx.input, config: kept ?? {}}}
            }
            return await resolved.executor.execute(callCtx)
          } catch (error) {
            if (error instanceof ModelUnavailable) return {status: 'failed', value: {error: 'model_unavailable', message: error.message}}
            if (error instanceof ModelAccessRequired) {
              return {
                status: 'failed',
                value: {
                  error: 'model_not_configured',
                  message: 'No ' + kind + ' model configured. Open /runtime to connect a provider and select a model.',
                },
              }
            }
            throw error
          }
        },
      },
    })
    const sessionModels = options.models ? {
      refresh(binding: Binding) {
        const selected = binding.execution === selectedModelExecution ? binding.body.value as SelectedModel & {kind: ModelKind}
          : options.models!.publishedSelection(binding.id, binding.body.value)
        if (selected?.credential === undefined) return
        const {kind, provider, model, credential} = selected
        const current = options.models!.configuredAccess(provider)
        if (current && current !== credential) return deferredModelBinding(kind, {provider, model, credential: current})
      },
      async list(sig: AbortSignal, kinds: ReadonlySet<ModelKind>) {
        const {models} = await modelDefaults.list(sig, kinds.size === 1 ? kinds.values().next().value : undefined, undefined, true)
        return models.filter(row => kinds.has(row.kind)).map(row => {
          const settings = row.kind === 'generation' && readModelSettingsSpec(row.configSchema, {
            contextTokens: row.contextTokens,
            maxOutputTokens: row.maxOutputTokens,
          })
          return {
            provider: row.provider,
            model: row.model,
            ...(row.kind !== 'generation' && {kind: row.kind}),
            selected: row.selected,
            ...(settings && {settings}),
          }
        })
      },
      async resolve(choice: Readonly<{provider?: string; model: string}> | undefined, sig: AbortSignal, kind: ModelKind, interactive: boolean) {
        const binding = await resolveModelBinding({kind, ...choice}, sig)
        const model = activeModelFromBody(binding.id, binding.body)
        if (!model) throw new ModelUnavailable('Invalid model binding: ' + binding.id)
        if (!interactive) return {binding}
        return {binding: await resolveModelBinding({kind, ...model}, sig, true), validation: binding}
      },
    } : undefined

    const openPackageExecutor = async (pin: PackagePin, sig: AbortSignal): Promise<Executor> => {
      const ref: PackageRef = isDigest(pin.package) ? {kind: 'digest', sha256: pin.package} : {kind: 'dir', path: pin.package}
      const opened = await store.open(ref, sig)
      const [runner, runnerEnv] = await Promise.all([
        runners.resolve(pin.target, pin.runner ?? opened.manifest.runner, sig),
        envs.prepare(opened, sig),
      ])
      return runner.executor(opened.rootDir, pin.target, sig, runnerEnv)
    }

    const openRetained = async ({id, execution, body: {value}, pending, ...contract}: BindingSource, sig: AbortSignal): Promise<BindingDefinition | undefined> => {
      if (execution === packageExecutionFormat)
        return {id, execution, body: value, ...contract, executor: await openPackageExecutor(value as PackagePin, sig)}
      if (execution === selectedModelExecution) {
        if (!isObject(value) || !isModelKind(value.kind) || typeof value.provider !== 'string' || typeof value.model !== 'string'
          || value.credential !== null && typeof value.credential !== 'string') throw new Error('Invalid retained model selection')
        return deferredModelBinding(value.kind, {provider: value.provider, model: value.model, credential: value.credential})
      }
      if (execution !== null) return
      if (id.startsWith(deferredModelPrefix)) {
        const kind = id.slice(deferredModelPrefix.length)
        return isModelKind(kind) ? deferredModelBinding(kind) : undefined
      }
      if (!options.models) return
      const model = options.models.publishedSelection(id, value)
      if (!model) return options.models.open(id, sig)
      const {kind, provider, credential, model: name} = model
      if (pending || !credential) return {...await resolveModelBinding(model, sig), id}
      const {execution: _, ...binding} = deferredModelBinding(kind, {provider, model: name, credential})
      return {...binding, id, body: value}
    }

    let host: Host
    try {
      host = await Host.open({
        extensions: [storage, configExtension, ...(options.extensions ?? [])],
        ...(options.log && {log: options.log}),
        configure: context => {
          history = context.get(storage)
          linkFacilities(history, context)
          config = context.get(configExtension)
          modelDefaults = new ModelDefaults(options.models, history)
          return {
            id: options.id,
            ...(options.custody && {custody: options.custody}),
            clock,
            history,
            ...(options.recorder && {recorder: options.recorder}),
            releaseSession(id, signal) {
              const view = views.release(id, undefined, signal)
              const resources = options.releaseSession?.(id, signal)
              return view && resources ? confirmReleases([view, resources]) : view ?? resources
            },
            policy: config,
            limits: executionLimits(options.sessions ?? 16, valueBytes, config.current.config),
            identify: () => randomUUID(),
            bindings: options.generation ? [...extraBindings, options.generation] : extraBindings,
            ...(sessionModels && {models: sessionModels}),
            refreshEntry: (idle, sig) => instance.#refreshEntry(idle, sig),
            describeBindings: async (ids) => {
              const out = new Map<string, string>()
              for (const id of ids) {
                const resolved = registry.resolveBinding(id)
                if (resolved) out.set(id, resolved.name)
              }
              return out
            },
            loading: {
              async open(sources, sig) {
                const bindings: BindingDefinition[] = []
                for (const source of sources) {
                  sig.throwIfAborted()
                  try {
                    const binding = await openRetained(source, sig)
                    if (binding) bindings.push(binding)
                  } catch (cause) {
                    sig.throwIfAborted()
                    throw new RetainedBindingUnavailable(source.id, source.execution === packageExecutionFormat ? 'package' : 'model', {cause})
                  }
                }
                return {bindings}
              },
            },
            search: searchHistory,
            ...(options.log && {log: options.log}),
          }
        },
      }, signal)
    } catch (error) {
      registry.close()
      throw error
    }

    const views = new SessionViews(
      async (session, surface, sig) => {
        const original = await host.runtime.read(session, sig)
        const outcome = original.call.outcome
        if (outcome && (!original.persist || outcome.status !== 'completed')) throw SessionRefused.finished(outcome.status)
        if (!outcome && surface === undefined) {
          const pkg = await instance.#sessionPackage(session, sig)
          if (pkg?.opened.manifest.ui && await hasWebInterface(join(pkg.opened.rootDir, pkg.opened.manifest.ui))) return {
            format: 'package',
            root: pkg.digest,
            bytes: packageLimits.valueBytes,
            content: {installation: pkg.name, export: 'web', root: pkg.digest},
          }
        }
        const values = await host.runtime.facilityValues(session, UIHost.scope, 2, surface, sig)
        sig.throwIfAborted()
        const publication = SessionViews.published(values, surface)
        if (!outcome) return publication
        if (publication.format !== 'html' || publication.draft || publication.actions.length) throw SessionRefused.finished(outcome.status)
        return {...publication, retained: true}
      },
      async (_session, resource, sig) => {
        const digest = isDigest(resource.root) ? resource.root : registry.resolve(resource.installation)
        if (!digest) throw new Error(`Package not found: ${resource.installation}`)
        const opened = await store.open({kind: 'digest', sha256: digest}, sig)
        return new PackageDirectory(opened.manifest.ui ? join(opened.rootDir, opened.manifest.ui) : opened.rootDir)
      },
      async (session, sig) => instance.connect(await host.runtime.catalog.owner(session, sig), Number.MAX_SAFE_INTEGER),
      options.sessions ?? 16,
      options.log,
      options.application,
    )

    instance = new RuntimeHost(
      options.id, host, store, registry, runners, config, views,
      envs,
      modelDefaults, resolveModelBinding,
      async () => options.models?.close(),
      history, options.custody, options.log,
      extraBindings, baseImports,
    )
    await instance.#refreshPackageIndex(signal)
    return instance
  }

  #descriptions(signal: AbortSignal) {
    return {runners: this.runners, describeCache: this.#describeCache, environment: (pkg: OpenedPackage) => this.#envs.prepare(pkg, signal)}
  }

  async #linkPackage(
    opened: OpenedPackage,
    target: string,
    entryId: string,
    signal: AbortSignal,
    {models: startModels, inherited, keepSessionSlots, workspace}: {
      models?: StartSession['models']
      inherited?: SessionConfiguration['slots'] | undefined
      keepSessionSlots?: boolean | undefined
      workspace?: PackagePin['workspace']
    },
  ): Promise<{
    linkage: Linkage
    permissions: readonly string[]
    slotConfigs?: Readonly<Record<string, Readonly<Record<string, Value>>>>
  }> {
    const models = new Map<string, BindingDefinition>()
    const {bindings, slotConfigs} = await preparePackageBindings(opened, target, entryId, signal, {
      loader: this.store, registry: this.registry, imports: this.#baseImports, inherited, keepSessionSlots, workspace, ...this.#descriptions(signal),
      model: async choice => {
        const binding = await this.#resolveModelBinding(choice, signal, Boolean(opened.manifest.ui))
        models.set(binding.id, binding)
        return binding.id
      },
      defaultConfig: async (kind, bindingId) => {
        const inherited = await this.#modelDefaults.defaultConfig(signal, kind)
        if (!inherited) return undefined
        const binding = models.get(bindingId)
        const schema = binding && isObject(binding.input) && isObject(binding.input.properties)
          ? binding.input.properties.config : undefined
        return pruneModelConfig(schema, inherited)
      },
    }, startModels)
    const table = [...this.#baseBindings, ...models.values(), ...bindings]
    const linkage = this.host.runtime.linker.link(entryId, table)
    return {linkage, permissions: [...linkage.bindings.keys()], ...(slotConfigs && {slotConfigs: Object.freeze(slotConfigs)})}
  }

  async #indexPackage(name: string, digest: string, signal?: AbortSignal): Promise<void> {
    const details = await this.inspectPackage(name, signal)
    if (details?.activeDigest === digest && this.registry.resolve(name) === digest) {
      this.#packageIndex.set(name, details)
    }
  }

  async #refreshPackageIndex(signal?: AbortSignal): Promise<void> {
    let after: string | null = null
    for (;;) {
      const page = this.registry.list({after, limit: 200})
      for (const item of page.items) await this.#indexPackage(item.name, item.activeDigest, signal)
      if (!page.next) break
      after = page.next
    }
  }

  async packageEntries(name: string, signal?: AbortSignal): Promise<Readonly<Record<string, string>>> {
    return (await this.inspectPackage(name, signal))?.entries ?? {}
  }

  #allEntryIds(): string[] {
    const ids = new Set<string>()
    for (const pkg of this.#packageIndex.values()) {
      for (const key in pkg.entries) ids.add(pkg.entries[key]!)
    }
    return [...ids]
  }

  async #sessionPin(session: string, signal: AbortSignal) {
    const entry = await this.host.runtime.sessionEntry(session, signal)
    if (!entry) return
    const pin = (isObject(entry.body) ? entry.body : {}) as PackagePin
    return entry.recording === undefined ? pin : {...pin, workspace: entry.recording as NonNullable<PackagePin['workspace']>}
  }

  async sessionWorkspace(session: string, signal: AbortSignal) {
    return (await this.#sessionPin(session, signal))?.workspace
  }

  connect(scope: string, deadline: number, workspace?: PackagePin['workspace']): Client {
    const entries = this.#allEntryIds()
    return this.host.runtime.connect({scope, deadline, entries, permissions: entries, deleteSessions: true},
      async (binding, signal, options) => {
        const resolved = this.registry.resolveBinding(binding)
        if (!resolved) throw new Error('Package not found: ' + binding)
        const opened = await this.store.open({kind: 'digest', sha256: resolved.digest}, signal)
        return this.#linkPackage(opened, packageTarget(opened.manifest, resolved.entry), binding, signal, {models: options?.models, workspace})
      })
  }

  async startPackageSession(source: PackageRef | string, input: Value, options: PackageStart = {}) {
    const {entry, caller: callerId, signal = new AbortController().signal, requestId = randomUUID(), ...settings} = options
    signal.throwIfAborted()
    const runtime = this.host.runtime
    const caller = callerId ? runtime.resident(callerId) : undefined
    const inherited = caller?.configuration.slots
    const workspace = callerId ? await this.sessionWorkspace(callerId, signal) : undefined
    const scope = caller ? SessionAuthority.scope(caller.access.scope) : 'operator'
    let ref = typeof source === 'string' ? this.registry.installed(source) : source
    if (settings.persist && ref.kind === 'dir') ref = {kind: 'digest', sha256: (await this.store.put(ref.path, signal)).sha256}
    const opened = await this.store.open(ref, signal)
    const target = packageTarget(opened.manifest, entry)
    const name = typeof source === 'string' ? source : opened.manifest.name
    const binding = entry ? (name ?? 'package') + '/' + entry : name ?? 'package/' + target
    const client = runtime.connect(
      {scope, deadline: Number.MAX_SAFE_INTEGER, entries: [binding], permissions: [binding], ...(caller?.access.manageSessions && {deleteSessions: true})},
      (_, lifetime, request) => this.#linkPackage(opened, target, binding, lifetime, {models: request?.models, inherited, workspace}))
    try {
      const {sessionId, attachment} = await client.startSession({binding, input, requestId, ...settings}, signal, {attach: true})
      return {sessionId, async wait(stop = signal): Promise<Outcome> {
        // A short-lived session can leave the catalog before its caller joins.
        // A replay of a retained session may have no live attachment.
        const view = attachment && await interrupted(attachment.done, stop)
        const outcome = view?.thread.call.outcome ?? (await runtime.waitSession(scope, sessionId, undefined, stop)).outcome
        if (!outcome) throw new Error('Session closed without an outcome')
        return outcome
      }}
    } finally {client.dispose()}
  }

  async deploy(name: string, source: string | Uint8Array, signal?: AbortSignal): Promise<DeploymentRecord> {
    const digest = typeof source === 'string' && isDigest(source) ? source : (await this.store.put(source, signal)).sha256
    const record = await this.registry.deploy(name, digest, signal)
    await this.#indexPackage(name, record.digest, signal)
    return record
  }

  async rollback(name: string, deploymentId: number, signal?: AbortSignal): Promise<DeploymentRecord> {
    const record = await this.registry.rollback(name, deploymentId, signal)
    await this.#indexPackage(name, record.digest, signal)
    return record
  }

  removePackage(name: string): boolean {
    const removed = this.registry.remove(name)
    this.#packageIndex.delete(name)
    return removed
  }

  deletePackageDeployment(name: string, deploymentId: number): boolean {
    return this.registry.deleteDeployment(name, deploymentId)
  }

  listPackages(options?: {after?: string | null; limit?: number}): Readonly<{items: readonly PackageRecord[]; next: string | null}> {
    return this.registry.list(options)
  }

  async listPackageDetails(options?: {after?: string | null; limit?: number; runnable?: boolean}, signal?: AbortSignal): Promise<PackagePage> {
    const page = this.registry.list(options, options?.runnable ? name => !!this.#packageIndex.get(name)?.main : undefined)
    const items: PackageDetails[] = []
    for (const rec of page.items) {
      const details = await this.inspectPackage(rec.name, signal)
      if (details) items.push(details)
    }
    return Object.freeze({items, next: page.next})
  }

  async inspectPackage(name: string, signal?: AbortSignal): Promise<PackageDetails | undefined> {
    const rec = this.registry.get(name)
    if (!rec) return undefined
    const indexed = this.#packageIndex.get(name)
    if (indexed?.activeDigest === rec.activeDigest) return indexed
    const opened = await this.store.open({kind: 'digest', sha256: rec.activeDigest}, signal)
    const entries: Record<string, string> = {}
    if (opened.manifest.main) entries.main = rec.name
    for (const key of Object.keys(opened.manifest.entries ?? {})) entries[key] = `${rec.name}/${key}`
    return Object.freeze({
      name: rec.name,
      activeDigest: rec.activeDigest,
      updatedAt: rec.updatedAt,
      ...(opened.manifest.description && {description: opened.manifest.description}),
      ...(opened.manifest.main && {main: opened.manifest.main}),
      entries: Object.freeze(entries),
      ...(opened.manifest.dependencies && {dependencies: opened.manifest.dependencies}),
      ...(opened.manifest.runner && {runner: opened.manifest.runner}),
      ...(opened.manifest.ui && {ui: opened.manifest.ui}),
    })
  }

  packageHistory(name: string, options?: {before?: number | null; limit?: number}) {
    return this.registry.history(name, options)
  }

  gcPackages(pinnedDigests: ReadonlySet<string>, options?: {retainDeploymentsPerPackage?: number}): Promise<GCResult> {
    return this.registry.gc(pinnedDigests, options)
  }

  previewModel(signal: AbortSignal, kind: ModelKind) {return this.#modelDefaults.preview(signal, kind)}

  async modelSettings(signal: AbortSignal, options?: {kind?: ModelKind; provider?: string; choice?: ModelChoice}) {
    return this.#modelDefaults.settings(signal, options?.kind, options?.provider, options?.choice)
  }

  async sessionHasGrant(sessionId: string, operation: string, signal: AbortSignal, manage = false): Promise<boolean> {
    try {
      const session = this.host.runtime.resident(sessionId)
      return (!manage || session.access.manageSessions === true) && session.primaryCall.permissions.bindings.includes(operation)
    } catch {
      // A persistent session can be parked between inputs.
      const cp = await this.#history.checkpoint({kind: 'session', id: sessionId}, 1, [{entity: 'session', id: sessionId}], signal)
      const frame = cp.frames.find(f => f.entity === 'session' && f.id === sessionId)
      if (!frame) return false
      const {access} = sessionMetadata(frame.content.value)
      return (!manage || access.manageSessions === true) && access.permissions.includes(operation)
    }
  }

  async #refreshEntry(idle: IdleSessionEntry, signal: AbortSignal): Promise<SessionEntryUpgrade | undefined> {
    const current = idle.selection.active
    const root = current.resolve(current.root)
    const origin = root.definition.packageOrigin
    if (!origin) return undefined
    const deployed = this.registry.resolve(origin.name)
    if (!deployed) return undefined
    if (deployed === origin.root) {
      const activePackages = new Map<string, string>([[origin.name, origin.root]])
      for (const binding of current.bindings.values()) {
        const depOrigin = binding.definition.packageOrigin
        if (depOrigin) activePackages.set(depOrigin.name, depOrigin.root)
      }
      const depChanged = [...activePackages].some(([pkgName, pkgDigest]) => {
        if (this.registry.resolve(pkgName) !== pkgDigest) return false
        const deps = this.#packageIndex.get(pkgName)?.dependencies
        return Boolean(deps && Object.entries(deps).some(([dep, spec]) => {
          if (spec !== '*') return false
          const nextDep = this.registry.resolve(dep)
          return Boolean(nextDep && activePackages.has(dep) && activePackages.get(dep) !== nextDep)
        }))
      })
      if (!depChanged) return undefined
    }
    const entryName = current.root === origin.name ? undefined
      : current.root.startsWith(origin.name + '/') ? current.root.slice(origin.name.length + 1) : null
    if (entryName === null) return undefined
    try {
      const opened = await this.store.open({kind: 'digest', sha256: deployed}, signal)
      const target = packageTarget(opened.manifest, entryName)
      const currentPin = (isObject(root.body.value) ? root.body.value : {}) as PackagePin
      if (!await canResumeEntry(opened, target, currentPin.target, idle.position, signal, this.#descriptions(signal))) return undefined
      const workspace = (idle.recording !== undefined ? idle.recording : currentPin.workspace) as PackagePin['workspace']
      const sessionSlots = Object.fromEntries(
        Object.entries(configurationOf(idle.selection).slots ?? {}).filter(([, view]) => view.source === 'session'),
      )
      const linked = await this.#linkPackage(opened, target, current.root, signal, {
        ...(Object.keys(sessionSlots).length && {inherited: sessionSlots, keepSessionSlots: true}),
        workspace,
      })
      const granted = new Set(idle.selection.authority.permissions.bindings)
      const unrestricted = [...idle.baseline.bindings.keys()].every(id => granted.has(id))
      let permissions: readonly string[]
      if (unrestricted) {
        permissions = linked.permissions
      } else {
        const permittedTargets = new Set<string>()
        const permittedModelSlots = new Set<string>()
        for (const binding of current.bindings.values()) {
          const pkgOrigin = binding.definition.packageOrigin
          if (!pkgOrigin || !granted.has(binding.id)) continue
          if (isObject(binding.body.value) && typeof binding.body.value.target === 'string') {
            permittedTargets.add(`${pkgOrigin.name}\0${binding.body.value.target}`)
          }
          const meta = bindingSlotMeta(binding)
          if (meta && granted.has(current.import(binding.id, meta.importKey).id)) permittedModelSlots.add(meta.slot)
        }
        const allowed = new Set<string>()
        for (const binding of linked.linkage.bindings.values()) {
          const pkgOrigin = binding.definition.packageOrigin
          const keep = granted.has(binding.id)
            || Boolean(pkgOrigin && isObject(binding.body.value) && typeof binding.body.value.target === 'string'
              && permittedTargets.has(`${pkgOrigin.name}\0${binding.body.value.target}`))
          if (!keep) continue
          allowed.add(binding.id)
          const meta = bindingSlotMeta(binding)
          if (meta && permittedModelSlots.has(meta.slot)) allowed.add(linked.linkage.import(binding.id, meta.importKey).id)
        }
        permissions = [...allowed]
      }
      this.#log?.emit('info', 'session.entry.upgraded', {targetId: origin.name, valueId: deployed})
      return {linkage: linked.linkage, permissions, ...(linked.slotConfigs && {slotConfigs: linked.slotConfigs})}
    } catch (error) {
      signal.throwIfAborted()
      this.#log?.emit('warn', 'session.entry.retained', {targetId: origin.name, valueId: deployed, ...logError(error)})
      return undefined
    }
  }

  async #sessionPackage(session: string, signal: AbortSignal) {
    const pin = await this.#sessionPin(session, signal)
    if (!isObject(pin) || !isDigest(pin.package)) return null
    const pinned = await this.store.open({kind: 'digest', sha256: pin.package}, signal)
    if (!pinned.manifest.name) return null
    const digest = this.registry.resolve(pinned.manifest.name) ?? pin.package
    const opened = digest === pin.package ? pinned : await this.store.open({kind: 'digest', sha256: digest}, signal)
    return {name: pinned.manifest.name, digest, opened, directory: (pin as PackagePin).workspace}
  }

  async sessionTerminalLaunch(sessionId: string, scope: string, signal: AbortSignal) {
    let current
    try {current = await this.host.runtime.catalog.read(scope, sessionId, signal)}
    catch (error) {
      if (error instanceof Error && 'reason' in error &&
        ['SESSION_NOT_FOUND', 'SESSION_INACTIVE', 'HISTORY_EXPIRED', 'PERMISSION_DENIED'].includes(String(error.reason))) return null
      throw error
    }
    if (current.call.outcome) throw new HTTPError(409, `This session has finished (${current.status}).`, 'SESSION_FINISHED')
    const pkg = await this.#sessionPackage(sessionId, signal)
    if (!pkg) return null
    const launch = await this.#packageTerminal(pkg.opened)
    if (!launch) return null
    return {...launch, directory: pkg.directory}
  }

  async #packageTerminal(opened: OpenedPackage) {
    if (!opened.manifest.ui || await hasWebInterface(join(opened.rootDir, opened.manifest.ui))) return null
    return terminalLaunch(join(opened.rootDir, opened.manifest.ui), opened.rootDir)
  }

  async recoverOwned(signal: AbortSignal): Promise<void> {
    if (!this.#custody) return
    await Control.recoverOwned(this.#history, this.#custody, signal, (id, head, active) =>
      this.host.runtime.resume(id, head, active).catch(error => {
        this.#log?.emit('warn', 'session.recovery.failed', () => ({rootId: id, ...logError(error)}))
      }))
  }

  async close(): Promise<void> {
    try {await this.views.close()} catch {}
    try {await this.#closeModelScope()} catch {}
    try {await this.host.close()} finally {this.registry.close()}
  }
}
