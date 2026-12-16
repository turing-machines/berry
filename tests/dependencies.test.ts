import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm, copyFile, symlink} from 'node:fs/promises'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {basename, dirname, join, resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {assertDependencies, dependencyProjects, dependencyProblems, installLockedDependencies} from '../scripts/dependencies.ts'

test('production acquisition selects the target and each project\'s optional policy without lifecycle hooks or development packages', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-production-dependencies-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const npm = join(root, 'npm.mjs')
  await writeFile(npm, "import {writeFileSync} from 'node:fs'; writeFileSync('arguments.json', JSON.stringify(process.argv.slice(2)))")
  for (const [project, omitsOptional] of [['', false], ['adapters/acp/bridges', true]] as const) {
    await mkdir(join(root, project), {recursive: true})
    for (const name of ['package.json', 'package-lock.json']) await writeFile(join(root, project, name), '{}')
    for (const target of [{platform: 'win32', arch: 'arm64'}, undefined]) {
      await installLockedDependencies(root, project, npm, target)
      const args: string[] = JSON.parse(await readFile(join(root, project, 'arguments.json'), 'utf8'))
      for (const flag of ['ci', '--ignore-scripts', ...target ? ['--omit=dev', '--no-bin-links', '--os=win32', '--cpu=arm64'] : []]) assert.ok(args.includes(flag), flag)
      assert.equal(args.includes('--omit=optional'), omitsOptional, project)
      assert.equal(args.includes('--include=optional'), false)
    }
  }
})

test('an installed tree that keeps optional packages its project omits is refused', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-omitted-optional-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const project = join(root, 'adapters/acp/bridges'), manifest = {name: 'bridges', optionalDependencies: {native: '1.0.0'}}
  const native = {version: '1.0.0', resolved: 'https://registry.example/native-1.0.0.tgz', integrity: 'sha512-x', optional: true}
  await mkdir(join(project, 'node_modules/native'), {recursive: true})
  await writeFile(join(project, 'package.json'), JSON.stringify(manifest))
  await writeFile(join(project, 'package-lock.json'), JSON.stringify({lockfileVersion: 3, packages: {'': manifest, 'node_modules/native': native}}))
  await writeFile(join(project, 'node_modules/native/package.json'), JSON.stringify({name: 'native', version: '1.0.0'}))
  const receipt = (packages: object) => writeFile(join(project, 'node_modules/.package-lock.json'), JSON.stringify({lockfileVersion: 3, packages}))
  await receipt({'node_modules/native': native})
  assert.match((await dependencyProblems(root, ['adapters/acp/bridges'])).join('\n'), /Installed optional package this project omits: node_modules\/native/)
  await receipt({})
  assert.deepEqual(await dependencyProblems(root, ['adapters/acp/bridges']), [])
})

test('frozen dependency acquisition retries only bounded network failures without hooks or input changes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-dependency-network-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const npm = join(root, 'npm.mjs')
  for (const name of ['package.json', 'package-lock.json']) await writeFile(join(root, name), '{}')
  const probe = async (error: string, failures: number, mutate = false) => {
    await writeFile(join(root, 'attempts'), '0')
    await writeFile(npm, `import {readFileSync,writeFileSync} from 'node:fs'
const attempt = Number(readFileSync('attempts')) + 1
writeFileSync('attempts',String(attempt))
if (${mutate}) writeFileSync('package-lock.json','changed')
if (attempt <= ${failures}) {console.error('npm error code ' + ${JSON.stringify(error)}); process.exitCode = 1}
`)
    const result = installLockedDependencies(root, '', npm)
    if (failures < 3 && !mutate && error === 'ECONNRESET') await result
    else await assert.rejects(result, mutate ? /inputs changed/ : /installation failed/)
    return Number(await readFile(join(root, 'attempts'), 'utf8'))
  }
  assert.equal(await probe('ECONNRESET', 1), 2)
  assert.equal(await probe('ECONNRESET', 9), 3)
  assert.equal(await probe('EINTEGRITY', 1), 1)
  assert.equal(await probe('E401', 1), 1)
  assert.equal(await probe('ECONNRESET', 1, true), 1)
})

