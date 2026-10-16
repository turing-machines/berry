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
import {readWorkspaceFile, readWorkspaceListing} from '../server/observations.ts'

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
