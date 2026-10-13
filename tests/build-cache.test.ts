import {test} from 'node:test'
import {execFileSync} from 'node:child_process'
import {readdirSync} from 'node:fs'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, readdir, readlink, writeFile, rm, stat, symlink, utimes} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {buildCacheDirectory, cachedBuild, fingerprint} from '../scripts/build-cache.ts'

test('build receipts reuse content, invalidate changed/missing outputs, and never use timestamps as identity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-cache-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  await mkdir(join(root, 'input')); await writeFile(join(root, 'input/source'), 'one')
  let builds = 0
  const run = () => cachedBuild({name: 'fixture', root, inputs: () => fingerprint(root, ['input']), outputs: () => ['output'],
    async build() {builds++; await mkdir(join(root, 'output'), {recursive: true}); await writeFile(join(root, 'output/file'), await readFile(join(root, 'input/source')))}})
  assert.equal((await run()).reused, false)
  assert.equal((await run()).reused, true)
  const before = await stat(join(root, 'input/source'))
  await writeFile(join(root, 'input/source'), 'two'); await utimes(join(root, 'input/source'), before.atime, before.mtime)
  assert.equal((await run()).reused, false, 'Same-size, same-mtime source changes rebuild')
  await writeFile(join(root, 'output/file'), 'bad')
  assert.equal((await run()).reused, false, 'Corrupt output cannot be reused')
  await rm(join(root, 'output/file'))
  assert.equal((await run()).reused, false)
  await writeFile(join(root, 'input/added'), 'new dependency')
  assert.equal((await run()).reused, false, 'Added files in the source closure participate')
  await rm(join(root, 'input/added'))
  assert.equal((await run()).reused, true, 'Removing the added input restores an earlier exact input/output identity')
  assert.equal(builds, 5)
})

test('concurrent builds join one stage and failures or changing inputs do not certify outputs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-concurrency-'))
  t.after(() => rm(root, {recursive: true, force: true}))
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
})

test('shared receipts do not reserve another checkout output tree', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-build-isolation-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const prior = process.env.BERRY_BUILD_CACHE
  process.env.BERRY_BUILD_CACHE = join(directory, 'receipts')
  t.after(() => {if (prior === undefined) delete process.env.BERRY_BUILD_CACHE; else process.env.BERRY_BUILD_CACHE = prior})
  const first = join(directory, 'first'), second = join(directory, 'second')
  await mkdir(first); await mkdir(second)
  let release!: () => void, entered!: () => void
  const held = new Promise<void>(done => {release = done}), ready = new Promise<void>(done => {entered = done})
  const options = (root: string) => ({name: 'isolation', root, inputs: () => 'same inputs', outputs: () => ['output'],
    async build() {await writeFile(join(root, 'output'), 'same output')}})
  const pending = cachedBuild({...options(first), async build() {entered(); await held; await options(first).build()}})
  try {
    await ready
    const independent = await Promise.race([cachedBuild(options(second)),
      new Promise<never>((_, reject) => {const timeout = setTimeout(() => reject(Error('Another checkout blocked this build')), 3000); timeout.unref()})])
    assert.equal(independent.reused, false)
  } finally {release(); await pending}
  assert.equal((await cachedBuild(options(second))).reused, true)
})

test('fresh captures restore verified outputs without a build and own independent writable bytes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-build-restore-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const prior = process.env.BERRY_BUILD_CACHE
  process.env.BERRY_BUILD_CACHE = join(directory, 'receipts')
  t.after(() => {if (prior === undefined) delete process.env.BERRY_BUILD_CACHE; else process.env.BERRY_BUILD_CACHE = prior})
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
  assert.equal(restored.reused, true); assert.equal(restored.restoredFrom, first)
  if (process.platform !== 'win32') assert.equal(await readlink(join(second, 'output/alias')), 'bundle', 'Restored links cannot bind a mutable donor path')
  assert.equal(builds, 1)
  await writeFile(join(second, 'output/bundle'), 'changed copy')
  assert.equal(await readFile(join(first, 'output/bundle'), 'utf8'), 'original', 'Restored captures cannot mutate their donor')
  assert.equal((await run(third)).reused, false, 'A corrupt donor is a miss')
  assert.equal(builds, 2)
  await writeFile(join(second, 'source'), 'new input')
  assert.equal((await run(second)).reused, false, 'Changed inputs never borrow an old bundle')
  assert.equal(await readFile(join(second, 'output/bundle'), 'utf8'), 'new input')
  await rm(second, {recursive: true})
  assert.equal((await run(first)).reused, true, 'Another input variant cannot evict the original valid result')
  assert.equal(builds, 3)
  await rm(first, {recursive: true})
  assert.equal((await run(fourth)).reused, false, 'A retired donor cannot qualify missing output')
  assert.equal(builds, 4)
})

test('stage receipts retain only eight recent input variants', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-build-retention-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const prior = process.env.BERRY_BUILD_CACHE
  process.env.BERRY_BUILD_CACHE = join(root, 'receipts')
  t.after(() => {if (prior === undefined) delete process.env.BERRY_BUILD_CACHE; else process.env.BERRY_BUILD_CACHE = prior})
  for (let input = 0; input < 10; input++) await cachedBuild({name: 'bounded', root, inputs: () => String(input), outputs: () => ['output'],
    build: () => writeFile(join(root, 'output'), String(input))})
  assert.equal((await readdir(join(root, 'receipts/stages/bounded'))).length, 8)
})

test('restoring missing outputs verifies existing siblings before replacing them', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-build-partial-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const prior = process.env.BERRY_BUILD_CACHE
  process.env.BERRY_BUILD_CACHE = join(directory, 'receipts')
  t.after(() => {if (prior === undefined) delete process.env.BERRY_BUILD_CACHE; else process.env.BERRY_BUILD_CACHE = prior})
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
    outputs: () => ['manifest', ...readdirSync(root).filter(name => name.startsWith('asset-')).sort()],
    async build() {builds++; await writeFile(join(root, 'manifest'), 'asset-123'); await writeFile(join(root, 'asset-123'), 'compiled')}})
  assert.equal(buildCacheDirectory(first), buildCacheDirectory(second))
  assert.equal((await run(first)).reused, false)
  const result = await run(second)
  assert.equal(result.reused, true); assert.equal(result.restoredFrom, first)
  assert.equal(builds, 1, 'A new worktree never compiles matching verified outputs again')
  assert.equal(await readFile(join(second, 'asset-123'), 'utf8'), 'compiled')
  process.env.BERRY_BUILD_CACHE = join(directory, 'explicit')
  assert.equal(buildCacheDirectory(second), process.env.BERRY_BUILD_CACHE, 'An explicit isolated cache remains authoritative')
})
