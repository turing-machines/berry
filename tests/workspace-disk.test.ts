import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {promisify} from 'node:util'
import {mkdtemp, mkdir, chmod, readFile, writeFile, rm, stat, cp, rename, readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {WorkspaceDisk} from '../adapters/workspace/disk.ts'
import {DatabaseSync} from 'node:sqlite'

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
  for (const path of ['tests/fixtures/workspace-volume-release.py', 'scripts/workspace-volume.py', 'package.json']) {
    await cp(resolve(path), join(source, path), {recursive: true})
  }
  // Capture the actual import closure; a second handwritten dependency list
  // previously omitted the workspace's content limits and replacement owner.
  await (await import('esbuild')).build({entryPoints: [resolve('tests/workspace-disk.test.ts')], bundle: true,
    platform: 'node', format: 'esm', external: ['esbuild'], outfile: join(source, 'tests/workspace-disk.test.mjs')})
  const result = await run('docker', ['run', '--rm', '--pull=never', '--privileged', '--user=0:0', '--network=none', '--memory=256m', '--cpus=1',
    // Loop allocation creates devices after container startup. Use the host's
    // live device directory instead of Docker's initial device-node snapshot.
    '--mount', 'type=bind,source=/dev,target=/dev',
    '--mount', `type=bind,source=${process.execPath},target=/usr/local/bin/node,readonly`,
    '--mount', `type=bind,source=${source},target=/source,readonly`, '--workdir', '/source', '--env', 'BERRY_VOLUME_CHILD=1',
    '--entrypoint', 'node', process.env.BERRY_TEST_VOLUME_IMAGE!, '--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/workspace-disk.test.mjs'], {timeout: 170000, maxBuffer: 1048576})
    .catch(error => {throw new Error(String(error.stdout ?? '') + String(error.stderr ?? ''), {cause: error})})
  assert.match(result.stdout, /^ok \d+ - ext4 capacity is shared[^#\n]*$/m)
  assert.match(result.stdout, /^ok \d+ - volume erasure reopens the original mount[^#\n]*$/m)
  assert.match(result.stdout, /^ok \d+ - held opener refuses volume release[^#\n]*$/m)
  assert.match(result.stdout, /^ok \d+ - held namespace refuses volume release[^#\n]*$/m)
  assert.match(result.stdout, /^ok \d+ - retiring an empty mountpoint releases an idle copied namespace[^#\n]*$/m)
  assert.match(result.stdout, /^ok \d+ - runtime conversion retains[^#\n]*$/m)
  assert.match(result.stdout, /^ok \d+ - shared runtime roots[^#\n]*$/m)
  assert.match(result.stdout, /fail 0/)
})

test('shared runtime roots reuse one same-filesystem bind mount and refuse release or conversion over mounted children', {skip: !child}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shared-root-')), helper = resolve('scripts/workspace-volume.py')
  const provision = async (...args: string[]) => JSON.parse((await run('python3', [helper, ...args], {timeout: 60000})).stdout)
  t.after(async () => {await provision('unshare', root, '1000', '1000'); await rm(root, {recursive: true, force: true})})
  for (let index = 0; index < 2; index++) await provision('share', root, '1000', '1000')
  const mounts = JSON.parse((await run('findmnt', ['--json', '--mountpoint', root, '--output', 'TARGET,PROPAGATION'])).stdout).filesystems
  assert.equal(mounts.length, 1, 'Repeated sharing must not stack bind mounts')
  assert.equal(mounts[0].propagation, 'shared')
  const nested = join(root, 'nested')
  await mkdir(nested)
  await run('mount', ['--bind', nested, nested])
  try {
    await assert.rejects(provision('unshare', root, '1000', '1000'))
    await assert.rejects(provision('convert', join(root, 'backing'), '64', '1000', '1000', nested))
  } finally {await run('umount', [nested])}
  await provision('unshare', root, '1000', '1000')
  await assert.rejects(run('findmnt', ['--mountpoint', root]), {code: 1})
  await provision('share', root, '1000', '1000')
  await provision('unshare', root, '1000', '1000')
  await assert.rejects(run('findmnt', ['--mountpoint', root]), {code: 1})
})

test('runtime conversion retains original History and files, refuses partial activation and isolates a full disk from its neighbor', {skip: !child, timeout: 120000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-runtime-volume-')), backing = join(root, 'backing'), mount = join(root, 'runtime'), peer = join(root, 'peer')
  const helper = resolve('scripts/workspace-volume.py')
  const provision = async (...args: string[]) => JSON.parse((await run('python3', [helper, ...args], {timeout: 60000})).stdout)
  t.after(async () => {
    await provision('detach', backing); await provision('detach', peer)
    await rm(root, {recursive: true, force: true})
  })
  await chmod(root, 0o755)
  await mkdir(join(mount, 'state'), {recursive: true}); await mkdir(join(mount, 'workspace')); await mkdir(join(mount, 'home'))
  const journal = join(mount, 'state', 'runtime.sqlite.journal'), original = new DatabaseSync(journal)
  original.exec("CREATE TABLE history(value TEXT); INSERT INTO history VALUES ('accepted original')")
  original.close()
  await writeFile(join(mount, 'home', 'retained'), 'home content')
  await writeFile(join(mount, 'workspace', 'too-large'), Buffer.alloc(70 * 1048576, 1))
  await run('chown', ['-R', '1000:1000', mount])
  const neighbor = await provision('prepare', peer, '64', '1000', '1000')
  await assert.rejects(provision('convert', backing, '64', '1000', '1000', mount))
  assert.equal((await stat(join(backing, 'original', 'workspace', 'too-large'))).size, 70 * 1048576)
  await assert.rejects(provision('prepare', backing, '64', '1000', '1000', mount))
  assert.equal(JSON.parse(await readFile(join(backing, 'volume.json'), 'utf8')).ready, false)
  const disk = new WorkspaceDisk(mount, 64)
  assert.ok(disk.observe().availableBytes < 1048576)
  await writeFile(join(neighbor.workspace, 'unaffected'), 'peer still writes')
  // The fixture operator explicitly removes its oversized disposable file from
  // both copies. Retrying conversion must retain the original journal and HOME.
  await rm(join(backing, 'original', 'workspace', 'too-large'))
  await rm(join(mount, 'workspace', 'too-large'))
  const converted = await provision('convert', backing, '64', '1000', '1000', mount)
  assert.equal(converted.ready, true)
  assert.equal(await readFile(join(backing, 'original', 'home', 'retained'), 'utf8'), 'home content')
  assert.equal(await readFile(join(mount, 'home', 'retained'), 'utf8'), 'home content')
  await run('setpriv', ['--reuid=1000', '--regid=65534', '--clear-groups', 'node', '-e', `
    const fs=require('fs'), block=Buffer.alloc(65536,1), file=fs.openSync('guest-full','w');
    try { for(let i=0;i<2048;i++) fs.writeSync(file,block) }
    catch(error) { if(error.code==='ENOSPC') process.exit(0); throw error }
    throw Error('Guest escaped its disk allowance');
  `], {cwd: join(mount, 'workspace'), timeout: 30000})
  assert.ok(disk.observe().availableBytes < 65536)
  // Same UID, different primary group: the actual trusted writer can still
  // durably acknowledge recovery while the guest cannot consume its reserve.
  await run('setpriv', ['--reuid=1000', '--regid=1000', '--clear-groups', 'node', '-e', `
    const {DatabaseSync}=require('node:sqlite'), db=new DatabaseSync(process.argv[1]);
    db.prepare('INSERT INTO history VALUES (?)').run('recorded after guest exhaustion'+'x'.repeat(524288)); db.close();
  `, journal], {timeout: 30000})
  await provision('detach', backing)
  const reopened = await provision('prepare', backing, '64', '1000', '1000', mount)
  assert.equal(reopened.id, converted.id)
  const recovered = new DatabaseSync(journal)
  try {assert.deepEqual(recovered.prepare('SELECT substr(value,1,length(?)) AS value FROM history ORDER BY rowid').all('recorded after guest exhaustion').map(row => row.value), ['accepted original', 'recorded after guest exhaustion'])}
  finally {recovered.close()}
  assert.equal(await readFile(join(neighbor.workspace, 'unaffected'), 'utf8'), 'peer still writes')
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

test('volume erasure reopens the original mount and refuses a replacement before deleting any bytes', {skip: !child, timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-volume-erase-')), disk = join(root, 'backing'), mount = join(root, 'tenant')
  const provision = async (...args: string[]) => JSON.parse((await run('python3', [resolve('scripts/workspace-volume.py'), ...args], {timeout: 30000})).stdout)
  t.after(async () => {
    if (await stat(disk, {throwIfNoEntry: false})) await provision('detach', disk)
    await rm(root, {recursive: true, force: true})
  })
  await assert.rejects(provision('erase', disk, randomUUID()), {stdout: /both absent/})
  const {id} = await provision('prepare', disk, '64', '1000', '1000', mount)
  await writeFile(join(mount, 'proof'), 'original')
  const oldCut = randomUUID(), cut = randomUUID()
  assert.deepEqual(await provision('detach', disk, oldCut), {id, cut: oldCut})
  const stale = join(root, 'before-release')
  await run('cp', ['-a', disk, stale])
  for (const file of ['disk.ext4', 'volume.json']) {
    const target = join(disk, file)
    await run('mount', ['--bind', join(stale, file), target])
    try {
      await assert.rejects(provision('open', disk, '64', '1000', '1000', mount, id, oldCut), {stdout: /directory mount/})
      await assert.rejects(stat(mount), {code: 'ENOENT'})
    } finally {await run('umount', [target])}
  }
  await provision('open', disk, '64', '1000', '1000', mount)
  await writeFile(join(mount, 'proof'), 'accepted after snapshot')
  await provision('detach', disk)
  await assert.rejects(provision('verify-release', disk, oldCut))
  assert.deepEqual(await provision('detach', disk, cut), {id, cut})
  assert.deepEqual(await provision('verify-release', disk, cut), {id, cut})
  await assert.rejects(provision('verify-release', stale, cut), 'An older disk with the same filesystem UUID cannot receive the release')
  // This disk and its manifest agree with each other. Neither grants custody
  // when the control plane admitted a different physical filesystem.
  const admitted = randomUUID()
  for (const args of [['open', disk, '64', '1000', '1000', mount], ['resize', disk, '96', '96', '1'],
    ['detach', disk, randomUUID()], ['erase', disk]]) {
    await assert.rejects(provision(...args, admitted), {stdout: /differs from the disk admitted/})
    await assert.rejects(stat(mount), {code: 'ENOENT'})
    assert.deepEqual(await provision('verify-release', disk, cut), {id, cut})
  }
  for (const args of [['open', stale, '64', '1000', '1000', mount], ['resize', stale, '96', '96', '1'],
    ['detach', stale, randomUUID()], ['erase', stale]]) {
    await assert.rejects(provision(...args, id, cut), {stdout: /last admitted volume release/})
    await assert.rejects(stat(mount), {code: 'ENOENT'})
    assert.deepEqual(await provision('verify-release', stale, oldCut), {id, cut: oldCut})
  }
  const opened = await provision('open', disk, '64', '1000', '1000', mount, id, cut)
  assert.equal(opened.id, id)
  const rootStat = await stat(mount, {bigint: true})
  assert.deepEqual(opened.attachment, {dev: String(rootStat.dev), ino: String(rootStat.ino),
    sequence: (await readFile('/sys/class/block/' + opened.device.split('/').at(-1) + '/diskseq', 'utf8')).trim()})
  await provision('detach', disk)
  await assert.rejects(provision('verify-release', disk, cut))
  await assert.rejects(provision('detach', disk, cut), {stdout: /new cut is required/})
  assert.equal((await provision('resize', disk, '64', '64', '1', id, cut)).id, id)
  const next = randomUUID()
  assert.deepEqual(await provision('detach', disk, next, id, cut), {id, cut: next})
  // If Fleet lost the reply, its pending detach retries the original challenge.
  assert.deepEqual(await provision('detach', disk, next, id, cut), {id, cut: next})
  const offline = join(root, 'offline')
  await rename(disk, offline)
  try {await assert.rejects(provision('erase', disk, id, next), {stdout: /both absent/})}
  finally {await rename(offline, disk)}
  await provision('open', disk, '64', '1000', '1000', mount, id, next)
  await assert.rejects(provision('erase', disk, 'absent'))
  assert.equal(await readFile(join(mount, 'proof'), 'utf8'), 'accepted after snapshot')
  await assert.rejects(provision('erase', disk, id), {stdout: /last admitted volume release/})
  assert.deepEqual(await provision('erase', disk, id, next), {id, cut: next})
  assert.deepEqual(await readdir(disk + '.deleting'), [], 'Only the receipt inode survives physical erasure')
  assert.deepEqual(await provision('erase', disk, id, next), {id, cut: next})
  await assert.rejects(provision('erase', disk, randomUUID(), next), {stdout: /receipt differs/})
  await assert.rejects(provision('acknowledge-erasure', disk, id, cut), {stdout: /receipt differs/})
  assert.deepEqual(await provision('acknowledge-erasure', disk, id, next), {deleted: true})
  await assert.rejects(provision('erase', disk, id, next), {stdout: /both absent/})
  assert.deepEqual(await provision('erase', disk, 'absent'), {id: null, cut: null})
})

test('ext4 capacity is shared by file Tools and independent writers, survives remount and refuses substitution', {skip: !child, timeout: 120000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-disk-volume-')), volume = join(root, 'disk')
  await chmod(root, 0o755)
  const helper = resolve('scripts/workspace-volume.py')
  const provision = async (...args: string[]) => JSON.parse((await run('python3', [helper, ...args], {timeout: 60000})).stdout)
  t.after(async () => {await provision('detach', volume); await rm(root, {recursive: true, force: true})})
  await assert.rejects(provision('open', volume, '64', '1000', '1000'))
  await assert.rejects(stat(volume), {code: 'ENOENT'})
  await mkdir(volume, {mode: 0o711})
  await assert.rejects(provision('open', volume, '64', '1000', '1000'))
  await assert.rejects(stat(join(volume, 'disk.ext4')), {code: 'ENOENT'})
  const created = await provision('prepare', volume, '64', '1000', '1000')
  const mounted = await provision('open', volume, '64', '1000', '1000')
  assert.equal(mounted.id, created.id)
  assert.equal(mounted.device, created.device)
  const before = await provision('observe', volume)
  const native = (code: string) => run('setpriv', ['--reuid=1000', '--regid=65534', '--clear-groups', 'node', '-e', code], {cwd: created.workspace, timeout: 30000})
  await native(`
    const fs=require('fs');
    fs.writeFileSync('metered',Buffer.alloc(1048576,42));
    fs.linkSync('metered','alias');
    const sparse=fs.openSync('sparse','w'); fs.ftruncateSync(sparse,1073741824); fs.closeSync(sparse);
    try {fs.chownSync('metered',2000,65534); throw Error('Writer escaped its accounting owner')}
    catch(error) {if(error.code!=='EPERM') throw error}
  `)
  const written = await provision('observe', volume)
  await assert.rejects(provision('meter', volume), 'Meter preparation cannot change a filesystem with an active mapping')
  await provision('detach', volume)
  // Reproduce an existing unmetered volume without formatting retained files.
  await run('tune2fs', ['-O', '^quota', join(volume, 'disk.ext4')])
  await assert.rejects(provision('observe', volume), 'An unmetered disk is unknown, not zero usage')
  await provision('detach', volume)
  assert.equal((await provision('meter', volume)).id, created.id)
  assert.equal((await provision('meter', volume)).id, created.id, 'Explicit preparation can be retried on a released filesystem')
  assert.equal((await provision('observe', volume)).allocatedFileBytes, written.allocatedFileBytes)
  assert.equal(await readFile(join(created.workspace, 'metered')).then(bytes => bytes.length), 1048576)
  assert.equal(written.id, created.id)
  assert.equal(written.allocatedFileBytes - before.allocatedFileBytes, 1048576, 'Hard links and sparse holes must not multiply customer bytes')
  assert.equal(written.capacityBytes, 64 * 1048576)
  assert.ok(written.observedAt >= before.observedAt)
  await native(`const fs=require('fs'); for(const name of ['metered','alias','sparse']) fs.unlinkSync(name)`)
  assert.equal((await provision('observe', volume)).allocatedFileBytes, before.allocatedFileBytes)
  const workspace = new Workspace(created.workspace, 64), disk = new WorkspaceDisk(created.workspace, 64), signal = new AbortController().signal
  await mkdir(join(created.workspace, 'project'))
  const selected = await workspace.select('project')
  assert.ok(disk.observe().capacityBytes <= 64 * 1048576)
  assert.deepEqual((await selected.list('.', 10, signal)).disk, (await workspace.list('.', 10, signal)).disk)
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
  const filler = await workspace.inspect('filler-0', signal)
  await workspace.deletePath('filler-0', filler.version, signal)
  await workspace.write('after-full', 'available again', undefined, signal)
  const listing = await workspace.list('.', 1000, signal)
  assert.ok(listing.disk!.usedBytes < full.usedBytes)
  await assert.rejects(provision('prepare', volume, '128', '1000', '1000'))
  assert.equal((await workspace.read('original', signal)).content, 'original data')
  // Detach flushes the native writer's delayed allocations. Compare quota at the same writeback boundary.
  await run('sync', ['-f', created.workspace])
  const retained = await provision('observe', volume)
  await provision('detach', volume)
  const remetered = await provision('observe', volume)
  assert.equal(remetered.id, created.id)
  assert.equal(remetered.allocatedFileBytes, retained.allocatedFileBytes, 'Metering restores the retained filesystem without starting compute')
  await provision('detach', volume)
  // A replacement directory cannot stand in for the bounded filesystem retained
  // by a running owner, even after the original mountpoint was retired.
  await mkdir(created.workspace, {recursive: true})
  await assert.rejects(workspace.write('escaped', 'must not publish', undefined, signal), /mount|filesystem/)
  await assert.rejects(selected.list('.', 10, signal), /mount|filesystem/)
  await assert.rejects(stat(join(created.workspace, 'escaped')), {code: 'ENOENT'})
  await assert.rejects(provision('prepare', volume, '64', '1000', '1000'), 'Never hide a directory left under an unmounted volume')
  await writeFile(join(created.workspace, 'unexpected'), 'preserved')
  await assert.rejects(provision('detach', volume), 'Never delete contents while retiring the empty mountpoint')
  assert.equal(await readFile(join(created.workspace, 'unexpected'), 'utf8'), 'preserved')
  await rm(created.workspace, {recursive: true})
  const restored = await provision('open', volume, '64', '1000', '1000')
  assert.equal(restored.id, created.id)
  assert.equal((await provision('observe', volume)).allocatedFileBytes, retained.allocatedFileBytes)
  const reopened = new Workspace(restored.workspace, 64)
  assert.equal((await reopened.read('original', signal)).content, 'original data')
  // Bind mounts, including a same-device bind, are refused inside the quota.
  await mkdir(join(restored.workspace, 'nested'))
  await run('mount', ['--bind', root, join(restored.workspace, 'nested')])
  try {await assert.rejects(reopened.list('.', 10, signal), /nested mounts/)}
  finally {await run('umount', [join(restored.workspace, 'nested')])}
  const relocated = join(root, 'relocated')
  await assert.rejects(provision('relocate', volume, relocated), 'A mounted filesystem cannot move')
  const relocationUsage = await provision('observe', volume)
  await provision('detach', volume)
  await mkdir(relocated)
  await assert.rejects(provision('relocate', volume, relocated), 'Relocation never hides an existing path')
  await rm(relocated, {recursive: true})
  assert.equal((await provision('relocate', volume, relocated)).id, created.id)
  await assert.rejects(provision('prepare', volume, '64', '1000', '1000'), 'The original mount gains no alias')
  const moved = await provision('prepare', volume, '64', '1000', '1000', relocated)
  assert.equal(moved.id, created.id)
  assert.equal(await readFile(join(moved.workspace, 'original'), 'utf8'), 'original data')
  assert.equal((await provision('observe', volume)).allocatedFileBytes, relocationUsage.allocatedFileBytes)
})
