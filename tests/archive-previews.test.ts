import {test} from 'node:test'
import assert from 'node:assert/strict'
import {archivePreviews, refusedArchivePreviews} from './fixtures/archive-previews.ts'
import {fileFormat, mediaFormat} from '../utils/file-format.ts'

const {Archive} = await import(new URL('../adapters/archive/archive.ts', import.meta.url).href)
const open = (name: string) => new Archive(archivePreviews[name], fileFormat(name)!.mediaTypes[0], name)

test('ZIP preserves duplicate identity and Unicode while refusing links as files', async () => {
  const archive = open('files.zip')
  try {
    const entries = await archive.entries()
    assert.equal(entries.length, 8)
    assert.equal(entries[0].kind, 'directory')
    assert.equal(entries[6].kind, 'link')
    assert.equal(entries[6].readable, false)
    assert.equal(entries[3].name, entries[4].name)
    assert.equal(Buffer.from((await archive.read(3)).bytes).toString(), 'First duplicate')
    assert.equal(Buffer.from((await archive.read(4)).bytes).toString(), 'Second duplicate')
    assert.equal(entries[5].name, '資料/notes.txt')
    await assert.rejects(archive.read(0), /not a regular file/)
    await assert.rejects(archive.read(6), /not a regular file/)
    await assert.rejects(archive.read(-1), /not a regular file/)
    await assert.rejects(archive.read(0.5), /not a regular file/)
  } finally {await archive.close()}
  assert.equal(fileFormat('files.zip')?.preview, 'archive')
  assert.equal(fileFormat('files.rar')?.preview, 'archive')
})

test('ZIP publishes no partial directory and checks decoded bytes before release', async () => {
  for (const {name} of refusedArchivePreviews.filter(fixture => fixture.name.endsWith('.zip') && !fixture.member)) {
    const archive = open(name)
    try {await assert.rejects(archive.entries()); await assert.rejects(archive.read(0))}
    finally {await archive.close()}
  }
  for (const {name} of refusedArchivePreviews.filter(fixture => fixture.name.endsWith('.zip') && fixture.member)) {
    const archive = open(name)
    try {await archive.entries(); await assert.rejects(archive.read(0), name === 'bad-crc.zip' ? /CRC32/ : /size/i)}
    finally {await archive.close()}
  }
})

test('ZIP lists large files without expanding them and supports an explicit password retry', async () => {
  const large = open('large.zip')
  try {
    const entries = await large.entries()
    assert.equal(entries[0].bytes, 65 * 1024 ** 2)
    assert.equal(entries[0].readable, false)
    await assert.rejects(large.read(0), /allowance/)
  } finally {await large.close()}
  const encrypted = open('encrypted.zip')
  try {
    const entries = await encrypted.entries()
    assert.equal(entries[0].encrypted, true)
    assert.deepEqual(await encrypted.read(0), {password: true})
    assert.deepEqual(await encrypted.read(0, 'incorrect'), {password: true})
    assert.equal(Buffer.from((await encrypted.read(0, 'berry-archive')).bytes).toString(), 'Encrypted original bytes')
  } finally {await encrypted.close()}
})

test('TAR admits PAX/GNU names and duplicates without treating links or sparse extents as files', async () => {
  const archive = open('files.tar')
  try {
    const entries = await archive.entries()
    assert.equal(entries.length, 10)
    assert.equal(entries[0].kind, 'directory')
    assert.equal(entries[2].name, entries[3].name)
    assert.equal(Buffer.from((await archive.read(2)).bytes).toString(), 'First TAR duplicate')
    assert.equal(Buffer.from((await archive.read(3)).bytes).toString(), 'Second TAR duplicate')
    assert.equal(entries[4].name, '資料/notes.txt')
    assert.equal(entries[5].name, 'long/' + 'segment/'.repeat(20) + 'notes.txt')
    for (const index of [0, 6, 7, 8, 9]) {
      assert.equal(entries[index].readable, false)
      await assert.rejects(archive.read(index), /not a regular file/)
    }
    assert.deepEqual(entries.slice(6).map((entry: {kind: string}) => entry.kind), ['link', 'link', 'special', 'special'])
    await assert.rejects(archive.read(0.5), /not a regular file/)
  } finally {await archive.close()}
  const gnu = open('gnu.tar')
  try {
    const entries = await gnu.entries()
    assert.equal(entries[0].name, 'long/' + 'segment/'.repeat(20) + 'notes.txt')
    assert.equal(Buffer.from((await gnu.read(0)).bytes).toString(), 'Long PAX path')
  } finally {await gnu.close()}
})

