import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm, symlink, mkdir, readdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import sharp from 'sharp'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { fileTools } from '../adapters/workspace/files.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import { HostComponents } from '../composition/components.ts'
import type { Json } from '../machine/memory/value.ts'

const signal = new AbortController().signal
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'berry-files-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const workspace = new Workspace(root)
  t.after(() => workspace.close())
  const tools = fileTools('computer', workspace)
  const call = (name: string, args: Json) => tools.find(tool => tool.definition.name === name)!.execute(args, { id: name, signal })
  return { root, workspace, call }
}

test('directory root has a default spelling while relative names remain literal children', async t => {
  const f = await fixture(t)
  await writeFile(join(f.root, 'photo.jpg'), 'Photo')
  for (const args of [{}, {path: ''}, {path: '.'}, {path: f.root}]) {
    const result = await f.call("computer.list_directory", args)
    assert.equal(result.isError, false)
    assert.deepEqual((result.content as {entries: unknown}).entries, [{name: 'photo.jpg', type: 'file'}])
  }
  const absent = await f.call("computer.list_directory", {path: 'workspace'})
  assert.equal(absent.isError, true)
  assert.match(String(absent.content), /Path does not exist: "workspace".*use "\."/)
  await mkdir(join(f.root, 'workspace'))
  await writeFile(join(f.root, 'workspace', 'child'), 'Child')
  const child = await f.call("computer.list_directory", {path: 'workspace'})
  assert.deepEqual((child.content as {entries: unknown}).entries, [{name: 'child', type: 'file'}])
  for (const path of ['', '../outside']) {
    const refused = await f.call("computer.write_text", {path, content: 'Do not write'})
    assert.equal(refused.isError, true)
  }
})

test('UTF-8 file windows preserve BOM and hash all bytes; empty files and pages are explicit', async t => {
  const f = await fixture(t)
  const content = '\ufeffOne\r\n🌍 Two\nThree'
  await writeFile(join(f.root, 'sample.txt'), content)
  const result = await f.call("computer.read_text", { path: 'sample.txt', limit: 1 })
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
    assert.equal((await f.call("computer.write_text", args)).isError, true)
  }
  await writeFile(join(f.root, 'x'), 'External')
  assert.equal((await f.call("computer.edit_text", { path: 'x', version: edited.version, oldText: 'One', newText: 'Wrong' })).isError, true)
  assert.equal(await readFile(join(f.root, 'x'), 'utf8'), 'External')
  assert.deepEqual(await readdir(f.root), ['x'])
  const current = await f.workspace.read('x', signal)
  for (const [name, args] of [
    ["computer.write_text", {path: 'x', content: 'Wrong', version: current.version.slice(7)}],
    ["computer.edit_text", {path: 'x', oldText: 'External', newText: 'Wrong', version: current.version.slice(7)}],
  ] as const) {
    const refused = await f.call(name, args)
    assert.equal(refused.isError, true)
    assert.match(String(refused.content), /Invalid file version.*sha256:/)
    assert.equal(await readFile(join(f.root, 'x'), 'utf8'), 'External')
  }
  const recovered = await f.call("computer.edit_text", {path: 'x', oldText: 'External', newText: 'Updated', version: current.version})
  assert.equal(recovered.isError, false)
  assert.equal(await readFile(join(f.root, 'x'), 'utf8'), 'Updated')
})

test('malformed versions are not stale versions and never authorize edits or creation', async t => {
  const f = await fixture(t)
  const current = await f.workspace.write('x', 'Keep', undefined, signal)
  for (const version of ['', current.version.slice(0, -1), current.version + '0', current.version.toUpperCase()]) {
    for (const [name, args] of [
      ["computer.write_text", {path: 'x', content: 'Wrong', version}],
      ["computer.edit_text", {path: 'x', oldText: 'Keep', newText: 'Wrong', version}],
    ] as const) {
      const result = await f.call(name, args)
      assert.equal(result.isError, true)
      assert.match(String(result.content), /Invalid file version.*exactly 64 lowercase hexadecimal/)
      assert.doesNotMatch(String(result.content), /Version conflict/)
    }
    await assert.rejects(f.workspace.write('missing/child', 'Wrong', version, signal), /Invalid file version/)
  }
  const stale = 'sha256:' + '0'.repeat(64)
  await assert.rejects(f.workspace.edit('x', stale, 'Keep', 'Wrong', signal), /Version conflict/)
  assert.equal(await readFile(join(f.root, 'x'), 'utf8'), 'Keep')
  assert.deepEqual(await readdir(f.root), ['x'])
})

