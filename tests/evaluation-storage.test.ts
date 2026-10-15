import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp, mkdir, writeFile, readFile, rm, readdir, symlink, utimes, lstat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Evidence, EvidenceReader} from '../evals/evidence.ts'
import {cleanTrialCaches, cleanFinishedTrials, cleanDumps} from '../evals/host/storage-files.ts'

test('closed trial cleanup removes only derived caches and respects activity, age and links', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-storage-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', trial = join(root, id)
  await mkdir(join(trial, 'profile/GPUCache'), {recursive: true})
  await writeFile(join(trial, 'profile/GPUCache/generated'), 'cache')
  await writeFile(join(trial, 'profile/machine.sqlite'), 'original history')
  await writeFile(join(trial, 'profile/credentials'), 'original credentials')
  assert.deepEqual(await cleanTrialCaches(trial), [])
  await writeFile(join(trial, 'finished'), 'close-failed')
  assert.deepEqual(await cleanTrialCaches(trial), [])
  await writeFile(join(trial, 'finished'), 'closed')
  assert.deepEqual((await cleanFinishedTrials(root, {minimumAgeMs: 1000})).removed, [])
  await utimes(join(trial, 'finished'), 1, 1)
  assert.deepEqual((await cleanFinishedTrials(root, {minimumAgeMs: 0, activePaths: [trial]})).removed, [])
  const external = join(root, 'external'); await mkdir(external)
  await writeFile(join(external, 'keep'), 'keep')
  await symlink(external, join(trial, 'profile/Cache'), process.platform === 'win32' ? 'junction' : 'dir')
  const result = await cleanFinishedTrials(root, {minimumAgeMs: 0})
  assert.deepEqual(result.removed, [{directory: trial, caches: ['GPUCache']}])
  assert.deepEqual(result.errors, [])
  assert.equal(await readFile(join(trial, 'profile/machine.sqlite'), 'utf8'), 'original history')
  assert.equal(await readFile(join(trial, 'profile/credentials'), 'utf8'), 'original credentials')
  assert.equal(await readFile(join(external, 'keep'), 'utf8'), 'keep')
  assert.ok((await lstat(join(trial, 'profile/Cache'))).isSymbolicLink())
  assert.deepEqual(await cleanTrialCaches(trial), [])
})

test('finished trials expire whole after the retention age, sparing active, unfinished, recent and link targets', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-storage-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const external = join(root, 'external'); await mkdir(external); await writeFile(join(external, 'keep'), 'keep')
  const trial = async (id: string, finished?: number) => {
    const directory = join(root, id.repeat(8) + '-' + id.repeat(4) + '-' + id.repeat(4) + '-' + id.repeat(4) + '-' + id.repeat(12))
    await mkdir(join(directory, 'profile'), {recursive: true})
    await writeFile(join(directory, 'profile/machine.sqlite'), 'history')
    if (finished !== undefined) {
      await writeFile(join(directory, 'finished'), 'closed')
      await utimes(join(directory, 'finished'), finished / 1000, finished / 1000)
    }
    return directory
  }
  const now = Date.now(), day = 86400000
  const old = await trial('a', now - 3 * day), active = await trial('b', now - 3 * day)
  const unfinished = await trial('c'), recent = await trial('d', now - 2 * 3600000)
  await symlink(external, join(old, 'profile/Cache'), process.platform === 'win32' ? 'junction' : 'dir')
  const result = await cleanFinishedTrials(root, {minimumAgeMs: 3600000, expireAgeMs: 2 * day, activePaths: [active], now})
  assert.deepEqual(result.expired, [old])
  assert.deepEqual(result.errors, [])
  await assert.rejects(lstat(old), {code: 'ENOENT'})
  for (const kept of [active, unfinished, recent]) assert.equal(await readFile(join(kept, 'profile/machine.sqlite'), 'utf8'), 'history')
  assert.equal(await readFile(join(external, 'keep'), 'utf8'), 'keep')
})

test('crash cleanup deletes old dumps and archives while preserving recent files, links and unrelated evidence', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-storage-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const directory = join(root, 'crashes'); await mkdir(directory)
  const names = ['wsl-crash-old.dmp', 'wsl-crash-old.dmp.gz', 'wsl-crash-old.dmp.gz.json',
    'wsl-crash-old.dmp.gz.lock', 'wsl-crash-old.dmp.gz.aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.tmp']
  for (const name of names) {
    const path = join(directory, name); await writeFile(path, 'disposable'); await utimes(path, 1, 1)
  }
  await writeFile(join(directory, 'wsl-crash-recent.dmp'), 'writing')
  await writeFile(join(directory, 'failure.json'), 'original failure')
  const external = join(root, 'original'); await mkdir(external)
  await writeFile(join(external, 'keep'), 'keep')
  await symlink(external, join(directory, 'wsl-crash-link.dmp'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.deepEqual(await cleanDumps(directory, {seconds: 0}), {removed: [], errors: []})
  const result = await cleanDumps(directory)
  assert.deepEqual(result.removed.map(entry => entry.name).sort(), names.sort())
  assert.equal(result.removed.reduce((sum, entry) => sum + entry.bytes, 0), 50)
  assert.deepEqual(result.errors, [])
  assert.equal(await readFile(join(directory, 'wsl-crash-recent.dmp'), 'utf8'), 'writing')
  assert.equal(await readFile(join(directory, 'failure.json'), 'utf8'), 'original failure')
  assert.equal(await readFile(join(external, 'keep'), 'utf8'), 'keep')
  assert.deepEqual((await cleanDumps(directory)).removed, [])
  const linked = join(root, 'linked')
  await symlink(directory, linked, process.platform === 'win32' ? 'junction' : 'dir')
  assert.deepEqual(await cleanDumps(linked, {minimumAgeMs: 0}), {removed: [], errors: []})
})

test('replica retirement requires every durable collected entry, including failures, and keeps the index', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-storage-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const source = new Evidence(join(root, 'native'), 10000)
  await source.text('failure', 'original failure'); await source.text('history.bundle', 'original records')
  await source.gap('original failure'); await source.seal()
  const reader = await EvidenceReader.open(source.directory), destination = new Evidence(join(root, 'collected'), 10000)
  const entries = reader.index.entries
  await destination.save('desktop/' + entries[0]!.name, reader.stream(entries[0]!.name), entries[0]!.mediaType)
  await assert.rejects(destination.retireReplica(source.directory, 'desktop/'), /not completely/)
  await reader.verify()
  await destination.save('desktop/' + entries[1]!.name, reader.stream(entries[1]!.name), entries[1]!.mediaType)
  await destination.gap('Desktop: original failure')
  await destination.retireReplica(source.directory, 'desktop/')
  await destination.seal()
  const retained = await EvidenceReader.open(destination.directory)
  await retained.verify()
  assert.deepEqual(retained.index.gaps, ['Desktop: original failure'])
  assert.equal(Buffer.from(await retained.bytes('desktop/failure')).toString(), 'original failure')
  assert.deepEqual(await readdir(join(source.directory, 'objects')), [])
  assert.equal((await EvidenceReader.open(source.directory)).hash, reader.hash)
  assert.equal(JSON.parse(await readFile(join(source.directory, 'retired.json'), 'utf8')).destination, destination.directory)
})
