import {test} from 'node:test'
import filesystem from 'node:fs'
import assert from 'node:assert/strict'
import {chmodSync, linkSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync} from 'node:fs'
import fs from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'
import {ZipArchive} from '../adapters/archive/zip.ts'
import {chunker, decodeBlob, digest, encodeBlob, encodeBlobAsync, identity, manifestBytes, manifestSubtree, parseManifest, scan, scanFile, type Entry, type Manifest} from '../adapters/distribution/package.ts'
import {RepositoryFixture} from '../evals/fixtures/repository.ts'
import {Feed} from '../adapters/distribution/feed.ts'
import {pull} from '../adapters/distribution/pull.ts'
import {publish} from '../adapters/distribution/publish.ts'
import {RepositoryTransport} from '../adapters/distribution/transport.ts'
import {collectPackages} from '../adapters/distribution/cache.ts'
import {releaseSource, requireReleaseAncestor, requireReleaseJob} from '../scripts/release-source.ts'
import {releaseArtifacts, sha256} from '../scripts/release-transport.ts'
import {extractArchive} from '../adapters/distribution/download.ts'
import {archivePackages, preparedPackage, reusePackage, selectPackageSource} from '../scripts/package-release.ts'
import {temporary, tree, noise} from "./fixtures/update-mechanism.ts"

test('package collection retains only owned references and unlinks abandoned trees without following links', async t => {
  const root = temporary(t), cache = join(root, 'cache'), user = tree(join(root, 'documents'), {'work.txt': 'saved work'})
  tree(cache, {'active/engine': 'running', 'ready/engine': 'verified', 'acquiring/partial': 'incomplete', 'obsolete/engine': 'unused'})
  symlinkSync(user, join(cache, 'borrowed'), process.platform === 'win32' ? 'junction' : 'dir')
  const result = await collectPackages(cache, ['active', 'ready', 'acquiring'])
  assert.equal(result.removed, 2)
  assert.deepEqual(readdirSync(cache).sort(), ['acquiring', 'active', 'ready'])
  assert.equal(readFileSync(join(user, 'work.txt'), 'utf8'), 'saved work')
  // A failed download leaves the ready candidate. Once the owner accepts its
  // successor, the old ready tree and abandoned bytes are no longer pinned.
  await collectPackages(cache, ['active', 'ready'])
  tree(cache, {'new/engine': 'verified successor'})
  await collectPackages(cache, ['active', 'new'])
  assert.deepEqual(readdirSync(cache).sort(), ['active', 'new'])
  await assert.rejects(collectPackages(cache, ['../documents']), /entry names/)
  symlinkSync(user, join(root, 'documents-link'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(collectPackages(join(root, 'documents-link'), []), /owned directory/)
})

test('production publication requires the runner for the exact main source', () => {
  const revision = 'a'.repeat(40), environment = {GITEA_ACTIONS: 'true', GITHUB_REPOSITORY: 'turing-machines/berry',
    GITHUB_REF: 'refs/heads/main', GITHUB_SHA: revision}
  assert.doesNotThrow(() => requireReleaseJob(revision, environment))
  for (const changed of [{GITEA_ACTIONS: undefined}, {GITHUB_REPOSITORY: 'someone/berry'},
    {GITHUB_REF: 'refs/heads/experiment'}, {GITHUB_SHA: 'b'.repeat(40)}])
    assert.throws(() => requireReleaseJob(revision, {...environment, ...changed}), /main CI runner/)
  const selected = releaseSource()
  assert.ok(selected.build > 10195, 'Clients from before the public history must recognize the release as newer')
  assert.doesNotThrow(() => requireReleaseAncestor(selected, selected.revision))
  assert.throws(() => requireReleaseAncestor({...selected, build: selected.build + 1}, selected.revision), /original build position/)
})

test('repeated CI reuses the exact accepted package and refuses an older source', async t => {
  const root = temporary(t), repository = new RepositoryFixture(join(root, 'repository')), feed = await repository.open()
  t.after(() => repository.close())
  const source = {revision: 'a'.repeat(40), build: 10}, target = join(root, 'candidate')
  assert.equal(await reusePackage(feed, 'engine', 'win32-x64', source, target, t.signal), false)
  const published = await repository.seed({id: 'engine', version: '1', ...source},
    [{target: 'win32-x64', root: tree(join(root, 'input'), {'engine.exe': 'accepted binary'}), command: 'engine.exe', compatibility: 'engine@1'}])
  assert.equal(await reusePackage(feed, 'engine', 'win32-x64', source, target, t.signal), true)
  const prepared = await preparedPackage(join(target, 'release.json'))
  assert.equal((await scan(prepared.packages[0]!.root, 'win32')).identity, published.packages['win32-x64']!.identity)
  await assert.rejects(reusePackage(feed, 'engine', 'win32-x64', {...source, build: 9}, target, t.signal), /advanced/)
  assert.equal(await reusePackage(feed, 'engine', 'win32-x64', {...source, build: 11}, target, t.signal), false)
  const file = join(target, 'release.json'), next = {revision: 'b'.repeat(40), build: 11}
  await selectPackageSource(feed, file, next, t.signal)
  assert.equal((await preparedPackage(file)).metadata.build, 10, 'Unchanged bytes retain their published release across source commits')
  writeFileSync(join(target, 'bundle/engine.exe'), 'updated binary')
  await assert.rejects(selectPackageSource(feed, file, source, t.signal), /cannot change/)
  await selectPackageSource(feed, file, next, t.signal)
  const updated = await preparedPackage(file)
  assert.equal(updated.metadata.build, 11)
  await repository.seed(updated.metadata, updated.packages)
  writeFileSync(join(target, 'bundle/engine.exe'), 'accepted binary')
  await selectPackageSource(feed, file, {revision: 'c'.repeat(40), build: 12}, t.signal)
  assert.equal((await preparedPackage(file)).metadata.build, 12, 'Reverting to cached bytes advances release order instead of publishing an old build')
  await assert.rejects(selectPackageSource(feed, file, source, t.signal), /advanced/)
})

test('revision discovery supplies the release only when its bytes match the signed target', async t => {
  const root = temporary(t), repository = new RepositoryFixture(join(root, 'repository'))
  await repository.open()
  t.after(() => repository.close())
  const release = await repository.seed({id: 'cli', version: '1', build: 1, revision: 'a'.repeat(40)},
    [{target: 'linux-x64', root: tree(join(root, 'input'), {'berry': 'command'})}])
  let offered = release
  const feed = new Feed({...repository.source, cache: join(root, 'client')}, async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path === '/v1/packages/cli/latest') return Response.json(offered)
    if (path.startsWith('/targets/')) return new Response(null, {status: 404})
    return fetch(url, init)
  })
  const lookup = () => feed.latest('cli', 'linux-x64', null, t.signal, undefined, release.revision)
  assert.equal((await lookup())?.version, '1')
  offered = {...release, version: '2'}
  await assert.rejects(lookup(), /hash/i)
})

