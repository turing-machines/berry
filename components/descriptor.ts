import {readFileSync} from 'node:fs'
import {readComponentDescriptor, type ComponentPackage} from '../machine/components.ts'
import {parseYaml} from '../utils/yaml.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {immutable} from '../machine/memory/value.ts'
import type {ComponentContributions} from './contracts.ts'

// A shipped package's manifest owns its declaration. Reading that declaration
// never imports the implementation or acquires its operational dependencies.
export function componentDescriptor(manifest: URL): ComponentPackage {
  const value = parseYaml(readFileSync(manifest, 'utf8'), 'Invalid component package manifest')
  if (!isObject(value) || !isObject(value.component)) throw new Error('Missing shipped component declaration')
  return readComponentDescriptor(value.component.descriptor)
}

export function readContributions(value: unknown): ComponentContributions {
  if (!isObject(value) || !hasKeys(value, [], ['channels', 'drivers', 'providers', 'models', 'environment']))
    throw new Error('Component contributions declare channel, driver, provider, model and environment names')
  for (const names of Object.values(value)) if (!Array.isArray(names) || names.length > 128
    || names.some(name => typeof name !== 'string' || !name || name.length > 512 || /[\s\0]/.test(name)
      || name.replaceAll('{id}', '').includes('{') || name.replaceAll('{id}', '').includes('}')
      || name.slice(0, -1).includes('*')) || new Set(names).size !== names.length)
    throw new Error('Component contribution names require distinct bounded names, optional {id} and a trailing namespace *')
  return immutable(value) as ComponentContributions
}

export function contributionNames(declaration: ComponentContributions, id: string): ComponentContributions {
  return Object.fromEntries(Object.entries(declaration).map(([role, names]) => [role, names.map(name => name.replaceAll('{id}', id))]))
}

export function matchesContribution(pattern: string, name: string): boolean {
  return pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern
}

export function overlappingContribution(first: string, second: string): boolean {
  if (first.endsWith('*') && second.endsWith('*')) {
    const a = first.slice(0, -1), b = second.slice(0, -1)
    return a.startsWith(b) || b.startsWith(a)
  }
  return matchesContribution(first, second) || matchesContribution(second, first)
}
