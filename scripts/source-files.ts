import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {existsSync} from 'node:fs'

export const clientPresentation = (path: string) => path.startsWith('berry-ui/shared/')

const components = ['berry-ui']
const repositorySource = (path: string) => !/^(berry|berry-cloud|cloud|runtime-old)(\/|$)/.test(path)
const git = (root: string, args: readonly string[]) => execFileSync('git', args, {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024})

export function publicCheckoutFiles(root: string): string[] {
  return git(root, ['ls-files', '--recurse-submodules', '-z']).split('\0').filter(Boolean)
}
function records(root: string, revision?: string, paths: readonly string[] = []) {
  const args = revision ? ['ls-tree', '-r', '-z', revision] : ['ls-files', '--stage', '-z']
  return git(root, [...args, '--', ...paths]).split('\0').filter(Boolean).map(value => {
    // The first tab ends Git's header. All subsequent bytes belong to the path.
    const tab = value.indexOf('\t'), fields = value.slice(0, tab).split(' ')
    return {path: value.slice(tab + 1), mode: fields[0]!, revision: fields[revision ? 2 : 1]!}
  })
}

export function sourceFiles(root: string, revision?: string, untracked = false): string[] {
  const entries = records(root, revision)
  const files = entries.filter(entry => entry.mode !== '160000').map(entry => entry.path)
  const linked = entries.filter(entry => entry.mode === '160000' && components.includes(entry.path) && existsSync(join(root, entry.path, '.git')))
  for (const entry of linked) files.push(...records(join(root, entry.path), revision ? entry.revision : undefined)
    .filter(file => file.mode !== '160000').map(file => entry.path + '/' + file.path))
  if (untracked) for (const directory of ['', ...linked.map(entry => entry.path)])
    files.push(...git(join(root, directory), ['ls-files', '-z', '--others', '--exclude-standard']).split('\0').filter(path => path && !path.endsWith('/'))
      .map(path => directory ? directory + '/' + path : path))
  return [...new Set(files.filter(repositorySource))]
}

export function sourceText(root: string, revision: string, path: string): string {
  const linked = records(root, revision, components).find(entry => entry.mode === '160000' && components.includes(entry.path) && path.startsWith(entry.path + '/'))
  return linked ? git(join(root, linked.path), ['show', linked.revision + ':' + path.slice(linked.path.length + 1)]) : git(root, ['show', revision + ':' + path])
}

export function sourceChanges(root: string, revision: string): string[] {
  const files = git(root, ['diff', '--no-renames', '--name-only', '-z', revision]).split('\0').filter(Boolean)
  const previous = records(root, revision, components)
  for (const linked of records(root, undefined, components).filter(entry => entry.mode === '160000' && components.includes(entry.path))) {
    if (!existsSync(join(root, linked.path, '.git'))) continue
    const before = previous.find(entry => entry.path === linked.path && entry.mode === '160000')
    files.push(...git(join(root, linked.path), ['diff', '--no-renames', '--name-only', '-z', before?.revision ?? linked.revision])
      .split('\0').filter(Boolean).map(path => linked.path + '/' + path))
  }
  return files.filter(path => !components.includes(path) && repositorySource(path))
}
