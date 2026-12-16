import {test, type TestContext} from 'node:test'
import {execFileSync, spawn} from 'node:child_process'
import {once} from 'node:events'
import fs, {readdirSync} from 'node:fs'
import promises from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import assert from 'node:assert/strict'
import {cp, mkdtemp, mkdir, readFile, readdir, readlink, writeFile, rm, stat, symlink, utimes} from 'node:fs/promises'
import {join, relative} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {buildCacheDirectory, cachedBuild, sourceOnly} from '../scripts/build-cache.ts'
import {fingerprint} from '../scripts/file-fingerprint.ts'

function isolatedCache(t: TestContext, directory: string) {
  const previous = process.env.BERRY_BUILD_CACHE
  process.env.BERRY_BUILD_CACHE = join(directory, 'receipts')
  t.after(() => {if (previous === undefined) delete process.env.BERRY_BUILD_CACHE; else process.env.BERRY_BUILD_CACHE = previous})
}

test('build receipts reuse content, invalidate changed/missing outputs, and never use timestamps as identity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-cache-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  isolatedCache(t, root)
  await mkdir(join(root, 'runtime')); await writeFile(join(root, 'runtime/source'), 'one')
  await mkdir(join(root, 'output-tree/runtime'), {recursive: true})
  let builds = 0
  const run = () => cachedBuild({name: 'fixture', root, inputs: () => fingerprint(root, ['runtime', 'output-tree'], sourceOnly), outputs: () => ['output'],
    async build() {builds++; await mkdir(join(root, 'output'), {recursive: true}); await writeFile(join(root, 'output/file'), await readFile(join(root, 'runtime/source')))}})
  assert.equal((await run()).reused, false)
  assert.equal((await run()).reused, true)
  await writeFile(join(root, 'output-tree/runtime/bundle'), 'generated')
  assert.equal((await run()).reused, true, 'Generated runtime artifacts do not invalidate source builds')
  await mkdir(join(root, 'runtime/__pycache__'))
  await writeFile(join(root, 'runtime/__pycache__/client.cpython-312.pyc'), 'bytecode')
  assert.equal((await run()).reused, true, 'Importing a Python module leaves the source build reusable')
  const before = await stat(join(root, 'runtime/source'))
  await writeFile(join(root, 'runtime/source'), 'two'); await utimes(join(root, 'runtime/source'), before.atime, before.mtime)
  assert.equal((await run()).reused, false, 'Same-size, same-mtime source changes rebuild')
  await writeFile(join(root, 'output/file'), 'bad')
  assert.equal((await run()).reused, false, 'Corrupt output cannot be reused')
  await rm(join(root, 'output/file'))
  assert.equal((await run()).reused, false)
  await writeFile(join(root, 'runtime/added'), 'new dependency')
  assert.equal((await run()).reused, false, 'Added files in the source closure participate')
  await rm(join(root, 'runtime/added'))
  assert.equal((await run()).reused, true, 'Removing the added input restores an earlier exact input/output identity')
  assert.equal(builds, 5)
})

test('the stage digest memo reads unchanged files once and never certifies an edit that restores size and times', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-digests-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  isolatedCache(t, root)
  await mkdir(join(root, 'input')); await writeFile(join(root, 'input/source'), 'one'); await writeFile(join(root, 'input/recent'), 'x')
  await new Promise(resolve => setTimeout(resolve, 2100))
  await writeFile(join(root, 'input/recent'), 'y')
  let builds = 0
  const run = () => cachedBuild({name: 'fixture', root, inputs: digest => fingerprint(root, ['input'], undefined, digest), outputs: () => ['output'],
    async build() {builds++; await mkdir(join(root, 'output'), {recursive: true}); await writeFile(join(root, 'output/file'), await readFile(join(root, 'input/source')))}})
  // This witness observes a fresh entry. Host scheduling must not age it out
  // of that condition while the independent build/lease work is running.
  const observedAt = Date.now(), clock = t.mock.method(Date, 'now', () => observedAt)
  assert.equal((await run()).reused, false)
  clock.mock.restore()
  const memo = new DatabaseSync(join(root, '.build-cache/digests.sqlite'), {readOnly: true})
  t.after(() => memo.close())
  assert.deepEqual(memo.prepare('SELECT path FROM digests').all().map(row => relative(root, String(row.path)).replaceAll('\\', '/')), ['input/source'],
    'A file changed within two seconds of its read is read again (racy entry)')
  const before = await stat(join(root, 'input/source'))
  await writeFile(join(root, 'input/source'), 'two'); await utimes(join(root, 'input/source'), before.atime, before.mtime)
  assert.equal((await run()).reused, false, 'Writing bytes changes the ctime, so the memoized digest no longer applies')
  assert.equal(await readFile(join(root, 'output/file'), 'utf8'), 'two')
  assert.equal(builds, 2)
})

