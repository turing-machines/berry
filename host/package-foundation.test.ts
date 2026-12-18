import assert from 'node:assert/strict'
import {chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {manifestForSingleFile, parsePackageManifest, readPackageManifest, splitTarget} from './package-manifest.ts'
import {parseMarkdownRoutine} from '../adapters/runners/md-v1.ts'
import {PackageRegistry} from './package-registry.ts'
import {PackageStore} from './package-store.ts'

async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o700).catch(() => {})
  const entries = await readdir(dir, {withFileTypes: true}).catch(() => [])
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await makeWritable(full)
    else await chmod(full, 0o600).catch(() => {})
  }
}

async function withTempDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'berry-pkg-foundation-'))
  try {await run(dir)}
  finally {
    await makeWritable(dir)
    await rm(dir, {recursive: true, force: true})
  }
}

test('package manifest validates minimal flat schema and rejects legacy sugar', () => {
  const minimal = parsePackageManifest({name: 'example.chat', main: 'session.mjs', ui: './ui'})
  assert.deepEqual(minimal, {name: 'example.chat', main: 'session.mjs', ui: 'ui'})

  const skills = parsePackageManifest({
    name: 'berry.skills',
    entries: {skill_list: 'skills.ts#skill_list', skill_read: 'skills.ts#skill_read'},
  })
  assert.deepEqual(skills.entries, {skill_list: 'skills.ts#skill_list', skill_read: 'skills.ts#skill_read'})
  assert.deepEqual(splitTarget('skills.ts#skill_list'), {file: 'skills.ts', exportName: 'skill_list'})
  assert.deepEqual(splitTarget('session.mjs'), {file: 'session.mjs', exportName: 'default'})

  const shell = parsePackageManifest({
    name: 'example.operator',
    main: 'main.mjs',
    dependencies: {'berry.skills': '../../packages/skills'},
  })
  assert.equal(shell.dependencies?.['berry.skills'], '../../packages/skills')

  // Model slots validate strict invariants (provider+model paired, valid slot IDs, valid kinds)
  const coder = parsePackageManifest({
    name: 'acme/coder',
    main: 'session.mjs',
    models: {
      main: {description: 'Primary coding model', config: {max_output_tokens: 4096}},
      fast: {kind: 'generation', provider: 'gemini', model: 'gemini-3.5-flash'},
    },
  })
  assert.deepEqual(coder.models?.main, {description: 'Primary coding model', config: {max_output_tokens: 4096}})
  assert.deepEqual(coder.models?.fast, {kind: 'generation', provider: 'gemini', model: 'gemini-3.5-flash'})
  assert.throws(() => parsePackageManifest({name: 'a', main: 'm.mjs', models: {BadName: {}}}), /Invalid berry\.json model slot name/)
  assert.throws(() => parsePackageManifest({name: 'a', main: 'm.mjs', models: {fast: {model: 'only-model'}}}), /provider and model must be specified together/)
  assert.throws(() => parsePackageManifest({name: 'a', main: 'm.mjs', models: {fast: {provider: 'gemini'}}}), /provider and model must be specified together/)
  assert.throws(() => parsePackageManifest({name: 'a', main: 'm.mjs', models: {fast: {kind: 'bogus'}}}), /unsupported kind/)

  // Markdown frontmatter separates modelSlot from exact provider+model pins cleanly
  const slotRoutine = parseMarkdownRoutine('---\nmodelSlot: fast\nconfig:\n  effort: low\n---\nGo fast.', 'fast')
  assert.equal(slotRoutine.modelSlot, 'fast')
  assert.equal(slotRoutine.provider, undefined)
  assert.deepEqual(slotRoutine.config, {effort: 'low'})
  const pinRoutine = parseMarkdownRoutine('---\nprovider: anthropic\nmodel: claude-haiku-4-5-20251001\n---\nPinned.', 'pin')
  assert.equal(pinRoutine.provider, 'anthropic')
  assert.equal(pinRoutine.model, 'claude-haiku-4-5-20251001')
  assert.throws(() => parseMarkdownRoutine('---\nmodel: only-model\n---\nBad.', 'bad'), /both provider and model/)
  assert.throws(() => parseMarkdownRoutine('---\nprovider: anthropic\n---\nBad.', 'bad'), /both provider and model/)
  assert.throws(() => parseMarkdownRoutine('---\nmodelSlot: fast\nprovider: anthropic\nmodel: x\n---\nBad.', 'bad'), /cannot specify both modelSlot and provider\/model/)
  assert.throws(() => parseMarkdownRoutine('---\nmodelSlot: BAD\n---\nBad.', 'bad'), /Invalid frontmatter modelSlot/)
  const deferredRoutine = parseMarkdownRoutine('---\ntools:\n  - files_read_text\ndeferredTools:\n  - terminal_list\n---\nWork.', 'work')
  assert.deepEqual(deferredRoutine.tools, ['files_read_text'])
  assert.deepEqual(deferredRoutine.deferredTools, ['terminal_list'])
  assert.throws(() => parseMarkdownRoutine('---\ntools:\n  - files_read_text\ndeferredTools:\n  - files_read_text\n---\nBad.', 'bad'), /both eager and deferred/)
  assert.throws(() => parseMarkdownRoutine('---\nkind: classification\ndeferredTools:\n  - terminal_list\n---\nBad.', 'bad'), /does not accept tools/)

  // Rejects legacy fields & .bundle dependencies & grants/requires boilerplate
  assert.throws(() => parsePackageManifest({name: 'a', main: 'm.mjs', exports: {a: 'm.mjs'}}), /unsupported fields/)
  assert.throws(() => parsePackageManifest({name: 'a', main: 'm.mjs', version: 1}), /unsupported fields/)
  assert.throws(() => parsePackageManifest({name: 'a', main: 'm.mjs', grants: ['model']}), /unsupported fields/)
  assert.throws(() => parsePackageManifest({name: 'a', main: 'm.mjs', requires: {}}), /unsupported fields/)
  assert.throws(() => parsePackageManifest({name: 'a', main: 'm.mjs', dependencies: {'berry.skills': 'skills.bundle'}}), /legacy \.bundle/)
  assert.throws(() => parsePackageManifest({name: 'a', main: '../escape.mjs'}), /escapes package root/)
  assert.throws(() => parsePackageManifest({name: 'a', main: 'm.mjs', dependencies: {'berry.skills': '../../packages/skills'}}, {stored: true}), /Stored packages require/)
  assert.equal(parsePackageManifest({name: 'a', main: 'm.mjs', dependencies: {'berry.skills': '*'}}, {stored: true}).dependencies?.['berry.skills'], '*')
})