test('cached release selection still needs fresh metadata and the matching signed bytes', async t => {
  const root = temporary(t), repository = new RepositoryFixture(join(root, 'repository'))
  await repository.open()
  t.after(() => repository.close())
  const packages = [{target: 'linux-x64' as const, root: tree(join(root, 'input'), {'berry': 'command'})}]
  const seed = (build: number) => repository.seed({id: 'cli', version: '1', build, revision: 'a'.repeat(40)}, packages)
  let missing = ''
  const lookup = () => new Feed({...repository.source, cache: join(root, 'client')}, (url, init) => {
    if (missing && new URL(String(url)).pathname.startsWith(missing)) return Promise.resolve(new Response(null, {status: 404}))
    return fetch(url, init)
  }).latest('cli', 'linux-x64', null, t.signal)
  await seed(1)
  assert.equal((await lookup())?.build, 1)
  missing = '/targets/'
  assert.equal((await lookup())?.build, 1)
  missing = '/metadata/timestamp.json'
  await assert.rejects(lookup())
  await seed(2)
  missing = '/targets/'
  await assert.rejects(lookup())
  missing = ''
  assert.equal((await lookup())?.build, 2)
})

test('release acquisition streams exactly the admitted artifact files through the shared ZIP reader', async t => {
  const root = temporary(t), environment = process.env, content = Buffer.alloc(130000, 42)
  process.env = {...environment, GITHUB_SERVER_URL: 'https://forge.example.test', GITEA_TOKEN: 'fixture-token'}
  t.after(() => {process.env = environment})
  const archive = new ZipArchive(Buffer.from('UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==', 'base64')), chunks: Uint8Array[] = []
  try {await archive.write([], new Map(), [{name: 'cli.tar', bytes: content}], new WritableStream({write(chunk) {chunks.push(chunk)}}))}
  finally {await archive.close()}
  const bytes = Buffer.concat(chunks)
  t.mock.method(globalThis, 'fetch', async (input: URL) => {
    assert.equal(input.origin, 'https://forge.example.test')
    if (input.pathname.endsWith('/actions/runs/1/artifacts')) return Response.json({total_count: 1,
      artifacts: [{id: 2, name: 'cli', workflow_run: {id: 1}, size_in_bytes: bytes.length}]})
    assert.ok(input.pathname.endsWith('/actions/artifacts/2/zip'))
    return new Response(bytes)
  })
  await releaseArtifacts('1', 'cli', join(root, 'accepted'), ['cli.tar'])
  assert.deepEqual(readFileSync(join(root, 'accepted/cli.tar')), content)
  await assert.rejects(releaseArtifacts('1', 'cli', join(root, 'refused'), ['other.tar']), /Unexpected release artifact entries/)
  assert.deepEqual(readdirSync(join(root, 'refused')), [], 'Entry admission precedes filesystem writes')
})

