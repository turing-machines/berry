import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import {prepareCachedDesktop} from '../evals/windows/cache.ts'
import {writeDesktopManifest, inspectDesktop} from '../scripts/desktop-deploy.ts'

test('a cached desktop is used as it is, and a new build links its unchanged files and copies only the changed ones', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-cache-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const source = join(root, 'source'), cache = join(root, 'cache')
  const put = (name: string, value: string) => {
    mkdirSync(dirname(join(source, name)), {recursive: true}); writeFileSync(join(source, name), value)
  }
  put('Berry.exe', 'executable'); put('resources/app.asar', 'one')
  put('resources/runtime/host/composition/runtime-compatibility.ts', 'owner')
  put('missing.txt', 'restored'); put('retained.txt', 'same')
  writeDesktopManifest(source)
  const first = prepareCachedDesktop(source, cache)
  assert.equal(first.reused, false)
  assert.equal(inspectDesktop(first.destination), inspectDesktop(source))
  // A complete copy is known by its manifest; the build's files are not read again.
  rmSync(join(source, 'retained.txt'))
  assert.deepEqual(prepareCachedDesktop(source, cache), {...first, reused: true})
  put('retained.txt', 'same')
  // A new build reads only its changed files; the rest are links to the closest copy.
  rmSync(join(first.destination, 'missing.txt'))
  put('resources/app.asar', 'two'); writeDesktopManifest(source)
  const second = prepareCachedDesktop(source, cache)
  assert.equal(second.reused, false)
  assert.notEqual(second.identity, first.identity)
  assert.equal(inspectDesktop(second.destination), inspectDesktop(source))
  assert.equal(readFileSync(join(second.destination, 'missing.txt'), 'utf8'), 'restored', 'A donor file that is gone is copied from the build')
  assert.equal(statSync(join(first.destination, 'retained.txt')).ino, statSync(join(second.destination, 'retained.txt')).ino)
  assert.equal(readFileSync(join(first.destination, 'resources/app.asar'), 'utf8'), 'one', 'The earlier copy stays as it was')
  // A changed file whose bytes differ from the manifest is refused.
  put('resources/app.asar', 'three'); writeDesktopManifest(source); put('resources/app.asar', 'tampered')
  assert.throws(() => prepareCachedDesktop(source, cache), /hash mismatch/)
})
