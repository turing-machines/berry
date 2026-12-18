import {randomBytes} from 'node:crypto'
import {shareEgress} from '../adapters/http/egress.ts'
import {revisionKey, secretRevision} from '../adapters/secrets/revision.ts'
import {modelCatalog, readModelCatalog} from './model-catalog.ts'
import type {ModelFunding} from '../adapters/models/funding.ts'
import {Content} from '../runtime/memory/content.ts'
import type {Logger} from '../utils/log.ts'
import {isObject} from '../utils/object.ts'
import {ModelServerClient} from '../adapters/models/model-server/client.ts'
import {ModelServerTranscription} from '../adapters/models/model-server/transcription.ts'
import {modelServerSelection} from '../adapters/models/model-server/selection.ts'
import type {Extension} from '../adapters/extension.ts'
import {ExtensionScope} from './extension-scope.ts'
import type {Model, ModelAdapter, ModelSupplier, PublishedModels} from '../adapters/models/model.ts'
import {ModelAccessRequired, modelAdapters, modelSuppliers, ModelUnavailable, resolveModel} from './models.ts'
import type {BindingDefinition} from '../runtime/linking/binding.ts'
import {credentialFor, type CredentialSource} from './credential-access.ts'
import {OperatorCredentials} from './operator-credentials.ts'
import {ModelCredential} from './model-credential.ts'
import {GeminiLiveResource, type LiveAccess} from '../adapters/models/gemini-live/resource.ts'
import {conversationProfile, liveCatalog} from '../adapters/models/gemini-live/catalog.ts'
import {mediaProfiles, mediaRequirements} from '../adapters/models/gemini-media/catalog.ts'
import {geminiMediaBinding} from '../adapters/models/gemini-media/binding.ts'
import type {ModelSource} from '../server/model-settings.ts'
import {isModelKind, modelKinds, type ModelKind} from '../runtime/models/kind.ts'
import {readModelRequirement} from '../runtime/models/requirement.ts'
import {transcriptionRequirement} from '../runtime/models/transcription.ts'

type DirectFunding = Readonly<{funding: (row: Readonly<Record<string, unknown>>) => ModelFunding; send?: typeof fetch}>
export type ModelPreference = Readonly<{provider: string; model?: string}>
type CatalogOffer = Readonly<{kind: ModelKind; provider: string; model: string; preferred: boolean; configSchema?: unknown; contextTokens?: unknown; maxOutputTokens?: unknown}>
type ProviderInspection = Readonly<{source: ModelSource; offers: readonly CatalogOffer[]}>
function publishedId(provider: string, kind: ModelKind, model: string | null) {
  return provider + '/selection/' + new Content({kind, model}, 4096).ref
}

const catalogCacheTtlMs = 60_000

// A published account can have several offers of the same kind. Only an
// explicit choice, published preference or a sole offer establishes its default.
function publishedDefault(models: readonly Model[], kind: ModelKind, preference?: string) {
  const compatible = models.filter(model => model.kind === kind)
  if (preference && !models.some(item => item.model === preference)) throw new Error('Selected model is unavailable: ' + preference)
  const selected = compatible.filter(item => item.model === preference)
  if (selected.length > 1) throw new ModelUnavailable('Ambiguous model selection')
  if (selected.length) return selected[0]
  const preferred = compatible.filter(item => item.preferred)
  if (preferred.length > 1) throw new Error('Ambiguous published model preference')
  return preferred[0] ?? (compatible.length === 1 ? compatible[0] : undefined)
}

const modelDestination = (provider: string) => 'model:' + provider
export const runtimeModelDestinations: ReadonlyMap<string, string> = new Map(
  [...Object.entries(modelAdapters), ...Object.entries(modelSuppliers)].map(([provider, adapter]) => [adapter.key, modelDestination(provider)]),
)

export class LocalModels {
  static async operator(signal: AbortSignal, options: {log?: Logger | undefined; custody?: string | undefined} = {}) {
    const {log, custody} = options
    const vault = new OperatorCredentials(custody)
    const source = await vault.open(signal, runtimeModelDestinations)
    const models = new LocalModels(undefined, log, custody, source)
    return {source, models, vault}
  }

