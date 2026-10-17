import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readdir, rm, stat, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ComponentScope} from '../machine/component.ts'
import {LocalComputerComponent} from '../components/computer/component.ts'
import {WorkspaceView} from '../components/computer/workspace-view.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {readWorkspaceChanges, readWorkspaceFile, readWorkspaceListing, readWorkspaceRange} from '../server/observations.ts'
import type {Json} from '../machine/memory/value.ts'

const signal = () => AbortSignal.timeout(10000)

test('the Computer offers its workspace as a read-only Code view through an owned channel', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-workspace-view-')), root = join(directory, 'workspace')
  await mkdir(join(root, 'site', 'program'), {recursive: true})
  await writeFile(join(root, 'site', 'program', 'index.html'), '<h1>Site</h1>\n')
  await writeFile(join(root, 'site', 'logo.bin'), Buffer.from([0, 1, 2, 0]))
  await writeFile(join(directory, 'outside.txt'), 'private')
  await symlink(join(directory, 'outside.txt'), join(root, 'site', 'outside.txt'))
  const computer = new LocalComputerComponent({clock: new SystemClock(), environment: {}, state: join(directory, 'state'), workspace: new Workspace(root)},
    {id: 'computer', version: 0, selection: null})
  const scope = new ComponentScope([computer])
  t.after(async () => {await scope.close(); await rm(directory, {recursive: true, force: true})})
  await scope.open()
  const contribution = scope.get(computer)
  const channel = contribution.channels!.find(item => item instanceof WorkspaceView)!
  assert.deepEqual(contribution.views, [{id: 'workspace', title: 'Code', profile: 'workspace-v1', resource: channel.name}])
  assert.match(channel.name, /^workspace-[a-f0-9]{53}$/, 'The channel name is a valid owner observation resource')

  assert.deepEqual(readWorkspaceListing(await channel.read(signal())), {path: '.', entries: [{name: 'site', type: 'directory'}], truncated: false})
  assert.deepEqual(readWorkspaceListing(await channel.send({operation: 'list', path: 'site'}, signal())).entries,
    [{name: 'logo.bin', type: 'file'}, {name: 'outside.txt', type: 'symlink'}, {name: 'program', type: 'directory'}])
  const before = await stat(join(root, 'site', 'program', 'index.html'))
  assert.deepEqual(readWorkspaceFile(await channel.send({operation: 'read', path: 'site/program/index.html'}, signal())),
    {path: 'site/program/index.html', text: '<h1>Site</h1>\n', bytes: 14})
  assert.equal((await stat(join(root, 'site', 'program', 'index.html'))).mtimeMs, before.mtimeMs)

  // A file it cannot show as text is an answer about that file; nothing leaves the workspace.
  assert.match((readWorkspaceFile(await channel.send({operation: 'read', path: 'site/logo.bin'}, signal())) as {refused: string}).refused, /Binary|UTF-8/)
  assert.ok('refused' in readWorkspaceFile(await channel.send({operation: 'read', path: 'site/outside.txt'}, signal())))
  assert.match((readWorkspaceFile(await channel.send({operation: 'read', path: '../outside.txt'}, signal())) as {refused: string}).refused, /leaves the workspace/)
  await assert.rejects(channel.send({operation: 'list', path: '../'}, signal()), /leaves the workspace/)
  await assert.rejects(channel.send({operation: 'write', path: 'site/new.txt'}, signal()), /Unknown workspace view operation/)
  await assert.rejects(channel.send({operation: 'read', path: 'site/program/index.html', text: 'replaced'}, signal()), /Expected operation and path/)
  assert.deepEqual(await readdir(join(root, 'site')), ['logo.bin', 'outside.txt', 'program'])
})