test('release ZIP64 directories and member reads retain offsets above four GiB', async t => {
  // Python zipfile stored a four-GiB zero file followed by a two-byte receipt.
  // Keep its headers verbatim and supply the zero-filled body only on demand.
  const head = Buffer.from('UEsDBC0AAAAAAAAAIQCN7wLS//////////8MABQAcGFja2FnZXMudGFyAQAQAAAAAAABAAAAAAAAAAEAAAA=', 'base64')
  const prefix = head.length + 2 ** 32, tail = Buffer.from(
    'UEsDBBQAAAAAAKszdl1Dv6ajAgAAAAIAAAANAAAAcGFja2FnZXMuanNvbnt9UEsBAi0DLQAAAAAAAAAhAI3vAtL//////////wwAFAAAAAAAAAAAAIABAAAAAHBhY2thZ2VzLnRhcgEAEAAAAAAAAQAAAAAAAAABAAAAUEsBAi0DLQAAAAAAqzN2XUO/pqMCAAAAAgAAAA0ADAAAAAAAAAAAAIAB/////3BhY2thZ2VzLmpzb24BAAgAPgAAAAEAAABQSwYGLAAAAAAAAAAtAC0AAAAAAAAAAAACAAAAAAAAAAIAAAAAAAAAlQAAAAAAAABrAAAAAQAAAFBLBgcAAAAAAAEAAAEAAAABAAAAUEsFBgAAAAACAAIAlQAAAP////8AAA==',
    'base64')
  const file = {size: prefix + tail.length, etag: '"zip64"', async close() {}, async *read(offset: number, length: number) {
    assert.ok(offset >= 0 && length >= 0 && offset + length <= prefix + tail.length)
    assert.ok(length <= 131072, 'Listing and reading a tiny member requires only bounded ranges')
    const bytes = Buffer.alloc(length)
    if (offset < head.length) head.copy(bytes, 0, offset)
    if (offset + length > prefix) tail.copy(bytes, Math.max(prefix - offset, 0), Math.max(offset - prefix, 0))
    yield bytes
  }}
  const archive = new ZipArchive({file, signal: t.signal})
  t.after(() => archive.close())
  const entries = await Array.fromAsync(archive.entries())
  assert.deepEqual(entries.map(({name, bytes}) => [name, bytes]), [['packages.tar', 2 ** 32], ['packages.json', 2]])
  const chunks: Uint8Array[] = []
  await archive.read(entries[1]!, new WritableStream({write(chunk) {chunks.push(chunk)}}))
  assert.equal(Buffer.concat(chunks).toString(), '{}')
})

