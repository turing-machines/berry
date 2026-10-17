import {parseYaml} from '../../utils/yaml.ts'
import {isObject, hasKeys} from '../../utils/object.ts'
import {readModelInventory, type ModelInventory} from '../../machine/models/provider.ts'

const same = (value: unknown) => value
// An inventory is an immutable function of its instance name, packaged source
// and normalization; each machine wake would otherwise parse it again.
const inventories = new WeakMap<(value: unknown) => unknown, Map<string, ModelInventory>>()

// Packaged descriptions use provider-local names. The configured instance owns
// their public namespace, including when two accounts install the same package.
export function readProviderDescriptions(id: string, source: string, normalize: (value: unknown) => unknown = same): ModelInventory {
  let cache = inventories.get(normalize)
  if (!cache) inventories.set(normalize, cache = new Map())
  const key = id + '\u0000' + source, cached = cache.get(key)
  if (cached) return cached
  const inventory = parseDescriptions(id, source, normalize)
  cache.set(key, inventory)
  return inventory
}

function parseDescriptions(id: string, source: string, normalize: (value: unknown) => unknown): ModelInventory {
  const data = parseYaml(source, 'Invalid provider model descriptions')
  if (!isObject(data) || !hasKeys(data, ['models', 'preference']) || !Array.isArray(data.models)
    || !Array.isArray(data.preference) || data.preference.some(name => typeof name !== 'string' || !name.trim())) throw new Error('Invalid provider model descriptions')
  return readModelInventory({models: data.models.map(value => {
    if (!isObject(value) || 'provider' in value || typeof value.connection !== 'string' || !value.connection.trim()) throw new Error('A packaged model requires a local connection name')
    return normalize({...value, provider: id, connection: id + '-' + value.connection})
  }), preference: data.preference.map(name => id + '-' + name)}, id)
}
