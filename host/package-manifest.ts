import {readFile, stat} from 'node:fs/promises'
import {basename, dirname, join, resolve} from 'node:path'
import {normalizeRelativePath, splitTarget, type PackageManifest, type PackageModelSlot, type TargetReference} from '../adapters/runners/contract.ts'
import {isModelSlotName} from '../runtime/control/call/telemetry.ts'
import {isDigest} from '../runtime/memory/reference.ts'
import type {Value} from '../runtime/memory/value.ts'
import {isModelKind} from '../runtime/models/kind.ts'
import {hasKeys, isObject} from '../utils/object.ts'

export const evaluationDirectory = 'evals'
export const manifestFilename = 'berry.json'
export const conventionalEntrypoints = ['agent.md', 'SKILL.md', 'main.mjs', 'main.ts', 'index.ts', 'index.mjs', 'main.py'] as const

export function packageTarget({main, entries, name}: PackageManifest, entry?: string): string {
  if (entry !== undefined) {
    if (entries && Object.hasOwn(entries, entry)) return entries[entry]!
    throw new Error(`Package "${name}" has no entry "${entry}"`)
  }
  if (!main) throw new Error(`Package ${name} has no "main" entrypoint; specify an entry.`)
  return main
}

export function defaultArchivePath(directory: string, manifest: PackageManifest) {
  return join(directory, 'dist', (manifest.name?.replaceAll('/', '-') ?? basename(directory)) + '.tgz')
}
export type {PackageManifest, PackageModelSlot, TargetReference}
export {normalizeRelativePath, splitTarget}

export async function terminalLaunch(directory: string, root = dirname(directory)) {
  for (const path of new Set([directory, root])) {
    let raw
    try {raw = await readFile(join(path, 'launch.json'), 'utf8')}
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    const launch = JSON.parse(raw)
    // Retired package-owned workbenches are not single-session terminal UIs.
    if (launch?.workspace === true) return null
    if (!Array.isArray(launch?.command) || !launch.command.length || !launch.command.every((part: unknown) => typeof part === 'string'))
      throw new Error('Invalid terminal launch command')
    return {uiDir: directory, command: launch.command as string[]}
  }
  return null
}

export async function hasWebInterface(directory: string): Promise<boolean> {
  return (await stat(join(directory, 'index.html'), {throwIfNoEntry: false}))?.isFile() === true
}

const packageNamePattern = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?$/
const entryKeyPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const allowedFields = new Set(['name', 'main', 'entries', 'dependencies', 'models', 'runner', 'description', 'ui'])

export function isPackageName(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 192 && packageNamePattern.test(value)
}

export function isStoredDependencySpec(value: string): boolean {
  return value === '*' || isDigest(value)
}

export function isDependencySpec(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.includes('\\')) return false
  if (value === '*') return true
  if (value.startsWith('sha256:')) return isDigest(value)
  if (value.endsWith('.bundle')) return false
  return true
}