test('one file edit batch publishes once and refuses every partial, ambiguous or stale change', async t => {
  const f = await fixture(t)
  const initial = await f.workspace.write('source', 'first: old\nsecond: old\n', undefined, signal)
  const changes = [{oldText: 'first: old', newText: 'first: new'}, {oldText: 'second: old', newText: 'second: new'}]
  const accepted = await f.call("computer.edit_text", {path: 'source', version: initial.version, edits: changes})
  assert.equal(accepted.isError, false)
  assert.equal(await readFile(join(f.root, 'source'), 'utf8'), 'first: new\nsecond: new\n')
  const version = (accepted.content as {version: string}).version
  const invalid = await f.call("computer.edit_text", {path: 'source', version, edits: [
    {oldText: 'first: new', newText: 'not published'}, {oldText: 'missing', newText: 'not published'},
  ]})
  assert.equal(invalid.isError, true)
  assert.match(String(invalid.content), /Edit 1:.*no match.*No edits were written/)
  for (const edits of [[], Array.from({length: 65}, () => changes[0]!), [{oldText: 'new', newText: 'ambiguous'}]]) {
    assert.equal((await f.call("computer.edit_text", {path: 'source', version, edits})).isError, true)
  }
  assert.equal((await f.call("computer.edit_text", {path: 'source', version: initial.version, edits: changes})).isError, true)
  await assert.rejects(f.call("computer.edit_text", {path: 'source', version, oldText: 'new', newText: 'bad', edits: changes}), /oneOf/)
  assert.equal((await f.workspace.read('source', signal)).version, version)
  const sequential = await f.call("computer.edit_text", {path: 'source', version, edits: [
    {oldText: 'first: new', newText: 'first: intermediate'}, {oldText: 'first: intermediate', newText: 'first: final'},
  ]})
  assert.equal(sequential.isError, false)
  assert.equal(await readFile(join(f.root, 'source'), 'utf8'), 'first: final\nsecond: new\n')
})

test('small corrections reuse write and edit receipts without resending a file or bypassing conflicts', async t => {
  const f = await fixture(t)
  const content = '---\nname: example\n---\n```js\nexport default function() {}\n```\n'
  const created = await f.call("computer.write_text", {path: 'routine.md', content})
  const version = (created.content as {version: string}).version
  const opened = await f.call("computer.edit_text", {path: 'routine.md', version, oldText: '```js\n', newText: ''})
  assert.equal(opened.isError, false)
  const stale = await f.call("computer.edit_text", {path: 'routine.md', version, oldText: '\n```\n', newText: '\n'})
  assert.equal(stale.isError, true)
  const closed = await f.call("computer.edit_text", {path: 'routine.md', version: (opened.content as {version: string}).version,
    oldText: '\n```\n', newText: '\n'})
  assert.equal(closed.isError, false)
  assert.equal(await readFile(join(f.root, 'routine.md'), 'utf8'), content.replace('```js\n', '').replace('\n```\n', '\n'))
})

test("computer.write_text creates shared missing parents for a batch without weakening exclusive creation", async t => {
  const f = await fixture(t)
  const results = await Promise.all(Array.from({length: 6}, (_, index) => f.call("computer.write_text", {
    path: index % 2 ? join(f.root, 'project/agent', index + '.md') : 'project/agent/' + index + '.md',
    content: 'Routine ' + index,
  })))
  assert.ok(results.every(result => !result.isError))
  for (let index = 0; index < results.length; index++) {
    assert.equal(await readFile(join(f.root, 'project/agent', index + '.md'), 'utf8'), 'Routine ' + index)
  }
  assert.deepEqual((await readdir(join(f.root, 'project/agent'))).sort(), ['0.md', '1.md', '2.md', '3.md', '4.md', '5.md'])
  const competing = await Promise.all(['first', 'second'].map(content => f.call("computer.write_text", {path: 'new/nested/file', content})))
  assert.equal(competing.filter(result => !result.isError).length, 1)
  assert.equal(await readFile(join(f.root, 'new/nested/file'), 'utf8'), 'first')
  assert.deepEqual(await readdir(join(f.root, 'new/nested')), ['file'])
})