test('TAR rejects incomplete directories, corrupt headers, traversal and entry overflow atomically', async () => {
  for (const {name} of refusedArchivePreviews.filter(fixture => fixture.name.endsWith('.tar'))) {
    const archive = open(name)
    try {await assert.rejects(archive.entries()); await assert.rejects(archive.read(0))}
    finally {await archive.close()}
  }
})

test('Gzip verifies bytes and exposes the same nested archive contract without trusting a trailer size', async () => {
  for (const [name, member, expected] of [['notes.txt.gz', 'notes.txt', Buffer.from('Gzip original bytes')],
    ['files.tgz', 'files.tar', archivePreviews['files.tar']]] as const) {
    const archive = open(name)
    try {
      const entries = await archive.entries()
      assert.equal(entries[0].name, member)
      assert.equal(entries[0].bytes, undefined)
      const decoded = await archive.read(0)
      assert.deepEqual(Buffer.from(decoded.bytes), expected)
      if (member === 'files.tar') {
        const nested = new Archive(decoded.bytes, fileFormat(decoded.name)!.mediaTypes[0], decoded.name)
        try {
          assert.equal((await nested.entries()).length, 10)
          assert.equal(Buffer.from((await nested.read(3)).bytes).toString(), 'Second TAR duplicate')
        } finally {await nested.close()}
      }
    } finally {await archive.close()}
  }
  assert.equal(mediaFormat('application/x-gzip', 'notes.txt.gz').preview, 'archive')
  assert.equal(mediaFormat('application/javascript', 'notes.txt.gz').preview, undefined)
  assert.equal(mediaFormat('application/x-tar', 'file.zip').mediaTypes[0], 'application/x-tar')
})

test('Gzip refuses CRC errors, truncation, extra members and excessive expansion before releasing content', async () => {
  for (const {name} of refusedArchivePreviews.filter(fixture => fixture.name.endsWith('.gz'))) {
    const archive = open(name)
    try {
      await archive.entries()
      await assert.rejects(archive.read(0), name === 'large.gz' ? /allowance/ : /./)
    } finally {await archive.close()}
  }
})

test('coarse archive MIME refines only archive names and never chooses a codec without one', async () => {
  for (const mime of ['application/x-compressed', 'Application/X-Compressed; name="files.tgz"']) {
    assert.equal(mediaFormat(mime, 'files.tgz'), fileFormat('files.tgz'))
    assert.equal(mediaFormat(mime, 'files.zip'), fileFormat('files.zip'))
    assert.equal(mediaFormat(mime, 'files.rar'), fileFormat('files.rar'))
    for (const name of ['', 'unknown.bin', 'image.svg', 'script.js', 'notes.md']) {
      const format = mediaFormat(mime, name)
      assert.equal(format.kind, 'archive')
      assert.equal(format.preview, undefined)
      assert.equal(format.text, undefined)
    }
    const archive = new Archive(archivePreviews['files.tgz'], mime, 'files.tgz')
    try {
      assert.equal((await archive.entries())[0].name, 'files.tar')
      assert.deepEqual(Buffer.from((await archive.read(0)).bytes), archivePreviews['files.tar'])
    } finally {await archive.close()}
  }
  assert.equal(mediaFormat('application/gzip', 'files.zip').mediaTypes[0], 'application/gzip')
  assert.equal(mediaFormat('application/zip', 'files.tgz').mediaTypes[0], 'application/zip')
  assert.equal(mediaFormat('text/javascript', 'files.tgz').preview, undefined)
})

test('7z preserves solid members, duplicate ordinal identity, Unicode and link classification', async () => {
  const archive = open('files.7z')
  try {
    const entries = await archive.entries()
    assert.equal(entries.length, 7)
    assert.equal(entries[3].name, 'beta.txt')
    assert.equal(Buffer.from((await archive.read(3)).bytes).toString(), 'Second solid member\n'.repeat(1000))
    assert.equal(Buffer.from((await archive.read(2)).bytes).toString(), 'First solid member\n'.repeat(1000))
    assert.equal(entries[6].name, '資料/notes.txt')
    assert.equal(Buffer.from((await archive.read(6)).bytes).toString(), 'Unicode 7z bytes')
    assert.equal(entries[5].kind, 'link'); assert.equal(entries[5].readable, false)
    await assert.rejects(archive.read(5), /not a regular file/)
  } finally {await archive.close()}
  const duplicates = open('duplicates.7z')
  try {
    const entries = await duplicates.entries()
    assert.equal(entries[2].name, 'alpha.txt'); assert.equal(entries[3].name, 'alpha.txt')
    assert.equal(Buffer.from((await duplicates.read(3)).bytes).toString(), 'Second solid member\n'.repeat(1000))
    assert.equal(Buffer.from((await duplicates.read(2)).bytes).toString(), 'First solid member\n'.repeat(1000))
  } finally {await duplicates.close()}
})