export function parsePackageManifest(input: unknown, options?: {requireName?: boolean; stored?: boolean}): PackageManifest {
  if (!isObject(input)) throw new Error('Invalid berry.json: expected a JSON object.')
  const keys = Object.keys(input)
  const unknown = keys.filter(key => !allowedFields.has(key))
  if (unknown.length) {
    throw new Error(`Invalid berry.json: unsupported fields (${unknown.join(', ')}). Allowed fields: ${[...allowedFields].join(', ')}.`)
  }

  let name: string | undefined
  if (input.name !== undefined) {
    if (!isPackageName(input.name)) throw new Error(`Invalid berry.json name: ${String(input.name)}`)
    name = input.name
  } else if (options?.requireName) {
    throw new Error('Invalid berry.json: name is required.')
  }

  let main: string | undefined
  if (input.main !== undefined) {
    if (typeof input.main !== 'string') throw new Error('Invalid berry.json: main must be a relative file path.')
    const parsed = splitTarget(input.main, 'main')
    main = parsed.exportName === 'default' ? parsed.file : `${parsed.file}#${parsed.exportName}`
  }

  let entries: Record<string, string> | undefined
  if (input.entries !== undefined) {
    if (!isObject(input.entries)) throw new Error('Invalid berry.json: entries must be an object mapping entry names to relative paths.')
    entries = {}
    for (const [key, raw] of Object.entries(input.entries)) {
      if (!entryKeyPattern.test(key)) throw new Error(`Invalid berry.json entry name: ${key}`)
      if (typeof raw !== 'string') throw new Error(`Invalid berry.json entry path for ${key}`)
      const parsed = splitTarget(raw, `entries.${key}`)
      entries[key] = parsed.exportName === 'default' ? parsed.file : `${parsed.file}#${parsed.exportName}`
    }
    Object.freeze(entries)
  }

  let dependencies: Record<string, string> | undefined
  if (input.dependencies !== undefined) {
    if (!isObject(input.dependencies)) throw new Error('Invalid berry.json: dependencies must be an object mapping package names to specs.')
    dependencies = {}
    for (const [dep, spec] of Object.entries(input.dependencies)) {
      if (!isPackageName(dep)) throw new Error(`Invalid berry.json dependency name: ${dep}`)
      if (typeof spec === 'string' && spec.endsWith('.bundle')) {
        throw new Error(`Unsupported legacy .bundle dependency for ${dep}: use "*", a sha256 digest, or a package directory path.`)
      }
      if (!isDependencySpec(spec)) throw new Error(`Invalid berry.json dependency spec for ${dep}: ${String(spec)}`)
      if (options?.stored && !isStoredDependencySpec(spec)) {
        throw new Error(`Invalid stored berry.json dependency for ${dep}: "${spec}". Stored packages require "*" or a sha256 digest.`)
      }
      dependencies[dep] = spec
    }
    Object.freeze(dependencies)
  }

  let models: Record<string, PackageModelSlot> | undefined
  if (input.models !== undefined) {
    if (!isObject(input.models)) throw new Error('Invalid berry.json: models must be an object mapping slot names to model declarations.')
    models = {}
    for (const [slot, raw] of Object.entries(input.models)) {
      if (!isModelSlotName(slot)) throw new Error(`Invalid berry.json model slot name: ${slot}`)
      if (!isObject(raw) || !hasKeys(raw, [], ['kind', 'provider', 'model', 'config', 'description'])) {
        throw new Error(`Invalid berry.json model slot ${slot}: allowed fields are kind, provider, model, config, description.`)
      }
      if (raw.kind !== undefined && !isModelKind(raw.kind)) {
        throw new Error(`Invalid berry.json model slot ${slot}: unsupported kind ${String(raw.kind)}`)
      }
      const hasProvider = raw.provider !== undefined
      const hasModel = raw.model !== undefined
      if (hasProvider !== hasModel) {
        throw new Error(`Invalid berry.json model slot ${slot}: provider and model must be specified together.`)
      }
      let provider: string | undefined
      let model: string | undefined
      if (hasProvider && hasModel) {
        if (typeof raw.provider !== 'string' || !raw.provider.trim() || typeof raw.model !== 'string' || !raw.model.trim()) {
          throw new Error(`Invalid berry.json model slot ${slot}: provider and model must be non-empty strings.`)
        }
        provider = raw.provider.trim()
        model = raw.model.trim()
      }
      if (raw.config !== undefined && !isObject(raw.config)) {
        throw new Error(`Invalid berry.json model slot ${slot}: config must be an object.`)
      }
      if (raw.description !== undefined && typeof raw.description !== 'string') {
        throw new Error(`Invalid berry.json model slot ${slot}: description must be a string.`)
      }
      models[slot] = Object.freeze({
        ...(raw.kind !== undefined && {kind: raw.kind}),
        ...(provider !== undefined && {provider}),
        ...(model !== undefined && {model}),
        ...(raw.config !== undefined && {config: Object.freeze({...raw.config as Readonly<Record<string, Value>>})}),
        ...(raw.description !== undefined && {description: raw.description}),
      })
    }
    Object.freeze(models)
  }

  let runner: string | undefined
  if (input.runner !== undefined) {
    if (typeof input.runner !== 'string' || !input.runner.trim() || input.runner.length > 192) {
      throw new Error('Invalid berry.json: runner must be a non-empty string.')
    }
    runner = input.runner.trim()
  }

  let description: string | undefined
  if (input.description !== undefined) {
    if (typeof input.description !== 'string') throw new Error('Invalid berry.json: description must be a string.')
    description = input.description
  }

  let ui: string | undefined
  if (input.ui !== undefined) {
    ui = input.ui === '.' || input.ui === './' ? '.' : normalizeRelativePath(input.ui, 'ui')
  }

  return Object.freeze({
    ...(name !== undefined && {name}),
    ...(main !== undefined && {main}),
    ...(entries !== undefined && {entries}),
    ...(dependencies !== undefined && {dependencies}),
    ...(models !== undefined && {models}),
    ...(runner !== undefined && {runner}),
    ...(description !== undefined && {description}),
    ...(ui !== undefined && {ui}),
  })
}

export async function readPackageManifest(rootDir: string, options?: {requireName?: boolean}): Promise<PackageManifest> {
  const manifestPath = join(rootDir, manifestFilename)
  let raw: string
  try {
    raw = await readFile(manifestPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (options?.requireName) throw new Error(`Missing ${manifestFilename} in ${rootDir}`)
      for (const fallback of conventionalEntrypoints) {
        try {
          if ((await stat(join(rootDir, fallback))).isFile()) {
            return Object.freeze({main: fallback})
          }
        } catch {
          // try next conventional entrypoint
        }
      }
      throw new Error(`Missing ${manifestFilename} or conventional entrypoint in ${rootDir}`)
    }
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (cause) {
    throw new Error(`Invalid JSON in ${manifestPath}`, {cause})
  }
  return parsePackageManifest(parsed, options)
}

export function manifestForSingleFile(filePath: string): Readonly<{rootDir: string; manifest: PackageManifest}> {
  const hash = filePath.indexOf('#')
  const rawFile = hash >= 0 ? filePath.slice(0, hash) : filePath
  const exportPart = hash >= 0 ? filePath.slice(hash + 1) : undefined
  const absolute = resolve(rawFile)
  const rootDir = dirname(absolute)
  const file = basename(absolute)
  const target = exportPart ? `${file}#${exportPart}` : file
  const parsed = splitTarget(target, 'main')
  const main = parsed.exportName === 'default' ? parsed.file : `${parsed.file}#${parsed.exportName}`
  const stem = file.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '') || 'package'
  return Object.freeze({rootDir, manifest: Object.freeze({name: stem, main})})
}
