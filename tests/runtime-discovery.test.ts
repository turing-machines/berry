import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm, symlink, chmod} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {discoverRuntimes, inspectRuntime, type RuntimeProfile} from '../components/acp/discovery.ts'

const profile: RuntimeProfile = {id: 'controlled', title: 'Controlled runtime', commands: {[process.platform]: ['controlled']}, args: ['acp']}
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'berry-discovery-')), workspace = join(root, 'workspace'), bin = join(root, 'bin')
  t.after(() => rm(root, {recursive: true, force: true}))
  await mkdir(workspace); await mkdir(bin)
  const sentinel = join(root, 'executed'), command = join(bin, 'controlled')
  const bytes = '#!/bin/sh\necho unexpected > "' + sentinel + '"\n'
  await writeFile(command, bytes, {mode: 0o700})
  return {root, workspace, bin, sentinel, command, bytes,
    scope: {platform: process.platform, paths: [bin], workspace}, signal: new AbortController().signal}
}

test('passive detection and explicit byte inspection never run the candidate', async t => {
  const f = await fixture(t), result = await discoverRuntimes([profile], f.scope, f.signal)
  assert.equal(result.candidates.length, 1)
  assert.equal(result.incomplete, false)
  const candidate = result.candidates[0]!
  assert.equal(candidate.path, f.command)
  assert.deepEqual(candidate.args, ['acp'])
  const review = await inspectRuntime(candidate, f.scope, [profile], f.signal)
  assert.equal(review.integrity, 'sha256:' + createHash('sha256').update(f.bytes).digest('hex'))
  assert.deepEqual(review.candidate, candidate)
  await assert.rejects(readFile(f.sentinel), {code: 'ENOENT'})
  await writeFile(f.command, f.bytes + '# changed\n')
  await assert.rejects(inspectRuntime(candidate, f.scope, [profile], f.signal), /changed/)
  await assert.rejects(readFile(f.sentinel), {code: 'ENOENT'})
})

test('automatic discovery excludes relative paths and workspace executables, including physical aliases', async t => {
  const f = await fixture(t)
  const local = join(f.workspace, 'bin'), alias = join(f.root, 'alias')
  await mkdir(local); await writeFile(join(local, 'controlled'), f.bytes, {mode: 0o700})
  await symlink(local, alias, 'junction')
  const outside = join(f.root, 'outside'); await mkdir(outside)
  await symlink(join(local, 'controlled'), join(outside, 'controlled'))
  const observed = await discoverRuntimes([profile], {...f.scope, paths: ['', '.', 'bin', local, alias, outside, f.bin, f.bin]}, f.signal)
  assert.deepEqual(observed.candidates.map(item => item.path), [f.command])
  await assert.rejects(readFile(f.sentinel), {code: 'ENOENT'})
})

test('aliases remain distinct observations and a changed selected link cannot be silently adopted', async t => {
  const f = await fixture(t), alias = join(f.root, 'alias'), second = join(f.root, 'second')
  await mkdir(alias); await mkdir(second)
  await writeFile(join(second, 'controlled'), f.bytes + '# second\n', {mode: 0o700})
  await symlink(f.command, join(alias, 'controlled'))
  const scope = {...f.scope, paths: [f.bin, alias, second]}
  const observed = await discoverRuntimes([profile], scope, f.signal)
  assert.equal(observed.candidates.length, 3)
  assert.equal(new Set(observed.candidates.map(item => item.id)).size, 3)
  const linked = observed.candidates.find(item => item.link)!
  assert.equal(linked.resolved, f.command)
  await rm(linked.path); await symlink(join(second, 'controlled'), linked.path)
  await assert.rejects(inspectRuntime(linked, scope, [profile], f.signal), /changed/)
})

test('bounded discovery refuses unsupported scopes and honors cancellation before filesystem observation', async t => {
  const f = await fixture(t), paths: string[] = []
  for (let i = 0; i < 35; i++) {
    const directory = join(f.root, String(i)); await mkdir(directory)
    await writeFile(join(directory, 'controlled'), f.bytes, {mode: 0o700}); paths.push(directory)
  }
  const observed = await discoverRuntimes([profile], {...f.scope, paths}, f.signal)
  assert.equal(observed.candidates.length, 32); assert.equal(observed.incomplete, true)
  await assert.rejects(discoverRuntimes([profile], {...f.scope, platform: 'another-host'}, f.signal), /execution scope/)
  await assert.rejects(discoverRuntimes([{...profile, commands: {[process.platform]: ['../controlled']}}], f.scope, f.signal), /command/)
  await assert.rejects(discoverRuntimes([profile], {...f.scope, workspace: 'relative'}, f.signal), /absolute/)
  await assert.rejects(discoverRuntimes([profile], {...f.scope, workspace: join(f.root, 'missing')}, AbortSignal.abort(new Error('Stopped'))), /Stopped/)
  if (process.platform !== 'win32') {
    await chmod(f.command, 0o600)
    assert.equal((await discoverRuntimes([profile], f.scope, f.signal)).candidates.length, 0)
  }
})
