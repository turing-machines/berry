import {stat} from 'node:fs/promises'
import {resolve} from 'node:path'
import {isDigest} from '../runtime/memory/reference.ts'
import {packageTarget, splitTarget} from './package-manifest.ts'
import type {PackageRegistry} from './package-registry.ts'
import type {OpenedPackage, PackageLoader, PackageRef} from './package-store.ts'

export type ResolverOptions = Readonly<{
  loader: PackageLoader
  registry?: PackageRegistry
  imports: Readonly<Record<string, string>>
}>

type ResolvedTarget = Readonly<{
  pkg: OpenedPackage
  target: string
  name: string
  entry?: string
}>

// Pure, lexically-scoped package target resolver (SSOT):
//   1. Local relative file (`./...`) or declared entry key inside the current package
//   2. Host/kernel operation descriptor (for Markdown `tools:` advertisement)
//   3. Explicitly declared dependency (`<dep>` or `<dep>/<entry>`) — zero ambient registry visibility
export class SessionResolver {
  readonly #options: ResolverOptions
  readonly #opened = new Map<string, OpenedPackage>()

  constructor(options: ResolverOptions) {
    this.#options = options
  }

  async openDependency(depName: string, pkg: OpenedPackage, signal?: AbortSignal): Promise<OpenedPackage | undefined> {
    const spec = pkg.manifest.dependencies?.[depName]
    if (spec === undefined) return undefined
    let ref: PackageRef
    if (spec === '*') {
      const digest = this.#options.registry?.resolve(depName)
      if (!digest) throw new Error(`Dependency package "${depName}" is not installed in PackageRegistry.`)
      ref = {kind: 'digest', sha256: digest}
    } else if (isDigest(spec)) {
      ref = {kind: 'digest', sha256: spec}
    } else {
      if (pkg.ref.kind !== 'dir') {
        throw new Error(`Stored package cannot resolve path dependency "${depName}": "${spec}".`)
      }
      const localPath = resolve(pkg.rootDir, spec)
      let isDir = false
      try {isDir = (await stat(localPath)).isDirectory()} catch {}
      if (!isDir) throw new Error(`Dependency package "${depName}" not found at "${spec}".`)
      ref = {kind: 'dir', path: localPath}
    }
    if (ref.kind !== 'digest') return this.#options.loader.open(ref, signal)
    let opened = this.#opened.get(ref.sha256)
    if (!opened) {
      opened = await this.#options.loader.open(ref, signal)
      this.#opened.set(ref.sha256, opened)
    }
    return opened
  }

  async #tryLocalTarget(specifier: string, pkg: OpenedPackage): Promise<ResolvedTarget | undefined> {
    if (pkg.manifest.entries && Object.hasOwn(pkg.manifest.entries, specifier)) {
      const entryTarget = pkg.manifest.entries[specifier]!
      return {pkg, target: entryTarget, name: specifier, entry: specifier}
    }
    if (!specifier.startsWith('./')) return undefined
    const parsed = splitTarget(specifier.slice(2))
    try {
      if (!(await stat(resolve(pkg.rootDir, parsed.file))).isFile()) return undefined
    } catch {return undefined}
    const name = parsed.exportName === 'default'
      ? parsed.file.replace(/\.[^.]+$/, '').split('/').at(-1)!
      : parsed.exportName
    const target = parsed.exportName === 'default' ? parsed.file : `${parsed.file}#${parsed.exportName}`
    return {pkg, target, name}
  }

  #splitDependency(raw: string, deps?: Readonly<Record<string, string>>): {pkgName: string; entryName?: string} | undefined {
    if (!deps) return undefined
    if (Object.hasOwn(deps, raw)) return {pkgName: raw}
    const slash = raw.lastIndexOf('/')
    if (slash > 0) {
      const pkgName = raw.slice(0, slash)
      if (Object.hasOwn(deps, pkgName)) return {pkgName, entryName: raw.slice(slash + 1)}
    }
    return undefined
  }

  async *tools(specifiers: readonly string[], pkg: OpenedPackage, signal: AbortSignal):
    AsyncGenerator<{specifier: string; resolved?: ResolvedTarget; id?: string}> {
    for (const raw of specifiers) {
      signal.throwIfAborted()
      const local = await this.#tryLocalTarget(raw, pkg)
      if (local) {yield {specifier: raw, resolved: local}; continue}
      if (Object.hasOwn(this.#options.imports, raw)) {yield {specifier: raw, id: raw}; continue}

      const dep = this.#splitDependency(raw, pkg.manifest.dependencies)
      const opened = dep && await this.openDependency(dep.pkgName, pkg, signal)
      if (!dep || !opened) throw new Error(`Unknown tool or package target: ${raw}`)
      const entries = opened.manifest.entries
      if (dep.entryName) {
        const target = packageTarget(opened.manifest, dep.entryName)
        yield {specifier: raw, id: dep.entryName, resolved: {pkg: opened, target, name: dep.entryName, entry: dep.entryName}}
      } else if (entries) {
        for (const [name, target] of Object.entries(entries)) {
          yield {specifier: dep.pkgName + '/' + name, id: name, resolved: {pkg: opened, target, name, entry: name}}
        }
      } else if (opened.manifest.main) {
        yield {specifier: raw, resolved: {pkg: opened, target: opened.manifest.main, name: dep.pkgName}}
      }
    }
  }
}
