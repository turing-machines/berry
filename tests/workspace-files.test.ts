import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {formatPatch} from '../utils/workspace-patch.ts'

test('file creation refuses an occupied destination before reading and preserves an intervening write', {timeout: 10000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-workspace-'))
  const workspace = new Workspace(root)
  try {
    const bytes = Buffer.from('retained')
    const expected = {bytes: bytes.length, sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}
    await workspace.write('occupied', 'original', undefined, t.signal)
    let reads = 0
    async function* source() {
      reads++
      yield bytes
    }
    await assert.rejects(workspace.restoreFile('occupied', source(), expected, t.signal), /absent destination/)
    assert.equal(reads, 0)
    async function* concurrent() {
      await workspace.write('incoming', 'another writer', undefined, t.signal)
      yield bytes
    }
    await assert.rejects(workspace.restoreFile('incoming', concurrent(), expected, t.signal), /absent destination/)
    assert.equal(await readFile(join(root, 'incoming'), 'utf8'), 'another writer')
  } finally {
    await workspace.close()
    await rm(root, {recursive: true, force: true})
  }
})

test('a text page advances by whole lines without relaxing a reader’s explicit byte limit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-workspace-'))
  const workspace = new Workspace(root)
  t.after(async () => {await workspace.close(); await rm(root, {recursive: true})})
  const long = '🌊'.repeat(262142) + '\r\n'
  const {version} = await workspace.write('map', 'start\n' + long + 'end', undefined, t.signal)
  const page = await workspace.window('map', 0, 200, t.signal)
  assert.equal(page.content, 'start\n' + long)
  assert.equal(page.version, version)
  assert.equal(page.total_lines, 3)
  assert.equal(page.next, 2)
  const tail = await workspace.window('map', page.next, 200, t.signal)
  assert.equal(tail.content, 'end')
  assert.equal(tail.next, undefined)
  await assert.rejects(workspace.lines('map', 2, 1, Buffer.byteLength(long) - 1, t.signal))
  assert.equal((await workspace.lines('map', 2, 1, Buffer.byteLength(long), t.signal)).content, long)
})

test('a model sees a file range again when the version changes or the earlier window is gone', async t => {
  const {generationMedia} = await import('../adapters/models/generation-media.ts')
  const {userContent} = await import('../adapters/models/openai/content.ts')
  const root = await mkdtemp(join(tmpdir(), 'berry-range-'))
  const workspace = new Workspace(root)
  t.after(async () => {await workspace.close(); await rm(root, {recursive: true, force: true})})
  const line = 'data'.repeat(100)
  const {version} = await workspace.write('map', 'start\n' + line, undefined, t.signal)
  const read = async (id: string, offset: number) => ({id, outcome: {status: 'completed' as const,
    value: await workspace.window('map', offset, 2, t.signal)}})
  const full = await read('one', 0), same = await read('two', 1)
  await workspace.write('map', 'changed\n' + line, version, t.signal)
  const changed = await read('three', 1)
  const project = async (...notifications: typeof full[]) => (await generationMedia({
    input: 'read', instructions: '', tools: [], turns: [], output: {}, config: {}, notifications,
  }, ['text'], 8192, {signal: t.signal, content: {async open() {throw Error('Unexpected file')}}}, userContent)).input.notifications
  const projected = await project(full, same, changed)
  assert.deepEqual(projected[0], full)
  const {content, ...rest} = same.outcome.value
  assert.equal(content, line)
  assert.deepEqual(projected[1]!.outcome.value, {...rest, call: 'two', alreadyVisible: true})
  const overlap = await project(same, full)
  assert.deepEqual(overlap[1]!.outcome.value, {...rest, offset: 0, call: 'one', unseen: [{offset: 0, content: 'start\n'}]})
  assert.deepEqual(projected[2], changed)
  assert.deepEqual(await project(same), [same])
})

