import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm, symlink, chmod, utimes, stat} from 'node:fs/promises'
import {setTimeout} from 'node:timers/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {discoverRuntimes, inspectRuntime, sameInstallation, type RuntimeCandidate, type RuntimeProfile} from '../adapters/discovery/executables.ts'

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
  for (let i = 0; i < 130; i++) {
    const directory = join(f.root, String(i)); await mkdir(directory)
    await writeFile(join(directory, 'controlled'), f.bytes, {mode: 0o700}); paths.push(directory)
  }
  const observed = await discoverRuntimes([profile], {...f.scope, paths}, f.signal)
  assert.equal(observed.candidates.length, 128); assert.equal(observed.incomplete, true)
  await assert.rejects(discoverRuntimes([profile], {...f.scope, platform: 'another-host'}, f.signal), /execution scope/)
  await assert.rejects(discoverRuntimes([{...profile, commands: {[process.platform]: ['../controlled']}}], f.scope, f.signal), /command/)
  await assert.rejects(discoverRuntimes([profile], {...f.scope, workspace: 'relative'}, f.signal), /absolute/)
  await assert.rejects(discoverRuntimes([profile], {...f.scope, workspace: join(f.root, 'missing')}, AbortSignal.abort(new Error('Stopped'))), /Stopped/)
  if (process.platform !== 'win32') {
    await chmod(f.command, 0o600)
    assert.equal((await discoverRuntimes([profile], f.scope, f.signal)).candidates.length, 0)
  }
})

test('discovery captures validated profiles and search scope before yielding', async t => {
  const f = await fixture(t), local = join(f.workspace, 'controlled')
  await writeFile(local, f.bytes, {mode: 0o700})
  const mutable = structuredClone(profile), scope = {...f.scope, paths: [f.bin]}
  const commands = mutable.commands[process.platform] as string[], args = mutable.args as string[]
  const pending = discoverRuntimes([mutable], scope, f.signal)
  // Mutation after admission must neither change launch arguments nor replace
  // a validated basename with traversal into a workspace-owned entrypoint.
  commands[0] = '../workspace/controlled'
  args[0] = '--changed'
  scope.workspace = f.bin
  scope.paths[0] = f.workspace
  const observed = await pending
  assert.deepEqual(observed.candidates.map(item => ({path: item.path, args: item.args})), [{path: f.command, args: ['acp']}])
  await assert.rejects(readFile(f.sentinel), {code: 'ENOENT'})
})

test('byte review retains the selected candidate even if its caller changes the input object', async t => {
  const f = await fixture(t), second = join(f.root, 'second')
  await mkdir(second); await writeFile(join(second, 'controlled'), f.bytes + '# second\n', {mode: 0o700})
  const scope = {...f.scope, paths: [f.bin, second]}
  const {candidates} = await discoverRuntimes([profile], scope, f.signal)
  const selected = structuredClone(candidates[0]!), pending = inspectRuntime(selected, scope, [profile], f.signal)
  Object.assign(selected, candidates[1])
  assert.deepEqual((await pending).candidate, candidates[0])
  await assert.rejects(readFile(f.sentinel), {code: 'ENOENT'})
})

test('unreadable locations keep absence unknown without hiding successfully observed candidates', async t => {
  const f = await fixture(t), loop = join(f.root, 'loop')
  await symlink(loop, loop, 'junction')
  const scope = {...f.scope, paths: [loop, f.bin]}
  const observed = await discoverRuntimes([profile], scope, f.signal)
  assert.equal(observed.incomplete, true)
  assert.equal(observed.inaccessible, 1)
  assert.deepEqual(observed.candidates.map(item => item.path), [f.command])
  // An unrelated inaccessible directory does not invalidate exact positive evidence.
  assert.equal((await inspectRuntime(observed.candidates[0]!, scope, [profile], f.signal)).candidate.path, f.command)
  const missing = await discoverRuntimes([profile], {...f.scope, paths: [join(f.root, 'absent')]}, f.signal)
  assert.deepEqual(missing, {candidates: [], incomplete: false, inaccessible: 0})
})

test('restoring file size and modification time does not restore a reviewed observation', async t => {
  const f = await fixture(t)
  await utimes(f.command, 0, 0)
  const {candidates} = await discoverRuntimes([profile], f.scope, f.signal)
  const before = await stat(f.command, {bigint: true})
  // A metadata observation is not byte attestation. Exercise an actually
  // changed timestamp rather than assuming sub-millisecond filesystem ticks.
  await setTimeout(100)
  await writeFile(f.command, f.bytes.replace('unexpected', 'substitute'))
  await utimes(f.command, 0, 0)
  const after = await stat(f.command, {bigint: true})
  assert.equal(after.size, before.size)
  assert.equal(after.mtimeNs, before.mtimeNs)
  assert.notEqual(after.ctimeNs, before.ctimeNs)
  await assert.rejects(inspectRuntime(candidates[0]!, f.scope, [profile], f.signal), /changed/)
  await assert.rejects(readFile(f.sentinel), {code: 'ENOENT'})
})

// Only the observation and the installer's versioned file may differ for the
// approved installation's own update; each other difference is another one.
test('an approved installation updated in place or to a versioned sibling is the same installation; anything else is not', () => {
  const approved: RuntimeCandidate = {id: 'a', profile: 'claude', title: 'Claude Code', platform: 'linux', path: '/home/p/.local/bin/claude',
    resolved: '/home/p/.local/share/claude/versions/2.1.0', link: '/home/p/.local/share/claude/versions/2.1.0', args: [],
    observation: {device: '1', inode: '10', bytes: '100', modified: '1', changed: '1'}}
  const observed = {device: '1', inode: '11', bytes: '120', modified: '2', changed: '2'}
  const same = (change: Partial<RuntimeCandidate>) => sameInstallation(approved, {...approved, id: 'b', observation: observed, ...change})
  assert.equal(same({}), true, 'rewritten in place')
  assert.equal(same({resolved: '/home/p/.local/share/claude/versions/2.2.0', link: '/home/p/.local/share/claude/versions/2.2.0'}), true, 'versioned sibling')
  assert.equal(same({title: 'Renamed', args: ['--acp']}), true, "Berry's own profile fields are not the installation")
  assert.equal(same({resolved: '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'}), false, 'another directory')
  assert.equal(same({interpreter: 'node'}), false, 'another entrypoint form')
  assert.equal(same({path: '/usr/local/bin/claude'}), false, 'another command')
  assert.equal(same({profile: 'codex'}), false, 'another agent')
  assert.equal(same({platform: 'win32'}), false, 'another system')
  assert.equal(same({resolved: '/opt/claude/claude', interpreter: 'node'}), false, 'another directory and form')
  const windows = {...approved, platform: 'win32', path: 'C:\\Users\\p\\.local\\bin\\claude.exe', resolved: 'C:\\Users\\p\\.local\\bin\\claude.exe'}
  assert.equal(sameInstallation(windows, {...windows, id: 'b', observation: observed}), true, 'a Windows executable replaced in place')
  assert.equal(sameInstallation(windows, {...windows, id: 'b', resolved: 'D:\\Tools\\claude.exe'}), false, 'a Windows executable elsewhere')
})