test('package promotion archives retain relocatable qualified bundles and exclude native build work', async t => {
  const root = temporary(t), source = releaseSource(), packages = join(root, 'packages'), output = join(root, 'release')
  const metadata = {id: 'engine', version: '1', ...source,
    packages: [{target: 'win32-x64', root: 'bundle', command: 'engine.exe', compatibility: 'engine@1'}]}
  tree(packages, {'engine/release.json': JSON.stringify(metadata), 'engine/bundle/engine.exe': 'qualified binary',
    'engine/build.log': 'private diagnostics', 'native/intermediate.obj': 'unshipped build work'})
  await archivePackages(packages, output, source.revision)
  const receipt = JSON.parse(readFileSync(join(output, 'packages.json'), 'utf8'))
  assert.equal(receipt.runtime, source.revision)
  assert.equal(receipt.archive, await sha256(join(output, 'packages.tar')))
  const extracted = join(root, 'extracted')
  mkdirSync(extracted)
  await extractArchive(join(output, 'packages.tar'), extracted, t.signal)
  assert.deepEqual(readdirSync(extracted), ['engine'])
  assert.deepEqual(readdirSync(join(extracted, 'engine')).sort(), ['bundle', 'release.json'])
  const prepared = await preparedPackage(join(extracted, 'engine/release.json'))
  assert.equal(readFileSync(join(prepared.packages[0].root, 'engine.exe'), 'utf8'), 'qualified binary')
  assert.deepEqual(prepared.metadata, {id: 'engine', version: '1', ...source})
  for (const bundle of ['../native', join(packages, 'engine/bundle')]) {
    writeFileSync(join(packages, 'engine/release.json'), JSON.stringify({...metadata,
      packages: [{...metadata.packages[0], root: bundle}]}))
    await assert.rejects(archivePackages(packages, output, source.revision), /relative bundle beside/)
  }
})

test('chunk boundaries follow the bytes, not how they arrive, and an edit costs only the chunks it touches', async () => {
  const bytes = noise(1, 1_500_000)
  const cut = async (input: Buffer, block: number) => {
    async function* source() {for (let i = 0; i < input.length; i += block) yield input.subarray(i, i + block)}
    const file = await scanFile(source())
    assert.equal(file.size, input.length)
    assert.equal(file.digest, digest(input))
    let offset = 0
    for (const [name, length] of file.chunks) {
      assert.equal(name, digest(input.subarray(offset, offset + length)))
      offset += length
    }
    assert.equal(offset, input.length)
    return file.chunks
  }
  const whole = await cut(bytes, bytes.length)
  assert.deepEqual(await cut(bytes, 4096), whole)
  assert.deepEqual(await cut(bytes, 65537), whole)
  assert.deepEqual(await cut(Buffer.alloc(0), 4096), [])
  // Ending on this reference boundary must still produce a single-chunk file.
  assert.deepEqual(await cut(bytes.subarray(0, 74359), 4096), [whole[0]])
  // This byte pair after zeros matches only the loose mask. Its last byte
  // falls immediately before or at the published transition to that mask.
  for (const [offset, sizes] of [[65534, [65538]], [65535, [65537, 1]]] as const) {
    const edge = Buffer.alloc(65538)
    edge.set([181, 141], offset)
    assert.deepEqual((await cut(edge, edge.length)).map(([, length]) => length), sizes)
  }
  const edited = Buffer.concat([bytes.subarray(0, 700_000), Buffer.from('inserted'), bytes.subarray(700_000)])
  const before = new Set(whole.map(([name]) => name))
  const after = await cut(edited, edited.length)
  assert.ok(after.filter(([name]) => !before.has(name)).length <= 2, 'an insertion resynchronizes')
})

test('a manifest is the canonical description of a tree, identical wherever the same bytes are scanned', async t => {
  const root = temporary(t)
  const a = tree(join(root, 'a'), {'b/file.txt': 'one', 'a.txt': 'two', 'large.bin': noise(2, 300_000)})
  const b = tree(join(root, 'b'), {'large.bin': noise(2, 300_000), 'a.txt': 'two', 'b/file.txt': 'one'})
  const first = await scan(a, 'win32'), second = await scan(b, 'win32')
  assert.equal(first.identity, second.identity)
  assert.deepEqual(first.manifest.entries.map(entry => entry.path), ['a.txt', 'b/file.txt', 'large.bin'])
  assert.equal(identity(manifestBytes([...first.manifest.entries].reverse())), first.identity)
  const reordered = first.manifest.entries.map(entry => Object.fromEntries(Object.entries(entry).reverse()) as Entry)
  assert.deepEqual(manifestBytes(reordered), first.bytes)
  const padded = Buffer.concat([Buffer.from('outside'), first.bytes, Buffer.from('outside')])
  assert.deepEqual(parseManifest(padded.subarray(7, 7 + first.bytes.length), 'win32'), first.manifest)
  writeFileSync(join(b, 'a.txt'), 'changed')
  assert.notEqual((await scan(b, 'win32')).identity, first.identity)
  const deep = tree(join(root, 'deep'), {['d/'.repeat(64) + 'file']: 'x'})
  await assert.rejects(scan(deep, 'win32'), /too deep/)
})

