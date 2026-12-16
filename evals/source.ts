import {isAbsolute, relative, resolve, sep} from 'node:path'

// `uncommitted` lists the files that differed from `commit` when the source was
// captured; captures made before it was recorded do not say.
export type Snapshot = Readonly<{directory: string; hash: string; commit?: string; uncommitted?: readonly string[]; files: Readonly<Record<string, string>>
  dependencies: Readonly<Record<string, Readonly<{root: string; links: readonly string[]}>>>}>

export function sourcePath(root: string, path: string): string {
  const local = relative(resolve(root), resolve(root, path))
  if (!local || local === '..' || local.startsWith('..' + sep) || isAbsolute(local)) throw new Error('Path must belong to the source snapshot')
  return local.split(sep).join('/')
}
