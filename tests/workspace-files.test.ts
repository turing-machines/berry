import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm, symlink, mkdir, readdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { fileTools } from '../adapters/workspace/files.ts'
import { components } from '../composition/components.ts'
import type { Json } from '../machine/memory/value.ts'

const signal = new AbortController().signal
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'berry-files-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const workspace = new Workspace(root)
  t.after(() => workspace.close())
  const tools = fileTools(workspace)
  const call = (name: string, args: Json) => tools.find(tool => tool.definition.name === name)!.execute(args, { id: name, signal })
  return { root, workspace, call }
}

test('UTF-8 file windows preserve BOM and hash all bytes; empty files and pages are explicit', async t => {
  const f = await fixture(t)
  const content = '\ufeffOne\r\n🌍 Two\nThree'
  await writeFile(join(f.root, 'sample.txt'), content)
  const result = await f.call('read_text_file', { path: 'sample.txt', limit: 1 })
  assert.equal(result.isError, false)
  const window = result.content as Record<string, Json>
  assert.equal(window.content, '\ufeffOne\r\n')
  assert.equal(window.version, `sha256:${createHash('sha256').update(Buffer.from(content)).digest('hex')}`)
  assert.equal(window.total_lines, 3)
  assert.equal(window.next, 1)
  assert.equal((await f.workspace.window('sample.txt', 1, 10, signal)).content, '🌍 Two\nThree')
  assert.equal((await f.workspace.window('sample.txt', 9, 10, signal)).content, '')
  await f.workspace.write('empty', '', undefined, signal)
  assert.equal((await f.workspace.window('empty', 0, 1, signal)).total_lines, 0)
  const listing = await f.workspace.list('.', 1, signal)
  assert.equal(listing.entries.length, 1)
  assert.equal(listing.truncated, true)
  assert.equal((await f.workspace.list('.', 10, signal)).truncated, false)
})

test('create, exact edit, external change and stale writes obey optimistic versions', async t => {
  const f = await fixture(t)
  const created = await f.workspace.write('x', 'One two', undefined, signal)
  const edited = await f.workspace.edit('x', created.version, 'two', 'three', signal)
  assert.notEqual(created.version, edited.version)
  assert.equal(await readFile(join(f.root, 'x'), 'utf8'), 'One three')
  for (const args of [{ path: 'x', content: 'Wrong' }, { path: 'x', content: 'Wrong', version: created.version }]) {
    assert.equal((await f.call('write_file', args)).isError, true)
  }
  await writeFile(join(f.root, 'x'), 'External')
  assert.equal((await f.call('edit_file', { path: 'x', version: edited.version, oldText: 'One', newText: 'Wrong' })).isError, true)
  assert.equal(await readFile(join(f.root, 'x'), 'utf8'), 'External')
  assert.deepEqual(await readdir(f.root), ['x'])
})

test('absolute and relative paths address the same workspace files without widening authority', async t => {
  const f = await fixture(t)
  assert.equal((await f.call('create_directory', { path: f.root })).isError, false)
  assert.equal((await f.call('create_directory', { path: join(f.root, 'project/assets') })).isError, false)
  const path = join(f.root, 'project/assets/answer.txt')
  const created = await f.workspace.write(path, 'one', undefined, signal)
  assert.equal(await readFile(path, 'utf8'), 'one')
  assert.equal((await f.workspace.read('project/assets/answer.txt', signal)).version, created.version)
  const edited = await f.workspace.edit('project/assets/answer.txt', created.version, 'one', 'two', signal)
  assert.equal((await f.workspace.read(path, signal)).version, edited.version)
  assert.equal((await f.workspace.list(join(f.root, 'project/assets'), 10, signal)).entries[0]!.name, 'answer.txt')
  await assert.rejects(f.workspace.write(path, 'stale', created.version, signal), /Version conflict/)
  await symlink(join(f.root, 'project'), join(f.root, 'alias'))
  for (const outside of [join(f.root + '-sibling', 'child'), join(f.root, '..', 'escape'), join(f.root, 'alias/child')]) {
    await assert.rejects(f.workspace.createDirectory(outside, signal))
    await assert.rejects(f.workspace.write(outside, 'escape', undefined, signal))
  }
  assert.equal(await readFile(path, 'utf8'), 'two')
})

test('concurrent writes have one winner; ambiguous edits and pre-cancelled writes leave bytes intact', async t => {
  const f = await fixture(t)
  const { version } = await f.workspace.write('x', 'same same', undefined, signal)
  await assert.rejects(f.workspace.edit('x', version, 'same', 'new', signal), /exactly once/)
  await assert.rejects(f.workspace.edit('x', version, '', 'new', signal), /exactly once/)
  const cancelled = AbortSignal.abort()
  await assert.rejects(f.workspace.write('x', 'Wrong', version, cancelled), /abort/i)
  const results = await Promise.allSettled(['A', 'B'].map(content => f.workspace.write('x', content, version, signal)))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.filter(result => result.status === 'rejected').length, 1)
  assert.equal(await readFile(join(f.root, 'x'), 'utf8'), 'A')
  assert.deepEqual(await readdir(f.root), ['x'])
})

