import {randomUUID} from 'node:crypto'
import {State} from '../runtime/history/state.ts'
import type {History} from '../runtime/history/history.ts'
import {Content} from '../runtime/memory/content.ts'
import {mergeModelConfig, pruneModelConfig, validateModelConfig, type ModelConfig} from '../runtime/models/config.ts'
import {modelKinds, type ModelKind} from '../runtime/models/kind.ts'
import {modelRequirement, readModelRequirement} from '../runtime/models/requirement.ts'
import {sameValue} from '../utils/object.ts'
import {ModelAccessRequired, ModelUnavailable} from './models.ts'
import type {LocalModels} from './local-models.ts'
import type {ModelChoice, ModelOption, ModelPreview, ModelSettings} from '../server/model-settings.ts'

type Pin = Readonly<{kind: ModelKind; provider: string; model: string; config?: ModelConfig}>
type Catalog = Awaited<ReturnType<LocalModels['catalog']>>

// Each kind owns one exact choice. A disconnected pin remains visible in
// the overview so that losing a credential never silently changes a binding.
export class ModelDefaults {
  readonly #state: State | undefined
  readonly #local: LocalModels | undefined
  constructor(local: LocalModels | undefined, history?: History) {
    this.#local = local
    this.#state = history && new State(history, 'host:model-defaults')
  }

