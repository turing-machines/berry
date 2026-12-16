import {realpath} from 'node:fs/promises'
import {extname, posix, resolve, sep} from 'node:path'
import type {Executor} from '../../runtime/control/executor.ts'
import type {Operation} from '../../runtime/linking/contract.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {ModelKind} from '../../runtime/models/kind.ts'

export type {Executor, Operation}

export type TargetReference = Readonly<{
  file: string
  exportName: string
}>

export type PackageModelSlot = Readonly<{
  kind?: ModelKind
  provider?: string
  model?: string
  config?: Readonly<Record<string, Value>>
  description?: string
}>

export type PackageManifest = Readonly<{
  name?: string
  main?: string
  entries?: Readonly<Record<string, string>>
  dependencies?: Readonly<Record<string, string>>
  models?: Readonly<Record<string, PackageModelSlot>>
  runner?: string
  description?: string
  ui?: string
}>

export type RunnerEnvironment = Readonly<{
  readRoots?: readonly string[]
  nodeModules?: string
  python?: string
}>

// Single SSOT contract for every Runner (built-in adapter or UNIX #! package runner):
// turns a package file target into its Operation contract and native kernel Executor.
export interface Runner {
  readonly name: string
  describe?(rootDir: string, file: string, exports: readonly string[], signal?: AbortSignal, env?: RunnerEnvironment): Promise<readonly Operation[]>
  executor(rootDir: string, target: string, signal?: AbortSignal, env?: RunnerEnvironment): Promise<Executor>
}

const exportNamePattern = /^[A-Za-z_$][A-Za-z0-9_$]*$/

export function normalizeRelativePath(raw: unknown, label = 'path'): string {
  if (typeof raw !== 'string' || !raw || raw.includes('\0') || raw.includes('\\') || posix.isAbsolute(raw)) {
    throw new Error(`Invalid package ${label}: ${String(raw)}`)
  }
  const normalized = posix.normalize(raw)
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || posix.isAbsolute(normalized)) {
    throw new Error(`Invalid package ${label} (escapes package root): ${raw}`)
  }
  return normalized
}

export function splitTarget(raw: string, label = 'target'): TargetReference {
  const hash = raw.indexOf('#')
  const filePart = hash === -1 ? raw : raw.slice(0, hash)
  const exportPart = hash === -1 ? 'default' : raw.slice(hash + 1)
  if (!exportPart || (exportPart !== 'default' && !exportNamePattern.test(exportPart))) {
    throw new Error(`Invalid export name in ${label}: ${raw}`)
  }
  return Object.freeze({file: normalizeRelativePath(filePart, label), exportName: exportPart})
}

export async function confinePath(rootDir: string, relativePath: string): Promise<string> {
  const rootReal = await realpath(rootDir)
  const candidate = resolve(rootReal, normalizeRelativePath(relativePath))
  const targetReal = await realpath(candidate)
  if (targetReal !== rootReal && !targetReal.startsWith(rootReal + sep)) {
    throw new Error(`Path escapes package root: ${relativePath}`)
  }
  return targetReal
}

export function defaultRunnerForFile(target: string): string {
  const ext = extname(splitTarget(target).file).toLowerCase()
  if (ext === '.md') return 'md-v1'
  if (ext === '.mjs' || ext === '.js' || ext === '.cjs' || ext === '.ts' || ext === '.mts') return 'js'
  if (ext === '.py') return 'python'
  throw new Error(`No default runner for "${target}". Set "runner" in berry.json to a runner package name.`)
}
