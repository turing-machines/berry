import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp, mkdir, writeFile, readFile, rm, symlink, utimes, lstat, chmod} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Evidence, EvidenceReader, exposedEvidence, Redactor} from '../evals/evidence.ts'
import {cleanDownloads, cleanDumps, cleanSwapFiles, cleanRetiredCI, maintainWindows} from '../evals/host/storage-files.ts'
import {databaseLease} from '../adapters/storage/sqlite-lease.ts'

test('a credential learned during collection also protects previously retained evidence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-evidence-scan-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const redactor = new Redactor(), evidence = new Evidence(directory, 1024, redactor)
  const marker = 'public-fixture-marker'
  await evidence.save('first', Buffer.from(marker), 'text/plain')
  await evidence.text('other', 'second public marker')
  await evidence.save('third', Buffer.from(marker + '!'), 'text/plain')
  assert.deepEqual(await exposedEvidence(directory, redactor), [])
  redactor.remember(marker)
  async function* chunks() {
    yield Buffer.from(marker.slice(0, 6))
    yield Buffer.from(marker.slice(6))
  }
  await evidence.save('second', chunks(), 'text/plain')
  await evidence.seal()
  const reader = await EvidenceReader.open(directory)
  assert.deepEqual(reader.index.gaps.map(reason => reason.split(':')[0]), ['second'])
  assert.deepEqual(await exposedEvidence(directory, redactor), ['first', 'third', 'second'])
  redactor.remember('second public marker')
  assert.deepEqual(await exposedEvidence(directory, redactor), ['first', 'other', 'third', 'second'])
})

test('evidence text preserves a BOM, split UTF-8 characters and a truncated final character', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-evidence-text-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const evidence = new Evidence(directory, 1 << 20)
  const value = '€'.repeat(65536)
  await evidence.json('value', value)
  await evidence.save('raw', Buffer.from([0xef, 0xbb, 0xbf, 0xe2, 0x82]), 'text/plain')
  await evidence.seal()
  const reader = await EvidenceReader.open(directory)
  assert.equal(await reader.json('value'), value)
  assert.equal(await reader.text('raw'), '\uFEFF\uFFFD')
})

test('names sharing an evidence object must agree on its size and survive fresh verification', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-evidence-integrity-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const evidence = new Evidence(directory, 1024)
  await evidence.text('first', 'value')
  await evidence.text('second', 'value')
  await evidence.seal()
  const reader = await EvidenceReader.open(directory)
  await reader.verify()
  const path = join(directory, 'index.json')
  const index = JSON.parse(await readFile(path, 'utf8'))
  index.entries[1].bytes++
  await writeFile(path, JSON.stringify(index))
  await assert.rejects((await EvidenceReader.open(directory)).verify(), /Evidence integrity failure: second/)
  await writeFile(join(directory, 'objects', reader.entry('first')!.hash), 'other')
  await assert.rejects(reader.verify(), /Evidence integrity failure: first/)
})

test('download retirement shares acquisition locks and preserves recent, active and external files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-download-retention-')), downloads = join(root, 'downloads')
  let release: (() => void) | undefined
  t.after(async () => {release?.(); await rm(root, {recursive: true, force: true})})
  await mkdir(downloads)
  const now = Date.now() + 4 * 3600000, partial = 'archive.' + 'a'.repeat(64) + '.partial'
  for (const name of ['old.zip', 'recent.zip', 'busy.zip', partial]) await writeFile(join(downloads, name), 'bytes')
  await utimes(join(downloads, 'recent.zip'), now / 1000, now / 1000)
  await writeFile(join(root, 'external'), 'retained')
  await symlink(join(root, 'external'), join(downloads, 'linked.zip'), 'file')
  release = await databaseLease(join(downloads, 'busy.zip.lock'), t.signal)
  const options = {expireAgeMs: 3 * 3600000, now}
  assert.deepEqual((await cleanDownloads(downloads, {...options, activePaths: [downloads]})).removed, [])
  const preview = await cleanDownloads(downloads, {...options, apply: false})
  assert.deepEqual(new Set(preview.removed), new Set(['old.zip', partial]))
  assert.equal(await readFile(join(downloads, 'old.zip'), 'utf8'), 'bytes')
  assert.deepEqual(await cleanDownloads(downloads, options), preview)
  for (const name of ['recent.zip', 'busy.zip', 'busy.zip.lock']) assert.ok(await lstat(join(downloads, name)))
  assert.equal(await readFile(join(root, 'external'), 'utf8'), 'retained')
  await assert.rejects(lstat(join(downloads, 'old.zip')), {code: 'ENOENT'})
})