test('PackageStore produces deterministic sha256 archives, opens read-only cache, rejects symlinks and tampering', async () => {
  await withTempDir(async dir => {
    const srcA = join(dir, 'pkg-a')
    const srcB = join(dir, 'pkg-b')
    await mkdir(join(srcA, 'sub'), {recursive: true})
    await mkdir(join(srcB, 'sub'), {recursive: true})
    for (const src of [srcA, srcB]) {
      await writeFile(join(src, 'berry.json'), JSON.stringify({name: 'acme/coder', main: 'index.mjs'}))
      await writeFile(join(src, 'index.mjs'), 'export default () => 42\n')
      await writeFile(join(src, 'sub', 'helper.md'), '# Helper\n')
      await writeFile(join(src, '.env'), 'SECRET=do-not-pack\n')
      await writeFile(join(src, 'legacy.bundle'), 'should-be-excluded\n')
    }

    const store = new PackageStore(join(dir, 'store'))
    const a = await store.put(srcA)
    const b = await store.put(srcB)
    assert.equal(a.sha256, b.sha256, 'identical file trees must yield identical canonical sha256')

    // Dev directory open works directly with zero packing
    const openedDev = await store.open({kind: 'dir', path: srcA})
    assert.equal(openedDev.manifest.main, 'index.mjs')
    assert.equal(openedDev.rootDir, srcA)

    // Digest open serves from read-only unpacked cache excluding .env and *.bundle
    const openedStored = await store.open({kind: 'digest', sha256: a.sha256})
    assert.equal(await readFile(join(openedStored.rootDir, 'index.mjs'), 'utf8'), 'export default () => 42\n')
    await assert.rejects(() => readFile(join(openedStored.rootDir, '.env')), {code: 'ENOENT'})
    await assert.rejects(() => readFile(join(openedStored.rootDir, 'legacy.bundle')), {code: 'ENOENT'})
    assert.deepEqual(await store.verify(a.sha256), a.manifest)

    // Tampering with an unpacked cached file is detected by verify()
    await chmod(openedStored.rootDir, 0o700)
    await chmod(join(openedStored.rootDir, 'index.mjs'), 0o600)
    await writeFile(join(openedStored.rootDir, 'index.mjs'), 'export default () => 999\n')
    assert.equal(await store.verify(a.sha256), false)

    // Symlinks in source directory are rejected
    const bad = join(dir, 'pkg-sym')
    await mkdir(bad)
    await writeFile(join(bad, 'berry.json'), JSON.stringify({name: 'acme/sym', main: 'index.mjs'}))
    await symlink('/etc/hosts', join(bad, 'index.mjs'))
    await assert.rejects(() => store.put(bad), /Symbolic links are not allowed/)

    // Single-file fallback manifest requires no berry.json
    const single = manifestForSingleFile(join(srcA, 'sub', 'helper.md'))
    assert.equal(single.manifest.main, 'helper.md')
    const convDir = join(dir, 'pkg-conv')
    await mkdir(convDir)
    await writeFile(join(convDir, 'agent.md'), '# Agent\n')
    assert.equal((await readPackageManifest(convDir)).main, 'agent.md')
  })
})