test('only identical completed observations of the same request can refer to earlier visible output', async t => {
  const {generationMedia} = await import('../adapters/models/generation-media.ts')
  const {userContent} = await import('../adapters/models/openai/content.ts')
  const listing = {entries: ['a-long-directory-name', 'a-long-file-name.txt']}
  const changed = {entries: [...listing.entries, 'new.txt']}
  const calls = ['src', 'src', 'other', 'src'].map((path, i) => ({id: String(i), binding: 'list', input: {path}}))
  const results = [listing, listing, listing, changed].map((value, i) => ({id: String(i), outcome: {status: 'completed' as const, value}}))
  const turn = {id: 'model', notifications: [], response: {content: '', state: null, usage: null, calls}, results}
  const {input} = await generationMedia({input: 'check', instructions: '', tools: [], turns: [turn], output: {}, config: {}, notifications: []},
    ['text'], 8192, {signal: t.signal, content: {async open() {throw Error('Unexpected file')}}}, userContent)
  assert.deepEqual(input.turns[0]!.results.map(item => item.outcome!.value), [listing, {alreadyVisible: true, call: '1'}, listing, changed])
  assert.equal(results[1]!.outcome.value, listing)
})

test('a workspace publishes only edits to the observed version and refuses paths outside its root', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-workspace-'))
  const outside = await mkdtemp(join(tmpdir(), 'berry-neighbor-'))
  await using resources = new AsyncDisposableStack()
  resources.defer(async () => {await Promise.all([root, outside].map(path => rm(path, {recursive: true, force: true})))})
  const workspace = new Workspace(root)
  resources.defer(() => workspace.close())
  const reopened = new Workspace(root), neighborScope = new Workspace(outside)
  resources.defer(async () => {await Promise.all([reopened.close(), neighborScope.close()])})
  assert.deepEqual(workspace.reference, reopened.reference)
  assert.notDeepEqual(workspace.reference, neighborScope.reference)
  const original = await workspace.write('notes.txt', 'first', undefined, t.signal)
  const edited = await workspace.patch(formatPatch([{path: 'notes.txt', version: original.version, hunks: [{rows: [
    {kind: 'removed', text: 'first'},
    {kind: 'added', text: 'second'},
  ]}]}]), t.signal)
  assert.notEqual(edited.files[0]!.version, original.version)
  await assert.rejects(workspace.write('notes.txt', 'stale', original.version, t.signal))
  assert.equal((await workspace.read('notes.txt', t.signal)).content, 'second')

  const neighbor = join(outside, 'private.txt')
  await writeFile(neighbor, 'private')
  await symlink(outside, join(root, 'link'), 'junction')
  for (const path of [neighbor, 'link/private.txt']) {
    await assert.rejects(workspace.read(path, t.signal))
    await assert.rejects(workspace.write(path, 'replaced', undefined, t.signal))
    await assert.rejects(workspace.write(path.replace('private.txt', 'new.txt'), 'created', undefined, t.signal))
  }
  await assert.rejects(readFile(join(outside, 'new.txt')), {code: 'ENOENT'})
  assert.equal(await readFile(neighbor, 'utf8'), 'private')
  await workspace.createDirectory('nested', t.signal)
  const written = await workspace.write('nested/report.md', 'one\nRésumé\nRésumé', undefined, t.signal)
  await writeFile(join(root, 'binary'), Buffer.from([255, 0]))
  assert.deepEqual(await workspace.search('.', 'report.md', 'path', 5, t.signal),
    {matches: [{path: 'nested/report.md'}], skipped: 0, next: null})
  assert.deepEqual(await workspace.search('nested/report.md', 'Résumé', 'content', 5, t.signal),
    {version: written.version, matches: [{path: 'nested/report.md', line: 2, text: 'Résumé'}, {path: 'nested/report.md', line: 3, text: 'Résumé'}], skipped: 0, next: null})
  const page = await workspace.search('.', 'Résumé', 'content', 1, t.signal)
  assert.deepEqual(page.matches, [{path: 'nested/report.md', line: 2, text: 'Résumé'}])
  assert.ok(page.next)
  await assert.rejects(workspace.search('.', 'one', 'content', 5, t.signal, page.next), /cursor/)
  await assert.rejects(workspace.search('nested', 'Résumé', 'content', 5, t.signal, page.next), /cursor/)
  await assert.rejects(workspace.search('.', 'Résumé', 'path', 5, t.signal, page.next), /cursor/)
  const rest = await workspace.search('.', 'Résumé', 'content', 5, t.signal, page.next)
  assert.deepEqual(rest.matches, [{path: 'nested/report.md', line: 3, text: 'Résumé'}])
  assert.equal(rest.next, null)
  const direct = await workspace.search('nested/report.md', 'Résumé', 'content', 1, t.signal)
  assert.equal(direct.version, written.version)
  assert.ok(direct.next)
  assert.deepEqual((await workspace.search('nested/report.md', 'Résumé', 'content', 1, t.signal, direct.next)).matches, rest.matches)
  const folder = await workspace.search('.', 'nested', 'path', 1, t.signal)
  assert.ok(folder.next)
  assert.deepEqual((await workspace.search('.', 'nested', 'path', 5, t.signal, folder.next)).matches, [{path: 'nested/report.md'}])
  assert.deepEqual(await workspace.search('.', 'private', 'content', 5, t.signal), {matches: [], skipped: 1, next: null})
  await assert.rejects(workspace.search('link', 'private', 'content', 10, t.signal))

  // Recursive search from "." skips dependency/VCS folders while explicit paths inside them remain searchable.
  await workspace.createDirectory('node_modules/pkg', t.signal)
  await workspace.write('node_modules/pkg/index.js', 'needle-in-deps', undefined, t.signal)
  await workspace.createDirectory('.git/objects', t.signal)
  await workspace.write('.git/objects/ref', 'needle-in-git', undefined, t.signal)
  await workspace.write('src.ts', 'needle-in-src', undefined, t.signal)
  assert.deepEqual(await workspace.search('.', 'needle-', 'content', 10, t.signal),
    {matches: [{path: 'src.ts', line: 1, text: 'needle-in-src'}], skipped: 1, next: null})
  assert.deepEqual(await workspace.search('node_modules', 'needle-in-deps', 'content', 10, t.signal),
    {matches: [{path: 'node_modules/pkg/index.js', line: 1, text: 'needle-in-deps'}], skipped: 0, next: null})

  await workspace.createDirectory('pages', t.signal)
  for (const name of ['a', 'b', 'c']) await writeFile(join(root, 'pages', name), 'first\nfirst\n')
  await writeFile(join(root, 'pages', 'bad'), Buffer.from([255]))
  const all = await workspace.search('pages', 'first', 'content', 10, t.signal)
  assert.equal(all.matches.length, 6)
  assert.equal(all.skipped, 1)
  const pages = []
  let cursor: string | undefined, skipped = 0
  for (let page = 0; page <= all.matches.length; page++) {
    const current = await workspace.search('pages', 'first', 'content', 1, t.signal, cursor)
    pages.push(...current.matches)
    skipped += current.skipped
    cursor = current.next ?? undefined
    if (!cursor) break
  }
  assert.equal(cursor, undefined)
  assert.equal(skipped, 1)
  assert.deepEqual(pages, all.matches)

  // Regex search supports literal alternation pre-filtering, full JS regex, cursor binding and refusal on invalid syntax.
  await workspace.write('alpha.ts', 'export function alphaOne() {}\nconst keep = 1\n', undefined, t.signal)
  await workspace.write('beta.ts', 'export function betaTwo() {}\n', undefined, t.signal)
  const alt = await workspace.search('.', 'alphaOne|betaTwo', 'content', 10, t.signal, undefined, true)
  assert.deepEqual(alt.matches.map(m => `${m.path}:${m.line}`), ['alpha.ts:1', 'beta.ts:1'])
  const pat = await workspace.search('.', 'export\\s+function\\s+\\w+Two', 'content', 10, t.signal, undefined, true)
  assert.deepEqual(pat.matches.map(m => m.path), ['beta.ts'])
  const pathPat = await workspace.search('.', '^(alpha|beta)\\.ts$', 'path', 10, t.signal, undefined, true)
  assert.deepEqual(pathPat.matches.map(m => m.path), ['alpha.ts', 'beta.ts'])
  await assert.rejects(workspace.search('.', '[invalid', 'content', 10, t.signal, undefined, true), /Invalid regular expression/)
  const regexPage = await workspace.search('.', 'alphaOne|betaTwo', 'content', 1, t.signal, undefined, true)
  assert.ok(regexPage.next)
  await assert.rejects(workspace.search('.', 'alphaOne|betaTwo', 'content', 10, t.signal, regexPage.next, false), /cursor/)
  assert.deepEqual((await workspace.search('.', 'alphaOne|betaTwo', 'content', 10, t.signal, regexPage.next, true)).matches.map(m => m.path), ['beta.ts'])

  // Multi-file versioned patches apply atomically, preserve CRLF/spaces in paths,
  // report exact one-based lines on ambiguity, and roll back completely if any file fails.
  const dup = await workspace.write('dup.ts', 'function one() {\n  const a = 1\n}\nfunction two() {\n  const a = 1\n}\n', undefined, t.signal)
  const spaced = await workspace.write('panel note.md', 'title\r\nkeep\r\nremove me\r\nend\r\n', undefined, t.signal)
  await assert.rejects(workspace.patch([
    '*** Begin Patch',
    `*** Update File: dup.ts ${dup.version}`,
    '@@',
    '-  const a = 1',
    '+  const a = 9',
    '*** End Patch',
  ].join('\n'), t.signal), /multiple matches were found \(lines 2, 5\)/)
  await assert.rejects(workspace.patch([
    '*** Begin Patch',
    `*** Update File: dup.ts ${dup.version}`,
    '@@',
    '-const a = 1',
    '+const a = 9',
    '*** End Patch',
  ].join('\n'), t.signal), /different indentation or trailing whitespace/)
  await assert.rejects(workspace.patch([
    '*** Begin Patch',
    `*** Update File: dup.ts ${dup.version}`,
    '@@ function two() {',
    '-  const a = 1',
    '+  const a = 2',
  ].join('\n'), t.signal), /must end with '\*\*\* End Patch'/)
  await assert.rejects(workspace.patch([
    '*** Begin Patch',
    '*** Add File: extra.ts',
    '+hello',
    '*** End Patch',
  ].join('\n'), t.signal), /use files_write/)
  await assert.rejects(workspace.patch([
    '*** Begin Patch',
    `*** Update File: dup.ts ${dup.version}`,
    '@@',
    ' function one() {',
    '-  const a = 1',
    '+  const a = 10',
    `*** Update File: ./dup.ts ${dup.version}`,
    '@@',
    ' function two() {',
    '-  const a = 1',
    '+  const a = 20',
    '*** End Patch',
  ].join('\n'), t.signal), /Duplicate file in patch/)

  // If the second file has a stale version, the first file remains untouched.
  await assert.rejects(workspace.patch([
    '*** Begin Patch',
    `*** Update File: dup.ts ${dup.version}`,
    '@@',
    ' function one() {',
    '-  const a = 1',
    '+  const a = 10',
    `*** Update File: panel note.md v:${'f'.repeat(12)}`,
    '@@',
    '-keep',
    '+kept',
    '*** End Patch',
  ].join('\n'), t.signal), /Version conflict/)
  assert.equal((await workspace.read('dup.ts', t.signal)).version, dup.version)

  // Atomic multi-file patch with anchor disambiguation, pure line deletion, and CRLF preservation.
  const multi = await workspace.patch([
    '*** Begin Patch',
    `*** Update File: dup.ts ${dup.version}`,
    '@@ function two() {',
    '-  const a = 1',
    '+  const a = 2',
    '@@',
    ' function one() {',
    '-  const a = 1',
    '+  const a = 10',
    '+  const b = 11',
    '',
    `*** Update File: panel note.md ${spaced.version}`,
    '@@',
    ' keep',
    '-remove me',
    ' end',
    '*** End Patch',
  ].join('\n'), t.signal)
  assert.equal(multi.files.length, 2)
  assert.deepEqual(multi.files[0]!.hunks, [{old: 5, next: 6}, {old: 1, next: 1}])
  assert.deepEqual(multi.files[1]!.hunks, [{old: 2, next: 2}])
  assert.equal((await workspace.read('dup.ts', t.signal)).content,
    'function one() {\n  const a = 10\n  const b = 11\n}\nfunction two() {\n  const a = 2\n}\n')
  assert.equal((await workspace.read('panel note.md', t.signal)).content, 'title\r\nkeep\r\nend\r\n')

  // Greedy regex search on a minified line keeps each match excerpt bounded.
  await workspace.write('minified.js', 'prefix ' + 'x'.repeat(50_000) + ' suffix\n', undefined, t.signal)
  const bounded = await workspace.search('minified.js', 'prefix.*suffix', 'content', 10, t.signal, undefined, true)
  assert.equal(bounded.matches.length, 1)
  assert.ok(bounded.matches[0]!.text!.length <= 400)

  // Context-only @@ seek blocks and sequential hunk cursors narrow unambiguous later matches,
  // while trailing context-only files and still-ambiguous hunks remain fail-closed.
  const seq = await workspace.write('seq.ts', 'function first() {\n  const x = 1\n  return x\n}\nfunction second() {\n  const y = 2\n  return x\n}\n', undefined, t.signal)
  await assert.rejects(workspace.patch([
    '*** Begin Patch',
    `*** Update File: seq.ts ${seq.version}`,
    '@@',
    ' function first() {',
    '*** End Patch',
  ].join('\n'), t.signal), /makes no change/)
  const sought = await workspace.patch([
    '*** Begin Patch',
    `*** Update File: seq.ts ${seq.version}`,
    '@@',
    ' function second() {',
    '@@',
    '-  return x',
    '+  return y',
    '*** End Patch',
  ].join('\n'), t.signal)
  assert.deepEqual(sought.files[0]!.hunks, [{old: 7, next: 7}])
  assert.equal((await workspace.read('seq.ts', t.signal)).content,
    'function first() {\n  const x = 1\n  return x\n}\nfunction second() {\n  const y = 2\n  return y\n}\n')

  const ordered = await workspace.write('ordered.ts', 'a()\nconst k = 1\nb()\nconst k = 1\n', undefined, t.signal)
  const cursorPatched = await workspace.patch([
    '*** Begin Patch',
    `*** Update File: ordered.ts ${ordered.version}`,
    '@@',
    '-b()',
    '+b(2)',
    '@@',
    '-const k = 1',
    '+const k = 2',
    '*** End Patch',
  ].join('\n'), t.signal)
  assert.deepEqual(cursorPatched.files[0]!.hunks, [{old: 3, next: 3}, {old: 4, next: 4}])
  assert.equal((await workspace.read('ordered.ts', t.signal)).content, 'a()\nconst k = 1\nb(2)\nconst k = 2\n')

  // Short canonical file versions (v:<12hex>) replace 64-char sha256 strings and refuse malformed versions.
  assert.match(ordered.version, /^v:[a-f0-9]{12}$/)
  await assert.rejects(workspace.patch([
    '*** Begin Patch',
    `*** Update File: ordered.ts sha256:${'0'.repeat(64)}`,
    '@@',
    '-a()',
    '+a(1)',
    '*** End Patch',
  ].join('\n'), t.signal), /expected '\*\*\* Update File: <path> <v:12hex>'/)
  await assert.rejects(workspace.write('ordered.ts', 'x', `sha256:${'0'.repeat(64)}`, t.signal), /Invalid file version/)

  // Explicit @@ <anchor> and chained context-only @@ seek blocks resolve the first match
  // inside the located scope even when identical lines recur in later blocks, while an
  // ambiguous outer seek remains fail-closed.
  const nested = await workspace.write('nested.js', [
    "describe('first()', () => {",
    '\tbefore((done) => {',
    '\t\tinit(1);',
    '\t});',
    "\tit('one', () => {",
    '\t\tok();',
    '\t});',
    '});',
    "describe('second()', () => {",
    '\tbefore((done) => {',
    '\t\tinit(2);',
    '\t});',
    "\tit('two', () => {",
    '\t\tok();',
    '\t});',
    '});',
    "describe('third()', () => {",
    '\tbefore((done) => {',
    '\t\tinit(3);',
    '\t});',
    "\tit('three', () => {",
    '\t\tok();',
    '\t});',
    '});',
    '',
  ].join('\n'), undefined, t.signal)
  await assert.rejects(workspace.patch([
    '*** Begin Patch',
    `*** Update File: nested.js ${nested.version}`,
    '@@',
    ' \tbefore((done) => {',
    '@@',
    ' \t});',
    '+\t// ambiguous outer seek must not match',
    '*** End Patch',
  ].join('\n'), t.signal), /multiple matches were found/)
  const chained = await workspace.patch([
    '*** Begin Patch',
    `*** Update File: nested.js ${nested.version}`,
    '@@',
    " describe('second()', () => {",
    '@@',
    ' \tbefore((done) => {',
    '@@',
    ' \t});',
    '+\t// after second before',
    '@@',
    " \tit('two', () => {",
    '@@',
    ' \t});',
    '+\t// after two',
    '*** End Patch',
  ].join('\n'), t.signal)
  assert.deepEqual(chained.files[0]!.hunks, [{old: 12, next: 12}, {old: 15, next: 16}])
  const afterChained = await workspace.read('nested.js', t.signal)
  assert.ok(afterChained.content.includes('\t\tinit(2);\n\t});\n\t// after second before\n'))
  assert.ok(afterChained.content.includes("\tit('two', () => {\n\t\tok();\n\t});\n\t// after two\n"))
  assert.ok(!afterChained.content.includes('\t\tinit(1);\n\t});\n\t// after'))
  assert.ok(!afterChained.content.includes('\t\tinit(3);\n\t});\n\t// after'))

  // Explicit @@ <anchor> narrows to the first match after that anchor even when later blocks also match.
  const anchored = await workspace.patch([
    '*** Begin Patch',
    `*** Update File: nested.js ${afterChained.version}`,
    "@@ describe('second()', () => {",
    '-\t\tok();',
    '+\t\tok(2);',
    '*** End Patch',
  ].join('\n'), t.signal)
  assert.deepEqual(anchored.files[0]!.hunks, [{old: 15, next: 15}])
  const afterAnchored = await workspace.read('nested.js', t.signal)
  assert.ok(afterAnchored.content.includes("\tit('one', () => {\n\t\tok();\n"))
  assert.ok(afterAnchored.content.includes("\tit('two', () => {\n\t\tok(2);\n"))
  assert.ok(afterAnchored.content.includes("\tit('three', () => {\n\t\tok();\n"))

  // Streaming > maxBytes patch path applies the same chained-seek and anchor semantics.
  const filler = '// ' + 'x'.repeat(100) + '\n'
  const bigPrefix = filler.repeat(Math.ceil((workspace.maxBytes + 4096) / filler.length))
  const bigContent = bigPrefix + [
    "describe('alpha', () => {",
    '\tbefore(() => {',
    '\t\tgo(1);',
    '\t});',
    '});',
    "describe('beta', () => {",
    '\tbefore(() => {',
    '\t\tgo(2);',
    '\t});',
    '});',
    "describe('gamma', () => {",
    '\tbefore(() => {',
    '\t\tgo(3);',
    '\t});',
    '});',
    '',
  ].join('\n')
  const big = await workspace.write('big.js', bigContent, undefined, t.signal)
  assert.ok(big.bytes > workspace.maxBytes)
  const bigPatched = await workspace.patch([
    '*** Begin Patch',
    `*** Update File: big.js ${big.version}`,
    '@@',
    " describe('beta', () => {",
    '@@',
    ' \tbefore(() => {',
    '@@',
    ' \t});',
    '+\t// streamed beta',
    '*** End Patch',
  ].join('\n'), t.signal)
  assert.match(bigPatched.files[0]!.version, /^v:[a-f0-9]{12}$/)
  const bigText = await readFile(join(root, 'big.js'), 'utf8')
  assert.ok(bigText.includes('\t\tgo(2);\n\t});\n\t// streamed beta\n'))
  assert.ok(!bigText.includes('\t\tgo(1);\n\t});\n\t// streamed'))
  assert.ok(!bigText.includes('\t\tgo(3);\n\t});\n\t// streamed'))
})
