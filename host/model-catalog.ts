import {readFileSync} from 'node:fs'
import {isModelKind, type ModelKind} from '../runtime/models/kind.ts'
import {isObject} from '../utils/object.ts'
import {parseYaml} from '../utils/yaml.ts'
import type {ModelAdapter} from './models.ts'
import type {ModelCandidate} from './models.ts'

function decode(source: string) {
  const catalog = parseYaml(source, 'Invalid model catalog')
  if (!isObject(catalog) || !Array.isArray(catalog.models) || !Array.isArray(catalog.preference)) throw new Error('Invalid model catalog')
  const entries = new Map<string, Record<string, unknown>>()
  for (const row of catalog.models) {
    if (!isObject(row) || typeof row.key !== 'string' || entries.has(row.key)) throw new Error('Invalid model catalog key')
    entries.set(row.key, row)
  }
  for (const name of catalog.preference) {
    if (typeof name !== 'string' || !entries.has(name)) throw new Error('Unknown catalog preference')
  }
  return {entries, preference: catalog.preference as string[]}
}

const decoded = new WeakMap<URL, {source: string; rows: ReturnType<typeof decode>}>()

// Adapter URLs live with their modules. Exact file bytes determine reuse;
// each caller still owns its rows, and credential/selection reads stay live.
export function readModelCatalog(file: URL) {
  const source = readFileSync(file, 'utf8')
  let current = decoded.get(file)
  if (current?.source !== source) {
    current = {source, rows: decode(source)}
    decoded.set(file, current)
  }
  return structuredClone(current.rows)
}

// A provider may publish several configurations of the same model. The first
// entry in catalog order supplies its binding. Choosing a model only changes
// the default for operation kinds that model supports.
export function modelCatalog(provider: string, supplier: ModelAdapter, model?: string) {
  const {entries, preference} = readModelCatalog(supplier.catalog)
  const models = new Map<string, ModelCandidate & {row: Record<string, unknown>}>()
  const defaults = new Map<ModelKind, string>()
  for (const key of preference) {
    const row = entries.get(key)!
    const kind = row.operation
    if (!isModelKind(kind) || typeof row.id !== 'string') continue
    const identity = kind + '/' + row.id
    if (models.has(identity)) continue
    models.set(identity, {kind, provider, model: row.id, id: provider + '/' + key, row})
    if (!defaults.has(kind) || row.id === model) defaults.set(kind, row.id)
  }
  if (model !== undefined && ![...defaults.values()].includes(model)) {
    const providerModel = entries.get(model)?.id
    const hint = typeof providerModel === 'string' ? 'Use the provider model ID ' + providerModel : 'List provider model IDs with berry runtime models <kind> --provider ' + provider
    throw new Error('Unknown model ' + model + ' for ' + provider + '. ' + hint)
  }
  const candidates = [...models.values()].map(candidate => ({...candidate, selected: defaults.get(candidate.kind) === candidate.model}))
  return {supplier, candidates, entries}
}