test('dependency admission rejects mismatched local bytes before imports; frozen npm installation restores the locked source', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-dependencies-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const json = async (path: string, value: unknown) => writeFile(path, JSON.stringify(value))
  const npm = (...args: string[]) => {
    const result = spawnSync(process.execPath, [process.env.npm_execpath!, ...args], {cwd: root, encoding: 'utf8', timeout: 30000})
    assert.equal(result.status, 0, result.stderr)
  }
  await mkdir(join(root, 'vendor')); await mkdir(join(root, 'package'))
  await mkdir(join(root, 'package/data'))
  await writeFile(join(root, 'package/data/manifest.json'), '{"current":true}')
  await json(join(root, 'package/package.json'), {name: 'locked-sdk', version: '1.0.0', type: 'module', main: 'index.js',
    scripts: {postinstall: 'node install.cjs'}})
  await writeFile(join(root, 'package/install.cjs'), "require('fs').writeFileSync(require('path').resolve('../..', 'hook-ran'), 'unexpected')")
  const archive = 'vendor/locked-sdk-1.0.0.tgz'
  const manifest = {name: 'consumer', version: '1.0.0', type: 'module', dependencies: {'locked-sdk': 'file:' + archive}}
  const pack = async (code: string) => {
    await writeFile(join(root, 'package/index.js'), code)
    npm('pack', './package', '--pack-destination', 'vendor', '--ignore-scripts', '--silent')
    return 'sha512-' + createHash('sha512').update(await readFile(join(root, archive))).digest('base64')
  }
  const first = await pack('export const original = true')
  const sdk = {version: '1.0.0', resolved: 'file:' + archive, integrity: first, hasInstallScript: true}
  const lock = {name: 'consumer', version: '1.0.0', lockfileVersion: 3,
    packages: {'': manifest, 'node_modules/locked-sdk': sdk}}
  await json(join(root, 'package.json'), manifest)
  await json(join(root, 'package-lock.json'), lock)
  await installLockedDependencies(root, '', process.env.npm_execpath!)
  await assert.rejects(readFile(join(root, 'hook-ran')), {code: 'ENOENT'})
  await assertDependencies(root, [''])
  await installLockedDependencies(root, '', join(root, 'must-not-run-npm.mjs'))
  const second = await pack('export const replacement = true')
  await json(join(root, 'package-lock.json'), {...lock, packages: {...lock.packages, 'node_modules/locked-sdk': {...sdk, integrity: second}}})
  assert.match((await dependencyProblems(root, [''])).join('\n'), /Installed package differs.*locked-sdk/)
  await assert.rejects(assertDependencies(dirname(root), [basename(root)]), (error: Error) =>
    error.message.includes('Run npm run dependencies:install -- ' + basename(root) + ' in this checkout'))

  // The preload must run before an outdated SDK can fail ESM linking.
  await mkdir(join(root, 'scripts'))
  for (const name of ['dependencies.ts', 'dependency-check.ts'])
    await copyFile(new URL('../scripts/' + name, import.meta.url), join(root, 'scripts', name))
  for (const project of dependencyProjects.filter(Boolean)) {
    await mkdir(join(root, project, 'node_modules'), {recursive: true})
    await json(join(root, project, 'package.json'), {name: project.replaceAll('/', '-')})
    await json(join(root, project, 'package-lock.json'), {lockfileVersion: 3, packages: {'': {}}})
    await json(join(root, project, 'node_modules/.package-lock.json'), {lockfileVersion: 3, packages: {}})
  }
  await symlink(resolve('adapters/computer'), join(root, 'adapters/computer'), 'junction')
  await symlink(resolve('adapters/distribution'), join(root, 'adapters/distribution'), 'junction')
  await writeFile(join(root, 'probe.mjs'), "import {replacement} from 'locked-sdk'; console.log(replacement)")
  const probe = () => spawnSync(process.execPath, ['--import', './scripts/dependency-check.ts', 'probe.mjs'],
    {cwd: root, encoding: 'utf8', timeout: 10000, env: {...process.env, npm_lifecycle_event: 'check'}})
  const stale = probe()
  assert.notEqual(stale.status, 0)
  assert.match(stale.stderr, /Installed package differs.*locked-sdk/)
  assert.doesNotMatch(stale.stderr, /does not provide an export/)
  const retained = await readFile(join(root, 'package-lock.json'))
  await installLockedDependencies(root, '', process.env.npm_execpath!)
  await assertDependencies(root, [''])
  assert.deepEqual(await readFile(join(root, 'package-lock.json')), retained)
  const ready = probe()
  assert.equal(ready.status, 0, ready.stderr)
  assert.match(ready.stdout, /true/)

  // A matching hidden lock and version must not admit edited, missing or extra
  // package files. No installed archive decoder is needed to diagnose or repair.
  const receipt = await readFile(join(root, 'node_modules/.package-lock.json'))
  for (const [difference, mutate] of Object.entries({
    'index.js': () => writeFile(join(root, 'node_modules/locked-sdk/index.js'), 'export const original = true'),
    'data/manifest.json': () => rm(join(root, 'node_modules/locked-sdk/data/manifest.json')),
    'data/untracked.json': () => writeFile(join(root, 'node_modules/locked-sdk/data/untracked.json'), '{}'),
    'node_modules': async () => {
      await mkdir(join(root, 'node_modules/locked-sdk/node_modules/shadow'), {recursive: true})
      await writeFile(join(root, 'node_modules/locked-sdk/node_modules/shadow/index.js'), 'export const shadow = true')
    },
  })) {
    await mutate()
    assert.deepEqual(await readFile(join(root, 'node_modules/.package-lock.json')), receipt)
    const refused = probe()
    assert.notEqual(refused.status, 0)
    assert.ok(refused.stderr.includes('Installed package contents differ from locked local archive: node_modules/locked-sdk/' + difference), refused.stderr)
    assert.doesNotMatch(refused.stderr, /does not provide an export|Cannot find package|Cannot find module/)
    await installLockedDependencies(root, '', process.env.npm_execpath!)
    const repaired = probe()
    assert.equal(repaired.status, 0, repaired.stderr)
    assert.match(repaired.stdout, /true/)
  }
  assert.deepEqual(await readFile(join(root, 'package-lock.json')), retained)

  await writeFile(join(root, archive), 'changed without updating the lock')
  await json(join(root, 'package.json'), {...manifest, dependencies: {'locked-sdk': '^2.0.0'}})
  const problems = (await dependencyProblems(root, [''])).join('\n')
  assert.match(problems, /package.json differs/)
  assert.match(problems, /Local archive differs/)
  await rm(join(root, 'node_modules/locked-sdk'), {recursive: true})
  assert.match((await dependencyProblems(root, [''])).join('\n'), /Missing or unreadable installed package/)
})
