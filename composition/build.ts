import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { buildComposition } from '../native/build.ts'
import type { InterfaceOffer } from '../machine/interfaces.ts'
import { immutable } from '../machine/memory/value.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import { parseYaml } from '../utils/yaml.ts'
import { loadResources, loadSources } from './load.ts'
import {packageBundle, readPackageMetadata, type PackageMetadata} from '../machine/package.ts'

export type CompositionSource = Readonly<{
  routines?: readonly string[]
  entry: string | null
  exports?: readonly string[]
  requirements?: readonly string[]
  imports?: readonly Readonly<{ name: string; bundle: string; export?: string }>[]
  resources?: readonly Readonly<{ uri: string; mimeType: string; path: string }>[]
  interfaces?: readonly InterfaceOffer[]
  package?: PackageMetadata
}>

const strings = (value: unknown): value is readonly string[] => Array.isArray(value)
  && value.every(item => typeof item === 'string' && item.trim()) && new Set(value).size === value.length

// Local source paths belong to assembly, never to the compiler or machine.
export function buildSource(data: CompositionSource, base: string): Uint8Array {
  if (!isObject(data) || Object.keys(data).some(key => !['routines', 'entry', 'exports', 'requirements', 'imports', 'resources', 'interfaces', 'package'].includes(key))
    || data.entry !== null && (typeof data.entry !== 'string' || !data.entry.trim())
    || (['routines', 'exports', 'requirements'] as const).some(key => data[key] !== undefined && !strings(data[key]))) throw new Error('Invalid composition declaration')
  for (const [key, fields] of [['resources', ['uri', 'mimeType', 'path']], ['imports', ['name', 'bundle']]] as const) {
    const items = data[key]
    if (items !== undefined && (!Array.isArray(items) || items.some(item => !isObject(item) || !hasKeys(item, fields, key === 'imports' ? ['export'] : [])
      || fields.some(field => typeof item[field] !== 'string' || !item[field].trim())
      || 'export' in item && (typeof item.export !== 'string' || !item.export.trim())))) throw new Error(`Invalid composition ${key}`)
  }
  if (data.package !== undefined) readPackageMetadata(data.package)
  const bytes = buildComposition((data.routines ?? []).flatMap(path => loadSources(resolve(base, path))), data.entry,
    data.exports ?? [], data.requirements ?? [],
    (data.imports ?? []).map(item => ({ ...item, bundle: readFileSync(resolve(base, item.bundle)) })),
    loadResources((data.resources ?? []).map(item => ({ ...item, path: resolve(base, item.path) }))), data.interfaces ?? [])
  return data.package === undefined ? bytes : packageBundle(bytes, data.package)
}

export function buildFile(path: string): Uint8Array {
  return buildSource(immutable(parseYaml(readFileSync(path, 'utf8'), 'Invalid composition YAML')) as CompositionSource, dirname(path))
}