test('PackageRegistry handles deploy v1 -> v2, rollback, remove, and GC protecting pinned durable sessions', async () => {
  await withTempDir(async dir => {
    const store = new PackageStore(join(dir, 'store'))
    const registry = new PackageRegistry(join(dir, 'registry.sqlite'), store)
    try {
      const makePkg = async (label: string, body: string) => {
        const p = join(dir, label)
        await mkdir(p, {recursive: true})
        await writeFile(join(p, 'berry.json'), JSON.stringify({name: 'acme/coder', main: 'index.mjs'}))
        await writeFile(join(p, 'index.mjs'), body)
        return (await store.put(p)).sha256
      }

      const v1 = await makePkg('v1', 'export default () => "v1"\n')
      const v2 = await makePkg('v2', 'export default () => "v2"\n')
      const v3 = await makePkg('v3', 'export default () => "v3"\n')

      const d1 = await registry.deploy('acme/coder', v1)
      assert.equal(registry.resolve('acme/coder'), v1)

      const d2 = await registry.deploy('acme/coder', v2)
      assert.equal(registry.resolve('acme/coder'), v2)

      // Durable session S1 still opens v1 directly from PackageStore regardless of Registry pointer
      const s1Pkg = await store.open({kind: 'digest', sha256: v1})
      assert.match(await readFile(join(s1Pkg.rootDir, 'index.mjs'), 'utf8'), /"v1"/)

      // Rollback atomically swaps pointer back to v1
      const d3 = await registry.rollback('acme/coder', d1.id)
      assert.equal(registry.resolve('acme/coder'), v1)
      assert.equal(d3.digest, v1)
      assert.equal(d3.id > d2.id, true)

      const hist = registry.history('acme/coder')
      assert.deepEqual(hist.items.map(i => i.digest), [v1, v2, v1])

      // Deploy v3, then remove package and GC with v1 pinned by an active durable session
      await registry.deploy('acme/coder', v3)
      assert.equal(registry.remove('acme/coder'), true)
      assert.equal(registry.resolve('acme/coder'), undefined)

      // With retainDeploymentsPerPackage: 0, only pinned v1 survives; v2 and v3 are collected
      const gc1 = await registry.gc(new Set([v1]), {retainDeploymentsPerPackage: 0})
      assert.deepEqual(gc1.retained, [v1])
      assert.deepEqual([...gc1.deleted].sort(), [v2, v3].sort())
      assert.ok(await store.verify(v1))
      assert.equal(await store.verify(v2), false)

      // Once S1 finishes and releases its pin, v1 is also collected
      const gc2 = await registry.gc(new Set(), {retainDeploymentsPerPackage: 0})
      assert.deepEqual(gc2.deleted, [v1])
      assert.deepEqual(await store.listDigests(), [])
    } finally {
      registry.close()
    }
  })
})