test('native maintenance accepts a request once, retains its result and refuses expired or revoked launches', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-native-maintenance-'))
  const environment = {...process.env}
  t.after(async () => {
    for (const name of ['LOCALAPPDATA', 'TMPDIR', 'TMP', 'TEMP']) {
      if (environment[name] === undefined) delete process.env[name]
      else process.env[name] = environment[name]
    }
    await rm(root, {recursive: true, force: true})
  })
  for (const name of ['LOCALAPPDATA', 'TMPDIR', 'TMP', 'TEMP']) process.env[name] = root
  const policy = JSON.parse(await readFile(new URL('../evals/host/limits.json', import.meta.url), 'utf8'))
  const request = {storage: policy.storage, apply: false, expiresAt: Date.now() + 60000, commandSeconds: policy.lifecycle.commandSeconds}
  const path = join(root, 'request'); await mkdir(path)
  await writeFile(join(path, 'request.json'), JSON.stringify(request))
  await Promise.all([maintainWindows(path), maintainWindows(path)])
  const receipt = await readFile(join(path, 'result.json'), 'utf8'), result = JSON.parse(receipt)
  assert.deepEqual(Object.keys(result).sort(), ['ci', 'downloads', 'dumps', 'swap'])
  assert.deepEqual(result.dumps.errors, [])
  assert.deepEqual(result.swap.errors, [])
  if (process.platform === 'win32') {
    assert.deepEqual(result.downloads.errors, [])
    assert.deepEqual(result.ci.errors, [])
  }
  // A late duplicate cannot even re-read changed inputs after acceptance.
  await writeFile(join(path, 'request.json'), 'not-json')
  await maintainWindows(path)
  assert.equal(await readFile(join(path, 'result.json'), 'utf8'), receipt)
  const expired = join(root, 'expired'); await mkdir(expired)
  await writeFile(join(expired, 'request.json'), JSON.stringify({...request, expiresAt: 1}))
  await assert.rejects(maintainWindows(expired), /request expired/)
  await assert.rejects(lstat(join(expired, 'result.json')), {code: 'ENOENT'})
  await rm(path, {recursive: true})
  await assert.rejects(maintainWindows(path), {code: 'ENOENT'})
  await assert.rejects(lstat(path), {code: 'ENOENT'})
})

