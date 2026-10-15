import {execFileSync} from 'node:child_process'
import {readFile, mkdir, writeFile, lstat, realpath, symlink, readdir} from 'node:fs/promises'
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path'
import {digest, writeJson} from './evidence.ts'

// `uncommitted` lists the files that differed from `commit` when the source was
// captured; captures made before it was recorded do not say.
export type Snapshot = Readonly<{directory: string; hash: string; commit: string; uncommitted?: readonly string[]; files: Readonly<Record<string, string>>; dependencies?: readonly string[]}>

const generated = (name: string) => /^adapters\/json-render\/dist\/(catalog\.json|client\.js|style\.css|stream\.js|stream\.d\.ts|licenses\.txt)$/.test(name)
  || /^clients\/app\/src\/generated\/diagram-(runtime|assets)\.ts$/.test(name)
  || /^clients\/app\/public\/diagram-runtime-[a-f0-9]{64}\.js$/.test(name)
const generatedPaths = ['catalog.json', 'client.js', 'style.css', 'stream.js', 'stream.d.ts', 'licenses.txt'].map(name => 'adapters/json-render/dist/' + name)
  .concat(['clients/app/src/generated/diagram-runtime.ts', 'clients/app/src/generated/diagram-assets.ts'])
async function generatedFiles(root: string) {
  return [...generatedPaths, ...(await readdir(join(root, 'clients/app/public')).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return [] as string[]
  })).map(name => 'clients/app/public/' + name).filter(generated)]
}

// Preparation may replace only declared generated outputs, before the source
// becomes a qualification subject. Keep the input receipt beside the sealed
// snapshot; never repair a source identity after checks or trials have run.
export async function sealGeneratedSource(captured: Snapshot): Promise<Snapshot> {
  const files: Record<string, string> = {}
  for (const [name, expected] of Object.entries(captured.files)) {
    if (generated(name)) continue
    if (digest(await readFile(join(captured.directory, name))) !== expected) throw new Error('Non-generated source changed during preparation: ' + name)
    files[name] = expected
  }
  for (const name of await generatedFiles(captured.directory)) files[name] = digest(await readFile(join(captured.directory, name)))
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  const result = {...captured, files: sorted, hash: digest(JSON.stringify(sorted))}
  await writeJson(join(captured.directory, 'snapshot.json'), result)
  return result
}

export async function verifySource(source: Snapshot): Promise<void> {
  for (const [name, hash] of Object.entries(source.files)) {
    sourcePath(source.directory, name)
    if (digest(await readFile(join(source.directory, name))) !== hash) throw new Error('Prepared source changed: ' + name)
  }
  if (digest(JSON.stringify(source.files)) !== source.hash) throw new Error('Invalid prepared source identity')
}

