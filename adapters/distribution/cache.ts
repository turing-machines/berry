import {lstat, readdir, rm} from 'node:fs/promises'
import {basename, join} from 'node:path'

// Call under the cache owner's writer fence. References (running, prepared,
// acquiring and recovery) belong to that owner; unreferenced entries are garbage.
// Publication precedes collection, so a failed acquisition cannot retire the
// last verified candidate. Links are unlinked, never followed into user data.
export async function collectPackages(directory: string, retained: readonly string[]) {
  const started = performance.now()
  if (retained.some(name => !name || basename(name) !== name || name === '.' || name === '..'))
    throw new Error('Package retention requires directory entry names')
  let removed = 0, deferred = 0
  const root = await lstat(directory).catch(error => {if (error.code !== 'ENOENT') throw error})
  if (root) {
    if (!root.isDirectory() || root.isSymbolicLink()) throw new Error('Package cache requires an owned directory')
    const keep = new Set(retained)
    for (const name of await readdir(directory)) if (!keep.has(name)) {
      try {await rm(join(directory, name), {recursive: true, force: true}); removed++}
      catch (error) {
        // A terminating native process can still hold a file. The next check
        // retries collection; it must not revoke a verified candidate.
        if (!['EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        deferred++
      }
    }
  }
  return {removed, deferred, durationMs: performance.now() - started}
}
