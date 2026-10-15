import {readInterfaces, type InterfaceOffer} from '../machine/interfaces.ts'
import {immutable} from '../machine/memory/value.ts'
import {readPackageMetadata, readAgent, type AgentDeclaration, type PackageMetadata} from '../machine/package.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import type {ModuleDefinition, ComponentDefinition} from '../components/package.ts'
import {readComponentDescriptor, type ComponentPackage} from '../machine/components.ts'
import {readContributions} from '../components/descriptor.ts'
import type {ComponentContributions} from '../components/contracts.ts'

// Shipped host code is linked only by the trusted distribution. It is never
// imported by source capture or by accepting an acquired package.
export type ShippedComponent = Readonly<{module: string; descriptor: ComponentPackage; profiles?: readonly string[]; contributes?: ComponentContributions}>
export type ProgramComponent = Omit<ModuleDefinition, 'implementation' | 'program' | 'presentation'> &
  Readonly<{program: string; presentation: Omit<ModuleDefinition['presentation'], 'version'>}>
export type ProfileComponent = Omit<ComponentDefinition, 'implementation' | 'presentation'> &
  Readonly<{presentation?: ProgramComponent['presentation']}>

export type Manifest = PackageMetadata & Readonly<{
  kind: 'agent' | 'library' | 'component'
  title?: string
  entry?: string
  welcome?: AgentDeclaration['welcome']
  /** MCP Icon fields; each src is an image file path relative to this manifest. */
  icons?: readonly Readonly<{src: string; mimeType?: string; sizes?: readonly string[]; theme?: 'light' | 'dark'}>[]
  requires?: readonly string[]
  exports?: readonly string[]
  imports?: readonly (Readonly<{name: string; export?: string}> & (
    Readonly<{manifest: string}> | Readonly<{bundle: string}> | Readonly<{root: string}>))[]
  resources?: readonly Readonly<{uri: string; mimeType: string; path: string}>[]
  interfaces?: readonly InterfaceOffer[]
  component?: ShippedComponent | ProgramComponent | ProfileComponent
}>

export function readManifest(value: unknown): Manifest {
  if (!isObject(value) || !hasKeys(value, ['kind', 'name', 'version'], ['description', 'title', 'entry', 'welcome', 'icons', 'requires', 'exports', 'imports', 'resources', 'interfaces', 'component'])
    || !['agent', 'library', 'component'].includes(String(value.kind)))
    throw new Error('Invalid package manifest (package.yaml): declare kind, name and version directly; an agent also requires title, description and entry')
  readPackageMetadata({name: value.name, version: value.version, ...(value.description === undefined ? {} : {description: value.description})})
  if (value.kind === 'agent') {
    readAgent({title: value.title, description: value.description, entry: value.entry, ...(value.welcome === undefined ? {} : {welcome: value.welcome})})
    if (typeof value.description !== 'string' || !value.description.trim()) throw new Error('An agent requires a meaningful description')
    if (value.icons !== undefined && (!Array.isArray(value.icons) || !value.icons.length || value.icons.length > 8 || value.icons.some(icon => !isObject(icon)
      || !hasKeys(icon, ['src'], ['mimeType', 'sizes', 'theme']) || typeof icon.src !== 'string' || !icon.src.trim() || /^[a-z][a-z0-9+.-]*:/i.test(icon.src))))
      throw new Error('Manifest icons list one to eight images; each src is an image file path relative to package.yaml')
  } else if (['title', 'entry', 'welcome', 'icons'].some(key => key in value)) throw new Error('Only an agent package declares title, entry, welcome and icons')
  if ((value.kind === 'component') !== (value.component !== undefined)) throw new Error('Component packages require a component declaration')
  if (value.requires !== undefined && (!Array.isArray(value.requires) || value.requires.length > 128
    || value.requires.some(name => typeof name !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(name))
    || new Set(value.requires).size !== value.requires.length)) throw new Error('Manifest requires declares at most 128 distinct external dependency names; it grants no execution access')
  if (value.exports !== undefined && (!Array.isArray(value.exports) || value.exports.some(name => typeof name !== 'string' || !name.trim())
    || new Set(value.exports).size !== value.exports.length)) throw new Error('Manifest exports must be distinct declared names')
  if (value.imports !== undefined && (!Array.isArray(value.imports) || value.imports.some(item => !isObject(item)
    || !hasKeys(item, ['name'], ['manifest', 'bundle', 'root', 'export'])
    || typeof item.name !== 'string' || !item.name.trim()
    || ['manifest', 'bundle', 'root'].filter(key => item[key] !== undefined).length !== 1
    || ['manifest', 'bundle', 'root', 'export'].some(key => item[key] !== undefined && (typeof item[key] !== 'string' || !item[key].trim())))))
    throw new Error('Manifest imports require name, exactly one of manifest/bundle/root, and an optional export')
  if (value.resources !== undefined && (!Array.isArray(value.resources) || value.resources.some(item => !isObject(item)
    || !hasKeys(item, ['uri', 'mimeType', 'path']) || ['uri', 'mimeType', 'path'].some(key => typeof item[key] !== 'string' || !item[key].trim()))))
    throw new Error('Manifest resources require uri, mimeType and a file path')
  if (value.interfaces !== undefined) readInterfaces(value.interfaces)
  if (value.component !== undefined) {
    if (!hasKeys(value, ['kind', 'name', 'version', 'component'], ['description'])) throw new Error('Component and native content have separate preparation contracts; declare them in separate packages')
    const component = value.component
    if (!isObject(component)) throw new Error('Invalid component source')
    if ('module' in component) {
      if (!hasKeys(component, ['module', 'descriptor'], ['profiles', 'contributes']) || !moduleLocation(component.module)
        || component.profiles !== undefined && (!Array.isArray(component.profiles)
          || component.profiles.some(path => !moduleLocation(path)) || new Set(component.profiles).size !== component.profiles.length))
        throw new Error('A shipped component requires its descriptor, a relative module#export and optional distinct profile modules')
      readComponentDescriptor(component.descriptor)
      if (component.contributes !== undefined) readContributions(component.contributes)
    } else if ('program' in component) {
      if (!hasKeys(component, ['program', 'entry', 'dependencies', 'capabilities', 'presentation'],
      ['configuration', 'defaults', 'contracts', 'optionalDependencies', 'credentials', 'secretUses'])
      || typeof component.program !== 'string' || !component.program.trim()
      || typeof component.entry !== 'string' || !component.entry.endsWith('.mjs')
      || !isObject(component.presentation) || !hasKeys(component.presentation, ['name', 'description', 'publisher', 'family']))
        throw new Error('A portable component requires a program directory, .mjs entry and host-module declarations')
    } else if (!hasKeys(component, ['dependencies', 'services', 'capabilities'],
      ['configuration', 'defaults', 'contracts', 'optionalDependencies', 'credentials', 'secretUses', 'views', 'presentation'])
      || component.presentation !== undefined && (!isObject(component.presentation)
        || !hasKeys(component.presentation, ['name', 'description', 'publisher', 'family'])))
      throw new Error('A declarative component requires dependency roles, services and profile capabilities')
  }
  return immutable(value) as Manifest
}

function moduleLocation(value: unknown): value is string {
  return typeof value === 'string' && /^\.\.?\/[^#\s]+#[A-Za-z_$][\w$]*$/.test(value)
}