export async function snapshot(root: string, destination: string): Promise<Snapshot> {
  const names = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {cwd: root, encoding: 'utf8'}).split('\0').filter(Boolean)
  // Only the public Cloud client is part of this subject; its declared parser
  // dependency is captured by the parent dependency closure.
  // Server code, private deployment material and other gitlinks stay outside it.
  const gitlinks = execFileSync('git', ['ls-files', '--stage', '-z'], {cwd: root, encoding: 'utf8'}).split('\0')
    .filter(record => record.startsWith('160000 ')).map(record => record.slice(record.indexOf('\t') + 1))
  names.push(...await generatedFiles(root))
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8').catch(error => {if (error.code === 'ENOENT') return '{}'; throw error}))
  const cloudClient = typeof manifest.dependencies?.['@berry/cloud-client'] === 'string'
  const clientSource = cloudClient ? await realpath(join(root, 'node_modules/@berry/cloud-client')) : undefined
  const clientFiles = clientSource ? (await readdir(clientSource, {withFileTypes: true})).map(entry => {
    if (!entry.isFile() || !/^(?:[a-z][a-z-]*\.(?:js|d\.ts)|package\.json|README\.md)$/.test(entry.name))
      throw new Error('Public Cloud client snapshot requires reviewed ordinary package files: ' + entry.name)
    return 'cloud/client/' + entry.name
  }) : []
  names.push(...clientFiles)
  const files: Record<string, string> = {}
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim()
  const uncommitted = execFileSync('git', ['status', '--porcelain=v1', '-z', '--no-renames'], {cwd: root, encoding: 'utf8'}).split('\0').filter(Boolean).map(entry => entry.slice(3))
  await mkdir(destination, {recursive: true})
  for (const name of [...new Set(names)].sort()) {
    // This file describes the capture, not its subject. A nested capture must
    // not hash predecessor metadata that it will replace with its own receipt.
    if (name === 'snapshot.json') continue
    // Secrets and user machines never belong in a runnable source snapshot.
    if (!clientFiles.includes(name) && ['berry', 'cloud', ...gitlinks].some(path => name === path || name.startsWith(path + '/'))
      || /(^|\/)(\.env(?:\..*)?|node_modules|\.git)(\/|$)/.test(name) || /\.(?:sqlite|db|pem|key)$/.test(name)) continue
    const path = clientFiles.includes(name) ? join(clientSource!, basename(name)) : join(root, name)
    const info = await lstat(path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error })
    if (!info) {if (clientFiles.includes(name)) throw new Error('Missing public Cloud client: ' + name); continue}
    if (!info.isFile()) throw new Error('Source snapshot requires ordinary files: ' + name)
    const bytes = await readFile(path)
    files[name] = digest(bytes)
    await mkdir(dirname(join(destination, name)), {recursive: true})
    await writeFile(join(destination, name), bytes, {mode: info.mode & 0o777})
  }
  // Runtime dependencies are shared read-only by convention; their lockfiles
  // are pinned above. Installing dependencies during trials is unsupported.
  const dependencies: string[] = []
  for (const directory of ['', 'clients/app', 'clients/ui-kit', 'components/acp/bridges']) {
    const path = join(root, directory, 'node_modules')
    if (await lstat(path).catch(() => undefined)) {
      await mkdir(join(destination, directory), {recursive: true})
      const source = await realpath(path), target = join(destination, directory, 'node_modules')
      dependencies.push(source)
      // A qualified source can itself be a snapshot with package symlinks.
      // Landlock needs their actual read-only targets, not just the overlay.
      for (const entry of await readdir(source, {withFileTypes: true})) {
        const packagePath = join(source, entry.name)
        if (entry.isSymbolicLink()) dependencies.push(await realpath(packagePath))
        else if (entry.isDirectory() && entry.name.startsWith('@')) for (const scoped of await readdir(packagePath, {withFileTypes:true}))
          if (scoped.isSymbolicLink()) dependencies.push(await realpath(join(packagePath, scoped.name)))
      }
      if (!directory && cloudClient) {
        // An ordinary workspace link would follow mutable source outside the
        // trial. Overlay this one package with its captured bytes instead.
        await mkdir(join(target, '@berry'), {recursive: true})
        // A capture can itself contain an overlay. Link its real dependency
        // targets, which the isolated worker mounts, not hidden intermediate
        // overlays from an earlier capture.
        for (const name of await readdir(source)) if (name !== '@berry') await symlink(await realpath(join(source, name)), join(target, name), 'junction')
        for (const name of await readdir(join(source, '@berry')).catch(() => [])) if (name !== 'cloud-client') await symlink(await realpath(join(source, '@berry', name)), join(target, '@berry', name), 'junction')
        await symlink(join(destination, 'cloud/client'), join(target, '@berry/cloud-client'), 'junction')
      } else await symlink(source, target, 'junction')
    }
  }
  const result = {directory: destination, hash: digest(JSON.stringify(files)), commit, uncommitted, files, dependencies: [...new Set(dependencies)]}
  await writeJson(join(destination, 'snapshot.json'), result)
  return result
}

export function sourcePath(root: string, path: string): string {
  const local = relative(resolve(root), resolve(root, path))
  if (!local || local === '..' || local.startsWith('..' + sep) || isAbsolute(local)) throw new Error('Path must belong to the source snapshot')
  return local.split(sep).join('/')
}