test('a manifest admits only portable, distinct paths that never pass through a file or out of the application', () => {
  const file = (path: string): Entry => ({path, size: 1, digest: digest(Buffer.from('x')), chunks: [[digest(Buffer.from('x')), 1]]})
  const bytes = (entries: readonly Entry[]) => Buffer.from(JSON.stringify({schema: 1, chunker: 'fastcdc-gear32-16k-64k-256k-1', entries}))
  assert.ok(parseManifest(manifestBytes([file('a'), file('b/c')]), 'win32'))
  const parent = 'd/'.repeat(63)
  assert.ok(parseManifest(bytes([file(parent + 'a'), file(parent + 'b')]), 'win32'))
  assert.throws(() => parseManifest(bytes([file(parent + 'a'), file(parent + 'b/c')]), 'win32'), /deep/)
  for (const [entries, reason] of [
    [[file('b'), file('a')], /order/], [[file('a'), file('a')], /unique/], [[file('A/x'), file('a/y')], /collide/],
    [[file('A/x'), file('a')], /collide/],
    [[file('a'), file('a.b'), file('a/b')], /passes through/], [[file('con.txt')], /Invalid directory entry/], [[file('a/../b')], /Invalid directory entry/],
    [[{path: 'link', link: '../outside'}], /link/], [[{path: 'link', link: 'inside'}], /link/],
  ] as const) assert.throws(() => parseManifest(bytes(entries), 'win32'), reason)
  assert.throws(() => parseManifest(bytes([{path: 'Contents/link', link: '../../outside'}]), 'darwin'), /link/)
  assert.ok(parseManifest(bytes([{path: 'Contents/Frameworks/Current', link: 'A'}]), 'darwin'))
  const subtree = (entries: readonly Entry[]) => manifestSubtree(parseManifest(manifestBytes(entries), 'linux'), 'runtime')
  assert.deepEqual(subtree([file('runtime-old/bin'), file('runtime/bin/tool'), {path: 'runtime/lib/tool', link: '../bin/tool'}]).entries,
    [file('bin/tool'), {path: 'lib/tool', link: '../bin/tool'}])
  assert.throws(() => subtree([{path: 'runtime/lib/tool', link: '../../bootstrap'}]), /inside/)
  assert.throws(() => parseManifest(bytes([{...file('a'), size: 2}]), 'win32'), /differs from its chunks/)
})



test('an invalid missing-blob reply cannot authorize uploads or commit a publication', async t => {
  const root = tree(temporary(t), {program: 'package bytes'})
  for (const invalid of [digest(Buffer.from('another package')), null]) {
    const methods: string[] = []
    const repository = new RepositoryTransport('http://localhost', undefined, async (url, init) => {
      const path = new URL(String(url)).pathname
      methods.push(init!.method!)
      if (methods.length === 1) return Response.json({id: path.split('/').at(-1), committed: false})
      assert.ok(path.endsWith('/missing'))
      const [valid] = JSON.parse(Buffer.from(init!.body as Uint8Array).toString())
      return Response.json([valid, invalid])
    })
    await assert.rejects(publish(repository, {id: 'cli', version: '1', build: 1, revision: 'a'.repeat(40)},
      [{target: 'linux-x64', root}], undefined, t.signal), /outside this publication/)
    assert.deepEqual(methods, ['PUT', 'POST'])
  }
})