test('concurrent builds join one stage and failures or changing inputs do not certify outputs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-concurrency-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  isolatedCache(t, root)
  await writeFile(join(root, 'input'), 'a')
  let builds = 0
  const options = {name: 'fixture', root, inputs: () => fingerprint(root, ['input']), outputs: () => ['output'],
    async build() {builds++; await writeFile(join(root, 'output'), 'ready')}}
  const results = await Promise.all([cachedBuild(options), cachedBuild(options)])
  assert.equal(builds, 1); assert.equal(results.filter(result => result.reused).length, 1)
  await writeFile(join(root, 'input'), 'b')
  await assert.rejects(cachedBuild({...options, async build() {throw new Error('failed operation')}}), /failed operation/)
  assert.equal((await cachedBuild(options)).reused, false)
  await writeFile(join(root, 'input'), 'c')
  await assert.rejects(cachedBuild({...options, async build() {await writeFile(join(root, 'input'), 'd')}}), /inputs changed/)
  assert.equal((await cachedBuild(options)).reused, false)
  let reads = 0
  await assert.rejects(cachedBuild({...options, inputs: () => ++reads === 2 ? 'changed during reuse' : options.inputs()}), /inputs changed/)
  assert.equal((await cachedBuild(options)).reused, true)
})

test('separate checkouts join identical builds while different inputs remain independent', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-build-isolation-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  isolatedCache(t, directory)
  const first = join(directory, 'first'), second = join(directory, 'second'), third = join(directory, 'third')
  for (const root of [first, second, third]) await mkdir(root)
  let release!: () => void, entered!: () => void
  const held = new Promise<void>(done => {release = done}), ready = new Promise<void>(done => {entered = done})
  t.signal.addEventListener('abort', release, {once: true})
  let builds = 0
  const options = (root: string) => ({name: 'isolation', root, inputs: () => 'same inputs', outputs: () => ['output'],
    async build() {builds++; await writeFile(join(root, 'output'), 'same output')}})
  const pending = cachedBuild({...options(first), async build() {entered(); await held; await options(first).build()}})
  try {
    await ready
    const joined = cachedBuild(options(second))
    const independent = await cachedBuild({...options(third), inputs: () => 'different inputs'})
    assert.equal(independent.reused, false)
    release()
    assert.equal((await joined).reused, true)
  } finally {release(); await pending}
  assert.equal(builds, 2, 'Identical inputs have one producer; a different input builds independently')
  assert.equal((await cachedBuild(options(second))).reused, true)
})

