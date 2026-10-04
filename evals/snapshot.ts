import {execFileSync} from 'node:child_process'
import {readFile, mkdir, writeFile, lstat, realpath, symlink} from 'node:fs/promises'
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path'
import {digest, writeJson} from './evidence.ts'

export type Snapshot = Readonly<{directory: string; hash: string; commit: string; files: Readonly<Record<string, string>>}>

export async function snapshot(root: string, destination: string): Promise<Snapshot> {
  const names = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {cwd: root, encoding: 'utf8'}).split('\0').filter(Boolean)
  // Gitlinks are independent repositories, not ordinary source files. Private
  // cloud code and the legacy tree are outside this evaluator's subject.
  const gitlinks = execFileSync('git', ['ls-files', '--stage', '-z'], {cwd: root, encoding: 'utf8'}).split('\0')
    .filter(record => record.startsWith('160000 ')).map(record => record.slice(record.indexOf('\t') + 1))
  for (const name of ['catalog.json', 'client.js', 'style.css', 'stream.js', 'stream.d.ts']) names.push('adapters/json-render/dist/' + name)
  const files: Record<string, string> = {}
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim()
  await mkdir(destination, {recursive: true})
  for (const name of [...new Set(names)].sort()) {
    // Secrets and user machines never belong in a runnable source snapshot.
    if (['berry', 'cloud', ...gitlinks].some(path => name === path || name.startsWith(path + '/'))
      || /(^|\/)(\.env(?:\..*)?|node_modules|\.git)(\/|$)/.test(name) || /\.(?:sqlite|db|pem|key)$/.test(name)) continue
    const path = join(root, name)
    const info = await lstat(path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error })
    if (!info) continue
    if (!info.isFile()) throw new Error('Source snapshot requires ordinary files: ' + name)
    const bytes = await readFile(path)
    files[name] = digest(bytes)
    await mkdir(dirname(join(destination, name)), {recursive: true})
    await writeFile(join(destination, name), bytes, {mode: info.mode & 0o777})
  }
  // Runtime dependencies are shared read-only by convention; their lockfiles
  // are pinned above. Installing dependencies during trials is unsupported.
  for (const directory of ['', 'clients/app', 'clients/ui-kit']) {
    const path = join(root, directory, 'node_modules')
    if (await lstat(path).catch(() => undefined)) {
      await mkdir(join(destination, directory), {recursive: true})
      await symlink(await realpath(path), join(destination, directory, 'node_modules'), 'junction')
    }
  }
  const result = {directory: destination, hash: digest(JSON.stringify(files)), commit, files}
  await writeJson(join(destination, 'snapshot.json'), result)
  return result
}

export function sourcePath(root: string, path: string): string {
  const local = relative(resolve(root), resolve(root, path))
  if (!local || local === '..' || local.startsWith('..' + sep) || isAbsolute(local)) throw new Error('Path must belong to the source snapshot')
  return local.split(sep).join('/')
}
