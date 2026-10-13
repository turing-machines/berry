import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, cpSync, readFileSync, writeFileSync, rmSync, existsSync, realpathSync, symlinkSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {compose} from '../composition/compose.ts'
import {writeDesktopManifest} from '../scripts/desktop-deploy.ts'
import {address} from '../machine/memory/value.ts'

test('installer bootstrap has no dependency on worktree packages or generated UI', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-installer-bootstrap-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  mkdirSync(join(root, 'scripts')); mkdirSync(join(root, 'clients/desktop'), {recursive: true})
  writeFileSync(join(root, 'package.json'), '{"type":"module"}')
  for (const file of ['desktop-update.ts', 'desktop-deploy.ts', 'ui-catalogs.ts']) cpSync(join('scripts', file), join(root, 'scripts', file))
  cpSync('clients/desktop/deployment.ts', join(root, 'clients/desktop/deployment.ts'))
  const url = pathToFileURL(join(root, 'scripts/desktop-update.ts')).href
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `await import(${JSON.stringify(url)})`],
    {cwd: root, encoding: 'utf8', timeout: 10000})
  assert.equal(result.status, 0, result.stderr)
})

test('desktop update executes the staged reader, refuses a live or incompatible history, and retains data', async t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-desktop-update-')), source = join(root, 'source'), target = join(root, 'installed')
  t.after(() => rmSync(root, {recursive: true, force: true}))
  // The copied staged reader uses the test project's locked dependencies.
  // Keep this fixture-only link outside the verified distribution manifest.
  symlinkSync(realpathSync('node_modules'), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const host = join(source, 'resources/runtime/host'), state = join(root, 'machine.sqlite')
  mkdirSync(join(host, 'composition'), {recursive: true})
  for (const folder of ['machine', 'utils', 'adapters/stores', 'adapters/clock']) cpSync(folder, join(host, folder), {recursive: true})
  cpSync('composition/runtime-compatibility.ts', join(host, 'composition/runtime-compatibility.ts'))
  // This controlled distribution supplies no components; the machine below
  // selects none. The staged reader must still enforce the writer exclusion.
  writeFileSync(join(host, 'composition/distribution.ts'), 'export const distribution = {types: []}\n')
  writeFileSync(join(source, 'package.json'), '{"type":"module"}')
  writeFileSync(join(source, 'Berry.exe'), 'Controlled distribution executable')
  writeFileSync(join(source, 'resources/app.asar'), 'Controlled client application')
  writeDesktopManifest(source)
  const machine = await compose(state, [], 1)
  await machine.state!.set('user', 'document', 0, {text: 'Original account work'})
  const id = machine.id, revision = machine.revision
  const stopped = join(root, 'stopped')
  const retired = spawnSync(process.execPath, ['scripts/desktop-update.ts', source, target, state], {encoding: 'utf8', timeout: 20000})
  assert.notEqual(retired.status, 0); assert.match(retired.stderr, /Use npm run desktop/)
  assert.equal(existsSync(target), false, 'The retired entrypoint cannot install files')
  const code = `import {updateDesktop} from ${JSON.stringify(pathToFileURL(resolve('scripts/desktop-update.ts')).href)}
    import {writeFileSync} from 'node:fs'
    const [source, target, state, head, expected, raced] = process.argv.slice(2)
    console.log(JSON.stringify(await updateDesktop(source, target, state, () => {
      writeFileSync(${JSON.stringify(stopped)}, 'stopped')
      if (raced) writeFileSync(target + '/.berry-desktop-files.json', raced)
    }, head || undefined, expected || undefined)))`
  const caller = join(root, 'update.mjs'); writeFileSync(caller, code)
  const run = (head?: string, destination = target, data = state, expected?: string, raced?: string) => spawnSync(process.execPath,
    [caller, source, destination, data, head ?? '', expected ?? '', ...(raced ? [raced] : [])], {encoding: 'utf8', timeout: 20000})
  const executable = readFileSync(join(source, 'Berry.exe'))
  writeFileSync(join(source, 'Berry.exe'), 'corrupted candidate')
  const corrupted = run()
  assert.notEqual(corrupted.status, 0); assert.match(corrupted.stderr, /hash mismatch/)
  assert.equal(existsSync(stopped), false, 'Candidate corruption refuses before stopping the application')
  writeFileSync(join(source, 'Berry.exe'), executable)
  try {
    const live = run()
    assert.notEqual(live.status, 0)
    assert.match(live.stderr, /locked/)
    assert.equal(existsSync(target), false)
  } finally {await machine.close()}
  const before = readFileSync(state)
  const stale = run(address('different final head'))
  assert.notEqual(stale.status, 0); assert.match(stale.stderr, /machine changed/)
  assert.equal(existsSync(target), false)
  const fresh = join(root, 'fresh'), absent = join(root, 'not-created.sqlite')
  const installed = run(undefined, fresh, absent)
  assert.equal(installed.status, 0, installed.stderr)
  assert.equal(JSON.parse(installed.stdout).compatibility, null)
  assert.equal(existsSync(absent), false, 'Fresh installation creates no machine or compatibility claim')
  const accepted = run()
  assert.equal(accepted.status, 0, accepted.stderr)
  const receipt = JSON.parse(accepted.stdout)
  assert.equal(receipt.compatibility.update.machineId, id)
  assert.equal(receipt.compatibility.revision, revision)
  assert.equal(receipt.candidate, receipt.compatibility.candidate)
  assert.deepEqual(readFileSync(state), before)
  const previous = readFileSync(join(target, '.berry-desktop-files.json'))
  const identity = 'sha256:' + createHash('sha256').update(previous).digest('hex')
  rmSync(stopped)
  const changed = run(undefined, target, state, 'sha256:' + '0'.repeat(64))
  assert.notEqual(changed.status, 0); assert.match(changed.stderr, /Installed desktop changed/)
  assert.equal(existsSync(stopped), false, 'A superseded candidate cannot stop the current app')
  const racingManifest = JSON.stringify({...JSON.parse(previous.toString()), 'concurrent.txt': '1'.repeat(64)})
  const raced = run(undefined, target, state, identity, racingManifest)
  assert.notEqual(raced.status, 0); assert.match(raced.stderr, /Installed desktop changed/)
  assert.equal(readFileSync(join(target, '.berry-desktop-files.json'), 'utf8'), racingManifest)
  assert.deepEqual(readFileSync(state), before)
  // Restore only this disposable test installation; user installations are
  // never rolled back to satisfy a candidate's predecessor assertion.
  writeFileSync(join(target, '.berry-desktop-files.json'), previous)
  assert.equal(run(undefined, target, state, identity).status, 0)
  writeFileSync(join(host, 'composition/runtime-compatibility.ts'), 'throw new Error("This staged reader refuses the retained representation")\n')
  writeDesktopManifest(source)
  const refused = run()
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /This staged reader refuses/)
  assert.deepEqual(readFileSync(join(target, '.berry-desktop-files.json')), previous)
  assert.deepEqual(readFileSync(state), before)
})