test('a terminated producer releases its checkout and shared input', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-build-terminated-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  isolatedCache(t, directory)
  const first = join(directory, 'first'), second = join(directory, 'second')
  await mkdir(first); await mkdir(second)
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import {cachedBuild} from ${JSON.stringify(new URL('../scripts/build-cache.ts', import.meta.url).href)}
    await cachedBuild({name: 'terminated', root: ${JSON.stringify(first)}, inputs: () => 'same input', outputs: () => ['output'],
      async build() {process.send('ready'); await new Promise(resolve => setTimeout(resolve, 30000))}})
  `], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']})
  const exited = once(child, 'exit')
  try {assert.equal((await once(child, 'message', {signal: t.signal}))[0], 'ready')}
  finally {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited}
  for (const root of [first, second]) {
    const result = await cachedBuild({name: 'terminated', root, inputs: () => 'same input', outputs: () => ['output'],
      build: () => writeFile(join(root, 'output'), 'complete')})
    assert.equal(result.reused, root === second, 'The original checkout recovers and publishes only its completed build')
    assert.equal(await readFile(join(root, 'output'), 'utf8'), 'complete')
  }
})

test('fresh captures restore verified outputs without a build and own independent writable bytes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-build-restore-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  isolatedCache(t, directory)
  let builds = 0
  const first = join(directory, 'first'), second = join(directory, 'second'), third = join(directory, 'third'), fourth = join(directory, 'fourth')
  for (const root of [first, second, third, fourth]) {
    await mkdir(root); await writeFile(join(root, 'source'), 'original')
  }
  const run = (root: string) => cachedBuild({name: 'portable', root, inputs: () => fingerprint(root, ['source']), outputs: () => ['output'],
    async build() {
      builds++; await mkdir(join(root, 'output'), {recursive: true}); await writeFile(join(root, 'output/bundle'), await readFile(join(root, 'source')))
      if (process.platform !== 'win32') {await rm(join(root, 'output/alias'), {force: true}); await symlink('bundle', join(root, 'output/alias'))}
    }})
  assert.equal((await run(first)).reused, false)
  const restored = await run(second)
  assert.equal(restored.reused, true)
  if (process.platform !== 'win32') assert.equal(await readlink(join(second, 'output/alias')), 'bundle', 'Restored links cannot bind a mutable donor path')
  assert.equal(builds, 1)
  await writeFile(join(second, 'output/bundle'), 'changed copy')
  assert.equal(await readFile(join(first, 'output/bundle'), 'utf8'), 'original', 'Restored captures cannot mutate their donor')
  assert.equal((await run(third)).reused, true, 'An edited checkout cannot corrupt the immutable cache')
  assert.equal(builds, 1)
  await writeFile(join(second, 'source'), 'new input')
  assert.equal((await run(second)).reused, false, 'Changed inputs never borrow an old bundle')
  assert.equal(await readFile(join(second, 'output/bundle'), 'utf8'), 'new input')
  await rm(second, {recursive: true})
  assert.equal((await run(first)).reused, true, 'Another input variant cannot evict the original valid result')
  assert.equal(builds, 2)
  await rm(first, {recursive: true})
  assert.equal((await run(fourth)).reused, true, 'The cache survives retirement of every producing checkout')
  assert.equal(builds, 2)
})

test('cached outputs restore when the local cache is on another filesystem', {skip: process.platform !== 'linux'}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-volume-')), mounted = await mkdtemp('/dev/shm/berry-build-cache-')
  t.after(() => rm(root, {recursive: true, force: true}))
  t.after(() => rm(mounted, {recursive: true, force: true}))
  assert.notEqual((await stat(mounted)).dev, (await stat(root)).dev)
  isolatedCache(t, root)
  await symlink(mounted, join(root, '.build-cache'))
  const options = {name: 'mounted', root, inputs: () => 'source', outputs: () => ['output'], build: () => writeFile(join(root, 'output'), 'verified')}
  await cachedBuild(options)
  await rm(join(root, 'output'))
  assert.equal((await cachedBuild({...options, build: () => assert.fail('The verified cache must restore')})).reused, true)
  assert.equal(await readFile(join(root, 'output'), 'utf8'), 'verified')
})

test('stage receipts retain only eight recent input variants', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-retention-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  isolatedCache(t, root)
  for (let input = 0; input < 10; input++) await cachedBuild({name: 'bounded', root, inputs: () => String(input), outputs: () => ['output'],
    build: () => writeFile(join(root, 'output'), String(input))})
  assert.equal((await readdir(join(root, 'receipts/stages/bounded'))).length, 8)
})

test('shared eviction keeps verified local outputs reusable but never certifies edited bytes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-local-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  isolatedCache(t, root)
  let builds = 0
  const options = {name: 'local', root, inputs: () => 'unchanged inputs', outputs: () => ['output'],
    async build() {builds++; await writeFile(join(root, 'output'), 'original')}}
  await cachedBuild(options)
  await rm(join(root, 'receipts/stages'), {recursive: true})
  assert.equal((await cachedBuild(options)).reused, true)
  assert.equal(builds, 1, 'Eviction changes availability for other checkouts, not local content identity')
  await writeFile(join(root, 'output'), 'tampered')
  assert.equal((await cachedBuild(options)).reused, false)
  assert.equal(builds, 2)
  assert.equal(await readFile(join(root, 'output'), 'utf8'), 'original')
})

test('cache retention makes disk space before copying a completed build', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-pressure-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  isolatedCache(t, root)
  let input = 'first'
  const options = {name: 'pressure', root, inputs: () => input, outputs: () => ['output'],
    build: () => writeFile(join(root, 'output'), input)}
  const previous = await cachedBuild(options)
  const old = join(root, 'receipts/stages/pressure', previous.input)
  const volume = await promises.statfs(root)
  const capacity = t.mock.method(promises, 'statfs', async () => ({...volume, bsize: 1, bavail: fs.existsSync(old) ? 0 : 1000}))
  syncBuiltinESMExports()
  t.after(() => {capacity.mock.restore(); syncBuiltinESMExports()})
  const copy = fs.cpSync
  const copying = t.mock.method(fs, 'cpSync', (...args: Parameters<typeof fs.cpSync>) => {
    assert.equal(fs.existsSync(old), false, 'An old cache copy must be retired before another copy needs its disk space')
    return copy(...args)
  })
  syncBuiltinESMExports()
  t.after(() => {copying.mock.restore(); syncBuiltinESMExports()})
  input = 'second'
  const result = await cachedBuild(options)
  assert.equal(result.cacheBytes, Buffer.byteLength(input))
  assert.equal(await readFile(join(root, 'receipts/stages/pressure', result.input, 'files/output'), 'utf8'), input)
  assert.equal(await readFile(join(root, 'output'), 'utf8'), input)
})

test('a cache copy running out of disk preserves the completed build and its local receipt', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-cache-full-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  isolatedCache(t, root)
  let input = '', builds = 0
  const options = {name: 'full', root, inputs: () => input, outputs: () => ['output'],
    async build() {builds++; await writeFile(join(root, 'output'), input)}}
  for (const failure of [{code: 'ENOSPC'}, {code: 'EINPROGRESS', errno: 112, syscall: 'cp'}]) {
    input = failure.code
    const copying = t.mock.method(fs, 'cpSync', () => {throw Object.assign(new Error('No space for cache copy'), failure)})
    syncBuiltinESMExports()
    try {
      const result = await cachedBuild(options)
      assert.equal(result.cacheBytes, 0)
      assert.equal(await readFile(join(root, 'output'), 'utf8'), input)
      assert.equal((await readdir(join(root, 'receipts'))).some(name => name.startsWith('.prepare-')), false)
      assert.equal((await cachedBuild(options)).reused, true, 'The completed checkout remains reusable without a shared cache copy')
    } finally {copying.mock.restore(); syncBuiltinESMExports()}
  }
  assert.equal(builds, 2)
})

test('assembled stages retain local receipts without duplicating their portable ingredients', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-assembly-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  isolatedCache(t, root)
  let builds = 0, input = 'one'
  const options = {name: 'assembly', root, portable: false, inputs: () => input, outputs: () => ['output'],
    async build() {builds++; await writeFile(join(root, 'output'), input)}}
  assert.equal((await cachedBuild(options)).cacheBytes, 0)
  assert.equal((await cachedBuild(options)).reused, true)
  await assert.rejects(stat(join(root, 'receipts/stages/assembly')), {code: 'ENOENT'})
  input = 'two'
  assert.equal((await cachedBuild(options)).reused, false)
  assert.equal(await readFile(join(root, 'output'), 'utf8'), 'two')
  await rm(join(root, 'output'))
  assert.equal((await cachedBuild(options)).reused, false, 'A local receipt cannot restore absent bytes')
  assert.equal(builds, 3)
})

test('a transported cache restores exact bytes without its original cache or checkout', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-build-transport-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  isolatedCache(t, directory)
  const producer = join(directory, 'producer'), consumer = join(directory, 'consumer')
  await mkdir(producer); await mkdir(consumer)
  let builds = 0
  const run = (root: string) => cachedBuild({name: 'transport', root, inputs: () => 'locked inputs', outputs: () => ['output'],
    async build() {builds++; await writeFile(join(root, 'output'), 'compiled bytes')}})
  const cold = await run(producer), transported = join(directory, 'transported')
  await cp(join(directory, 'receipts/stages'), join(transported, 'stages'), {recursive: true})
  await rm(producer, {recursive: true}); await rm(join(directory, 'receipts'), {recursive: true})
  process.env.BERRY_BUILD_CACHE = transported
  const warm = await run(consumer)
  assert.equal(warm.reused, true); assert.equal(warm.output, cold.output); assert.equal(builds, 1)
  assert.equal(warm.cacheBytes, Buffer.byteLength('compiled bytes'))
  const entry = join(transported, 'stages/transport', warm.input)
  const receipt = await readFile(join(entry, 'receipt.json'), 'utf8')
  assert.equal(receipt.includes(directory), false, 'Transported objects contain no checkout-specific paths')
  await writeFile(join(entry, 'files/output'), 'corrupted data')
  await rm(join(consumer, 'output'))
  assert.equal((await run(consumer)).reused, false, 'Corruption is a miss, never a successful restore')
  assert.equal(await readFile(join(consumer, 'output'), 'utf8'), 'compiled bytes')
  const valid = JSON.parse(await readFile(join(entry, 'receipt.json'), 'utf8'))
  await writeFile(join(entry, 'receipt.json'), JSON.stringify({...valid, paths: ['output', '../escaped']}))
  await rm(join(consumer, 'output'))
  assert.equal((await run(consumer)).reused, false, 'A cache cannot expand its output closure outside the checkout')
  assert.equal(builds, 3)
})

test('public Expo values invalidate client builds while runner changes invalidate all builds', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-environment-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  isolatedCache(t, root)
  const names = ['EXPO_PUBLIC_RUNTIME_ORIGIN', 'ImageVersion'] as const
  const before = names.map(name => process.env[name])
  t.after(() => names.forEach((name, index) => {if (before[index] === undefined) delete process.env[name]; else process.env[name] = before[index]}))
  const run = () => cachedBuild({name: 'environment', root, inputs: () => 'same source', outputs: () => ['output'],
    build: () => writeFile(join(root, 'output'), JSON.stringify(names.map(name => process.env[name])))})
  const assets = () => cachedBuild({name: 'assets', root, expoPublic: false, inputs: () => 'same source', outputs: () => ['asset'],
    build: () => writeFile(join(root, 'asset'), process.env.ImageVersion ?? '')})
  await run()
  await assets()
  for (const name of names) {
    process.env[name] = 'changed ' + process.env[name]
    assert.equal((await run()).reused, false, name + ' must invalidate even owners that declare only source files')
    assert.equal((await run()).reused, true)
    assert.equal((await assets()).reused, name === 'EXPO_PUBLIC_RUNTIME_ORIGIN')
  }
})

test('a transported receipt cannot introduce undeclared files before rebuilding', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-closure-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  isolatedCache(t, root)
  const options = {name: 'closure', root, inputs: () => 'same inputs', outputs: () => ['output'],
    build: () => writeFile(join(root, 'output'), 'compiled')}
  const cold = await cachedBuild(options), entry = join(root, 'receipts/stages/closure', cold.input)
  const files = join(entry, 'files'), paths = ['output', 'undeclared.ts']
  await writeFile(join(files, 'undeclared.ts'), 'unrequested')
  await writeFile(join(entry, 'receipt.json'), JSON.stringify({input: cold.input,
    output: fingerprint(files, paths), paths, bytes: Buffer.byteLength('compiledunrequested')}))
  await rm(join(root, 'output'))
  const rebuilt = await cachedBuild({...options, async build() {
    await assert.rejects(readFile(join(root, 'undeclared.ts')), {code: 'ENOENT'}, 'Refuse the expanded closure before invoking the build')
    await options.build()
  }})
  assert.equal(rebuilt.reused, false)
  await assert.rejects(readFile(join(root, 'undeclared.ts')), {code: 'ENOENT'})
})

test('cache storage is bounded and oversized builds still succeed', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-size-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  isolatedCache(t, root)
  const before = process.env.BERRY_BUILD_CACHE_BYTES
  process.env.BERRY_BUILD_CACHE_BYTES = '20'
  t.after(() => {if (before === undefined) delete process.env.BERRY_BUILD_CACHE_BYTES; else process.env.BERRY_BUILD_CACHE_BYTES = before})
  const run = (name: string, value: string) => cachedBuild({name, root, inputs: () => value, outputs: () => [name],
    build: () => writeFile(join(root, name), value)})
  await run('first', '12345678'); await run('second', 'abcdefgh'); await run('third', 'ijklmnop')
  assert.equal((await readdir(join(root, 'receipts/stages/first'))).length, 0)
  assert.equal((await readdir(join(root, 'receipts/stages/second'))).length, 1)
  const oversized = await run('large', 'too large to cache')
  assert.equal(oversized.cacheBytes, 0)
  assert.equal(await readFile(join(root, 'large'), 'utf8'), 'too large to cache')
  await rm(join(root, 'second')); await rm(join(root, 'third'))
  assert.equal((await run('second', 'abcdefgh')).reused, true, 'An oversized assembled output cannot displace its peer stages')
  assert.equal((await run('third', 'ijklmnop')).reused, true)
})

test('cache restoration cannot follow external links or overwrite through a linked output parent', {skip: process.platform === 'win32'}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-build-links-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  isolatedCache(t, directory)
  const root = join(directory, 'checkout'), outside = join(directory, 'outside')
  await mkdir(root); await mkdir(outside)
  const options = {name: 'links', root, inputs: () => 'source', outputs: () => ['output/file'],
    async build() {await mkdir(join(root, 'output'), {recursive: true}); await writeFile(join(root, 'output/file'), 'compiled')}}
  const cold = await cachedBuild(options)
  const cached = join(directory, 'receipts/stages/links', cold.input, 'files/output/file')
  await writeFile(join(outside, 'private'), 'compiled')
  await rm(cached); await symlink(join(outside, 'private'), cached)
  await rm(join(root, 'output'), {recursive: true})
  assert.equal((await cachedBuild(options)).reused, false, 'An external link cannot certify a cache hit')
  await rm(join(root, 'output'), {recursive: true}); await symlink(outside, join(root, 'output'))
  await assert.rejects(cachedBuild({...options, async build() {throw Error('Rebuild required')}}), /Rebuild required/)
  assert.deepEqual(await readdir(outside), ['private'], 'A restore cannot write through a local symlink')
})

test('restoring missing outputs verifies existing siblings before replacing them', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-build-partial-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  isolatedCache(t, directory)
  const first = join(directory, 'first'), second = join(directory, 'second'), edited = join(directory, 'edited')
  for (const root of [first, second, edited]) await mkdir(root)
  const options = (root: string) => ({name: 'siblings', root, inputs: () => 'same inputs', outputs: () => ['one', 'two'],
    async build() {await writeFile(join(root, 'one'), 'original'); await writeFile(join(root, 'two'), 'original')}})
  await cachedBuild(options(first))
  await writeFile(join(second, 'one'), 'original')
  assert.equal((await cachedBuild(options(second))).reused, true, 'Identical existing siblings permit restoring the missing output')
  await writeFile(join(edited, 'one'), 'locally changed')
  await assert.rejects(cachedBuild({...options(edited), async build() {
    assert.equal(await readFile(join(edited, 'one'), 'utf8'), 'locally changed')
    throw new Error('Required rebuild failed')
  }}), /Required rebuild failed/)
  assert.equal(await readFile(join(edited, 'one'), 'utf8'), 'locally changed', 'A cache miss cannot overwrite an existing edited output')
})

test('new Git worktrees share verified receipts by default, including discovered output names', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-build-worktrees-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const prior = process.env.BERRY_BUILD_CACHE
  delete process.env.BERRY_BUILD_CACHE
  t.after(() => {if (prior !== undefined) process.env.BERRY_BUILD_CACHE = prior})
  const root = join(directory, 'main'), first = join(directory, 'first'), second = join(directory, 'second')
  await mkdir(root)
  const git = (...args: string[]) => execFileSync('git', args, {cwd: root, stdio: 'pipe'})
  git('init', '-q'); await writeFile(join(root, 'source'), 'unchanged'); git('add', 'source')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')
  git('worktree', 'add', '--detach', first); git('worktree', 'add', '--detach', second)
  let builds = 0
  const run = (root: string) => cachedBuild({name: 'discovered', root,
    inputs: () => fingerprint(root, ['source']),
    outputs: root => ['manifest', ...readdirSync(root).filter(name => name.startsWith('asset-')).sort()],
    async build() {builds++; await writeFile(join(root, 'manifest'), 'asset-123'); await writeFile(join(root, 'asset-123'), 'compiled')}})
  assert.equal(buildCacheDirectory(first), buildCacheDirectory(second))
  assert.equal((await run(first)).reused, false)
  const result = await run(second)
  assert.equal(result.reused, true)
  assert.equal(builds, 1, 'A new worktree never compiles matching verified outputs again')
  assert.equal(await readFile(join(second, 'asset-123'), 'utf8'), 'compiled')
  process.env.BERRY_BUILD_CACHE = join(directory, 'explicit')
  assert.equal(buildCacheDirectory(second), process.env.BERRY_BUILD_CACHE, 'An explicit isolated cache remains authoritative')
})
