import { lstat, readdir, open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { buildComposition, readComposition, type BuildImport } from '../native/build.ts'
import { isRoutine } from '../native/definition.ts'
import { importBundle } from '../machine/memory/bundle.ts'
import type { Source } from '../native/compile.ts'
import { readFrontmatter } from '../native/references.ts'
import { bundleLimits } from '../machine/memory/bundle.ts'
import { readInterfaces, type InterfaceOffer } from '../machine/interfaces.ts'
import { immutable } from '../machine/memory/value.ts'
import { packageBundle, readPackageMetadata, readAgents, type AgentDeclarations, type PackageMetadata } from '../machine/package.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import { compare } from '../utils/string.ts'
import { parseYaml } from '../utils/yaml.ts'
import type { Workspace } from '../adapters/workspace/workspace.ts'

export type Manifest = Readonly<{
  agents?: AgentDeclarations
  requires?: readonly string[]
  exports?: readonly string[]
  imports?: readonly (Readonly<{name: string; export?: string}> & (
    Readonly<{manifest: string}> | Readonly<{bundle: string}> | Readonly<{root: string}>))[]
  resources?: readonly Readonly<{uri: string; mimeType: string; path: string}>[]
  interfaces?: readonly InterfaceOffer[]
  package?: PackageMetadata
}>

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

export function readManifest(value: unknown): Manifest {
  if (!isObject(value) || !hasKeys(value, [], ['agents', 'requires', 'exports', 'imports', 'resources', 'interfaces', 'package']))
    throw new Error('Invalid manifest: expected agents, exports, imports, resources, interfaces or package. Declare public agents with title, description and entry; routine metadata never creates a launcher.')
  if (value.agents !== undefined) {
    const agents = readAgents(value.agents)
    if (Object.values(agents).some(agent => !agent.description.trim())) throw new Error('Manifest agents require a meaningful description')
    if (value.package === undefined) throw new Error('A manifest declaring agents requires package name and version')
  }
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
  if (value.package !== undefined) readPackageMetadata(value.package)
  return immutable(value) as Manifest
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

  async sources(base: string): Promise<readonly Source[]> {
    const sources: Source[] = []
    const visit = async (directory: string, depth: number): Promise<void> => {
      this.#signal.throwIfAborted()
      if (depth > 128) throw new Error('Source directory depth exceeds 128 levels')
      const children = [...await this.#input.list(directory, this.#signal)].sort((a, b) => compare(a.name, b.name))
      this.#entries += children.length
      if (this.#entries > bundleLimits.values) throw new Error('Source discovery exceeds bundle entry limit')
      // A nested project owns its own source namespace and must be imported.
      if (depth && children.some(entry => entry.name === 'manifest.yaml')) return
      for (const entry of children) {
        if (!entry.name || entry.name === '.' || entry.name === '..' || /[\\/\0]/.test(entry.name)) throw new Error('Invalid source directory entry')
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const file = join(directory, entry.name)
        if (entry.type === 'directory') { await visit(file, depth + 1); continue }
        if (!/\.(?:md|m?js)$/.test(entry.name)) continue
        if (entry.type !== 'file') throw new Error('Source entries must be regular files')
        const content = sourceText((await this.read(file)).content, file)
        if (entry.name.endsWith('.md')) {
          const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)
          if (!header) continue
          try {
            const metadata = readFrontmatter(header[1]!).value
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
  try { return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes) }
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
    const sources = await capture.sources(base)
    const imports: BuildImport[] = []
    for (const item of manifest.imports ?? []) {
      const bundle = 'manifest' in item ? await build(filePath(item.manifest))
        : 'bundle' in item ? (await capture.read(filePath(item.bundle))).content
        : content ? await content(item.root) : (() => { throw new Error('Retained content imports require a connected machine') })()
      imports.push({name: item.name, bundle, ...(item.export === undefined ? {} : {export: item.export})})
    }
    const resources = []
    for (const resource of manifest.resources ?? []) resources.push({uri: resource.uri, mimeType: resource.mimeType,
      blob: Buffer.from((await capture.read(filePath(resource.path))).content).toString('base64')})
    signal.throwIfAborted()
    const entries = Object.values(manifest.agents ?? {}).map(agent => agent.entry)
    const bytes = buildComposition(sources, null, [...new Set([...entries, ...manifest.exports ?? []])],
      [...new Set([...external, ...manifest.requires ?? []])], imports, resources, manifest.interfaces ?? [])
    if (entries.length) {
      const built = importBundle(bytes), composition = readComposition(ref => built.memory.get(ref), built.root)
      for (const entry of entries) if (!composition.exports.some(source => source.definition.name === entry && isRoutine(source))) {
        throw new Error(`Agent entry ${JSON.stringify(entry)} requires a callable local export`)
      }
    }
    const result = manifest.package === undefined ? bytes : packageBundle(bytes, manifest.package, manifest.agents)
    built.set(path, result)
    active.delete(path)
    return result
  }
  if (version !== undefined && (await capture.read(path)).version !== version) throw new Error('Manifest version changed; read the current file before building')
  return build(path)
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
