import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm, symlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {cpSync} from 'node:fs'
import {assembleDesktop, desktopShellFingerprint} from '../scripts/desktop-assemble.ts'
import {desktopManifest} from '../clients/desktop/deployment.ts'
import {DesktopSession} from '../evals/windows/session.ts'

test('desktop catalog observations join explicit initialization and stop on cancellation without starting work', async () => {
  const controller = new AbortController(), original = {machineId: 'same-machine'}, observed: AbortSignal[] = []
  const session = {signal: controller.signal, api: {async info(signal: AbortSignal) {
    observed.push(signal)
    return observed.length === 1 ? {...original, initializing: true} : original
  }}} as unknown as DesktopSession
  assert.deepEqual(await DesktopSession.prototype.ready.call(session), original)
  assert.deepEqual(observed, [controller.signal, controller.signal])
  const stopped = new AbortController(), reason = new Error('Stop this original observation')
  let reads = 0
  const cancelling = {signal: stopped.signal, api: {async info() {
    reads++; stopped.abort(reason); return {...original, initializing: true}
  }}} as unknown as DesktopSession
  await assert.rejects(DesktopSession.prototype.ready.call(cancelling), error => error === reason)
  assert.equal(reads, 1)
})

test('the shell dependency boundary excludes backend changes and retains renderer, host and packaging inputs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shell-inputs-'))
  const moved = root + '-moved'
  t.after(async () => {await rm(root, {recursive: true, force: true}); await rm(moved, {recursive: true, force: true})})
  const put = async (path: string, content: string) => {await mkdir(join(root, path, '..'), {recursive: true}); await writeFile(join(root, path), content)}
  await put('clients/desktop/runtime/server.ts', 'original backend')
  await put('clients/app/dist/index.html', 'original renderer')
  await put('clients/desktop/main.mjs', 'original host')
  await put('node_modules/@berry/cloud-client/package.json', JSON.stringify({name: '@berry/cloud-client', exports: {'./machines': './machines.js'}}))
  await put('node_modules/@berry/cloud-client/machines.js', 'original selected SDK')
  const original = desktopShellFingerprint(root)
  cpSync(root, moved, {recursive: true})
  assert.equal(desktopShellFingerprint(moved), original, 'Relocation never changes the identity of identical selected SDK bytes')
  await put('node_modules/@berry/cloud-client/machines.js', 'changed selected SDK')
  assert.notEqual(desktopShellFingerprint(root), original)
  await put('node_modules/@berry/cloud-client/machines.js', 'original selected SDK')
  await put('clients/desktop/runtime/server.ts', 'changed backend')
  assert.equal(desktopShellFingerprint(root), original)
  for (const path of ['clients/app/dist/index.html', 'clients/desktop/main.mjs', 'scripts/desktop-build.ts', 'clients/desktop/package.json']) {
    await put(path, path.endsWith('package.json') ? '{"name":"changed-shell"}' : 'changed shell input')
    assert.notEqual(desktopShellFingerprint(root), original, path)
    if (path === 'clients/app/dist/index.html') await put(path, 'original renderer')
    else if (path === 'clients/desktop/main.mjs') await put(path, 'original host')
    else await rm(join(root, path))
  }
})

test('final assembly retains the original shell and includes only the current complete backend under a verified manifest', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-desktop-assembly-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const shell = join(root, 'shell'), runtime = join(root, 'runtime'), destination = join(root, 'release')
  await mkdir(join(shell, 'resources'), {recursive: true}); await mkdir(runtime)
  await writeFile(join(shell, 'Berry.exe'), 'original executable')
  await writeFile(join(shell, 'resources/app.asar'), 'original application')
  await writeFile(join(runtime, 'target.json'), '{"platform":"win32","arch":"x64"}')
  await writeFile(join(runtime, 'server.ts'), 'first backend')
  await writeFile(join(runtime, 'obsolete.ts'), 'retired backend file')
  await assembleDesktop(shell, runtime, destination)
  const first = await readFile(join(destination, desktopManifest), 'utf8')
  await rm(join(runtime, 'obsolete.ts'))
  await writeFile(join(runtime, 'server.ts'), 'second backend')
  await assembleDesktop(shell, runtime, destination)
  const second = await readFile(join(destination, desktopManifest), 'utf8')
  assert.notEqual(second, first)
  for (const [path, hash] of Object.entries(JSON.parse(second)))
    assert.equal(createHash('sha256').update(await readFile(join(destination, path))).digest('hex'), hash)
  assert.equal(await readFile(join(destination, 'resources/runtime/server.ts'), 'utf8'), 'second backend')
  await assert.rejects(readFile(join(destination, 'resources/runtime/obsolete.ts')), {code: 'ENOENT'})
  assert.equal(await readFile(join(destination, 'resources/app.asar'), 'utf8'), 'original application')
  await writeFile(join(destination, 'resources/app.asar'), 'edited candidate')
  assert.equal(await readFile(join(shell, 'resources/app.asar'), 'utf8'), 'original application', 'No writable hardlink to the cached shell')
})

test('incomplete or linked assembly inputs refuse without replacing the prior complete distribution', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-desktop-assembly-refusal-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const shell = join(root, 'shell'), runtime = join(root, 'runtime'), destination = join(root, 'release')
  await mkdir(join(shell, 'resources'), {recursive: true}); await mkdir(runtime); await mkdir(destination)
  await writeFile(join(shell, 'Berry.exe'), 'executable'); await writeFile(join(shell, 'resources/app.asar'), 'application')
  await writeFile(join(destination, 'retained'), 'prior complete distribution')
  await assert.rejects(assembleDesktop(shell, runtime, destination), {code: 'ENOENT'})
  await writeFile(join(runtime, 'target.json'), '{}')
  await symlink(join(shell, 'resources/app.asar'), join(runtime, 'linked'))
  await assert.rejects(assembleDesktop(shell, runtime, destination), /symbolic links/)
  assert.equal(await readFile(join(destination, 'retained'), 'utf8'), 'prior complete distribution')
  await assert.rejects(assembleDesktop(shell, runtime, shell), /paths must be separate/)
})