test('a restarted pull repairs missing or damaged chunks without writing through shared files', async t => {
  const root = temporary(t), parts = Array.from({length: 4}, (_, index) => Buffer.alloc(16384, index))
  const body = Buffer.concat(parts), names = parts.map(digest)
  const manifest: Manifest = {schema: 1, chunker, entries: [{path: 'binary', size: body.length, digest: digest(body),
    chunks: parts.map((part, i) => [names[i]!, part.length])}]}
  for (const [state, size, damaged, missing] of [
    ['short', 40000, [], [2, 3]], ['torn', 40000, [1], [1, 2, 3]],
    ['full', body.length, [1, 3], [1, 3]], ['long', body.length + 7, [], []],
    ['shared', body.length, [1], [0, 1, 2, 3]], ['readonly', body.length, [1], null],
  ] as const) {
    const held = Buffer.alloc(size, 99)
    body.copy(held)
    for (const index of damaged) held[index * 16384] = 99
    const target = tree(join(root, state), {binary: held}), requests: string[] = []
    const outside = join(root, 'outside')
    if (state === 'shared') linkSync(join(target, 'binary'), outside)
    if (state === 'readonly') chmodSync(join(target, 'binary'), 0o444)
    const transfer = await pull({async chunk(name) {
      requests.push(name)
      return parts[names.indexOf(name)]!
    }}, manifest, 'win32', null, target, t.signal)
    if (missing) assert.deepEqual(requests.sort(), missing.map(index => names[index]!).sort())
    assert.equal(transfer.bytes + transfer.cacheBytes, body.length)
    assert.deepEqual(readFileSync(join(target, 'binary')), body)
    if (state === 'shared') assert.deepEqual(readFileSync(outside), held)
  }
})

test('a pull downloads a repeated chunk once across read windows and checks each declared length', async t => {
  const root = temporary(t), part = Buffer.alloc(16384, 7), name = digest(part)
  const chunks = Array.from({length: 40}, () => [name, part.length] as const), body = Buffer.alloc(part.length * chunks.length, 7)
  const file = {path: 'binary', chunks, size: body.length, digest: digest(body)}
  const manifest: Manifest = {schema: 1, chunker, entries: [file, {...file, path: 'copy'}]}
  let requests = 0
  const feed = {async chunk(hash: string) {assert.equal(hash, name); requests++; return part}}
  const target = join(root, 'valid'), result = await pull(feed, manifest, 'linux', null, target, t.signal)
  assert.equal(requests, 1)
  assert.equal(result.bytes, part.length)
  assert.equal(result.cacheBytes, body.length * 2 - part.length)
  for (const entry of manifest.entries) assert.deepEqual(readFileSync(join(target, entry.path)), body)
  const conflicting = {...file, chunks: [chunks[0]!, [name, 1] as const], size: part.length + 1}
  await assert.rejects(pull(feed, {...manifest, entries: [conflicting]}, 'linux', null, join(root, 'invalid'), t.signal), /conflicting lengths/i)
})

test('a failed pull cancels and joins its read-ahead without admitting queued downloads', {timeout: 10000}, async t => {
  const root = temporary(t), parts = Array.from({length: 17}, (_, index) => Buffer.alloc(16384, index))
  const body = Buffer.concat(parts), names = parts.map(digest)
  const manifest: Manifest = {schema: 1, chunker, entries: ['first', 'second'].map(path => ({path, size: body.length,
    digest: digest(body), chunks: parts.map((part, index) => [names[index]!, part.length])}))}
  const open = fs.open
  let opened = 0, writers = Promise.withResolvers<void>()
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const handle = await open(...args)
    if (args[1] === 'wx' && ++opened === 2) writers.resolve()
    return handle
  })
  syncBuiltinESMExports()
  t.after(() => {t.mock.restoreAll(); syncBuiltinESMExports()})
  for (const failure of ['read', 'progress']) {
    opened = 0; writers = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const fault = new Error('Controlled ' + failure + ' failure')
    let active = 0, reads = 0
    const blobs = {chunk: async (name: string, signal: AbortSignal) => {
      reads++
      signal.throwIfAborted()
      active++
      if (active === 16) started.resolve()
      try {
        if (name === names[failure === 'read' ? 1 : 0]) {
          await Promise.all([started.promise, writers.promise])
          // Both writers enqueue their read-ahead before this source settles.
          await new Promise<void>(resolve => setImmediate(resolve))
          if (failure === 'read') throw fault
          return parts[0]!
        }
        await new Promise<void>((_resolve, reject) => {
          const abort = () => reject(signal.reason)
          if (signal.aborted) abort()
          else signal.addEventListener('abort', abort, {once: true})
        })
        throw new Error('Cancelled source cannot return bytes')
      } finally {active--}
    }}
    await assert.rejects(pull(blobs, manifest, 'linux', null, join(root, failure), t.signal, progress => {
      if (failure === 'progress' && progress.completed) throw fault
    }), error => error === fault)
    assert.equal(active, 0, 'No source remains active after failure')
    assert.equal(t.signal.aborted, false, 'The operation releases its own work without cancelling its caller')
    if (failure === 'read') assert.equal(reads, 16, 'A later failed read stops queued downloads even while the first read waits')
  }
})

