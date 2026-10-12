import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, rm, stat, utimes} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {cachedBuild, fingerprint} from '../scripts/build-cache.ts'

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
  assert.equal((await run()).reused, false, 'Removed inputs also participate')
  assert.equal(builds, 6)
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
