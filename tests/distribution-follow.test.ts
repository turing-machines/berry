import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {followDistribution} from '../composition/assembly.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import type {BoundComposition, CompositionLoader} from '../machine/installations.ts'
import {TestClock} from './helpers.ts'

const bytes = (revision: string) => {
  const memory = new Memory(), root = memory.put({revision})
  return packageBundle(exportBundle(memory, root), {name: 'berry/diary', version: '1'}, {diary: {title: 'Diary', description: revision, entry: 'entry'}})
}
const load: CompositionLoader = (read, root): BoundComposition => {
  const {revision} = read(root) as {revision: string}
  const id = root + '/entry'
  return {bindings: [{id, version: root, definition: {name: 'entry', title: 'Diary', description: revision},
    port: {input: true, output: true, limits: {messages: 64, bytes: 8192, pending: 8}},
    step: ({state, messages}) => ({state, consume: [], calls: [], wait: true, consumeMessages: messages.map(message => message.id)}),
    resume: ({state}) => state, sourceUpdates: true,
  }], exports: [{name: 'entry', target: id, permissions: [], conversation: true}]}
}
load.describe = () => ({entry: 'entry'})
load.inspect = async () => ({permissions: [], problems: [], exports: ['entry']})

test('a bundled agent follows the installed app, while a removal stays', async t => {
  const machine = await compose(new MemoryStore(), [], 1, {load, clock: new TestClock()})
  t.after(() => machine.close())
  for (const id of ['diary', 'removed']) await machine.selectInstallation(id, 0, await machine.prepare(bytes('first'), []))
  await machine.selectInstallation('removed', machine.selections.find(item => item.id === 'removed')!.version, null)
  const packages = ['diary', 'removed'].map(id => ({id, package: 'berry/diary@1'}))
  const shipped = new Map([['berry/diary@1', bytes('second')]])
  const before = new Map(machine.selections.map(item => [item.id, item]))

  assert.equal(await followDistribution(machine, packages, [], async selector => shipped.get(selector)), 1)
  const diary = machine.selections.find(item => item.id === 'diary')!
  assert.notEqual(diary.preparation, before.get('diary')!.preparation)
  assert.equal(machine.installations.find(item => item.root === diary.preparation)!.agents.diary!.description, 'second',
    'The selection now runs the app\'s bundled package')
  assert.deepEqual(machine.selections.find(item => item.id === 'removed'), before.get('removed'), 'A removal is the person\'s choice')

  assert.equal(await followDistribution(machine, packages, [], async selector => shipped.get(selector)), 0, 'Unchanged content moves nothing')
  assert.equal(await followDistribution(machine, packages, [], async () => undefined), 0, 'A package the app no longer ships stays')
})
