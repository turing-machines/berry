import {createHash, randomUUID} from 'node:crypto'
import {readFileSync, mkdirSync, existsSync, renameSync, rmSync, readdirSync, linkSync, writeFileSync,
  statSync, lstatSync, openSync, readSync, closeSync} from 'node:fs'
import {join, dirname} from 'node:path'
import {deployDesktop, inspectDesktop} from '../../scripts/desktop-deploy.ts'

const receipt = '.berry-desktop-files.json'
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

// The caller holds windows-cache.ps1's preparation/cleanup lock. Cache files
// are disposable: only verified bytes may seed a new immutable distribution.
export function prepareCachedDesktop(source: string, root: string) {
  const bytes = readFileSync(join(source, receipt)), identity = hash(bytes)
  const files = JSON.parse(bytes.toString('utf8')) as Record<string, string>
  const builds = join(root, 'desktop'), destination = join(builds, identity)
  if (existsSync(destination)) {
    if (lstatSync(destination).isSymbolicLink()) throw new Error('Desktop cache cannot be a symbolic link')
    try {
      if (inspectDesktop(destination) === 'sha256:' + identity) return {identity, destination}
    } catch {}
    // Never replace an artifact a retained trial may still reopen. A failure
    // stays visible; it cannot authorize stopping that trial or its processes.
    if (readdirSync(root).some(name => /^berry-eval-lease-.*\.json$/.test(name)))
      throw new Error('Damaged desktop cache is in use; wait for the existing evaluation to release it')
  }
  const temporary = destination + '.' + randomUUID()
  try {
    const candidates = existsSync(builds) ? readdirSync(builds).filter(name => /^[a-f0-9]{64}$/.test(name)
      && !lstatSync(join(builds, name)).isSymbolicLink() && existsSync(join(builds, name, receipt)))
      .sort((a, b) => statSync(join(builds, b)).mtimeMs - statSync(join(builds, a)).mtimeMs).slice(0, 32) : []
    const previous = candidates.flatMap(name => {
      try {
        const bytes = readFileSync(join(builds, name, receipt))
        if (hash(bytes) !== name) return []
        const old = JSON.parse(bytes.toString('utf8')) as Record<string, string>
        return [{name, old, matches: Object.entries(files).filter(([file, digest]) => old[file] === digest).length}]
      } catch {return []}
    }).sort((a, b) => b.matches - a.matches)[0]
    mkdirSync(temporary, {recursive: true})
    if (previous) {
      const reused: Record<string, string> = {}, buffer = Buffer.allocUnsafe(1024 * 1024)
      for (const [file, expected] of Object.entries(files)) {
        if (previous.old[file] !== expected) continue
        if (file.includes('\\') || file.includes(':') || file.split('/').some(part => !part || part === '.' || part === '..'))
          throw new Error('Invalid cached desktop path')
        let current = join(builds, previous.name)
        try {
          for (const part of file.split('/')) {
            current = join(current, part)
            if (lstatSync(current).isSymbolicLink()) throw new Error('Cached desktop cannot contain links')
          }
          const fd = openSync(current, 'r'), digest = createHash('sha256')
          try {for (;;) {const n = readSync(fd, buffer); if (!n) break; digest.update(buffer.subarray(0, n))}}
          finally {closeSync(fd)}
          if (digest.digest('hex') !== expected) continue
          const target = join(temporary, file)
          mkdirSync(dirname(target), {recursive: true}); linkSync(current, target)
          reused[file] = expected
        } catch (error) {
          // A donor held by Windows may be readable but not linkable. It is a
          // cache miss; deployment below copies and verifies the build's bytes.
          if (!['ENOENT', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        }
      }
      writeFileSync(join(temporary, receipt), JSON.stringify(reused))
    }
    // Missing/corrupt donor files are ordinary cache misses. The existing
    // deployment owner copies and verifies exactly those bytes from the build.
    deployDesktop(source, temporary)
    if (existsSync(destination)) {
      const trash = join(root, 'desktop-trash')
      mkdirSync(trash, {recursive: true})
      renameSync(destination, join(trash, identity + '.' + randomUUID().replaceAll('-', '')))
    }
    renameSync(temporary, destination)
    return {identity, destination}
  } finally {rmSync(temporary, {recursive: true, force: true})}
}