test('RAR4 and RAR5 expose original bytes, preserve Unicode and never follow links', async () => {
  for (const [name, member, text] of [['rar4.rar', 'test.txt', 'test text document\r\n'],
    ['rar5.rar', 'helloworld.txt', 'hello libarchive test suite!\n'],
    ['rar5-symlink.rar', 'file.txt', '1234\n'], ['rar5-hardlink.rar', 'file.txt', '1234\n']]) {
    const archive = open(name!)
    try {
      const entries = await archive.entries()
      assert.equal(entries[0].name, member)
      assert.equal(Buffer.from((await archive.read(0)).bytes).toString(), text)
      for (let index = 0; index < entries.length; index++) if (entries[index].kind !== 'file') {
        assert.equal(entries[index].readable, false)
        await assert.rejects(archive.read(index), /not a regular file/)
      }
    } finally {await archive.close()}
  }
  const unicode = open('rar4-unicode.rar')
  try {
    const entries = await unicode.entries()
    assert.equal(entries[1].name, '表だよ/漢字長いファイル名long-filename-in-漢字.txt')
    assert.equal(Buffer.from((await unicode.read(1)).bytes).toString(), 'kanji')
    assert.equal(entries[4].kind, 'link')
  } finally {await unicode.close()}
  const solid = open('rar5-solid.rar')
  try {
    assert.equal((await solid.entries()).length, 4)
    for (const index of [3, 0, 2]) {
      // The upstream fixture generator's polynomial, independent of decoding.
      const expected = Buffer.alloc(4096)
      for (let word = 0; word < 1024; word++) {const k = word + 1; expected.writeUInt32LE(Math.max(0, k * k - 3 * k + 2 + index), word * 4)}
      assert.deepEqual(Buffer.from((await solid.read(index)).bytes), expected)
    }
  } finally {await solid.close()}
})

test('vendor archives refuse partial directories, damaged members and unsupported encryption', async () => {
  for (const {name} of refusedArchivePreviews.filter(fixture => /\.(7z|rar)$/.test(fixture.name) && !fixture.member)) {
    const archive = open(name)
    try {await assert.rejects(archive.entries(), name.includes('encrypted') ? /encrypt/i : /./); await assert.rejects(archive.read(0))}
    finally {await archive.close()}
  }
  const crc = open('bad-crc.7z')
  try {await crc.entries(); await assert.rejects(crc.read(2), /CRC/)}
  finally {await crc.close()}
})

test('compressed streams preserve empty and concatenated content and open exactly one layer', async () => {
  for (const extension of ['bz2', 'xz', 'zst']) {
    for (const [name, expected] of [['notes.txt', Buffer.from('Compressed original bytes')], ['empty', Buffer.alloc(0)],
      ['concatenated', Buffer.from('Compressed original bytes'.repeat(2))],
      ['nested.' + extension, archivePreviews['notes.txt.' + extension]]] as const) {
      const archive = open(name + '.' + extension)
      try {
        const entries = await archive.entries()
        assert.equal(entries.length, 1); assert.equal(entries[0].bytes, undefined)
        assert.equal(entries[0].name, name)
        assert.deepEqual(Buffer.from((await archive.read(0)).bytes), expected)
      } finally {await archive.close()}
    }
  }
  for (const name of ['files.tbz2', 'files.txz', 'files.tzst']) {
    const archive = new Archive(archivePreviews[name], 'application/x-compressed', name)
    try {
      assert.equal((await archive.entries())[0].name, 'files.tar')
      assert.deepEqual(Buffer.from((await archive.read(0)).bytes), archivePreviews['files.tar'])
    } finally {await archive.close()}
  }
})

test('compressed streams refuse corrupt empty-looking results, trailing bytes, expansion and excessive dictionaries', async () => {
  for (const {name} of refusedArchivePreviews.filter(fixture => /\.(bz2|xz|zst)$/.test(fixture.name))) {
    const archive = open(name)
    try {await archive.entries(); await assert.rejects(archive.read(0), name.startsWith('large.') ? /allowance/ : name === 'dictionary.xz' ? /memory/i : /./)}
    finally {await archive.close()}
  }
  for (const name of ['false.7z', 'false.rar', 'false.bz2', 'false.xz', 'false.zst']) for (const bytes of [Buffer.from('This is plain text.'), archivePreviews['files.zip']]) {
    const archive = new Archive(bytes, fileFormat(name)!.mediaTypes[0], name)
    try {await assert.rejects(async () => {await archive.entries(); await archive.read(0)})}
    finally {await archive.close()}
  }
})