  readonly #opened = new Map<Extension<unknown>, {scope: ExtensionScope; value: Promise<unknown>}>()
  readonly #selected = new Map<string, Extension<BindingDefinition>>()
  readonly #credentials = new Map<string, ModelCredential>()
  readonly #catalogCache = new Map<string, Readonly<{at: number; result: ProviderInspection}>>()
  readonly #catalogInFlight = new Map<string, Promise<ProviderInspection>>()
  #catalogEpoch = 0
  readonly #directProviders: Readonly<Record<string, ModelAdapter>>
  readonly #direct: DirectFunding | undefined
  #source: CredentialSource
  readonly #log: Logger | undefined

  readonly preference: ModelPreference | undefined
  readonly #custody: string | undefined
  #key: Buffer | undefined

  constructor(preference?: ModelPreference, log?: Logger, custody?: string,
    source: CredentialSource = process.env, direct?: DirectFunding, directProviders = modelAdapters) {
    shareEgress()
    this.#directProviders = directProviders
    this.#direct = direct && Object.freeze({...direct})
    this.#source = source
    this.#custody = custody
    const provider = source.BERRY_MODEL_PROVIDER, model = source.BERRY_MODEL
    this.preference = preference ?? (typeof provider === 'string' && provider && typeof model === 'string' && model ? {provider, model} : undefined)
    this.#log = log
  }

