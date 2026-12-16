import {copyFile, mkdir, mkdtempDisposable, readFile, stat, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, dirname, join, resolve} from 'node:path'
import {publishFile} from '../adapters/files/publish.ts'
import {openLocalRuntime} from '../host/local-runtime.ts'
import {defaultArchivePath, manifestFilename, manifestForSingleFile} from '../host/package-manifest.ts'
import {PackageStore, type PackedPackage} from '../host/package-store.ts'
import type {Logger} from '../utils/log.ts'
import {argumentValue} from './arguments.ts'
import {fileUploads, localAttachment} from './attachments.ts'

function sourcePath(raw: string) {return resolve(raw.split('#', 1)[0]!)}

async function sourceDirectory(raw: string, scratch: string) {
  const path = sourcePath(raw)
  if ((await stat(path)).isDirectory()) return path
  if (basename(path) === manifestFilename) return dirname(path)
  const {manifest} = manifestForSingleFile(raw)
  const staged = join(scratch, 'source')
  await mkdir(staged)
  await copyFile(path, join(staged, basename(path)))
  await writeFile(join(staged, manifestFilename), JSON.stringify(manifest))
  return staged
}

export async function packSourceClosure(
  path: string, signal: AbortSignal, log?: Logger, lifetime?: AsyncDisposableStack,
): Promise<readonly Omit<PackedPackage, 'entries'>[]> {
  // A local terminal UI may still be reading the unpacked package after admission.
  await using local = lifetime ? null : new AsyncDisposableStack()
  const scratch = (lifetime ?? local!).use(await mkdtempDisposable(join(tmpdir(), 'berry-pack-')))
  const store = new PackageStore(scratch.path, undefined, log)
  if (path.endsWith('.tgz') && (await stat(path)).isFile()) {
    const bytes = await readFile(path, {signal})
    const {sha256, manifest} = await store.put(bytes, signal)
    const {rootDir} = await store.open({kind: 'digest', sha256}, signal)
    return [{bytes, sha256, manifest, rootDir}]
  }
  return await store.packClosure(await sourceDirectory(path, scratch.path), signal)
}

export async function runSource(
  command: string,
  path: string,
  options: ReadonlyMap<string, string>,
  signal: AbortSignal,
  log: Logger | undefined,
): Promise<void> {
  const json = options.has('--json')

  if (command === 'check' || command === 'build') {
    const packed = (await packSourceClosure(path, signal, log)).at(-1)!
    let file: string | undefined
    if (command === 'build') {
      const explicit = options.get('--output')
      const rawPath = sourcePath(path)
      const baseDir = (await stat(resolve(rawPath))).isDirectory() ? rawPath : dirname(rawPath)
      file = explicit ?? defaultArchivePath(baseDir, packed.manifest)
      if (explicit === undefined) await mkdir(dirname(file), {recursive: true})
      await publishFile(file, packed.bytes, explicit === undefined ? 'replace' : 'create', signal)
    }
    console.log(json ? JSON.stringify({name: packed.manifest.name, main: packed.manifest.main, sha256: packed.sha256, file}) : file ? 'Packed ' + file : 'Valid: ' + path)
    return
  }

  const files = await fileUploads(options, signal)
  const input = await argumentValue(options, '--input', signal) ?? null
  await using scratch = await mkdtempDisposable(join(tmpdir(), 'berry-run-'))
  const stateDir = scratch.path
  const source = await sourceDirectory(path, stateDir)
  const local = await openLocalRuntime({
    id: 'local-direct',
    stateDir,
    database: join(stateDir, 'history.sqlite'),
    workspace: process.cwd(),
    sessions: 4,
    ...(log && {log}),
  }, signal)
  try {
    const session = await local.host.startPackageSession({kind: 'dir', path: source}, input, {
      signal, ...(files.length && {files: files.map(localAttachment)}),
    })
    const outcome = await session.wait()
    if (outcome.status === 'completed') {
      console.log(json || typeof outcome.value !== 'string' ? JSON.stringify(outcome.value) : outcome.value)
    } else {
      console.error(JSON.stringify(outcome))
      process.exitCode = 1
    }
  } finally {await local.close()}
}
