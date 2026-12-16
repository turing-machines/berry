import {spawn} from 'node:child_process'
import {createHash, randomUUID} from 'node:crypto'
import {copyFile, cp, mkdir, readFile, realpath, rename, rm, stat} from 'node:fs/promises'
import {dirname, join, relative, resolve, sep} from 'node:path'
import type {RunnerEnvironment} from '../adapters/runners/contract.ts'
import {pythonExecutable} from '../adapters/runners/python.ts'
import {executable} from '../adapters/process/executable.ts'
import type {Logger} from '../utils/log.ts'
import type {OpenedPackage} from './package-store.ts'

async function fileBytes(path: string): Promise<Buffer | null> {
  try {return await readFile(path)}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function exists(path: string): Promise<boolean> {
  try {await stat(path); return true}
  catch {return false}
}

function localFileDependencies(lockBytes: Buffer): readonly string[] {
  try {
    const parsed = JSON.parse(lockBytes.toString('utf8')) as {packages?: Record<string, {resolved?: unknown}>}
    const found = new Set<string>()
    for (const pkg of Object.values(parsed.packages ?? {})) {
      if (typeof pkg?.resolved === 'string' && pkg.resolved.startsWith('file:')) {
        const rel = pkg.resolved.slice(5)
        if (rel && !rel.startsWith('/') && !rel.includes('..')) found.add(rel)
      }
    }
    return [...found].sort()
  } catch {return []}
}

async function copyConfined(rootDir: string, rel: string, stageDir: string): Promise<void> {
  const rootReal = await realpath(rootDir)
  const src = await realpath(resolve(rootReal, rel))
  if (src !== rootReal && !src.startsWith(rootReal + sep)) throw new Error(`Local dependency escapes package root: ${rel}`)
  const dst = join(stageDir, relative(rootReal, src))
  await mkdir(dirname(dst), {recursive: true})
  await cp(src, dst, {recursive: true})
}
function venvPython(venvDir: string): string {
  return process.platform === 'win32'
    ? join(venvDir, 'Scripts', 'python.exe')
    : join(venvDir, 'bin', 'python')
}

async function runChecked(command: string, args: readonly string[], cwd: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const child = spawn(command, [...args], {cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']})
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => {if (stderr.length < 32_768) stderr += chunk})
  const abort = () => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')}
  signal?.addEventListener('abort', abort, {once: true})
  try {
    const result = await new Promise<{code: number | null; sig: NodeJS.Signals | null; err?: Error}>(resolve => {
      child.once('error', err => resolve({code: null, sig: null, err}))
      child.once('close', (code, sig) => resolve({code, sig}))
    })
    if (result.err) throw result.err
    if (result.code !== 0) {
      throw new Error(`Dependency installation failed (${command} ${args.join(' ')}): ${stderr.trim() || result.sig || 'exit ' + result.code}`)
    }
  } finally {signal?.removeEventListener('abort', abort)}
}

// Single SSOT owner for package-scoped third-party dependency environments.
// Keeps canonical PackageStore archives platform-independent while giving JS/TS
// (package.json + package-lock.json) and Python (requirements.txt / .venv)
// packages isolated, content-addressed runtime dependency trees.
export class PackageEnvironment {
  readonly #dir: string
  readonly #inflight = new Map<string, Promise<string>>()
  readonly #log: Logger | undefined

  constructor(dir: string, log?: Logger) {
    this.#dir = dir
    this.#log = log?.scope('package-env')
  }

  async prepare(opened: OpenedPackage, signal?: AbortSignal): Promise<RunnerEnvironment | undefined> {
    signal?.throwIfAborted()
    let nodeModules: string | undefined
    let python: string | undefined

    if (opened.ref.kind === 'dir') {
      const localVenvPy = venvPython(join(opened.rootDir, '.venv'))
      if (await exists(localVenvPy)) python = localVenvPy
      // Local <rootDir>/node_modules is already inside rootReal read root.
    }

    if (!nodeModules) {
      const [pkgJson, pkgLock] = await Promise.all([
        fileBytes(join(opened.rootDir, 'package.json')),
        fileBytes(join(opened.rootDir, 'package-lock.json')),
      ])
      if (pkgJson && pkgLock && !(opened.ref.kind === 'dir' && await exists(join(opened.rootDir, 'node_modules')))) {
        const localDeps = localFileDependencies(pkgLock)
        const hash = createHash('sha256')
          .update(process.platform).update('\0').update(process.arch).update('\0')
          .update(process.versions.node.split('.')[0]!).update('\0')
          .update(pkgJson).update('\0').update(pkgLock)
        for (const rel of localDeps) {
          const bytes = await fileBytes(join(opened.rootDir, rel))
          hash.update('\0').update(rel).update('\0')
          if (bytes) hash.update(bytes)
        }
        const key = 'js-' + hash.digest('hex')
        nodeModules = await this.#ensure(key, async (stageDir, sig) => {
          await Promise.all([
            copyFile(join(opened.rootDir, 'package.json'), join(stageDir, 'package.json')),
            copyFile(join(opened.rootDir, 'package-lock.json'), join(stageDir, 'package-lock.json')),
            ...localDeps.map(rel => copyConfined(opened.rootDir, rel, stageDir)),
          ])
          const npm = process.env.npm_execpath
            ? [process.execPath, [process.env.npm_execpath, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline']] as const
            : [executable('npm') ?? 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline']] as const
          await runChecked(npm[0], npm[1], stageDir, sig)
        }, envDir => join(envDir, 'node_modules'), signal)
      }
    }

    if (!python) {
      const reqs = await fileBytes(join(opened.rootDir, 'requirements.txt'))
      if (reqs && reqs.toString('utf8').split(/\r?\n/).some(line => line.trim() && !line.trim().startsWith('#'))) {
        const pyBin = process.env.BERRY_PYTHON || pythonExecutable()
        const key = 'py-' + createHash('sha256')
          .update(process.platform).update('\0').update(process.arch).update('\0')
          .update(pyBin).update('\0').update(reqs).digest('hex')
        python = await this.#ensure(key, async (stageDir, sig) => {
          const venvDir = join(stageDir, 'venv')
          await runChecked(pyBin, ['-m', 'venv', venvDir], stageDir, sig)
          const py = venvPython(venvDir)
          await copyFile(join(opened.rootDir, 'requirements.txt'), join(stageDir, 'requirements.txt'))
          await runChecked(py, ['-m', 'pip', 'install', '--no-input', '--disable-pip-version-check', '-r', join(stageDir, 'requirements.txt')], stageDir, sig)
        }, envDir => venvPython(join(envDir, 'venv')), signal)
      }
    }

    if (!nodeModules && !python) return undefined
    return Object.freeze({...(nodeModules && {nodeModules}), ...(python && {python})})
  }

  async #ensure(
    key: string,
    build: (stageDir: string, signal?: AbortSignal) => Promise<void>,
    target: (envDir: string) => string,
    signal?: AbortSignal,
  ): Promise<string> {
    const finalDir = join(this.#dir, key)
    if (await exists(target(finalDir))) return target(finalDir)
    let pending = this.#inflight.get(key)
    if (!pending) {
      pending = (async () => {
        if (await exists(target(finalDir))) return target(finalDir)
        await mkdir(this.#dir, {recursive: true, mode: 0o700})
        const stageDir = join(this.#dir, `.stage-${key}-${randomUUID()}`)
        await mkdir(stageDir, {recursive: true, mode: 0o700})
        try {
          this.#log?.emit('info', 'package-env.install', {targetId: key})
          await build(stageDir, signal)
          try {await rename(stageDir, finalDir)}
          catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            if (code === 'EEXIST' || code === 'ENOTEMPTY') await rm(stageDir, {recursive: true, force: true})
            else throw error
          }
          return target(finalDir)
        } catch (error) {
          await rm(stageDir, {recursive: true, force: true}).catch(() => {})
          throw error
        }
      })().finally(() => {this.#inflight.delete(key)})
      this.#inflight.set(key, pending)
    }
    return pending
  }
}