test('automatic parents preserve boundary, replacement and pre-mutation validation rules', async t => {
  const f = await fixture(t)
  await writeFile(join(f.root, 'regular'), 'Keep')
  await mkdir(join(f.root, 'directory'))
  await symlink(join(f.root, 'directory'), join(f.root, 'alias'), 'junction')
  for (const path of ['regular/child/file', 'alias/child/file', '../outside/nested/file', join(f.root + '-outside', 'nested/file')]) {
    const result = await f.call("computer.write_text", {path, content: 'Refuse'})
    assert.equal(result.isError, true, path)
  }
  assert.equal(await readFile(join(f.root, 'regular'), 'utf8'), 'Keep')
  assert.deepEqual(await readdir(join(f.root, 'directory')), [])
  for (const content of ['\ud800', 'text\0binary']) {
    await assert.rejects(f.workspace.write('invalid/parent/file', content, undefined, signal), /UTF-8/)
  }
  await assert.rejects(f.workspace.write('cancelled/parent/file', 'x', undefined, AbortSignal.abort()), /abort/i)
  await assert.rejects(f.workspace.write('replacement/parent/file', 'x', 'sha256:' + '0'.repeat(64), signal), /does not exist/)
  await assert.rejects(f.workspace.edit('edit/parent/file', 'sha256:' + '0'.repeat(64), 'x', 'y', signal), /does not exist/)
  assert.deepEqual((await readdir(f.root)).sort(), ['alias', 'directory', 'regular'])
})

test('text windows bound bytes as well as lines and never silently cut a line', async t => {
  const f = await fixture(t)
  const line = '🌍'.repeat(1000) + '\n'
  await writeFile(join(f.root, 'lines.txt'), line.repeat(20))
  const first = await f.workspace.window('lines.txt', 0, 1000, signal)
  assert.ok(Buffer.byteLength(first.content) <= 32768)
  assert.ok(first.next && first.next < 20)
  let content = first.content, page = first
  while (page.next !== undefined) {
    page = await f.workspace.window('lines.txt', page.next, 1000, signal)
    assert.equal(page.version, first.version)
    content += page.content
  }
  assert.equal(content, line.repeat(20))
  await writeFile(join(f.root, 'large-line.json'), 'x'.repeat(768509))
  const refused = await f.call("computer.read_text", {path: 'large-line.json', limit: 1})
  assert.equal(refused.isError, true)
  assert.match(String(refused.content), /line 0.*768509.*32768/)
  assert.ok(JSON.stringify(refused).length < 1000)
  assert.equal((await f.workspace.read('large-line.json', signal)).bytes, 768509)
})

test('a file larger than one read streams through windows, edits and versioned replacement', async t => {
  const f = await fixture(t), chunk = 1048576
  // Lines of varying width, so that line, edit and chunk boundaries fall apart.
  const built: string[] = []
  for (let line = 0, bytes = 0; bytes < 3 * chunk; line++) {
    built.push(`line ${line} ${'é'.repeat(line % 97)} 🌍\n`); bytes += Buffer.byteLength(built.at(-1)!)
  }
  let text = built.join('')
  // A unique marker straddles the first chunk boundary; repeated ones straddle others.
  let at = 0
  for (let bytes = 0; bytes < chunk - 3;) {const character = String.fromCodePoint(text.codePointAt(at)!); bytes += Buffer.byteLength(character); at += character.length}
  const marker = 'UNIQUE-MARKER'
  text = text.slice(0, at) + marker + text.slice(at)
  await writeFile(join(f.root, 'big.txt'), text)
  const digest = (value: string | Buffer) => `sha256:${createHash('sha256').update(value).digest('hex')}`
  const lines = text.match(/[^\n]*\n|[^\n]+$/g)!
  const deep = await f.workspace.window('big.txt', lines.length - 5, 3, signal)
  assert.equal(deep.content, lines.slice(-5, -2).join(''))
  assert.deepEqual([deep.total_lines, deep.bytes, deep.version, deep.next], [lines.length, Buffer.byteLength(text), digest(text), lines.length - 2])
  // Exactly one occurrence across a chunk boundary, then every 🌍 replaced.
  const once = await f.workspace.editMany('big.txt', deep.version, [{oldText: marker, newText: 'ONE'},
    {oldText: '🌍', newText: '🌕', replaceAll: true}], signal)
  const expected = text.replace(marker, 'ONE').split('🌍').join('🌕')
  assert.equal(await readFile(join(f.root, 'big.txt'), 'utf8'), expected)
  assert.deepEqual([once.version, once.bytes], [digest(expected), Buffer.byteLength(expected)])
  // Occurrences are counted overlapping, as indexOf finds them; nothing is written.
  await assert.rejects(f.workspace.edit('big.txt', once.version, 'line 1', 'x', signal), /multiple matches/)
  await assert.rejects(f.workspace.edit('big.txt', once.version, 'absent text', 'x', signal), /no match/)
  assert.equal(await readFile(join(f.root, 'big.txt'), 'utf8'), expected)
  const replaced = await f.workspace.write('big.txt', 'small', once.version, signal)
  assert.equal(replaced.version, digest('small'))
  await writeFile(join(f.root, 'big.txt'), expected)
  await assert.rejects(f.workspace.write('big.txt', 'stale', replaced.version, signal), /Version conflict/)
  assert.deepEqual(await f.workspace.lines('big.txt', 2, 2, 4096, signal), {content: expected.match(/[^\n]*\n|[^\n]+$/g)!.slice(1, 3).join(''), version: digest(expected)})
  await assert.rejects(f.workspace.lines('big.txt', 1, undefined, 4096, signal), /fewer lines/)
})