test('cancelling a pull interrupts local scanning and resumed verification before waiting for more file bytes', {timeout: 10000}, async t => {
  const root = temporary(t), bytes = Buffer.from('owned program')
  const source = tree(join(root, 'source'), {program: bytes.toString(), retained: 'unchanged file'})
  const {manifest} = await scan(source, 'linux')
  const read = filesystem.createReadStream
  for (const resumed of [false, true]) {
    const controller = new AbortController(), entered = Promise.withResolvers<void>(), reused = Promise.withResolvers<void>()
    const staged = join(root, resumed ? 'resumed' : 'fresh')
    if (resumed) tree(staged, {program: bytes.toString()})
    let blocked: PassThrough | undefined
    const intercept = t.mock.method(filesystem, 'createReadStream', (...args: Parameters<typeof read>) => {
      if (String(args[0]) !== join(resumed ? staged : source, 'program')) return read(...args)
      const options = args[1]
      blocked = new PassThrough(typeof options === 'object' && options.signal ? {signal: options.signal} : {})
      entered.resolve()
      return blocked
    })
    syncBuiltinESMExports()
    t.after(() => {blocked?.destroy(); intercept.mock.restore(); syncBuiltinESMExports()})
    const pulling = pull({chunk: async () => {throw new Error('Cancellation cannot admit downloads')}}, manifest, 'linux',
      resumed ? null : source, staged, controller.signal, ({completed, total}, phase) => {
        assert.equal(total, bytes.length + Buffer.byteLength('unchanged file'))
        if (phase === 'reuse' && completed === Buffer.byteLength('unchanged file')) reused.resolve()
      })
    const rejected = assert.rejects(pulling, {name: 'AbortError'})
    await entered.promise
    if (!resumed) {
      await reused.promise
      assert.equal(statSync(join(staged, 'retained')).ino, statSync(join(source, 'retained')).ino,
        'A slow file cannot hold up verified local files or their progress')
    }
    controller.abort()
    await rejected
    assert.equal(blocked?.destroyed, true, 'The original file reader releases on cancellation')
    intercept.mock.restore(); syncBuiltinESMExports()
  }
})

test('a failed durable write cannot acknowledge a package, including when all resumed bytes already match', async t => {
  const root = temporary(t), source = tree(join(root, 'source'), {'bin/engine': 'verified bytes'}), target = join(root, 'staged')
  const {manifest, identity: expected} = await scan(source, 'linux'), original = fs.open
  const fault = Object.assign(new Error('Disk cannot persist this write'), {code: 'ENOSPC'})
  const bin = join(target, 'bin'), file = join(bin, 'engine')
  const barriers = process.platform === 'win32' ? [file] : [file, bin, target, root], flushed: string[] = []
  let failAt: string | undefined, downloads = 0, handles = 0
  const blobs = {chunk: async () => {downloads++; return Buffer.from('verified bytes')}}
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const handle = await original(...args), path = String(args[0])
    if (barriers.includes(path)) {
      handles++
      const close = handle.close.bind(handle), sync = handle.sync.bind(handle)
      t.mock.method(handle, 'sync', async () => {flushed.push(path); if (path === failAt) throw fault; await sync()})
      t.mock.method(handle, 'close', async () => {try {await close()} finally {handles--}})
    }
    return handle
  })
  syncBuiltinESMExports()
  t.after(() => {t.mock.restoreAll(); syncBuiltinESMExports()})
  // Fail the initial file write, then interrupt each persistence boundary on resume.
  for (const path of [file, ...barriers, undefined]) {
    failAt = path
    flushed.length = 0
    const acquiring = pull(blobs, manifest, 'linux', null, target, t.signal)
    if (path) await assert.rejects(acquiring, error => error === fault)
    else await acquiring
    assert.deepEqual(flushed, path ? barriers.slice(0, barriers.indexOf(path) + 1) : barriers)
    assert.equal(downloads, 1, 'A resumed candidate does not redownload matching bytes')
    assert.equal(handles, 0, 'Every attempt releases its handles')
  }
  assert.equal((await scan(target, 'linux')).identity, expected)
})

