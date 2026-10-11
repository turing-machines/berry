import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {compose} from '../composition/compose.ts'
import {developmentAccess, Development, type BuildFiles} from '../composition/development.ts'
import {buildFile} from '../composition/build.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {packageContent} from '../machine/package.ts'
import {readComposition} from '../native/build.ts'
import {readContentResources} from '../machine/content-resources.ts'
import type {Json} from '../machine/memory/value.ts'
import {TestClock} from './helpers.ts'

const source = '---\nname: answer\ndescription: Exact authored code\nlanguage: javascript\n---\nexport {default} from "./helper.mjs"'
const capture = (workspace: Workspace): BuildFiles => ({version: workspace.version, maxBytes: workspace.maxBytes,
  read: workspace.bytes.bind(workspace), async list(path, signal) {
    const result = await workspace.list(path, 10000, signal)
    assert.equal(result.truncated, false)
    return result.entries
  }})

test('CLI and workspace manifests capture identical closures without copying, filename conventions or inferred grants', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-build-files-'))
  mkdirSync(join(directory, 'workspace'))
  const workspace = new Workspace(join(directory, 'workspace')), machine = await compose(new MemoryStore(), [], 1)
  t.after(async () => {await machine.close(); await workspace.close(); rmSync(directory, {recursive: true, force: true})})
  const signal = new AbortController().signal
  await workspace.write('project/unusual-name.md', source, undefined, signal)
  await workspace.write('project/helper.mjs', 'export default () => "captured dependency"', undefined, signal)
  const text = '<h1>Exact UI 🌍</h1>\r\n'.repeat(2000), bytes = Buffer.from([0, 128, 255, 10])
  await workspace.write('project/public/index.html', text, undefined, signal)
  writeFileSync(join(workspace.root, 'project/data.bin'), bytes)
  await workspace.write('project/README.md', '# Not a native definition', undefined, signal)
  await workspace.write('project/unused.md', source.replace('answer', 'unused'), undefined, signal)
  const manifest = {kind: 'library', name: 'test/files', version: '1', exports: ['answer'], resources: [
    {uri: 'file:///index.html', mimeType: 'text/html', path: 'public/index.html'},
    {uri: 'file:///data.bin', mimeType: 'application/octet-stream', path: 'data.bin'},
  ]}
  const saved = await workspace.write('project/package.yaml', stringify(manifest), undefined, signal)
  const build = new Development(developmentAccess(machine), [], {calls: 4, steps: 8, concurrency: 1, timeout: 10000},
    new TestClock(), [], capture(workspace)).bindings[0]!
  assert.ok('tool' in build)
  const execute = (args: Json) => build.tool.execute(args, {id: 'build', signal})
  const built = await execute({manifest: 'project/package.yaml'})
  assert.equal(built.isError, false, JSON.stringify(built.content))
  const root = (built.content as {root: string}).root
  assert.equal(root, importBundle(await buildFile(join(workspace.root, 'project/package.yaml'))).root)
  const retained = importBundle(await machine.export(root)), read = (ref: string) => retained.memory.get(ref)
  const definition = readComposition(read, packageContent(read, root).root)
  assert.deepEqual(definition.routines.map(item => item.definition.name), ['answer'])
  const routine = definition.routines[0]!
  assert.ok('code' in routine)
  assert.equal(routine.modules?.['helper.mjs'], 'export default () => "captured dependency"')
  const resources = readContentResources(read, definition.definition.resources!)
  assert.equal(Buffer.from(resources.find(item => item.uri.endsWith('index.html'))!.blob, 'base64').toString(), text)
  assert.deepEqual(Buffer.from(resources.find(item => item.uri.endsWith('data.bin'))!.blob, 'base64'), bytes)
  const before = machine.revision
  assert.equal((await execute({manifest: 'project/package.yaml', version: 'stale'})).isError, true)
  assert.equal((await execute({manifest: '../private.yaml'})).isError, true)
  assert.equal((await execute({sources: [], entry: 'answer'})).isError, true, 'The former inline authoring API is removed')
  await workspace.write('project/package.yaml', stringify({...manifest, routines: ['unusual-name.md']}), saved.version, signal)
  assert.equal((await execute({manifest: 'project/package.yaml'})).isError, true)
  assert.equal(machine.revision, before, 'Capture and declaration failures cannot publish partial content')
  const unavailable = new Development(developmentAccess(machine), [], {calls: 4, steps: 8, concurrency: 1, timeout: 10000}, new TestClock()).bindings[0]!
  assert.ok('tool' in unavailable)
  assert.equal((await unavailable.tool.execute({manifest: 'project/package.yaml'}, {id: 'missing-files', signal})).isError, true)
  assert.notEqual(unavailable.version, build.version)
  await workspace.write('invalid/package.yaml', "kind: library\nname: test/library\nversion: \"1\"\nexports:\n  - broken\n", undefined, signal)
  await workspace.write('invalid/broken.md', '---\nname: broken\nmodel: {invalid: yes}\n---\nBroken model.', undefined, signal)
  await workspace.write('invalid/bad-yaml.md', '---\nname: bad\nmodel: [\n---\nBroken YAML.', undefined, signal)
  const malformed = await execute({manifest: 'invalid/package.yaml'})
  assert.equal(malformed.isError, true)
  assert.match(JSON.stringify(malformed.content), /bad-yaml.md/)
  assert.match(JSON.stringify(malformed.content), /broken.md/)
  assert.equal(machine.revision, before)
  if (process.platform !== 'win32') {
    writeFileSync(join(workspace.root, 'project/package.yaml'), stringify(manifest))
    writeFileSync(join(directory, 'private.md'), source)
    symlinkSync(join(directory, 'private.md'), join(workspace.root, 'project/link.md'))
    assert.equal((await execute({manifest: 'project/package.yaml'})).isError, true)
    assert.equal(machine.revision, before)
  }
})