test('absolute and relative paths address the same workspace files without widening authority', async t => {
  const f = await fixture(t)
  assert.equal((await f.call("computer.create_directory", { path: f.root })).isError, false)
  assert.equal((await f.call("computer.create_directory", { path: join(f.root, 'project/assets') })).isError, false)
  const path = join(f.root, 'project/assets/answer.txt')
  const created = await f.workspace.write(path, 'one', undefined, signal)
  assert.equal(await readFile(path, 'utf8'), 'one')
  assert.equal((await f.workspace.read('project/assets/answer.txt', signal)).version, created.version)
  const edited = await f.workspace.edit('project/assets/answer.txt', created.version, 'one', 'two', signal)
  assert.equal((await f.workspace.read(path, signal)).version, edited.version)
  assert.equal((await f.workspace.list(join(f.root, 'project/assets'), 10, signal)).entries[0]!.name, 'answer.txt')
  await assert.rejects(f.workspace.write(path, 'stale', created.version, signal), /Version conflict/)
  await symlink(join(f.root, 'project'), join(f.root, 'alias'), 'junction')
  for (const outside of [join(f.root + '-sibling', 'child'), join(f.root, '..', 'escape'), join(f.root, 'alias/child')]) {
    await assert.rejects(f.workspace.createDirectory(outside, signal))
    await assert.rejects(f.workspace.write(outside, 'escape', undefined, signal))
  }
  assert.equal(await readFile(path, 'utf8'), 'two')
})

test('a configured root alias accepts absolute files without admitting links inside it', async t => {
  const f = await fixture(t), alias = f.root + '-alias'
  await symlink(f.root, alias, 'junction')
  t.after(() => rm(alias, {force: true}))
  const workspace = new Workspace(alias)
  t.after(() => workspace.close())
  const file = join(alias, 'project', 'Résumé 🍓.txt')
  const created = await workspace.write(file, 'Keep Unicode bytes', undefined, signal)
  assert.equal((await workspace.read('project/Résumé 🍓.txt', signal)).version, created.version)
  assert.equal((await workspace.read(join(workspace.root, 'project/Résumé 🍓.txt'), signal)).version, created.version)
  await workspace.edit(file, created.version, 'Keep', 'Preserve', signal)
  await symlink(join(f.root, 'project'), join(f.root, 'inner-link'), 'junction')
  await assert.rejects(workspace.read(join(alias, 'inner-link/Résumé 🍓.txt'), signal), /Links/)
  await assert.rejects(workspace.write(join(alias + '-sibling', 'escape'), 'No', undefined, signal), /leaves/)
  assert.equal(await readFile(file, 'utf8'), 'Preserve Unicode bytes')
})