test('swap cleanup removes crashed VMs\' swap disks, never the newest disk, links or other directories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-swap-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const now = Date.now(), minute = 60000
  const disk = async (name: string, at: number, extra?: string) => {
    await mkdir(join(root, name))
    await writeFile(join(root, name, 'swap.vhdx'), 'swap ' + name)
    if (extra) await writeFile(join(root, name, extra), 'keep')
    await utimes(join(root, name, 'swap.vhdx'), at / 1000, at / 1000)
    return name
  }
  const live = await disk('0D84B17E-E2BD-4FA1-8006-F74B89B6486F', now - 60 * minute)
  const older = await disk('67825E66-541D-4C1E-8D3C-885AA8A9BFD5', now - 3 * 1440 * minute)
  const old = await disk('c1d3dd66-8e6b-4b24-8d11-46707617caf7', now - 1440 * minute)
  const shared = await disk('27DAEA9F-75AB-48F3-9DA3-8F776F8B68DA', now - 2 * 1440 * minute, 'other.log')
  const unnamed = await disk('not-a-vm-folder', now - 2 * 1440 * minute)
  const external = join(root, 'external'); await mkdir(external); await writeFile(join(external, 'swap.vhdx'), 'external')
  await utimes(join(external, 'swap.vhdx'), 1, 1)
  const linked = 'A0DC5737-B3CD-42A7-8B89-BDF17C8F8B76'
  await symlink(external, join(root, linked), process.platform === 'win32' ? 'junction' : 'dir')
  assert.deepEqual(await cleanSwapFiles(root, {seconds: 0}), {removed: [], errors: []}, 'An incomplete listing removes nothing')
  assert.deepEqual((await cleanSwapFiles(root, {apply: false, now: now - 2 * 1440 * minute + 10 * minute})).removed.map(entry => entry.name), [older],
    'Disks written within the minimum age stay')
  assert.deepEqual((await cleanSwapFiles(root, {apply: false})).removed.map(entry => entry.name), [old, older])
  assert.ok(await lstat(join(root, old, 'swap.vhdx')))
  const result = await cleanSwapFiles(root)
  assert.deepEqual(result, {removed: [{name: old, bytes: ('swap ' + old).length}, {name: older, bytes: ('swap ' + older).length}], errors: []})
  await assert.rejects(lstat(join(root, old)), {code: 'ENOENT'})
  await assert.rejects(lstat(join(root, older)), {code: 'ENOENT'})
  for (const name of [live, shared, unnamed]) assert.ok(await lstat(join(root, name, 'swap.vhdx')))
  assert.ok((await lstat(join(root, linked))).isSymbolicLink())
  assert.equal(await readFile(join(external, 'swap.vhdx'), 'utf8'), 'external')
  assert.deepEqual(await cleanSwapFiles(root), {removed: [], errors: []}, 'The newest disk is the live VM\'s')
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
  assert.deepEqual((await cleanDumps(directory, {apply: false})).removed.map(entry => entry.name).sort(), names.sort())
  assert.equal(await readFile(join(directory, names[0]!), 'utf8'), 'disposable')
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

test('CI maintenance removes only retired owned trees and preserves live paths and junction targets', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-ci-retirement-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const retired = join(root, 'retired %PATH% & files'), outside = join(root, 'retained')
  const finished = 'berry-windows-' + 'a'.repeat(32), active = 'berry-windows-' + 'b'.repeat(32)
  const second = 'berry-windows-' + 'd'.repeat(32), deferred = 'berry-windows-' + 'e'.repeat(32)
  for (const path of [outside, join(retired, finished), join(retired, active), join(retired, second), join(retired, deferred), join(retired, 'unrecognized')]) {
    await mkdir(path, {recursive: true}); await writeFile(join(path, 'file'), 'retained')
  }
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  await symlink(outside, join(retired, finished, 'shared-cache'), linkType)
  const deep = join(retired, finished, ...Array.from({length: 8}, () => 'long-path-'.repeat(4)))
  await mkdir(deep, {recursive: true}); await writeFile(join(deep, 'readonly'), 'derived')
  await chmod(join(deep, 'readonly'), 0o444)
  await symlink(outside, join(retired, 'berry-windows-' + 'c'.repeat(32)), linkType)
  const options = {batch: 2, activePaths: [join(retired, active)]}
  assert.deepEqual(await cleanRetiredCI(retired, {...options, seconds: 0}), {removed: [], errors: [], bounded: true})
  assert.deepEqual(await cleanRetiredCI(retired, {...options, apply: false}), {removed: [finished, second], errors: [], bounded: true})
  assert.equal(await readFile(join(retired, finished, 'file'), 'utf8'), 'retained')
  assert.deepEqual(await cleanRetiredCI(retired, options), {removed: [finished, second], errors: [], bounded: true})
  assert.equal(await readFile(join(retired, deferred, 'file'), 'utf8'), 'retained')
  assert.deepEqual(await cleanRetiredCI(retired, options), {removed: [deferred], errors: [], bounded: false})
  for (const path of [outside, join(retired, active), join(retired, 'unrecognized')])
    assert.equal(await readFile(join(path, 'file'), 'utf8'), 'retained')
  await symlink(retired, join(root, 'linked-root'), linkType)
  assert.deepEqual(await cleanRetiredCI(join(root, 'linked-root'), options), {removed: [], errors: [], bounded: false})
})
