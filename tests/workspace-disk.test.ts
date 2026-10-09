import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp, mkdir, chmod, readFile, writeFile, rm, stat, cp} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {WorkspaceDisk} from '../adapters/workspace/disk.ts'

const run = promisify(execFile)
const child = process.env.BERRY_VOLUME_CHILD === '1'

test('a disk allowance cannot be asserted over an ordinary unbounded directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-disk-refusal-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  assert.throws(() => new WorkspaceDisk(root, 0), /capacity/)
  assert.throws(() => new Workspace(root, 64), /separate mounted|aggregate disk|Linux host/)
  await writeFile(join(root, 'original'), 'preserved')
  assert.equal(await readFile(join(root, 'original'), 'utf8'), 'preserved')
})

// An explicit isolated infrastructure witness: no host home, daemon socket,
// credentials or writable source tree enter this disposable Linux container.
test('bounded filesystem infrastructure witness', {skip: child || !process.env.BERRY_TEST_VOLUME_IMAGE, timeout: 180000}, async t => {
  const source = await mkdtemp(join(tmpdir(), 'berry-volume-source-'))
  t.after(() => rm(source, {recursive: true, force: true}))
  for (const path of ['adapters/workspace', 'machine/memory', 'machine/control/tool-definition.ts', 'utils/object.ts', 'utils/string.ts',
    'tests/workspace-disk.test.ts', 'tests/fixtures/workspace-volume-release.py', 'scripts/workspace-volume.py', 'package.json']) {
    await cp(resolve(path), join(source, path), {recursive: true})
  }
  const result = await run('docker', ['run', '--rm', '--pull=never', '--privileged', '--network=none', '--memory=256m', '--cpus=1',
    '--mount', `type=bind,source=${source},target=/source,readonly`, '--workdir', '/source', '--env', 'BERRY_VOLUME_CHILD=1',
    '--entrypoint', 'node', process.env.BERRY_TEST_VOLUME_IMAGE!, '--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/workspace-disk.test.ts'], {timeout: 170000, maxBuffer: 1048576})
  assert.match(result.stdout, /^ok \d+ - ext4 capacity is shared[^#\n]*$/m)
  assert.match(result.stdout, /^ok \d+ - held opener refuses volume release[^#\n]*$/m)
  assert.match(result.stdout, /^ok \d+ - held namespace refuses volume release[^#\n]*$/m)
  assert.match(result.stdout, /^ok \d+ - retiring an empty mountpoint releases an idle copied namespace[^#\n]*$/m)
  assert.match(result.stdout, /fail 0/)
})

for (const reference of ['opener', 'namespace']) {
  test(`held ${reference} refuses volume release and reopening until the original reference closes`, {skip: !child, timeout: 60000}, async () => {
    const {stdout} = await run('python3', ['tests/fixtures/workspace-volume-release.py', resolve('scripts/workspace-volume.py'), reference], {timeout: 55000, maxBuffer: 1048576})
    assert.deepEqual(JSON.parse(stdout), {reference, detachmentRefused: true, reopeningRefused: true,
      originalDataRetained: true, originalVolumeRetained: true, mappingAbsent: true})
  })
}

test('retiring an empty mountpoint releases an idle copied namespace without stopping its process', {skip: !child, timeout: 60000}, async () => {
  const {stdout} = await run('python3', ['tests/fixtures/workspace-volume-release.py', resolve('scripts/workspace-volume.py'), 'namespace-idle'], {timeout: 55000, maxBuffer: 1048576})
  assert.deepEqual(JSON.parse(stdout), {reference: 'namespace-idle', detachmentRefused: false, reopeningRefused: false,
    originalDataRetained: true, originalVolumeRetained: true, mappingAbsent: true})
})

test('ext4 capacity is shared by file Tools and independent writers, survives remount and refuses substitution', {skip: !child, timeout: 120000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-disk-volume-')), volume = join(root, 'disk')
  await chmod(root, 0o755)
  const helper = resolve('scripts/workspace-volume.py')
  const provision = async (...args: string[]) => JSON.parse((await run('python3', [helper, ...args], {timeout: 60000})).stdout)
  t.after(async () => {await provision('detach', volume); await rm(root, {recursive: true, force: true})})
  const created = await provision('prepare', volume, '64', '1000', '1000')
  const workspace = new Workspace(created.workspace, 64), disk = new WorkspaceDisk(created.workspace, 64), signal = new AbortController().signal
  assert.ok(disk.observe().capacityBytes <= 64 * 1048576)
  const original = await workspace.write('original', 'original data', undefined, signal)
  // A separate unprivileged program fills many individually small files. This
  // is precisely the write path a per-file limit or JS counter cannot cover.
  await run('setpriv', ['--reuid=1000', '--regid=1000', '--clear-groups', 'node', '-e', `
    const fs=require('fs'); let count=0; const block=Buffer.alloc(1048576,42);
    try { for(;count<256;count++) fs.writeFileSync('filler-'+count,block) }
    catch(error) { if(error.code!=='ENOSPC') throw error; console.log(JSON.stringify({count,code:error.code})); process.exit(0) }
    throw Error('Aggregate capacity was not enforced');
  `], {cwd: created.workspace, timeout: 30000})
  const full = disk.observe()
  assert.ok(full.availableBytes < 1048576)
  await assert.rejects(workspace.write('original', 'x'.repeat(1048576), original.version, signal), {code: 'ENOSPC'})
  assert.equal((await workspace.read('original', signal)).content, 'original data', 'Failed publication preserves the existing version')
  await workspace.deletePath('filler-0', signal)
  await workspace.write('after-full', 'available again', undefined, signal)
  const listing = await workspace.list('.', 1000, signal)
  assert.ok(listing.disk!.availableBytes > full.availableBytes)
  await assert.rejects(provision('prepare', volume, '128', '1000', '1000'))
  assert.equal((await workspace.read('original', signal)).content, 'original data')
  await provision('detach', volume)
  // A replacement directory cannot stand in for the bounded filesystem retained
  // by a running owner, even after the original mountpoint was retired.
  await mkdir(created.workspace, {recursive: true})
  await assert.rejects(workspace.write('escaped', 'must not publish', undefined, signal), /mount|filesystem/)
  await assert.rejects(stat(join(created.workspace, 'escaped')), {code: 'ENOENT'})
  await assert.rejects(provision('prepare', volume, '64', '1000', '1000'), 'Never hide a directory left under an unmounted volume')
  await writeFile(join(created.workspace, 'unexpected'), 'preserved')
  await assert.rejects(provision('detach', volume), 'Never delete contents while retiring the empty mountpoint')
  assert.equal(await readFile(join(created.workspace, 'unexpected'), 'utf8'), 'preserved')
  await rm(created.workspace, {recursive: true})
  const restored = await provision('prepare', volume, '64', '1000', '1000')
  assert.equal(restored.id, created.id)
  const reopened = new Workspace(restored.workspace, 64)
  assert.equal((await reopened.read('original', signal)).content, 'original data')
  // Bind mounts, including a same-device bind, are refused inside the quota.
  await mkdir(join(restored.workspace, 'nested'))
  await run('mount', ['--bind', root, join(restored.workspace, 'nested')])
  try {await assert.rejects(reopened.list('.', 10, signal), /nested mounts/)}
  finally {await run('umount', [join(restored.workspace, 'nested')])}
})
