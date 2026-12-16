import {readFileSync} from 'node:fs'

// Python zipfile authored the plain archives and Unix link metadata. zip.js
// authored AES/ZIP64 encryption. Corruption fixtures alter CRC payload bytes,
// truncate the end record or lie in both size headers. Python tarfile/gzip
// authored PAX/GNU paths, duplicate members, links, sparse metadata and streams;
// corrupt variants alter a header/CRC, truncate or concatenate. 7z-wasm 1.2.0
// authored the 7z fixtures; edited UTF-16 names retain both header CRCs to test
// duplicate identity and traversal. Python bz2/lzma and libzstd authored streams.
// RAR fixtures come from libarchive 3.8.10's test suite; see LICENSE.libarchive.
// One inventory defines refusal fixtures and the member that triggers decoding.
// Browser and packaged journeys must not maintain divergent filename/count lists.
export const refusedArchivePreviews: readonly {name: string; member?: string}[] = [
  {name: 'bad-crc.zip', member: 'payload.txt'}, {name: 'false-size.zip', member: 'payload.bin'},
  ...['truncated.zip', 'unsafe.zip', 'too-many.zip', 'bad-header.tar', 'truncated.tar', 'unsafe.tar', 'too-many.tar',
    'truncated.7z', 'unsafe.7z', 'too-many.7z', 'encrypted.7z', 'encrypted-header.7z',
    'rar5-encrypted.rar', 'rar5-encrypted-header.rar', 'rar5-incomplete-volume.rar', 'malformed.rar'].map(name => ({name})),
  ...['bad-crc', 'truncated', 'concatenated', 'large'].map(member => ({name: member + '.gz', member})),
  {name: 'bad-crc.7z', member: 'alpha.txt'}, {name: 'dictionary.xz', member: 'dictionary'},
  ...['bz2', 'xz', 'zst'].flatMap(extension => ['bad-crc', 'truncated', 'trailing', 'large'].map(member => ({name: member + '.' + extension, member}))),
]
export const archivePreviews = Object.fromEntries(['files.zip', 'encrypted.zip', 'large.zip',
  'files.tar', 'files.tgz', 'gnu.tar', 'notes.txt.gz', 'files.7z', 'duplicates.7z',
  'rar4.rar', 'rar4-unicode.rar', 'rar5.rar', 'rar5-solid.rar', 'rar5-symlink.rar', 'rar5-hardlink.rar',
  ...['bz2', 'xz', 'zst'].flatMap(extension => ['notes.txt', 'empty', 'concatenated', 'nested.' + extension].map(name => name + '.' + extension)),
  'files.tbz2', 'files.txz', 'files.tzst', ...refusedArchivePreviews.map(fixture => fixture.name)]
  .map(name => [name, readFileSync(new URL('./archives/' + name, import.meta.url))]))
