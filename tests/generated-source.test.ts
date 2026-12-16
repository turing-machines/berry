import {test} from 'node:test'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {mkdir, mkdtemp, symlink, writeFile, readFile, realpath, rename, rm} from 'node:fs/promises'
import {join, dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {snapshot, verifySource} from '../evals/snapshot.ts'
import {digest} from '../evals/evidence.ts'

function repository(root: string) {
  execFileSync('git', ['init', '-q'], {cwd: root})
  execFileSync('git', ['-c', 'user.email=test@example.org', '-c', 'user.name=Test', 'commit', '-qm', 'fixture', '--allow-empty'], {cwd: root})
}

test('a linked SDK asset captures its source without admitting an excluded file', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-source-link-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const root = join(directory, 'repository')
  await mkdir(root)
  repository(root)
  await writeFile(join(root, 'routes.json'), '{"start":"/sessions"}')
  await symlink('routes.json', join(root, 'sdk-routes.json'))
  const captured = await snapshot(root, join(directory, 'capture'))
  await verifySource(captured)
  assert.equal(captured.files['sdk-routes.json'], captured.files['routes.json'])
  await writeFile(join(root, '.env'), 'excluded fixture')
  await symlink('.env', join(root, 'published.json'))
  await assert.rejects(snapshot(root, join(directory, 'rejected')), /Source link target was not captured/)
})

test('a nested source uses the installed packages and its own runtime after the preceding capture goes away', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-nested-source-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const root = join(directory, 'repository'), project = join(root, 'project'), modules = join(project, 'node_modules')
  const external = join(directory, 'external'), manifest = JSON.stringify({version: '1.0.0'})
  await mkdir(join(modules, '@scope'), {recursive: true})
  await mkdir(join(modules, 'plain'))
  await mkdir(external)
  repository(root)
  await writeFile(join(root, '.gitignore'), 'node_modules\n')
  for (const path of [root, project, external, join(modules, 'plain')]) await writeFile(join(path, 'package.json'), manifest)
  await symlink(root, join(project, 'runtime'), 'junction')
  await symlink(root, join(modules, 'runtime'), 'junction')
  await symlink(external, join(modules, '@scope', 'library'), 'junction')
  const packages = {'node_modules/plain': {version: '1.0.0'}, 'node_modules/runtime': {link: true, resolved: 'runtime'},
    'node_modules/@scope/library': {link: true, resolved: '../../external'}}
  await writeFile(join(project, 'package-lock.json'), JSON.stringify({lockfileVersion: 3, packages: {'': {}, ...packages}}))
  await writeFile(join(modules, '.package-lock.json'), JSON.stringify({lockfileVersion: 3, packages}))
  const first = await snapshot(root, join(directory, 'first'))
  repository(first.directory)
  const next = await snapshot(first.directory, join(directory, 'next'))
  await rename(first.directory, join(directory, 'retired'))
  const installed = join(next.directory, 'project/node_modules')
  assert.equal(await realpath(join(installed, 'runtime')), await realpath(next.directory))
  assert.equal(await readFile(join(installed, 'plain/package.json'), 'utf8'), manifest)
  assert.equal(await realpath(join(installed, '@scope/library')), await realpath(external))
  assert.deepEqual(next.dependencies.project, {root: await realpath(modules), links: [await realpath(external)]})
})

test('a capture binds generated renderer bytes and authored source to the same receipt', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-generated-source-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const root = join(directory, 'repository')
  await mkdir(root)
  repository(root)
  const write = async (name: string, data: string) => {await mkdir(dirname(join(root, name)), {recursive: true}); await writeFile(join(root, name), data)}
  await write('.gitignore', 'berry-ui/\n')
  await write('authored.ts', 'original')
  const asset = 'berry-ui/host/dist/image-runtime-' + 'b'.repeat(64) + '.js'
  await write(asset, 'decoder')
  await write('berry-ui/host/json-render/dist/catalog.json', 'catalog')
  await write('berry-ui/shared/generated/document-assets.ts', 'generated')
  const source = await snapshot(root, join(directory, 'capture'))
  await verifySource(source)
  assert.equal(source.files[asset], digest('decoder'))
  assert.equal(source.files['berry-ui/host/json-render/dist/catalog.json'], digest('catalog'))
  assert.equal(source.files['berry-ui/shared/generated/document-assets.ts'], digest('generated'))
  await writeFile(join(source.directory, asset), 'mutated decoder')
  await assert.rejects(verifySource(source), /Prepared source changed: berry-ui\//)
  await writeFile(join(source.directory, asset), 'decoder')
  await writeFile(join(source.directory, 'authored.ts'), 'mutated source')
  await assert.rejects(verifySource(source), /Prepared source changed: authored\.ts/)
})