test('file paths refuse escape, symlinks, root replacement and invalid or oversized UTF-8', async t => {
  const f = await fixture(t)
  await mkdir(join(f.root, 'nested'))
  await symlink('nested', join(f.root, 'linked'))
  await writeFile(join(f.root, 'invalid'), Buffer.from([0xff]))
  await writeFile(join(f.root, 'binary'), Buffer.from([0]))
  await writeFile(join(f.root, 'large'), Buffer.alloc(f.workspace.maxBytes + 1, 97))
  for (const path of ['../escape', '/tmp/outside', 'linked', 'linked/new', 'invalid', 'binary', 'large', '.']) {
    await assert.rejects(f.workspace.read(path, signal))
  }
  await assert.rejects(f.workspace.write('nested/missing/new', 'x', undefined, signal), /does not exist/)
  await assert.rejects(f.workspace.write('new', '\ud800', undefined, signal), /UTF-8/)
  await assert.rejects(f.workspace.write('new', 'x'.repeat(f.workspace.maxBytes + 1), undefined, signal), /1 MiB/)
  const original = f.workspace.version
  assert.equal(new Workspace(f.root).version, original)
  const moved = f.root + '-moved'
  await rename(f.root, moved)
  t.after(() => rm(moved, { recursive: true, force: true }))
  await mkdir(f.root)
  await assert.rejects(f.workspace.directory(), /root has changed/)
  assert.notEqual(new Workspace(f.root).version, original)
})

test('host composition requires workspace separation from storage and pins physical resources', async t => {
  const f = await fixture(t)
  assert.equal((await components()).bindings.some(binding => binding.id === 'exec'), false)
  await assert.rejects(() => components({ workspace: f.root, state: join(f.root, 'state.sqlite'), environment: {} }), /outside/)
  await symlink(f.root, join(f.root, 'alias'))
  await assert.rejects(() => components({ workspace: f.root, state: join(f.root, 'alias', 'state.sqlite'), environment: {} }), /outside/)
  const first = await components({ workspace: f.root, state: `${f.root}.sqlite`, environment: { PATH: '/bin' } })
  const second = await components({ workspace: f.root, state: `${f.root}.sqlite`, environment: { PATH: '/usr/bin' } })
  t.after(async () => { await first.close(); await second.close() })
  assert.equal(first.bindings.length, 21)
  assert.notEqual(first.bindings.find(b => b.id === 'exec')!.version, second.bindings.find(b => b.id === 'exec')!.version)
  assert.equal(first.bindings.find(b => b.id === 'read_text_file')!.version, second.bindings.find(b => b.id === 'read_text_file')!.version)
})

test('directory creation and media reads share workspace boundaries and preserve exact bytes', async t => {
  const f = await fixture(t)
  assert.equal((await f.call('create_directory', { path: 'project/assets' })).isError, false)
  assert.equal((await f.call('create_directory', { path: 'project/assets' })).isError, false)
  const bytes = Buffer.from([0, 255, 128, 10, 42])
  await writeFile(join(f.root, 'project/assets/input.bin'), bytes)
  const read = await f.call('read_media_file', { path: 'project/assets/input.bin', mediaType: 'application/octet-stream' })
  assert.equal(read.isError, false)
  const parts = (read.content as { parts: { text?: string; raw?: string; mediaType?: string }[] }).parts
  assert.deepEqual(Buffer.from(parts[1]!.raw!, 'base64'), bytes)
  assert.equal(parts[1]!.mediaType, 'application/octet-stream')
  assert.equal(JSON.parse(parts[0]!.text!).version, `sha256:${createHash('sha256').update(bytes).digest('hex')}`)
  assert.equal((await f.call('read_text_file', { path: 'project/assets/input.bin' })).isError, true)
  await symlink(join(f.root, 'project'), join(f.root, 'alias'))
  for (const path of ['../escape', join(f.root + '-outside', 'child'), 'alias/child', 'project/assets/input.bin/child']) {
    assert.equal((await f.call('create_directory', { path })).isError, true)
  }
  assert.equal((await f.call('read_media_file', { path: 'alias/assets/input.bin', mediaType: 'application/octet-stream' })).isError, true)
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(f.workspace.createDirectory('cancelled/nested', abort.signal), /abort/i)
  assert.equal((await readdir(f.root)).includes('cancelled'), false)
})