test('the Workspace view reports changes on disk to every observer and shows media by its extension', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-workspace-changes-')), root = join(directory, 'workspace')
  await mkdir(join(root, 'site'), {recursive: true})
  t.after(() => rm(directory, {recursive: true, force: true}))
  const view = new WorkspaceView('computer', new Workspace(root)), lifetime = new AbortController()
  t.after(() => lifetime.abort())
  const observe = () => view.subscribe(lifetime.signal)[Symbol.asyncIterator]()
  // Reports arrive until one covers the path; "." alone is the first report.
  const until = async (changes: AsyncIterator<Json>, path: string) => {
    const deadline = AbortSignal.timeout(10000)
    for (;;) {
      const next = await Promise.race([changes.next(), new Promise<never>((_, reject) =>
        deadline.addEventListener('abort', () => reject(new Error(`No change reported for ${path}`)), {once: true}))])
      assert.equal(next.done, false)
      if (readWorkspaceChanges(next.value).changes.some(change => change !== '.' && (path === change || path.startsWith(change + '/')))) return
    }
  }
  const first = observe(), second = observe()
  // The first report covers whatever changed before the observer joined.
  assert.deepEqual((await first.next()).value, {changes: ['.']})
  assert.deepEqual((await second.next()).value, {changes: ['.']})
  await mkdir(join(root, 'site', 'program'))
  await writeFile(join(root, 'site', 'program', 'index.html'), '<h1>Site</h1>\n')
  for (const changes of [first, second]) await until(changes, 'site/program/index.html')
  await first.return!(); await second.return!()
  // The last observer closed the watcher; a new one hears only later changes.
  const third = observe()
  assert.deepEqual((await third.next()).value, {changes: ['.']})
  await writeFile(join(root, 'site', 'program', 'index.html'), '<h1>Changed</h1>\n')
  await until(third, 'site/program/index.html')
  await third.return!()

  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64')
  await writeFile(join(root, 'site', 'Pixel.PNG'), pixel)
  assert.deepEqual(readWorkspaceFile(await view.send({operation: 'read', path: 'site/Pixel.PNG'}, signal())),
    {path: 'site/Pixel.PNG', mediaType: 'image/png', raw: pixel.toString('base64'), bytes: pixel.length})
  // Larger media is read by its parts, every part naming the same file.
  const large = Buffer.alloc(WorkspaceView.mediaBytes + 5)
  for (let index = 0; index < large.length; index += 4099) large[index] = index % 251
  await writeFile(join(root, 'site', 'large.mp4'), large)
  assert.deepEqual(readWorkspaceFile(await view.send({operation: 'read', path: 'site/large.mp4'}, signal())),
    {path: 'site/large.mp4', mediaType: 'video/mp4', bytes: large.length, ranged: true})
  const joined: Buffer[] = []
  for (let offset = 0; offset < large.length;) {
    const part = readWorkspaceRange(await view.send({operation: 'range', path: 'site/large.mp4', offset, length: 8 * 1048576}, signal()))
    assert.equal(part.size, large.length)
    const bytes = Buffer.from(part.raw, 'base64')
    assert.ok(bytes.length <= WorkspaceView.rangeBytes, 'A part is bounded; the file is not')
    joined.push(bytes); offset += bytes.length
  }
  assert.deepEqual(Buffer.concat(joined), large)
  // Long text shows from its start and says so.
  await writeFile(join(root, 'site', 'log.txt'), 'é'.repeat(WorkspaceView.textBytes))
  const head = readWorkspaceFile(await view.send({operation: 'read', path: 'site/log.txt'}, signal())) as {text: string; bytes: number; truncated?: true}
  assert.deepEqual([head.text.length, head.bytes, head.truncated], [WorkspaceView.textBytes / 2, 2 * WorkspaceView.textBytes, true])
  // Everything else is still read as text.
  assert.deepEqual(readWorkspaceFile(await view.send({operation: 'read', path: 'site/program/index.html'}, signal())),
    {path: 'site/program/index.html', text: '<h1>Changed</h1>\n', bytes: 17})
})
