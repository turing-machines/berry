import {execFileSync} from 'node:child_process'
import {copyFile, readFile, mkdir, writeFile, lstat, realpath, stat, symlink, readdir} from 'node:fs/promises'
import {basename, dirname, join, sep} from 'node:path'
import {sourcePath, type Snapshot} from './source.ts'
import {digest, writeJson} from './evidence.ts'
import {assertDependencies} from '../scripts/dependencies.ts'
import {uiOutputs} from '../scripts/ui-outputs.ts'
import {sourceFiles} from '../scripts/source-files.ts'

export async function verifySource(source: Snapshot): Promise<void> {
  if (digest(JSON.stringify(source.files)) !== source.hash) throw new Error('Invalid prepared source identity')
  for (const [name, hash] of Object.entries(source.files)) {
    sourcePath(source.directory, name)
    if (digest(await readFile(join(source.directory, name))) !== hash) throw new Error('Prepared source changed: ' + name)
  }
}

export async function snapshot(root: string, destination: string): Promise<Snapshot> {
  const previous: Snapshot | undefined = await readFile(join(root, 'snapshot.json'), 'utf8').then(JSON.parse)
    .catch(error => {if (error.code !== 'ENOENT') throw error})
  const names = sourceFiles(root, undefined, true)
  const projects = new Map<string, string>()
  const localLinks = new Set<string>(), sourceRoot = await realpath(root)
  // Source captures must never freeze old installed bytes under a newer lock.
  for (const name of names) {
    if (basename(name) !== 'package-lock.json') continue
    const project = dirname(name) === '.' ? '' : dirname(name), modules = join(root, project, 'node_modules')
    if (!await lstat(modules).catch(error => {if (error.code !== 'ENOENT') throw error})) continue
    await assertDependencies(root, [project])
    projects.set(project, await realpath(modules))
    const lock = JSON.parse(await readFile(join(root, name), 'utf8')) as {packages: Record<string, {link?: boolean; resolved?: string}>}
    for (const entry of Object.values(lock.packages)) if (entry.link && entry.resolved
      && await realpath(join(root, project, entry.resolved)) === sourceRoot) localLinks.add(join(project, entry.resolved))
  }
  names.push(...uiOutputs(root))
  const files: Record<string, string> = {}
  const sourceLinks = new Map<string, string>()
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim()
  const uncommitted = execFileSync('git', ['status', '--porcelain=v1', '-z', '--no-renames'], {cwd: root, encoding: 'utf8'}).split('\0').filter(Boolean).map(entry => entry.slice(3))
  const directories = new Set<string>()
  const prepareDirectory = async (path: string) => {
    if (directories.has(path)) return
    await mkdir(path, {recursive: true})
    directories.add(path)
  }
  await prepareDirectory(destination)
  for (const name of [...new Set(names)].sort()) {
    // This file describes the capture, not its subject. A nested capture must
    // not hash predecessor metadata that it will replace with its own receipt.
    if (name === 'snapshot.json') continue
    // Secrets and user runtimes never belong in a runnable source snapshot.
    if (['berry', 'cloud'].some(path => name === path || name.startsWith(path + '/'))
      || /(^|\/)(\.env(?:\..*)?|node_modules|\.git)(\/|$)/.test(name) || /\.(?:sqlite|db|pem|key)$/.test(name)) continue
    const path = join(root, name)
    const info = await lstat(path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error })
    if (!info) continue
    if (info.isSymbolicLink() && localLinks.has(name)) continue
    const output = join(destination, name)
    await prepareDirectory(dirname(output))
    if (info.isSymbolicLink()) {
      sourceLinks.set(name, sourcePath(sourceRoot, await realpath(path)))
      files[name] = ''
      continue
    }
    if (!info.isFile()) throw new Error('Source snapshot requires ordinary files: ' + name)
    const bytes = await readFile(path)
    files[name] = digest(bytes)
    await writeFile(output, bytes, {mode: info.mode & 0o777})
  }
  // Materialize a linked source file from bytes already admitted to this
  // snapshot. Following a host link while copying could disclose excluded files.
  for (const [name, target] of sourceLinks) {
    if (!Object.hasOwn(files, target) || !files[target]) throw new Error('Source link target was not captured: ' + name)
    await copyFile(join(destination, target), join(destination, name))
    files[name] = files[target]!
  }
  // Runtime dependencies are shared read-only by convention; their lockfiles
  // are pinned above. Installing dependencies during trials is unsupported.
  const dependencies: Record<string, {root: string; links: string[]}> = {}
  for (const [directory, source] of projects) {
    await prepareDirectory(join(destination, directory))
    const target = join(destination, directory, 'node_modules')
    const installed = previous ? previous.dependencies[directory]!.root : source
    const links = new Set<string>()
    const retain = (path: string) => {
      if (path !== installed && !path.startsWith(installed + sep)) links.add(path)
    }
    const members: {name: string; path: string; type: 'file' | 'junction'}[] = []
    for (const entry of await readdir(source, {withFileTypes: true})) {
      const packagePath = join(source, entry.name)
      const linked = entry.isSymbolicLink(), physical = linked ? await realpath(packagePath) : packagePath
      const scope = entry.name.startsWith('@') && (!linked || physical === join(installed, entry.name))
      const info = linked && (scope || process.platform === 'win32') ? await stat(physical) : entry
      if (linked && physical !== sourceRoot) retain(physical)
      if (scope && info.isDirectory()) for (const scoped of await readdir(physical, {withFileTypes: true}))
        if (scoped.isSymbolicLink()) retain(await realpath(join(physical, scoped.name)))
      members.push({name: entry.name, path: physical, type: info.isFile() ? 'file' : 'junction'})
    }
    // A trial can see the captured source and the installed packages. An
    // intermediate capture is outside that boundary, even on the same host.
    if (members.some(member => member.path === sourceRoot)) {
      await mkdir(target)
      for (const member of members) await symlink(member.path === sourceRoot ? destination : member.path, join(target, member.name), member.type)
    } else await symlink(source, target, 'junction')
    dependencies[directory] = {root: installed, links: [...links]}
  }
  for (const name of localLinks) await symlink(destination, join(destination, name), 'junction')
  const result = {directory: destination, hash: digest(JSON.stringify(files)), commit, uncommitted, files, dependencies}
  await writeJson(join(destination, 'snapshot.json'), result)
  return result
}
