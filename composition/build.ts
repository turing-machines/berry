import { lstat, readdir, open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { buildComposition, readComposition, type BuildImport } from '../native/build.ts'
import { isRoutine } from '../native/definition.ts'
import { importBundle, exportBundle } from '../machine/memory/bundle.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {isObject} from '../utils/object.ts'
import {buildDirectory, DirectoryBudget, directoryName, type DirectorySource} from '../adapters/workspace/directory.ts'
import {readComponentPackage} from '../components/package.ts'
import type { Source } from '../native/compile.ts'
import { readFrontmatter } from '../native/references.ts'
import { bundleLimits } from '../machine/memory/bundle.ts'
import { packageBundle } from '../machine/package.ts'
import {iconType} from '../machine/icon.ts'
import {readManifest} from './manifest.ts'
import { compare } from '../utils/string.ts'
import {decodeUtf8} from '../utils/utf8.ts'
import {frontmatter} from '../utils/markdown.ts'
import { parseYaml } from '../utils/yaml.ts'
import type { Workspace } from '../adapters/workspace/workspace.ts'

// Capture authority is supplied by the caller. The compiler sees only bytes;
// a source path is never a machine identity or permission.
export type BuildInput = Readonly<{
  read(path: string, signal: AbortSignal): Promise<Readonly<{content: Uint8Array; version?: string}>>
  list(path: string, signal: AbortSignal): Promise<readonly Readonly<{name: string; type: string}>[]>
  content?(root: string): Promise<Uint8Array>
}>

export function workspaceBuildInput(workspace: Workspace) {
  return Object.freeze({version: workspace.version, maxBytes: workspace.maxBytes, read: workspace.bytes.bind(workspace),
    async list(path: string, signal: AbortSignal) {
      const result = await workspace.list(path, bundleLimits.values, signal)
      if (result.truncated) throw new Error('Source discovery exceeds bundle entry limit')
      return result.entries
    },
  })
}

// One capture owns source discovery and exact file reads across an entire
// build, including imports and resources. Every repeated path uses its first
// captured bytes; the total input and traversal remain bounded.
export class SourceCapture {
  readonly #input: BuildInput
  readonly #signal: AbortSignal
  readonly #files = new Map<string, ReturnType<BuildInput['read']>>()
  #bytes = 0
  #entries = 0

  constructor(input: BuildInput = localBuildInput, signal = new AbortController().signal) {
    this.#input = Object.freeze({read: input.read.bind(input), list: input.list.bind(input)})
    this.#signal = signal
  }

  async read(path: string) {
    this.#signal.throwIfAborted()
    const key = normalize(path)
    let reading = this.#files.get(key)
    if (!reading) {
      if (this.#files.size >= bundleLimits.values) throw new Error('Captured build input exceeds bundle limits')
      reading = this.#input.read(key, this.#signal).then(file => {
        const content = new Uint8Array(file.content)
        this.#bytes += content.byteLength
        if (this.#bytes > bundleLimits.bytes) throw new Error('Captured build input exceeds bundle limits')
        return {...file, content}
      })
      this.#files.set(key, reading)
    }
    const file = await reading
    return {...file, content: new Uint8Array(file.content)}
  }

  async directory(base: string): Promise<Uint8Array> {
    const budget = new DirectoryBudget()
    const visit = async (path: string, depth: number): Promise<DirectorySource> => {
      this.#signal.throwIfAborted()
      const children = [...await this.#input.list(path, this.#signal)].sort((a, b) => compare(a.name, b.name))
      this.#entries += children.length
      if (this.#entries > bundleLimits.values) throw new Error('Source discovery exceeds bundle entry limit')
      const captured: DirectorySource['children'][number][] = []
      for (const child of children) {
        directoryName(child.name)
        budget.enter(depth + 1)
        const file = join(path, child.name)
        if (child.type === 'directory') captured.push({name: child.name, value: await visit(file, depth + 1)})
        else {
          if (child.type !== 'file') throw new Error('Component program entries must be regular files or directories')
          const bytes = (await this.read(file)).content
          budget.file()
          captured.push({name: child.name, value: {type: 'file', executable: false, blob: Buffer.from(bytes).toString('base64')}})
        }
      }
      return {type: 'directory', children: captured}
    }
    return buildDirectory(await visit(base, 0))
  }

  async sources(base: string): Promise<readonly Source[]> {
    const sources: Source[] = []
    const visit = async (directory: string, depth: number): Promise<void> => {
      this.#signal.throwIfAborted()
      if (depth > 128) throw new Error('Source directory depth exceeds 128 levels')
      const children = [...await this.#input.list(directory, this.#signal)].sort((a, b) => compare(a.name, b.name))
      this.#entries += children.length
      if (this.#entries > bundleLimits.values) throw new Error('Source discovery exceeds bundle entry limit')
      // A nested project owns its own source namespace and must be imported.
      if (depth && children.some(entry => entry.name === 'package.yaml')) return
      for (const entry of children) {
        if (!entry.name || entry.name === '.' || entry.name === '..' || /[\\/\0]/.test(entry.name)) throw new Error('Invalid source directory entry')
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const file = join(directory, entry.name)
        if (entry.type === 'directory') { await visit(file, depth + 1); continue }
        if (!/\.(?:md|m?js)$/.test(entry.name)) continue
        if (entry.type !== 'file') throw new Error('Source entries must be regular files')
        const content = sourceText((await this.read(file)).content, file)
        if (entry.name.endsWith('.md')) {
          const header = frontmatter(content)
          if (!header) continue
          try {
            const metadata = readFrontmatter(header.yaml).value
            if (!isObject(metadata) || !Object.hasOwn(metadata, 'name')) continue
          } catch {
            // Compiler diagnostics preserve file labels and bounded error batches.
          }
        }
        sources.push({path: relative(base, file).replaceAll('\\', '/'), content})
      }
    }
    await visit(base, 0)
    return sources
  }
}

function sourceText(bytes: Uint8Array, path: string): string {
  try { return decodeUtf8(bytes) }
  catch { throw new Error(`${path}: expected UTF-8 source text`) }
}

export async function buildManifest(path: string, input: BuildInput, external: readonly string[] = [],
  signal: AbortSignal = new AbortController().signal, version?: string): Promise<Uint8Array> {
  const capture = new SourceCapture(input, signal), content = input.content?.bind(input)
  const built = new Map<string, Uint8Array>(), active = new Set<string>()
  const build = async (path: string): Promise<Uint8Array> => {
    path = normalize(path)
    if (active.has(path)) throw new Error(`Manifest import cycle: ${[...active, path].join(' -> ')}`)
    if (built.has(path)) return built.get(path)!
    if (active.size >= 128) throw new Error('Manifest import depth exceeds 128 levels')
    active.add(path)
    const manifest = readManifest(parseYaml(sourceText((await capture.read(path)).content, path), `Invalid manifest YAML: ${path}`))
    const base = dirname(path)
    const filePath = (path: string) => isAbsolute(path) ? normalize(path) : join(base, path)
    if (manifest.component) {
      if ('module' in manifest.component) throw new Error('Shipped component modules are linked by the trusted host distribution; standalone components require a captured program')
      const program = 'program' in manifest.component ? manifest.component.program : undefined
      const captured = program === undefined ? undefined : importBundle(await capture.directory(filePath(program)))
      const memory = captured?.memory ?? new Memory()
      const declaration = {...manifest.component, ...(captured ? {program: reference(captured.root)} : {})}
      const definition = memory.put({...declaration,
        ...(declaration.presentation ? {presentation: {...declaration.presentation, version: manifest.version}} : {}),
        implementation: captured ? 'host-module-v1' : 'component-v1'})
      const result = packageBundle(exportBundle(memory, definition), {name: manifest.name, version: manifest.version, ...(manifest.description === undefined ? {} : {description: manifest.description})})
      readComponentPackage(result)
      built.set(path, result)
      active.delete(path)
      return result
    }
    const sources = await capture.sources(base)
    const imports: BuildImport[] = []
    for (const item of manifest.imports ?? []) {
      const bundle = 'manifest' in item ? await build(filePath(item.manifest))
        : 'bundle' in item ? (await capture.read(filePath(item.bundle))).content
        : content ? await content(item.root) : (() => { throw new Error('Retained content imports require a connected machine') })()
      imports.push({name: item.name, bundle, ...(item.export === undefined ? {} : {export: item.export})})
    }
    const icons = []
    for (const {src, ...icon} of manifest.icons ?? []) {
      const bytes = (await capture.read(filePath(src))).content
      icons.push({...icon, src: `data:${iconType(bytes, src, icon.mimeType)};base64,${Buffer.from(bytes).toString('base64')}`})
    }
    const resources = []
    for (const resource of manifest.resources ?? []) resources.push({uri: resource.uri, mimeType: resource.mimeType,
      blob: Buffer.from((await capture.read(filePath(resource.path))).content).toString('base64')})
    signal.throwIfAborted()
    const entries = manifest.kind === 'agent' ? [manifest.entry!] : []
    const bytes = buildComposition(sources, null, [...new Set([...entries, ...manifest.exports ?? []])],
      [...new Set([...external, ...manifest.requires ?? []])], imports, resources, manifest.interfaces ?? [])
    if (entries.length) {
      const built = importBundle(bytes), composition = readComposition(ref => built.memory.get(ref), built.root)
      for (const entry of entries) if (!composition.exports.some(source => source.definition.name === entry && isRoutine(source))) {
        throw new Error(`Agent entry ${JSON.stringify(entry)} requires a callable local export`)
      }
    }
    const result = packageBundle(bytes, {name: manifest.name, version: manifest.version,
      ...(manifest.description === undefined ? {} : {description: manifest.description})}, manifest.kind === 'agent'
      ? {[manifest.name.split('/').at(-1)!]: {title: manifest.title!, description: manifest.description!, entry: manifest.entry!,
        ...(manifest.welcome === undefined ? {} : {welcome: manifest.welcome}), ...(icons.length ? {icons} : {})}} : undefined)
    built.set(path, result)
    active.delete(path)
    return result
  }
  if (version !== undefined && (await capture.read(path)).version !== version) throw new Error('Manifest version changed; read the current file before building')
  const result = await build(path)
  signal.throwIfAborted()
  return result
}

export const localBuildInput: BuildInput = {
  async read(path, signal) {
    signal.throwIfAborted()
    if (!(await lstat(path)).isFile()) throw new Error('Build input must be a regular file')
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = await file.stat()
      if (!before.isFile() || before.size > bundleLimits.bytes) throw new Error('Build file exceeds bundle limit')
      const content = Buffer.alloc(before.size + 1)
      let offset = 0
      while (offset < content.length) {
        signal.throwIfAborted()
        const {bytesRead} = await file.read(content, offset, content.length - offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      const after = await file.stat(), current = await lstat(path)
      if (offset !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
        || current.dev !== after.dev || current.ino !== after.ino) throw new Error('Build input changed during capture')
      return {content: content.subarray(0, offset)}
    } finally { await file.close() }
  },
  async list(path, signal) {
    signal.throwIfAborted()
    if (!(await lstat(path)).isDirectory()) throw new Error('Source must be a directory')
    return (await readdir(path, {withFileTypes: true})).map(entry => ({name: entry.name,
      type: entry.isFile() ? 'file' : entry.isDirectory() ? 'directory' : 'unsupported'}))
  },
}

export function buildFile(path: string, external: readonly string[] = [], signal?: AbortSignal): Promise<Uint8Array> {
  return buildManifest(resolve(path), localBuildInput, external, signal)
}
