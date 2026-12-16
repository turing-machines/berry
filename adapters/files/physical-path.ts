import {lstatSync, realpathSync} from 'node:fs'
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path'

// A new file inherits its physical parent. A dangling link is an existing
// filesystem entry whose destination cannot be established safely.
export function physicalPath(path: string): string {
  path = resolve(path)
  try {return realpathSync(path)}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path
      || lstatSync(path, {throwIfNoEntry: false})?.isSymbolicLink()) throw error
    return join(physicalPath(dirname(path)), basename(path))
  }
}

// Pin the location before lending filesystem access. A redirected alias must
// not move the database back into the directory the agent can edit.
export function externalStoragePath(workspace: string, path: string): string {
  if (!path || path === ':memory:') throw new Error('Durable storage requires a file')
  const storage = physicalPath(path), rel = relative(physicalPath(workspace), storage)
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
    throw new Error('Runtime storage must be outside the workspace')
  return storage
}
