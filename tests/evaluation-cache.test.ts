import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import {prepareCachedDesktop} from '../evals/windows/cache.ts'
import {writeDesktopManifest, inspectDesktop} from '../scripts/desktop-deploy.ts'

test('desktop cache recovers missing/changed files, retains verified donors and refuses replacement while a trial owns it', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-cache-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const source = join(root, 'source'), cache = join(root, 'cache')
  const put = (name: string, value: string) => {
    mkdirSync(dirname(join(source, name)), {recursive: true}); writeFileSync(join(source, name), value)
  }
  put('Berry.exe', 'executable'); put('resources/app.asar', 'one')
  put('resources/runtime/host/composition/runtime-compatibility.ts', 'owner')
  put('missing.txt', ''); put('changed.txt', 'good'); put('retained.txt', 'same')
  writeDesktopManifest(source)
  const first = prepareCachedDesktop(source, cache)
  rmSync(join(first.destination, 'missing.txt'))
  writeFileSync(join(first.destination, 'changed.txt'), 'evil')
  put('resources/app.asar', 'two'); writeDesktopManifest(source)
  const second = prepareCachedDesktop(source, cache)
  assert.equal(inspectDesktop(second.destination), inspectDesktop(source))
  assert.equal(readFileSync(join(second.destination, 'missing.txt'), 'utf8'), '')
  assert.equal(readFileSync(join(second.destination, 'changed.txt'), 'utf8'), 'good')
  assert.equal(statSync(join(first.destination, 'retained.txt')).ino, statSync(join(second.destination, 'retained.txt')).ino)
  assert.equal(readFileSync(join(first.destination, 'changed.txt'), 'utf8'), 'evil', 'Another cache remains untouched')
  rmSync(join(second.destination, 'missing.txt'))
  const lease = join(cache, 'berry-eval-lease-windows-desktop.json')
  writeFileSync(lease, '{}')
  assert.throws(() => prepareCachedDesktop(source, cache), /in use/)
  rmSync(lease)
  assert.deepEqual(prepareCachedDesktop(source, cache), second)
  assert.equal(inspectDesktop(second.destination), inspectDesktop(source))
  assert.deepEqual(prepareCachedDesktop(source, cache), second, 'A verified hit does not publish another generation')
})
