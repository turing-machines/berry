import {hasKeys, isObject} from '../utils/object.ts'
import {immutable, type Json} from './memory/value.ts'
import {isReference, reference, type Reference} from './memory/memory.ts'
import {exportBundle, importBundle} from './memory/bundle.ts'
import {validateDefinition, validateValue} from './control/tool-definition.ts'

export type PackageMetadata = Readonly<{name: string; version: string; description?: string}>
export type AgentDeclaration = Readonly<{title: string; description: string; entry: string}>
export type AgentDeclarations = Readonly<Record<string, AgentDeclaration>>
export type PackageDefinition = PackageMetadata & Readonly<{implementation: 'package-v1'; content: Reference; agents?: AgentDeclarations}>

export function readAgents(value: unknown): AgentDeclarations {
  if (!isObject(value) || !Object.keys(value).length || Object.keys(value).length > 64) throw new Error('Agents must be a nonempty map of at most 64 public agent declarations')
  for (const [id, item] of Object.entries(value)) {
    if (!isObject(item) || !hasKeys(item, ['title', 'description', 'entry'])
      || typeof item.title !== 'string' || typeof item.description !== 'string'
      || typeof item.entry !== 'string' || !item.entry || item.entry.length > 128) {
      throw new Error('Each agent requires a stable ID, a title, a description and a callable export entry')
    }
    // Public names and labels follow the same published metadata law as other
    // machine definitions. Historical accepted descriptions remain complete.
    try { validateDefinition({name: id, title: item.title, description: item.description}) }
    catch (error) { throw new Error(`Invalid agent ${JSON.stringify(id)}: ${error instanceof Error ? error.message : String(error)}`) }
  }
  return immutable(value) as AgentDeclarations
}

export const packageMetadataSchema = immutable({
  type: 'object' as const,
  properties: {
    name: {type: 'string' as const, description: 'Stable lowercase distribution name, optionally namespaced, e.g. acme/food-diary or @acme/food-diary; 1–192 characters. Segments start with a letter or digit and contain letters, digits, dots, underscores or hyphens. Not a callable entry or proof of publisher identity.'},
    version: {type: 'string' as const, description: 'Release label, 1–128 ASCII letters, digits, dots, underscores, plus signs or hyphens; starts with a letter or digit. Exact content is addressed independently; labels are never resolved during execution.'},
    description: {type: 'string' as const, description: 'Optional distribution description, at most 4096 characters.'},
  },
  required: ['name', 'version'], additionalProperties: false,
})

export function readPackageMetadata(value: unknown): PackageMetadata {
  validateValue(value, packageMetadataSchema, 'package')
  const data = value as PackageMetadata
  if (data.name.length > 192 || !/^(?:@?[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(data.name)) throw new Error(`Invalid package.name. ${packageMetadataSchema.properties.name.description}`)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/.test(data.version)) throw new Error(`Invalid package.version. ${packageMetadataSchema.properties.version.description}`)
  if (data.description !== undefined && data.description.length > 4096) throw new Error(`Invalid package.description. ${packageMetadataSchema.properties.description.description}`)
  return immutable(data)
}

// Packaging gives content a distribution identity, never executable authority.
// The root remains an ordinary addressed value over the existing bundle codec.
export function readPackage(value: Json): PackageDefinition {
  if (!isObject(value) || !hasKeys(value, ['implementation', 'content', 'name', 'version'], ['description', 'agents'])
    || value.implementation !== 'package-v1' || !isReference(value.content!)) throw new Error('Invalid package root')
  const {implementation, content, agents, ...metadata} = value
  return immutable({...readPackageMetadata(metadata), implementation, content, ...(agents === undefined ? {} : {agents: readAgents(agents)})}) as PackageDefinition
}

export function packageContent(read: (ref: string) => Json, root: string): Readonly<{root: string; package?: PackageDefinition}> {
  const value = read(root)
  if (!isObject(value) || value.implementation !== 'package-v1') return {root}
  const definition = readPackage(value), content = read(definition.content.$ref)
  if (isObject(content) && content.implementation === 'package-v1') throw new Error('A package must reference content, not another package')
  return {root: definition.content.$ref, package: definition}
}

export function packageBundle(bytes: Uint8Array, metadata: PackageMetadata, agents?: AgentDeclarations): Uint8Array {
  const {memory, root} = importBundle(bytes)
  if (packageContent(ref => memory.get(ref), root).package) throw new Error('Content is already packaged; build a new release from its content root')
  const packaged = memory.put({...readPackageMetadata(metadata), implementation: 'package-v1', content: reference(root),
    ...(agents === undefined ? {} : {agents: readAgents(agents)})})
  return exportBundle(memory, packaged)
}
