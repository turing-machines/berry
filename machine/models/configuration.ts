import {isObject} from '../../utils/object.ts'
import {address, immutable, type Json} from '../memory/value.ts'
import {ModelCatalog, type ModelSelection, type GenerationBinding} from './catalog.ts'

export type ConfiguredGeneration = GenerationBinding & Readonly<{settings: Readonly<Record<string, Json>>}>

// Pure request preparation. Policy runs as ordinary recorded work elsewhere;
// this owner validates its decision against fixed resources and enabled fields.
export class GenerationConfiguration {
  readonly snapshot: Json
  readonly connections: readonly string[]
  readonly view: Json
  readonly #catalog: ModelCatalog
  readonly #defaults: ModelSelection
  readonly #model: ConfiguredGeneration
  readonly #fields: ReadonlySet<string>

  constructor(catalog: ModelCatalog, defaults: ModelSelection, model: ConfiguredGeneration,
    fields: readonly string[], grants: ReadonlySet<string>) {
    this.#catalog = catalog
    this.#defaults = immutable(defaults)
    this.#model = model
    this.#fields = new Set(fields)
    const models = catalog.describe(fields.includes('model') ? grants : new Set([model.descriptor.connection]))
    const descriptors = models.models.filter(item => item.operation === 'generation' && item.interaction !== 'session')
    if (fields.some(field => !['model', 'tools'].includes(field)
      && !descriptors.some(model => Object.hasOwn(model.settings.properties ?? {}, field)))) {
      throw new Error('Configuration field is not a supported generation parameter')
    }
    this.connections = Object.freeze(descriptors.map(model => model.connection))
    this.snapshot = immutable({fields, models: descriptors, preference: models.preference, defaults})
    this.view = immutable({fields, preference: models.preference, defaults,
      models: descriptors.map(d => ({connection: d.connection, provider: d.provider, id: d.id,
        context_length: d.context_length, max_output_tokens: d.max_output_tokens,
        input_modalities: d.input_modalities, output_modalities: d.output_modalities,
        tools: d.tools, tool_choice: d.tool_choice ?? [], structured_output: d.structured_output,
        interaction: d.interaction, pricing: d.pricing,
        settings: Object.fromEntries(Object.entries(d.settings.properties ?? {}).filter(([name]) => fields.includes(name)))}))})
    Object.freeze(this)
  }

  choose(value: Json, availableTools: readonly string[], structured: boolean) {
    if (!isObject(value) || Object.keys(value).some(field => !this.#fields.has(field))) {
      throw new Error('Configuration returned a field that is not enabled')
    }
    const {model, tools, ...settings} = value
    if (model !== undefined && (!isObject(model) || Object.keys(model).some(key => !['provider', 'id', 'select'].includes(key)))) {
      throw new Error('Configuration model selects identity only; enable settings separately')
    }
    if (tools !== undefined && (!Array.isArray(tools) || tools.some(name => typeof name !== 'string' || !availableTools.includes(name))
      || new Set(tools).size !== tools.length)) throw new Error('Configuration tools must be distinct available tool names')
    const selected = (tools ?? availableTools) as readonly string[]
    const {provider, id, select, ...defaults} = this.#defaults
    const selection = {...(model ?? {provider: this.#model.descriptor.provider, id: this.#model.descriptor.id}) as ModelSelection,
      ...defaults, ...settings}
    // A mask never removes schemas, including when it disables every call.
    const connection = this.#catalog.resolve(selection, {operation: 'generation', tools: availableTools.length > 0, structured_output: structured,
      ...(availableTools.length ? {tool_choice: selected.length === availableTools.length ? 'auto' as const : selected.length ? 'allowed_tools' as const : 'none' as const} : {})},
      new Set(model === undefined ? [this.#model.descriptor.connection] : this.connections))
    return {model: connection, tools: selected,
      identity: address({model: connection.descriptor, settings: connection.settings, tools: selected})}
  }
}
