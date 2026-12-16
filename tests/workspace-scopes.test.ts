import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Processes} from '../adapters/computer/processes.ts'

test('Computer file and process operations share their admitted session workspace', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-workspace-scopes-'))
  const disk = new Workspace(directory), clock = new SystemClock()
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, disk)
  const commands = new Processes(disk, clock, computer)
  t.after(async () => {await commands.close(); await computer.close(); await disk.close(); await rm(directory, {recursive: true, force: true})})
  await writeFile(join(directory, 'note.txt'), 'Unassigned original')
  for (const session of ['taxes', 'family']) {
    const files = await computer.workspace('.', t.signal, session)
    await files.writeText('note.txt', session, undefined, t.signal)
  }
  for (const session of ['taxes', 'family']) {
    const files = await computer.workspace('.', t.signal, session)
    assert.equal((await files.readText('note.txt', 1, 10, 4096, t.signal)).content, session)
    assert.deepEqual((await files.list('.', 20, t.signal)).entries.map(entry => entry.name), ['note.txt'])
    const command = await commands.exec({command: process.execPath, args: ['-e', "process.stdout.write(require('node:fs').readFileSync('note.txt','utf8'))"]}, {id: 'read', sessionId: session, signal: t.signal}, session)
    assert.equal(command.isError, false, JSON.stringify(command)); assert.equal((command.content as {stdout: string}).stdout, session)
  }
  assert.equal(await readFile(join(directory, 'note.txt'), 'utf8'), 'Unassigned original')
  const taxes = await computer.workspace('.', t.signal, 'taxes'), family = await computer.workspace('.', t.signal, 'family')
  assert.notEqual(taxes.root, family.root)
  assert.notEqual(taxes.version, family.version)
  assert.equal((await computer.workspace('.', t.signal, 'taxes')).version, taxes.version)
  for (const path of ['../note.txt', join(directory, 'note.txt'), join(family.root, 'note.txt')]) {
    await assert.rejects(taxes.readText(path, 1, 10, 4096, t.signal))
  }
  await symlink(family.root, join(taxes.root, 'sibling'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(taxes.file('sibling/note.txt', t.signal), /[Ll]ink/)
})