test('replaceAll replaces every occurrence and still refuses an absent text', async t => {
  const f = await fixture(t)
  const {version} = await f.workspace.write('x', 'same same', undefined, signal)
  await assert.rejects(f.workspace.editMany('x', version, [{oldText: 'absent', newText: 'new', replaceAll: true}], signal), /at least once/)
  await f.workspace.editMany('x', version, [{oldText: 'same', newText: 'new', replaceAll: true}], signal)
  assert.equal((await f.workspace.read('x', signal)).content, 'new new')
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
  await symlink(join(f.root, 'nested'), join(f.root, 'linked'), 'junction')
  await writeFile(join(f.root, 'invalid'), Buffer.from([0xff]))
  await writeFile(join(f.root, 'binary'), Buffer.from([0]))
  await writeFile(join(f.root, 'large'), Buffer.alloc(f.workspace.maxBytes + 1, 97))
  for (const path of ['../escape', '/tmp/outside', 'linked', 'linked/new', 'invalid', 'binary', 'large', '.']) {
    await assert.rejects(f.workspace.read(path, signal))
  }
  await assert.rejects(f.workspace.write('linked/missing/new', 'x', undefined, signal), /Links/)
  await assert.rejects(f.workspace.write('new', '\ud800', undefined, signal), /UTF-8/)
  assert.equal((await f.workspace.write('new', 'x'.repeat(f.workspace.maxBytes + 1), undefined, signal)).bytes, f.workspace.maxBytes + 1,
    'The size of the text a call is given refuses nothing')
  const original = f.workspace.version
  assert.equal(new Workspace(f.root).version, original)
  const moved = f.root + '-moved'
  await rename(f.root, moved)
  t.after(() => rm(moved, { recursive: true, force: true }))
  await mkdir(f.root)
  await assert.rejects(f.workspace.directory(), /root has changed/)
  await assert.rejects(f.workspace.write('new/child/file', 'x', undefined, signal), /root has changed/)
  assert.deepEqual(await readdir(f.root), [])
  assert.notEqual(new Workspace(f.root).version, original)
})

test('host composition requires workspace separation from storage and pins physical resources', async t => {
  const f = await fixture(t)
  const bind = async (host: HostComponents) => {
    const machine = await compose(new MemoryStore(), owner => host.bind(owner, [], {version: 'fixture', entries: () => []}), 1)
    t.after(async () => {await host.close(); await machine.close()})
    return machine.targets
  }
  assert.equal((await bind(await new HostComponents(undefined, undefined, {packages: [{package: 'berry/local-computer@3'}], capabilities: ["computer.exec"]}).open())).some(binding => binding.id === "computer.exec"), false)
  await assert.rejects(() => new HostComponents({ workspace: f.root, state: join(f.root, 'state.sqlite'), environment: {} }).open(), /outside/)
  await symlink(f.root, join(f.root, 'alias'), 'junction')
  await assert.rejects(() => new HostComponents({ workspace: f.root, state: join(f.root, 'alias', 'state.sqlite'), environment: {} }).open(), /outside/)
  const first = await new HostComponents({ workspace: f.root, state: `${f.root}.sqlite`, environment: { PATH: '/bin' } }, undefined, {packages: [{package: 'berry/local-computer@3'}], capabilities: ["computer.exec", "computer.read_text"]}).open()
  const second = await new HostComponents({ workspace: f.root, state: `${f.root}.sqlite`, environment: { PATH: '/usr/bin' } }, undefined, {packages: [{package: 'berry/local-computer@3'}], capabilities: ["computer.exec", "computer.read_text"]}).open()
  t.after(async () => { await first.close(); await second.close() })
  const firstBindings = await bind(first), secondBindings = await bind(second)
  assert.notEqual(firstBindings.find(b => b.id === "computer.exec")!.version, secondBindings.find(b => b.id === "computer.exec")!.version)
  assert.equal(firstBindings.find(b => b.id === "computer.read_text")!.version, secondBindings.find(b => b.id === "computer.read_text")!.version)
})

test('deletion is a recorded workspace operation bounded like every other', async t => {
  const f = await fixture(t)
  assert.equal((await f.call("computer.create_directory", { path: 'probe-1/nested' })).isError, false)
  await writeFile(join(f.root, 'probe-1/nested/a.txt'), 'a')
  await writeFile(join(f.root, 'probe-1/b.txt'), 'b')
  await writeFile(join(f.root, 'keep.txt'), 'keep')
  const removed = await f.call("computer.delete", { path: 'probe-1' })
  assert.deepEqual(removed, { isError: false, content: { path: 'probe-1', kind: 'directory', entries: 3 } })
  assert.equal((await f.call("computer.list_directory", {})).content && JSON.stringify((await f.call("computer.list_directory", {})).content).includes('probe-1'), false)
  assert.deepEqual(await f.call("computer.delete", { path: 'keep.txt' }), { isError: false, content: { path: 'keep.txt', kind: 'file' } })
  // The root, a missing path, a path outside and a link are refused without effect.
  await symlink(join(f.root, 'elsewhere'), join(f.root, 'link'), 'junction')
  for (const path of ['.', '', 'missing', '../escape', 'link']) assert.equal((await f.call("computer.delete", { path })).isError, true, path)
  assert.match(String((await f.call("computer.delete", { path: '.' })).content), /root cannot be deleted/)
})

