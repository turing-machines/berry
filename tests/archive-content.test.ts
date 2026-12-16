import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {readFile as readBytes, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {Archive} from '../adapters/archive/archive.ts'
import {TarArchive} from '../adapters/archive/tar.ts'
import {archiveOperation} from '../adapters/archive/operation.ts'
import {archiveBindings} from '../adapters/archive/bindings.ts'
import {documentSession} from './fixtures/document-session.ts'
import {archivePreviews} from './fixtures/archive-previews.ts'
import {archive as zipFixture} from './fixtures/package-archive.ts'
import {fileFormat} from '../utils/file-format.ts'
import type {ArchiveEntry} from '../adapters/archive/contract.ts'
import type {Reference} from '../runtime/memory/reference.ts'
import type {Value} from '../runtime/memory/value.ts'

const open = (name: string, bytes = archivePreviews[name]!) => new Archive(bytes, fileFormat(name)!.mediaTypes[0]!, name)
const member = async (archive: Archive, index: number, password?: string) => {
  const result = await archive.read(index, password)
  assert.ok(!('password' in result))
  return Buffer.from(result.bytes)
}

test('ZIP edits preserve encrypted operands without passwords and reopen replacement bytes', async () => {
  const original = Buffer.from(archivePreviews['encrypted.zip']!), archive = open('encrypted.zip')
  try {
    await archive.entries()
    const added = await archive.edit([], [{name: 'notes.txt', bytes: Buffer.from('First notes')}])
    // The authored fixture has one encrypted record before its central
    // directory. Keep its complete local header and ciphertext byte-for-byte.
    const directory = original.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    assert.ok(directory > 0)
    assert.deepEqual(Buffer.from(added.bytes.subarray(0, directory)), original.subarray(0, directory))
    const second = open('encrypted.zip', Buffer.from(added.bytes))
    try {
      const entries = await second.entries()
      assert.equal(entries[0]!.encrypted, true)
      assert.equal((await member(second, 0, 'berry-archive')).toString(), 'Encrypted original bytes')
      const edited = await second.edit([{index: 1, name: '資料/notes.txt', bytes: Buffer.from('Updated notes')}])
      const third = open('encrypted.zip', Buffer.from(edited.bytes))
      try {
        assert.deepEqual((await third.entries()).map(entry => entry.name), ['private.txt', '資料/notes.txt'])
        assert.equal((await member(third, 0, 'berry-archive')).toString(), 'Encrypted original bytes')
        assert.equal((await member(third, 1)).toString(), 'Updated notes')
      } finally {await third.close()}
    } finally {await second.close()}
    await assert.rejects(archive.edit([{index: 0, bytes: Buffer.from('Lost encryption')}]), /encrypted/)
    assert.deepEqual(archivePreviews['encrypted.zip'], original)
  } finally {await archive.close()}
})

test('ZIP refuses duplicate output names and preserves links when an explicit removal resolves a duplicate', async () => {
  const archive = open('files.zip')
  try {
    await archive.entries()
    await assert.rejects(archive.edit([{index: 3, bytes: Buffer.from('Changed')}]), /duplicate|exists/i)
    const result = await archive.edit([{index: 4, remove: true}, {index: 3, bytes: Buffer.from('Changed')}])
    const reopened = open('files.zip', Buffer.from(result.bytes))
    try {
      const entries = await reopened.entries()
      assert.equal(entries.length, 7)
      const index = (name: string) => entries.find(entry => entry.name === name)!.index
      assert.equal(entries[index('shortcut')]!.kind, 'link')
      assert.equal((await member(reopened, index('same.txt'))).toString(), 'Changed')
      assert.deepEqual(await member(reopened, index('image.svg')), await member(archive, 2))
      assert.deepEqual(await member(reopened, index('nested.zip')), await member(archive, 7))
    } finally {await reopened.close()}
  } finally {await archive.close()}
})

test('TAR keeps duplicate identity, header metadata and links while editing PAX names', async () => {
  const original = archivePreviews['files.tar']!, archive = open('files.tar')
  const headers = async (bytes: Uint8Array) => {
    const tar = new TarArchive(bytes)
    try {return (await Array.fromAsync(tar.entries())).map(entry => entry.source as Record<string, unknown>)}
    finally {tar.close()}
  }
  try {
    await archive.entries()
    await assert.rejects(archive.edit([{index: 3, bytes: Buffer.from('Changed')}]), /sparse/)
    const edited = await archive.edit([{index: 9, remove: true}, {index: 3, bytes: Buffer.from('Only second duplicate')},
      {index: 4, name: '資料/renamed.txt'}, {index: 5, name: 'short.txt'}], [{name: 'added.txt', bytes: Buffer.from('New member')}])
    const reopened = open('files.tar', Buffer.from(edited.bytes))
    try {
      const entries = await reopened.entries()
      assert.equal(entries.length, 10)
      assert.equal((await member(reopened, 2)).toString(), 'First TAR duplicate')
      assert.equal((await member(reopened, 3)).toString(), 'Only second duplicate')
      assert.equal(entries[4]!.name, '資料/renamed.txt')
      assert.equal(entries[5]!.name, 'short.txt')
      assert.deepEqual(entries.slice(6, 9).map(entry => entry.kind), ['link', 'link', 'special'])
      for (const index of [1, 2, 4, 5]) assert.deepEqual(await member(reopened, index), await member(archive, index))
      const before = await headers(original), after = await headers(edited.bytes)
      for (const index of [0, 1, 2, 6, 7, 8]) {
        const {byteOffset: _before, ...expected} = before[index]!
        const {byteOffset: _after, ...actual} = after[index]!
        assert.deepEqual(actual, expected, 'Untouched TAR header ' + index)
      }
    } finally {await reopened.close()}
  } finally {await archive.close()}
})

test('an archive edit cannot silently discard bytes of an unreadable directory', async () => {
  const bytes = Buffer.from(zipFixture([{name: 'folder/', content: 'Directory payload', mode: 0x41ff},
    {name: 'file.txt', content: 'Original file'}]))
  const archive = open('payload.zip', bytes)
  try {
    const entries = await archive.entries()
    assert.equal(entries[0]!.kind, 'directory')
    assert.equal(entries[0]!.bytes, 17)
    const preserved = await archive.edit([{index: 1, bytes: Buffer.from('Changed file')}])
    assert.equal(preserved.entries.find(entry => entry.name === 'folder/')!.bytes, 17)
    await assert.rejects(archive.edit([{index: 0, name: 'renamed-folder/'}]), /member size/)
    assert.equal((await member(archive, 1)).toString(), 'Original file')
    const edited = await archive.edit([{index: 0, remove: true}, {index: 1, bytes: Buffer.from('Changed file')}])
    assert.equal(edited.entries.length, 1, 'Only explicit removal permits discarding the directory record')
  } finally {await archive.close()}
})

test('TAR refuses vendor permission broadening while an explicit removal remains possible', async () => {
  const bytes = Buffer.from(archivePreviews['files.tar']!)
  // Author a valid USTAR header with mode 0000; replace its checksum after the
  // equal-width edit. This case must not inherit the vendor writer's defaults.
  bytes.write('0000000\0', 100, 'ascii')
  bytes.fill(0x20, 148, 156)
  const checksum = bytes.subarray(0, 512).reduce((sum, byte) => sum + byte, 0)
  bytes.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
  const tar = new TarArchive(bytes)
  try {assert.equal(((await Array.fromAsync(tar.entries()))[0]!.source as {mode: number}).mode, 0)}
  finally {tar.close()}
  const archive = open('files.tar', bytes)
  try {
    await archive.entries()
    await assert.rejects(archive.edit([{index: 9, remove: true}]), /zero-permission/)
    assert.equal((await archive.edit([{index: 0, remove: true}, {index: 9, remove: true}])).entries.length, 8)
  } finally {await archive.close()}
})

test('7z solid archives preserve unchanged files and duplicate ordinal identity through the native writer', async () => {
  for (const name of ['files.7z', 'duplicates.7z']) {
    const original = Buffer.from(archivePreviews[name]!), archive = open(name)
    try {
      const before = await archive.entries()
      const edited = await archive.edit([{index: 3, bytes: Buffer.from('Second solid member edited')}], [{name: 'new.txt', bytes: Buffer.from('Added')}])
      const reopened = open(name, Buffer.from(edited.bytes))
      try {
        const after = await reopened.entries(), files = after.filter(entry => entry.kind === 'file')
        const expected = before.filter(entry => entry.kind === 'file')
        assert.equal(after.length, before.length + 1)
        assert.equal(after.filter(entry => entry.kind === 'link').length, before.filter(entry => entry.kind === 'link').length)
        for (const [index, entry] of expected.entries()) {
          assert.equal(files[index]!.name, entry.name)
          assert.deepEqual(await member(reopened, files[index]!.index), entry.index === 3 ? Buffer.from('Second solid member edited') : await member(archive, entry.index))
        }
        assert.equal((await member(reopened, files.at(-1)!.index)).toString(), 'Added')
      } finally {await reopened.close()}
      assert.deepEqual(archivePreviews[name], original)
    } finally {await archive.close()}
  }
})

test('compressed streams replace exactly one member, including empty content, and RAR remains readable', async () => {
  for (const extension of ['gz', 'bz2', 'xz', 'zst']) {
    const name = 'notes.txt.' + extension, archive = open(name)
    try {
      await archive.entries()
      await assert.rejects(archive.edit([{index: 0, name: 'changed'}]), /one member/)
      for (const content of [Buffer.from('Edited compressed bytes'), Buffer.alloc(0)]) {
        const edited = await archive.edit([{index: 0, bytes: content}]), reopened = open(name, Buffer.from(edited.bytes))
        try {await reopened.entries(); assert.deepEqual(await member(reopened, 0), content)}
        finally {await reopened.close()}
      }
    } finally {await archive.close()}
  }
  const rar = open('rar5.rar')
  try {await rar.entries(); assert.ok((await member(rar, 0)).length); await assert.rejects(rar.edit([{index: 0, remove: true}]), /RAR writing/)}
  finally {await rar.close()}
})

async function fixture(t: TestContext) {
  const docs = await documentSession(t, archiveBindings())
  return {directory: docs.directory, bytes: docs.bytes, request: docs.request, inspect: docs.invoke, entry: docs.entry,
    offer: docs.offer, get retained() {return docs.retained},
    store: (bytes: Uint8Array, name: string) => docs.offer(bytes, name, fileFormat(name)?.mediaTypes[0] ?? 'application/octet-stream'),
    async invoke(name: string, file: Reference, args: Record<string, Value> = {}) {
      return await docs.invoke('archive.' + name, {file, ...args}) as {file: Reference; document: {entries: ArchiveEntry[]}; sha256: string}
    }}
}

test('archive Tools use only retained operands and publish through the existing Files version fence', async t => {
  const owner = await fixture(t), original = archivePreviews['files.7z']!, source = await owner.store(original, 'files.7z')
  const replacement = await owner.store(Buffer.from('Published archive member'), 'content.txt')
  const edited = await owner.invoke('edit', source, {filename: 'files.7z', changes: [{index: 3, file: replacement}]})
  const entry = edited.document.entries.find(entry => entry.name === 'beta.txt')!
  const extracted = await owner.invoke('read', edited.file, {index: entry.index})
  assert.equal((await owner.bytes(extracted.file)).toString(), 'Published archive member')
  assert.deepEqual(await owner.bytes(source), original)
  const root = owner.directory
  await writeFile(join(root, 'files.7z'), original)
  const version = (await owner.inspect('files.read', {file: source, length: 0}) as {sha256: string}).sha256
  const publish = () => owner.request('files.export', {path: 'files.7z', file: edited.file, version})
  assert.deepEqual(await readBytes(join(root, 'files.7z')), original)
  assert.equal((await publish()).status, 'completed')
  assert.deepEqual(await readBytes(join(root, 'files.7z')), await owner.bytes(edited.file))
  assert.match(String((await publish()).value), /version conflict/i)
})

test('packaged documents expose their compressed members through the retained archive reader', async t => {
  const owner = await fixture(t)
  for (const [filename, member] of [['report.docx', 'word/document.xml'], ['inventory.xlsx', 'xl/workbook.xml']] as const) {
    const bytes = await readBytes(new URL('./fixtures/documents/' + filename, import.meta.url))
    const source = await owner.store(bytes, filename)
    const directory = await owner.invoke('read', source)
    const entry = directory.document.entries.find(entry => entry.name === member)
    assert.ok(entry)
    const result = await owner.invoke('read', source, {index: entry.index})
    assert.match((await owner.bytes(result.file)).toString(), /<\?xml/)
    assert.deepEqual(await owner.bytes(source), bytes)
  }
})

test('archive Tools refuse ambiguous changes and inaccessible operands before retaining output', async t => {
  const owner = await fixture(t), source = await owner.store(archivePreviews['files.tar']!, 'files.tar')
  const other = await owner.entry('other')
  const replacement = await owner.offer(Buffer.from('Outside operand'), 'content.txt', 'text/plain', other), count = owner.retained
  for (const changes of [[], [{index: 999, remove: true}], [{index: 2}, {index: 2, remove: true}],
    [{index: 2, name: '../escape'}], [{index: 2, remove: true, name: 'also-rename'}], [{index: 0, file: replacement}]]) {
    const result = await owner.request('archive.edit', {file: source, filename: 'refused.tar', ...changes.length ? {changes} : {}})
    assert.equal(result.status, 'failed', JSON.stringify(result))
  }
  const denied = await owner.request('archive.edit', {file: source, filename: 'refused.tar', changes: [{index: 2, file: replacement}]})
  assert.match(String(denied.value), /outside the delegated operands/)
  assert.equal(owner.retained, count)
  const readOnly = await owner.entry('reader', false)
  const captured = await owner.offer(archivePreviews['files.tar']!, 'files.tar', 'application/x-tar', readOnly)
  assert.equal((await readOnly('archive.read', {file: captured})).status, 'completed')
  assert.equal((await readOnly('archive.read', {file: captured, index: 2})).status, 'failed')
})

test('archive worker cancellation joins processing without publishing a result', async t => {
  const controller = new AbortController()
  const pending = archiveOperation(archivePreviews['files.7z']!, 'application/x-7z-compressed', 'files.7z', {operation: 'read'}, controller.signal)
  controller.abort(new Error('Archive operation cancelled'))
  await assert.rejects(pending, /Archive operation cancelled/)
  const next = await archiveOperation(archivePreviews['files.7z']!, 'application/x-7z-compressed', 'files.7z', {operation: 'read'}, t.signal)
  assert.ok(next.document)
})