test('PackageStore closure canonicalization, raw-path archive rejection, cycle detection, and PackageRegistry closure deploy + mark-and-sweep GC', async () => {
  await withTempDir(async dir => {
    const store = new PackageStore(join(dir, 'store'))
    const registry = new PackageRegistry(join(dir, 'registry.sqlite'), store)
    try {
      // Two identical trees placed at different relative dependency paths yield identical Merkle sha256.
      const tree1 = join(dir, 't1')
      const tree2 = join(dir, 't2')
      await mkdir(join(tree1, 'deps', 'leaf'), {recursive: true})
      await mkdir(join(tree1, 'app'), {recursive: true})
      await mkdir(join(tree2, 'vendor', 'sub', 'leaf'), {recursive: true})
      await mkdir(join(tree2, 'app'), {recursive: true})
      for (const leaf of [join(tree1, 'deps', 'leaf'), join(tree2, 'vendor', 'sub', 'leaf')]) {
        await writeFile(join(leaf, 'berry.json'), JSON.stringify({name: 'acme/leaf', entries: {val: 'leaf.mjs#val'}}))
        await writeFile(join(leaf, 'leaf.mjs'), 'export const val = () => "v1"\n')
      }
      await writeFile(join(tree1, 'app', 'berry.json'), JSON.stringify({name: 'acme/app', main: 'main.mjs', dependencies: {'acme/leaf': '../deps/leaf'}}))
      await writeFile(join(tree2, 'app', 'berry.json'), JSON.stringify({name: 'acme/app', main: 'main.mjs', dependencies: {'acme/leaf': '../vendor/sub/leaf'}}))
      for (const app of [join(tree1, 'app'), join(tree2, 'app')]) {
        await writeFile(join(app, 'main.mjs'), 'export default () => "ok"\n')
      }

      const c1 = await store.packClosure(join(tree1, 'app'))
      const c2 = await store.packClosure(join(tree2, 'app'))
      assert.equal(c1.length, 2)
      assert.equal(c1.at(-1)!.sha256, c2.at(-1)!.sha256)
      assert.equal(c1.at(-1)!.manifest.dependencies?.['acme/leaf'], c1[0]!.sha256)

      // Stored archives with raw relative path dependencies are rejected by PackageStore.put(bytes).
      const {encodeCanonicalTarGz} = await import('./package-store.ts')
      const rawPathArchive = encodeCanonicalTarGz([
        {path: 'berry.json', bytes: Buffer.from(JSON.stringify({name: 'bad', main: 'm.mjs', dependencies: {'acme/leaf': '../deps/leaf'}})), executable: false},
        {path: 'm.mjs', bytes: Buffer.from('export default () => 1\n'), executable: false},
      ], store.limits)
      await assert.rejects(() => store.put(rawPathArchive), /Stored packages require/)

      // Circular directory dependencies are rejected deterministically.
      const cycA = join(dir, 'cyc-a')
      const cycB = join(dir, 'cyc-b')
      await mkdir(cycA); await mkdir(cycB)
      await writeFile(join(cycA, 'berry.json'), JSON.stringify({name: 'cyc/a', main: 'a.mjs', dependencies: {'cyc/b': '../cyc-b'}}))
      await writeFile(join(cycA, 'a.mjs'), 'export default () => 1\n')
      await writeFile(join(cycB, 'berry.json'), JSON.stringify({name: 'cyc/b', main: 'b.mjs', dependencies: {'cyc/a': '../cyc-a'}}))
      await writeFile(join(cycB, 'b.mjs'), 'export default () => 2\n')
      await assert.rejects(() => store.packClosure(cycA), /Circular package dependency/)

      // Deploying a root archive whose sha256 dependency blob is missing from PackageStore is refused.
      const rootOnly = await store.put(c1.at(-1)!.bytes)
      await assert.rejects(() => registry.deploy('acme/app', rootOnly.sha256), /Missing or invalid dependency "acme\/leaf"/)

      // Storing the dependency blob first allows deploy; only acme/app is registered in PackageRegistry.
      const leafStored = await store.put(c1[0]!.bytes)
      await registry.deploy('acme/app', rootOnly.sha256)
      assert.deepEqual(registry.list().items.map(p => p.name), ['acme/app'])

      // Mark-and-sweep GC retains the transitive leaf blob while acme/app is active, and reclaims both after removal.
      const gcAlive = await registry.gc(new Set(), {retainDeploymentsPerPackage: 0})
      assert.deepEqual([...gcAlive.retained].sort(), [leafStored.sha256, rootOnly.sha256].sort())
      assert.deepEqual(gcAlive.deleted, [])

      registry.remove('acme/app')
      const gcDead = await registry.gc(new Set(), {retainDeploymentsPerPackage: 0})
      assert.deepEqual([...gcDead.deleted].sort(), [leafStored.sha256, rootOnly.sha256].sort())
      assert.deepEqual(await store.listDigests(), [])
    } finally {
      registry.close()
    }
  })
})