  // Reload live operator credentials without disrupting
  // already-running sessions; subsequent admissions observe updated access.
  async refresh(source: CredentialSource) {
    this.#source = source
    this.#catalogCache.clear()
    this.#catalogInFlight.clear()
    this.#catalogEpoch++
    const previous = [...this.#credentials]
    this.#credentials.clear()
    for (const [key, credential] of previous) {
      if (this.configuredAccess(credential.id) === credential.identity) this.#credentials.set(key, credential)
    }
    const current = new Set(this.#credentials.values())
    const retired = (ext: Extension<unknown>): boolean => ext instanceof ModelCredential ? !current.has(ext) : ext.dependencies.some(retired)
    for (const [id, ext] of this.#selected) if (retired(ext)) this.#selected.delete(id)
    await this.#release(retired)
  }

  async #release(matches: (ext: Extension<unknown>) => boolean) {
    const closing = []
    for (const [ext, {scope}] of this.#opened) {
      if (!matches(ext)) continue
      this.#opened.delete(ext)
      closing.push(scope.close())
    }
    await Promise.all(closing)
  }

  close() {return this.#release(() => true)}

  #acquire<T>(ext: Extension<T>, signal: AbortSignal): Promise<T> {
    const existing = this.#opened.get(ext)
    if (existing) return existing.value as Promise<T>
    const proxy: Extension<T> = {
      id: ext.id, dependencies: [],
      start: async (_, lifetime) => {
        const values = new Map<Extension<unknown>, unknown>()
        for (const dependency of ext.dependencies) values.set(dependency, await this.#acquire(dependency, signal))
        lifetime.throwIfAborted()
        return ext.start({get: <D>(d: Extension<D>) => values.get(d) as D}, lifetime)
      },
      close: () => ext.close(),
    }
    const scope = new ExtensionScope([proxy], this.#log)
    const value = scope.open(signal).then(() => scope.get(proxy)).catch(error => {
      if (this.#opened.get(ext)?.scope === scope) this.#opened.delete(ext)
      throw error
    })
    this.#opened.set(ext, {scope, value})
    return value
  }

  async open(id: string, signal: AbortSignal) {
    if (!this.#selected.has(id)) this.#selectRetained()
    const extension = this.#selected.get(id)
    return extension && this.#acquire(extension, signal)
  }

  get extensions() {return [...this.#selected.values()]}

  #remote(id: string) {
    if (this.#directProviders === modelAdapters && Object.hasOwn(modelSuppliers, id)) return modelSuppliers[id]
  }

  get #connections() {
    const providers = Object.entries(this.#directProviders).map(([id, supplier]) => ({id, key: supplier.key}))
    if (this.#directProviders === modelAdapters) {
      for (const supplier of Object.values(modelSuppliers)) providers.push(supplier)
    }
    return providers.map(({id, key}) => ({provider: id, credential: key,
      hasCredential: Boolean(credentialFor(this.#source, key, modelDestination(id)))}))
  }

  connectionOptions(provider: string) {
    const adapter = this.#remote(provider) ?? this.#directProviders[provider]
    if (!adapter) throw new ModelUnavailable('Unknown model provider')
    return {key: adapter.key, destination: modelDestination(provider), keyUrl: adapter.keyUrl, login: adapter.login}
  }

  static #catalogFor(provider: string, model?: string) {
    if (!Object.hasOwn(modelAdapters, provider)) throw new ModelUnavailable('Local model provider is unavailable: ' + provider + '. Check the provider declared by the routine.')
    return modelCatalog(provider, modelAdapters[provider]!, model)
  }

  // Planning can resolve a direct model before a credential is borrowed or a provider is contacted.
  static direct(requirement: Content, provider: string, preference?: string) {
    const request = readModelRequirement(requirement)
    const {supplier, candidates} = LocalModels.#catalogFor(provider, request.model === undefined ? preference : undefined)
    const choice = candidates.find(item => item.kind === request.kind && item.selected)
    if (!choice && !request.model) throw new ModelUnavailable(provider + ' has no default for ' + request.kind + '. Inspect available models with berry runtime models ' + request.kind + '.')
    return {supplier, candidate: resolveModel(requirement, candidates, choice?.id)}
  }

  #published(supplier: ModelSupplier, id = supplier.id + '/catalog',
    credential = this.#buildCredential(supplier.id, supplier.key)): Extension<PublishedModels> {
    return {id, dependencies: [credential],
      start: async (context, signal) => {
        const offers = await supplier.discover(context.get(credential), signal, this.#log, this.#direct?.send).catch(cause => {
          signal.throwIfAborted()
          const message = 'Could not read the model catalog from ' + supplier.id + '.'
          throw new ModelUnavailable(cause instanceof Error ? message + ' ' + cause.message : message, {cause})
        })
        if (offers.models.some(model => model.provider !== supplier.id)) throw new ModelUnavailable('Published model belongs to another provider')
        return offers
      }, async close() {}}
  }

  static #directOffers(provider: string): CatalogOffer[] {
    return LocalModels.#catalogFor(provider).candidates.map(item => ({kind: item.kind, provider, model: item.model, preferred: item.selected,
      configSchema: item.row.settings, contextTokens: item.row.context_length, maxOutputTokens: item.row.max_output_tokens}))
  }

  // A passive preview knows custody and local catalog data, not network health.
  // Never initiate (or join) discovery to render a draft or admit a UI default.
  configured(kind: ModelKind) {
    const providers = this.#connections.filter(item => item.hasCredential)
    const undiscovered = new Set<string>()
    const offers = providers.flatMap(({provider}) => {
      if (!this.#remote(provider)) return LocalModels.#directOffers(provider)
      const observed = this.#catalogCache.get(provider)?.result
      if (!observed) undiscovered.add(provider)
      return observed?.offers ?? []
    }).filter(offer => offer.kind === kind)
    return {offers, undiscovered, configured: providers.length > 0}
  }

  configuredAccess(provider: string) {
    const item = this.#connections.find(item => item.provider === provider && item.hasCredential)
    if (!item) return null
    return this.#credential(provider, item.credential).identity
  }

  async catalog(signal: AbortSignal, kind?: ModelKind, filter?: string, options?: Readonly<{cached?: boolean}>) {
    const useCache = options?.cached === true
    const inspectProvider = async ({provider, hasCredential, credential}: {provider: string; hasCredential: boolean; credential: string}): Promise<ProviderInspection> => {
      const source: ModelSource = {provider, connected: false, credential}
      if (!hasCredential) return {source, offers: []}
      const cached = useCache ? this.#catalogCache.get(provider) : undefined
      if (cached && Date.now() - cached.at < catalogCacheTtlMs) return cached.result
      const epoch = this.#catalogEpoch
      let pending = this.#catalogInFlight.get(provider)
      if (!pending) {
        pending = (async (): Promise<ProviderInspection> => {
          const offers: CatalogOffer[] = []
          const remote = this.#remote(provider)
          const key = this.#buildCredential(provider, credential)
          const catalog = remote && this.#published(remote, undefined, key)
          const scope = new ExtensionScope(catalog ? [catalog] : [key], this.#log)
          const deadline = AbortSignal.timeout(15000)
          try {
            await scope.open(deadline)
            if (catalog) {
              const {models} = scope.get(catalog)
              const defaults = new Map<ModelKind, Model | undefined>()
              for (const item of models) {
                if (!defaults.has(item.kind)) defaults.set(item.kind, publishedDefault(models, item.kind))
                const input = item.binding.input
                const properties = isObject(input) && isObject(input.properties) ? input.properties : undefined
                const body = isObject(item.binding.body) ? item.binding.body : undefined
                offers.push({provider, kind: item.kind, model: item.model, preferred: item === defaults.get(item.kind),
                  configSchema: properties?.config, contextTokens: body?.contextTokens, maxOutputTokens: body?.maxOutputTokens})
              }
            } else {
              const adapter = this.#directProviders[provider]!
              const request = adapter.connection(await scope.get(key).key(deadline))
              const response = await (this.#direct?.send ?? fetch)(request, {signal: deadline})
              await response.body?.cancel()
              if (!response.ok) throw new ModelUnavailable('Provider refused the connection (HTTP ' + response.status + ')')
              offers.push(...LocalModels.#directOffers(provider))
            }
            const result: ProviderInspection = {source: {...source, connected: true}, offers}
            if (this.#catalogEpoch === epoch) this.#catalogCache.set(provider, {at: Date.now(), result})
            return result
          } catch (error) {
            if (this.#catalogEpoch === epoch) this.#catalogCache.delete(provider)
            const reason = error instanceof ModelUnavailable ? error.message : 'Could not verify this connection.'
            return {source: {...source, reason}, offers: []}
          } finally {
            await scope.close()
            if (this.#catalogInFlight.get(provider) === pending) this.#catalogInFlight.delete(provider)
          }
        })()
        this.#catalogInFlight.set(provider, pending)
      }
      if (signal.aborted) throw signal.reason
      return await new Promise<ProviderInspection>((resolve, reject) => {
        const onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, {once: true})
        pending!.then(
          value => {signal.removeEventListener('abort', onAbort); resolve(value)},
          err => {signal.removeEventListener('abort', onAbort); reject(err)},
        )
      })
    }
    const results = await Promise.all(this.#connections.filter(item => !filter || item.provider === filter).map(inspectProvider))
    return {
      providers: results.map(row => row.source),
      offers: results.flatMap(row => kind ? row.offers.filter(item => item.kind === kind) : row.offers),
    }
  }

  select(requirement: Content, retainedProvider?: string): string | undefined {
    // The placement also resolves files, package tools and other supplied
    // facilities. Leave their missing requirement with the composition linker.
    const descriptor = requirement.value
    if (requirement.ref === mediaRequirements.generate.ref) return this.#media('generate')
    if (requirement.ref === mediaRequirements.result.ref) return this.#media('result')
    if (!isObject(descriptor) || !isModelKind(descriptor.kind)) return
    const request = readModelRequirement(requirement), provider = request.provider ?? retainedProvider
    if (!provider) throw new ModelUnavailable('Model binding requires an exact provider and model')
    const preference = provider === this.preference?.provider ? this.preference?.model : undefined
    const remote = this.#remote(provider)
    if (remote) {
      // Open each new selection against its account's current offers. A previously
      // opened model must not hide a model the provider has since published.
      const id = publishedId(provider, request.kind, request.model ?? preference ?? null)
      if (this.#selected.has(id)) return id
      const credential = this.#credential(provider, remote.key)
      const catalog = this.#published(remote, id + '/catalog', credential)
      this.#selected.set(id, {id, dependencies: [catalog], start: context => {
        const {models} = context.get(catalog)
        const choice = request.model === undefined ? publishedDefault(models, request.kind, preference) : undefined
        const selected = resolveModel(requirement, models, choice?.id)
        return {...selected.binding, id}
      }, async close() {}})
      return id
    }
    if (!Object.hasOwn(this.#directProviders, provider)) throw new ModelUnavailable('Model provider is unavailable on this runtime: ' + provider)
    const {supplier, candidate: selected} = LocalModels.direct(requirement, provider, preference)
    this.#supply(supplier, selected)
    return selected.id
  }

  #media(operation: keyof typeof mediaRequirements) {
    const credential = this.#credential('gemini', modelAdapters.gemini!.key)
    const id = 'gemini/media.' + operation
    if (!this.#selected.has(id)) this.#selected.set(id, {id, dependencies: [credential],
      start: context => geminiMediaBinding(operation, id, mediaProfiles(readModelCatalog(modelAdapters.gemini!.catalog).entries.values()),
        context.get(credential), this.#direct?.send ?? fetch, this.#log, this.#direct?.funding),
      async close() {}})
    return id
  }

  #supply(supplier: ModelAdapter, candidate: ReturnType<typeof modelCatalog>['candidates'][number]) {
    const {provider, model, row, id} = candidate
    if (this.#selected.has(id)) return
    let configuration
    if (candidate.kind === 'embedding') {
      const spec = row.embedding, metadata = row.metadata
      if (!isObject(spec) || !isObject(metadata)) throw new Error('Selected embedding model requires a space and upstream')
      configuration = {id, kind: candidate.kind, model, responseModel: metadata.response_model, provider: metadata.upstream,
        embedding: {space: spec.space, dimensions: spec.dimensions, normalization: spec.normalization,
          maxInputs: spec.max_inputs, maxInputBytes: spec.max_input_bytes}}
    } else if (candidate.kind === 'classification') {
      configuration = {id, kind: candidate.kind, model, inputModalities: row.input_modalities}
    } else {
      if (!isObject(row.defaults) || !isObject(row.settings)) throw new Error('Selected model has invalid settings')
      const configured = row.defaults
      const {required = [], ...schema} = row.settings
      if (!Array.isArray(required)) throw new Error('Invalid model settings contract')
      const settings = {...schema, required: required.filter(field => !Object.hasOwn(configured, field))}
      configuration = {id, model, responseModel: row.response_model ?? model, settings, inputModalities: row.input_modalities,
        requestBytes: 8388608, responseBytes: 8388608, maxOutputTokens: row.max_output_tokens, contextTokens: row.context_length,
        ...(supplier.options?.(configured, row) ?? {defaults: configured})}
    }
    const credential = this.#credential(provider, supplier.key)
    const selected = new Content(configuration, 262144), funding = this.#direct?.funding(row)
    this.#selected.set(id, {id, dependencies: [credential],
      start: context => supplier.create(selected, context.get(credential), this.#direct?.send ?? fetch, this.#log, funding).binding, async close() {}})
  }

  transcription(binding: string): Extension<BindingDefinition> {
    if (binding === 'model-server') {
      const {url, model, revision, secret} = modelServerSelection(this.#source.BERRY_MODEL_SERVER)
      const credential = this.#credential(binding, secret, url)
      const id = binding + '/transcribe'
      return {id, dependencies: [credential], start: context => {
        const client = new ModelServerClient(url, context.get(credential))
        const recognizer = new ModelServerTranscription(client, model, revision, this.#log)
        return recognizer.model(binding, id).binding
      }, async close() {}}
    }
    for (const {provider, hasCredential} of this.#connections) {
      if (!hasCredential || !binding.startsWith(provider + '-')) continue
      const name = binding.slice(provider.length + 1), id = provider + '/' + name
      const remote = this.#remote(provider)
      if (remote) {
        const catalog = this.#published(remote)
        return {id, dependencies: [catalog], start: context => {
          const model = context.get(catalog).transcription?.(name)
          if (!model) throw new Error('Selected transcription offer is unavailable: ' + binding)
          return {...model.binding, id}
        }, async close() {}}
      }
      const {supplier, entries} = LocalModels.#catalogFor(provider)
      const row = entries.get(name)
      const supply = supplier.transcription
      if (row?.operation === 'transcription' && supply) {
        const credential = this.#credential(provider, supplier.key)
        return {id, dependencies: [credential],
          start: context => supply(id, row, context.get(credential), fetch, this.#log).binding, async close() {}}
      }
    }
    throw new Error('Selected transcription binding or its credential is unavailable: ' + binding)
  }

  // Recovery may need an exact BYOK implementation from before a default
  // changed. Merely supplying it to the linker grants no new caller access.
  #selectRetained() {
    for (const {provider, hasCredential} of this.#connections) {
      if (!hasCredential || this.#remote(provider)) continue
      if (provider === 'gemini') {
        this.#media('generate')
        this.#media('result')
      }
      const {supplier, candidates} = LocalModels.#catalogFor(provider)
      for (const candidate of candidates) this.#supply(supplier, candidate)
    }
  }

  async audio(signal: AbortSignal, transcription?: string, provider?: string | null) {
    const facilities = new Map<string, BindingDefinition>()
    const asr = transcription === undefined ? undefined : this.transcription(transcription)
    const active = provider === undefined || provider === 'gemini'
      ? this.#connections.find(item => item.hasCredential && item.provider === 'gemini') : undefined
    const liveCredential = active && this.#credential(active.provider, active.credential)
    const scope = new ExtensionScope([...(asr ? [asr] : []), ...(liveCredential ? [liveCredential] : [])], this.#log)
    try {
      await scope.open(signal)
      if (asr) facilities.set(transcriptionRequirement.ref, scope.get(asr))
      let live: LiveAccess | undefined
      if (liveCredential) {
        const profile = conversationProfile(readModelCatalog(liveCatalog).entries.get('conversation'))
        live = GeminiLiveResource.byKey(profile.model, scope.get(liveCredential), profile.limits)
      }
      return {facilities, live, close: () => scope.close()}
    } catch (error) {await scope.close(); throw error}
  }

  // The admitted model and access identity are already in the journal. A live
  // catalog cannot reconstruct either one after an account or default changes.
  publishedSelection(id: string, body: unknown) {
    if (!isObject(body) || typeof body.model !== 'string') return
    const provider = id.split('/')[0]!
    if (!this.#remote(provider)) return
    for (const kind of modelKinds) {
      if (id === publishedId(provider, kind, body.model) || id === publishedId(provider, kind, null))
        return {kind, provider, model: body.model, credential: typeof body.access === 'string' ? body.access : undefined}
    }
  }

  #buildCredential(provider: string, key: string, endpoint?: string) {
    const destination = endpoint ?? modelDestination(provider)
    const value = credentialFor(this.#source, key, destination)
    if (!value) {
      const message = 'Local model access requires ' + key + '. Connect the provider with berry runtime models --provider ' + provider + '.'
      // Interactive provider enrollment cannot authorize a separately selected endpoint.
      if (endpoint !== undefined) throw new Error(message)
      throw new ModelAccessRequired(message, provider)
    }
    const revision = typeof value === 'string'
      ? secretRevision(this.#key ??= this.#custody === undefined ? randomBytes(32) : revisionKey(this.#custody), key, value)
      : value.revision
    return new ModelCredential(provider, {revision, destination}, async signal => {
      const current = credentialFor(this.#source, key, destination)
      if (!current || (typeof current === 'string' ? current !== value : current.revision !== revision)) return null
      return {revision, value: typeof current === 'string' ? current : await current.read(destination, signal), uses: [destination]}
    }, this.#log)
  }

  #credential(provider: string, key: string, endpoint?: string) {
    const destination = endpoint ?? modelDestination(provider)
    const selection = JSON.stringify([provider, key, destination])
    let credential = this.#credentials.get(selection)
    if (!credential) {
      credential = this.#buildCredential(provider, key, endpoint)
      this.#credentials.set(selection, credential)
    }
    return credential
  }
}