test('directory creation and media reads share workspace boundaries and preserve exact bytes', async t => {
  const f = await fixture(t)
  assert.equal((await f.call("computer.create_directory", { path: 'project/assets' })).isError, false)
  assert.equal((await f.call("computer.create_directory", { path: 'project/assets' })).isError, false)
  const bytes = Buffer.from([0, 255, 128, 10, 42])
  await writeFile(join(f.root, 'project/assets/input.bin'), bytes)
  const read = await f.call("computer.read_media", { path: 'project/assets/input.bin', mediaType: 'application/octet-stream' })
  assert.equal(read.isError, false)
  const parts = (read.content as { parts: { text?: string; raw?: string; mediaType?: string }[] }).parts
  assert.deepEqual(Buffer.from(parts[1]!.raw!, 'base64'), bytes)
  assert.equal(parts[1]!.mediaType, 'application/octet-stream')
  assert.equal(JSON.parse(parts[0]!.text!).version, `sha256:${createHash('sha256').update(bytes).digest('hex')}`)
  assert.equal((await f.call("computer.read_text", { path: 'project/assets/input.bin' })).isError, true)
  await symlink(join(f.root, 'project'), join(f.root, 'alias'), 'junction')
  for (const path of ['../escape', join(f.root + '-outside', 'child'), 'alias/child', 'project/assets/input.bin/child']) {
    assert.equal((await f.call("computer.create_directory", { path })).isError, true)
  }
  assert.equal((await f.call("computer.read_media", { path: 'alias/assets/input.bin', mediaType: 'application/octet-stream' })).isError, true)
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(f.workspace.createDirectory('cancelled/nested', abort.signal), /abort/i)
  assert.equal((await readdir(f.root)).includes('cancelled'), false)
})

test('an empty replacement version refuses before path creation and identifies the argument error', async t => {
  const f = await fixture(t)
  const refused = await f.call("computer.write_text", {path: 'new/index.html', content: 'hello', version: ''})
  assert.equal(refused.isError, true)
  assert.match(String(refused.content), /Omit version to create a new file/)
  assert.deepEqual(await readdir(f.root), [])
  assert.equal((await f.call("computer.write_text", {path: 'new/index.html', content: 'hello'})).isError, false)
  assert.equal((await f.call("computer.write_text", {path: 'new/index.html', content: 'overwrite', version: ''})).isError, true)
  assert.equal(await readFile(join(f.root, 'new/index.html'), 'utf8'), 'hello')
})

test('a larger image is read as a smaller copy within the media limit, its file unchanged', async t => {
  const f = await fixture(t)
  const png = await sharp(randomBytes(1800 * 1200 * 3), {raw: {width: 1800, height: 1200, channels: 3}}).png().toBuffer()
  assert.ok(png.length > f.workspace.maxBytes)
  await writeFile(join(f.root, 'photo.png'), png)
  const read = await f.call("computer.read_media", {path: 'photo.png', mediaType: 'image/png'})
  assert.equal(read.isError, false, JSON.stringify(read.content))
  const [summary, image] = (read.content as {parts: {text?: string; raw?: string; mediaType?: string}[]}).parts
  const described = JSON.parse(summary!.text!)
  assert.equal(described.bytes, png.length)
  assert.equal(described.version, `sha256:${createHash('sha256').update(png).digest('hex')}`, 'The version names the file, not its copy')
  assert.equal(image!.mediaType, 'image/jpeg')
  const shown = Buffer.from(image!.raw!, 'base64')
  assert.ok(shown.length <= f.workspace.maxBytes && shown.length === described.shown.bytes)
  assert.equal((await sharp(shown).metadata()).width, described.shown.width)
  assert.deepEqual(await readFile(join(f.root, 'photo.png')), png)
  await writeFile(join(f.root, 'large.bin'), Buffer.alloc(f.workspace.maxBytes + 1))
  assert.equal((await f.call("computer.read_media", {path: 'large.bin', mediaType: 'application/octet-stream'})).isError, true, 'Other media keeps its limit')
  await writeFile(join(f.root, 'broken.png'), Buffer.alloc(f.workspace.maxBytes + 1, 7))
  assert.match(String((await f.call("computer.read_media", {path: 'broken.png', mediaType: 'image/png'})).content), /not a readable image\/png image/)
})