  async #read(signal: AbortSignal) {
    const view = await this.#state?.read(modelKinds, signal)
    const pins = new Map<ModelKind, Pin>()
    for (const {key, version, value} of view?.entries ?? []) {
      if (!version) continue
      const {kind, provider, model, config} = readModelRequirement(new Content(value, 4096))
      if (kind !== key || !provider || !model) throw new Error('Invalid stored model default')
      pins.set(kind, {kind, provider, model, ...(config && Object.keys(config).length && {config})})
    }
    return {view, pins}
  }

  static #match(offers: Catalog['offers'], choice: Readonly<{kind: ModelKind; model: string; provider?: string}>) {
    const matches = offers.filter(row => row.kind === choice.kind && row.model === choice.model && (!choice.provider || row.provider === choice.provider))
    if (matches.length !== 1) throw new ModelUnavailable(matches.length ? 'Several providers offer this model. Choose one with --provider.'
      : 'Model is unavailable for ' + choice.kind + ': ' + choice.model)
    return matches[0]!
  }

  #preferred(offers: Catalog['offers']) {
    const preference = this.#local?.preference
    return offers.find(row => row.provider === preference?.provider && row.model === preference.model)
  }

  #selected(offers: Catalog['offers'], pins: ReadonlyMap<ModelKind, Pin>) {
    const defaults = new Map(pins)
    for (const kind of modelKinds) {
      if (defaults.has(kind)) continue
      const candidates = offers.filter(row => row.kind === kind)
      const providers = new Set(candidates.map(row => row.provider))
      const requested = this.#preferred(candidates)
      const preferred = requested ?? (providers.size === 1 ? candidates.find(row => row.preferred) : undefined)
      if (preferred) defaults.set(kind, {kind, provider: preferred.provider, model: preferred.model})
    }
    return defaults
  }

  async list(signal: AbortSignal, kind?: ModelKind, choice?: ModelChoice, cached = false) {
    const [{view, pins}, catalog] = await Promise.all([this.#read(signal), this.#local?.catalog(signal, kind, undefined, cached ? {cached: true} : undefined) ?? {offers: [], providers: []}])
    if (choice) {
      if (!this.#state || !view) throw new Error('Model selection requires runtime storage')
      if (!choice.model && !choice.config) throw new ModelUnavailable('Model or config selection is required for ' + choice.kind)
      const current = this.#selected(catalog.offers, pins).get(choice.kind)
      const offer = choice.model
        ? ModelDefaults.#match(catalog.offers, {kind: choice.kind, model: choice.model, ...(choice.provider !== undefined && {provider: choice.provider})})
        : current ? ModelDefaults.#match(catalog.offers, {kind: choice.kind, provider: current.provider, model: current.model})
          : (() => {throw new ModelUnavailable('No default model is selected for ' + choice.kind)})()
      const {provider, model} = offer
      const entry = view.entries.find(item => item.key === choice.kind)!
      const prior = pins.get(choice.kind)
      const switched = prior?.provider !== provider || prior.model !== model
      const baseConfig = switched ? pruneModelConfig(offer.configSchema, prior?.config) : prior?.config
      const nextConfig = choice.config !== undefined ? mergeModelConfig(baseConfig, choice.config) : baseConfig
      if (choice.config !== undefined) validateModelConfig(offer.configSchema, nextConfig)
      if (switched || !sameValue(prior?.config ?? null, nextConfig ?? null)) {
        const exact = modelRequirement(choice.kind, {provider, model, ...(nextConfig && {config: nextConfig})})
        signal.throwIfAborted()
        await this.#state.write({request: randomUUID(), expected: null, changes: [{key: choice.kind, version: entry.version, value: exact.value}]})
        pins.set(choice.kind, {kind: choice.kind, provider, model, ...(nextConfig && {config: nextConfig})})
      }
    }
    const defaults = this.#selected(catalog.offers, pins)
    const models = catalog.offers.map(row => {
      const current = defaults.get(row.kind)
      const selected = current?.model === row.model && current.provider === row.provider
      return {...row, selected, ...(selected && current?.config && {config: current.config})}
    })
    return {providers: catalog.providers, models, defaults}
  }

  async defaultConfig(signal: AbortSignal, kind: ModelKind): Promise<ModelConfig | undefined> {
    const {pins} = await this.#read(signal)
    return pins.get(kind)?.config
  }

  async preview(signal: AbortSignal, kind: ModelKind): Promise<ModelPreview> {
    const {pins} = await this.#read(signal)
    const local = this.#local?.configured(kind)
    const preference = this.#local?.preference
    let chosen = pins.get(kind)
    if (!chosen && local) {
      if (!local.undiscovered.size) chosen = this.#selected(local.offers, pins).get(kind)
      else if (kind === 'generation' && preference?.model && local.undiscovered.has(preference.provider))
        chosen = {kind, provider: preference.provider, model: preference.model}
      else {
        const pref = this.#preferred(local.offers)
        if (pref) chosen = {kind, provider: pref.provider, model: pref.model}
      }
    }
    return {
      configured: local?.configured ?? false,
      model: chosen ? {provider: chosen.provider, model: chosen.model} : null,
      ...(chosen?.config && {config: chosen.config}),
    }
  }

  async requirement(signal: AbortSignal, kind: ModelKind, model?: string, provider?: string) {
    if (model && provider) return modelRequirement(kind, {model, provider})
    const {pins} = await this.#read(signal)
    const pin = pins.get(kind)
    if (pin && !model) return modelRequirement(kind, {provider: pin.provider, model: pin.model})
    const {offers} = await this.#local!.catalog(signal, kind, undefined, {cached: true})
    const selection = model ? ModelDefaults.#match(offers, {kind, model}) : this.#selected(offers, pins).get(kind)
    if (selection) return modelRequirement(kind, {provider: selection.provider, model: selection.model})
    throw new ModelAccessRequired('Choose a ' + kind + ' model with berry runtime models. Connect a provider under Providers if the list is empty.', undefined, kind)
  }

  async settings(signal: AbortSignal,
    kind?: ModelKind, filter?: string, choice?: ModelChoice): Promise<ModelSettings> {
    const catalog = await this.list(signal, choice?.kind ?? kind, choice)
    const models: ModelOption[] = []
    for (const row of catalog.models) {
      if (filter && filter !== row.provider || (!kind || choice) && !row.selected) continue
      models.push({kind: row.kind, model: row.model, provider: row.provider, selected: row.selected, ...(row.config && {config: row.config})})
    }
    if (!kind && !choice) {
      for (const pin of catalog.defaults.values()) {
        if (filter && filter !== pin.provider || models.some(row => row.kind === pin.kind && row.selected)) continue
        models.push({kind: pin.kind, provider: pin.provider, model: pin.model, selected: true, unavailable: true, ...(pin.config && {config: pin.config})})
      }
    }
    return {kinds: modelKinds, providers: catalog.providers, models}
  }
}
