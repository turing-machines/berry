import {createHash, randomUUID} from 'node:crypto'
import {readFileSync, mkdirSync, existsSync, renameSync, rmSync, readdirSync, linkSync, writeFileSync, utimesSync} from 'node:fs'
import {join, dirname, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {deployDesktop} from '../../scripts/desktop-deploy.ts'

const receipt = '.berry-desktop-files.json'
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

// A build's Windows copy is written once, under the identity of its file
// manifest, and published by one rename, so a complete copy is known by its
// manifest alone and is used without reading it again. A new build starts from
// the cached copy that shares the most files: those are hard-linked by the
// manifests, and only the changed files are read from the build and copied.
// That is all that crosses from WSL. Delivery verifies the whole candidate
// itself before installing it. Retention follows use, so a copy is touched
// whenever it is prepared.
export function prepareCachedDesktop(source: string, root: string) {
  const bytes = readFileSync(join(source, receipt)), identity = hash(bytes)
  const builds = join(root, 'desktop'), destination = join(builds, identity)
  const used = (reused: boolean) => {utimesSync(destination, new Date(), new Date()); return {identity, destination, reused}}
  if (existsSync(join(destination, receipt)) && readFileSync(join(destination, receipt)).equals(bytes)) return used(true)
  const files = JSON.parse(bytes.toString('utf8')) as Record<string, string>
  const temporary = destination + '.' + randomUUID()
  try {
    const donor = (existsSync(builds) ? readdirSync(builds) : []).filter(name => /^[a-f0-9]{64}$/.test(name) && existsSync(join(builds, name, receipt)))
      .map(name => {
        const held = JSON.parse(readFileSync(join(builds, name, receipt), 'utf8')) as Record<string, string>
        return {name, shared: Object.keys(files).filter(file => held[file] === files[file])}
      }).sort((a, b) => b.shared.length - a.shared.length)[0]
    mkdirSync(temporary, {recursive: true})
    if (donor) {
      const linked: Record<string, string> = {}, made = new Set<string>()
      for (const file of donor.shared) {
        if (/[\\:]/.test(file) || file.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid desktop path: ' + file)
        const target = join(temporary, file)
        if (!made.has(dirname(target))) {mkdirSync(dirname(target), {recursive: true}); made.add(dirname(target))}
        // A donor file that is gone or held by Windows is copied from the build instead.
        try {linkSync(join(builds, donor.name, file), target); linked[file] = files[file]!}
        catch (error) {if (!['ENOENT', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error}
      }
      writeFileSync(join(temporary, receipt), JSON.stringify(linked))
    }
    deployDesktop(source, temporary)
    if (existsSync(destination)) {
      const trash = join(root, 'desktop-trash')
      mkdirSync(trash, {recursive: true})
      renameSync(destination, join(trash, identity + '.' + randomUUID().replaceAll('-', '')))
    }
    renameSync(temporary, destination)
    return used(false)
  } finally {rmSync(temporary, {recursive: true, force: true})}
}

// Invoked under windows-cache.ps1's existing preparation/cleanup lock. A cache
// miss uses the same donor/copy owner as evaluations, without Playwright setup.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'win32' || !process.argv[2]) throw new Error('Desktop delivery staging requires Windows and a source directory')
  console.log(JSON.stringify(prepareCachedDesktop(process.argv[2], join(tmpdir(), 'berry-evaluations'))))
}