test('a resumed pull contains only its selected manifest and replaces path kinds without following borrowed links', async t => {
  const root = temporary(t), repository = new RepositoryFixture(join(root, 'repository'))
  t.after(() => repository.close())
  const contents = {'same.txt': 'keep', 'directory/child.txt': 'child', 'file.txt': 'file', 'borrowed/child.txt': 'new'}
  const source = tree(join(root, 'source'), contents)
  const staged = tree(join(root, 'staged'), {'same.txt': 'keep', 'directory': 'old file', 'file.txt/old.txt': 'old child',
    'retired.txt': 'old', 'retired/nested.txt': 'old'})
  const outside = tree(join(root, 'outside'), {'child.txt': 'user content'})
  symlinkSync(outside, join(staged, 'borrowed'), process.platform === 'win32' ? 'junction' : 'dir')
  const kept = statSync(join(staged, 'same.txt')).ino
  const release = await repository.seed({id: 'engine', version: '1', build: 2, revision: 'b'.repeat(40)}, [{target: 'win32-x64', root: source}])
  const feed = await repository.open(), expected = release.packages['win32-x64']!.identity
  const {manifest} = await feed.manifest(expected, 'win32', t.signal)
  const before = readdirSync(staged).sort()
  for (const installation of [staged, join(staged, '..'), join(staged, 'file.txt')])
    await assert.rejects(pull(feed, manifest, 'win32', installation, staged, t.signal), /must be separate/)
  const alias = join(root, 'alias')
  symlinkSync(staged, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(pull(feed, manifest, 'win32', alias, staged, t.signal), /must be separate/)
  await assert.rejects(pull(feed, manifest, 'win32', staged, join(alias, 'new', 'candidate'), t.signal), /must be separate/)
  assert.deepEqual(readdirSync(staged).sort(), before, 'Overlapping trees are refused before preparation mutates them')
  const packageBytes = Object.values(contents).reduce((sum, value) => sum + Buffer.byteLength(value), 0)
  let assembled = 0
  await pull(feed, manifest, 'win32', null, staged, t.signal, ({completed, total}, phase) => {
    assert.equal(total, packageBytes)
    assert.ok(completed >= assembled && completed <= total)
    if (phase === 'transfer') assert.ok(completed >= Buffer.byteLength(contents['same.txt']))
    assembled = completed
  })
  assert.equal(assembled, packageBytes)
  assert.equal((await scan(staged, 'win32')).identity, expected)
  assert.equal(statSync(join(staged, 'same.txt')).ino, kept, 'Completed files of this manifest are still reused')
  assert.equal(readFileSync(join(outside, 'child.txt'), 'utf8'), 'user content')
})

test('permission-only updates reuse bytes without changing the installed executable or accepting stale staged modes', {skip: process.platform === 'win32'}, async t => {
  const root = temporary(t), contents = {'executable': 'same program', 'document': 'same document'}
  const previous = tree(join(root, 'previous'), contents), source = tree(join(root, 'source'), contents)
  chmodSync(join(previous, 'executable'), 0o644); chmodSync(join(previous, 'document'), 0o755)
  chmodSync(join(source, 'executable'), 0o755); chmodSync(join(source, 'document'), 0o644)
  const expected = await scan(source, 'linux')
  for (const resume of [false, true]) {
    const staged = join(root, resume ? 'resumed' : 'fresh')
    if (resume) {
      mkdirSync(staged)
      for (const name of Object.keys(contents)) linkSync(join(previous, name), join(staged, name))
    }
    await pull({chunk: async () => {throw new Error('Equal bytes require no download')}}, expected.manifest, 'linux', previous, staged, t.signal)
    assert.equal((await scan(staged, 'linux')).identity, expected.identity)
    assert.equal(statSync(join(previous, 'executable')).mode & 0o111, 0)
    assert.equal(statSync(join(previous, 'document')).mode & 0o111, 0o111)
  }
})

test('a blob is its name: decoding refuses other bytes', async () => {
  const bytes = Buffer.from('content')
  assert.deepEqual(decodeBlob(encodeBlob(bytes, 3), digest(bytes), 1024), bytes)
  assert.deepEqual(decodeBlob(await encodeBlobAsync(bytes, 1), digest(bytes), 1024), bytes)
  assert.throws(() => decodeBlob(encodeBlob(bytes, 3), digest(Buffer.from('other')), 1024), /integrity/)
})
