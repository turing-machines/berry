import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import {prepareCachedDesktop, stageDesktopDelivery} from '../evals/windows/cache.ts'
import {writeDesktopManifest, inspectDesktop} from '../scripts/desktop-deploy.ts'

test('delivery reuses the exact native artifact without reading the remote payload; integrity remains mandatory', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-cache-delivery-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const source = join(root, 'source'), cache = join(root, 'cache')
  mkdirSync(join(source, 'resources/runtime/host/composition'), {recursive: true})
  writeFileSync(join(source, 'Berry.exe'), 'executable')
  writeFileSync(join(source, 'resources/app.asar'), 'application')
  writeFileSync(join(source, 'resources/runtime/host/composition/runtime-compatibility.ts'), 'reader')
  writeDesktopManifest(source)
  const first = stageDesktopDelivery(source, cache)
  assert.equal(first.reused, false)
  const expected = inspectDesktop(first.destination)
  // A valid native cache makes the foreign filesystem's payload irrelevant.
  rmSync(join(source, 'resources'), {recursive: true}); rmSync(join(source, 'Berry.exe'))
  const second = stageDesktopDelivery(source, cache)
  assert.equal(second.reused, true); assert.equal(second.destination, first.destination)
  assert.equal(inspectDesktop(second.destination), expected)
  writeFileSync(join(second.destination, 'Berry.exe'), 'corruption')
  assert.equal(stageDesktopDelivery(source, cache).reused, true)
  assert.throws(() => inspectDesktop(second.destination), /hash mismatch/, 'Cache selection never waives candidate verification')
  const manifest = join(source, '.berry-desktop-files.json')
  writeFileSync(manifest, JSON.stringify({...JSON.parse(readFileSync(manifest, 'utf8')), 'Berry.exe': '0'.repeat(64)}))
  assert.throws(() => stageDesktopDelivery(source, cache), /ENOENT|hash mismatch/, 'A changed artifact must not silently reuse another identity')
})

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
  writeFileSync(lease, JSON.stringify({resource: 'desktop-cache-use:' + second.identity + ':1234'}))
  assert.throws(() => prepareCachedDesktop(source, cache), /in use/)
  writeFileSync(lease, JSON.stringify({resource: 'desktop-cache-use:' + first.identity + ':5678'}))
  assert.deepEqual(prepareCachedDesktop(source, cache), second, 'Unrelated active artifacts do not block repair')
  rmSync(lease)
  assert.deepEqual(prepareCachedDesktop(source, cache), second)
  assert.equal(inspectDesktop(second.destination), inspectDesktop(source))
  assert.deepEqual(prepareCachedDesktop(source, cache), second, 'A verified hit does not publish another generation')
})
