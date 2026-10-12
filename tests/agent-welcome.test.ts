import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readAgents, packageBundle, type AgentWelcome} from '../machine/package.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {hostAgentLoader, hostAgentId} from './fixtures/host-agent.ts'
import {Agents} from '../machine/agents.ts'
import {readMachineInfo, readInstances} from '../server/protocol.ts'

test('optional welcome is bounded passive metadata, with no invented suggestions', () => {
  const base = {title: 'Notebook', description: 'Keep notes', entry: 'notes'}
  assert.deepEqual(readAgents({notes: base}), {notes: base})
  for (const welcome of [{}, {text: ''}, {suggestions: []}, {text: 'Welcome', suggestions: ['Plan my day']}]) {
    assert.deepEqual(readAgents({notes: {...base, welcome}}).notes!.welcome, welcome)
  }
  for (const welcome of [null, 'Hello', {html: '<b>Hello</b>'}, {text: 'x'.repeat(4097)}, {suggestions: ['']},
    {suggestions: ['  ']}, {suggestions: ['Same', 'Same']}, {suggestions: ['x'.repeat(513)]},
    {suggestions: Array.from({length: 9}, (_, i) => String(i))}, {suggestions: [{label: 'Run', tool: "computer.exec"}]}]) {
    assert.throws(() => readAgents({notes: {...base, welcome}}), /Invalid welcome/)
  }
})

test('welcome follows the exact accepted preparation across selection changes and wire validation', async t => {
  const clock = new SystemClock(), entry = {target: 'chat', permissions: [], conversation: true as const}
  const machine = await compose(new MemoryStore(), [{id: 'chat', version: '1', definition: {name: 'chat', description: 'Chat'},
    port: {input: true, output: true, limits: {messages: 32, bytes: 4096, pending: 4}},
    step: () => ({state: null, consume: [], calls: [], wait: true})}], 1, {load: hostAgentLoader, clock})
  t.after(() => machine.close())
  const prepare = (welcome?: AgentWelcome) => {
    const memory = new Memory(), root = memory.put({name: 'chat', ...entry})
    return machine.prepare(packageBundle(exportBundle(memory, root), {name: 'test/welcome', version: '1'}, {
      chat: {title: 'Notebook', description: 'Keep notes', entry: 'chat', ...(welcome === undefined ? {} : {welcome})},
    }), [])
  }
  const welcome = {text: 'Plan something', suggestions: ['A first draft']}
  const first = await machine.selectInstallation('host', 0, await prepare(welcome))
  const agents = new Agents(machine, {entry, limits: {calls: 8, steps: 32, concurrency: 1, timeout: 60000}}, clock)
  const id = await agents.start(hostAgentId('chat'), undefined, 'welcome')
  assert.deepEqual(agents.list()[0]!.welcome, welcome)
  assert.deepEqual(agents.instance(id).welcome, welcome)
  await machine.selectInstallation('host', first.version, await prepare())
  assert.equal(agents.list()[0]!.welcome, undefined)
  assert.deepEqual(agents.instance(id).welcome, welcome)
  const info = {machineId: machine.id, generation: 1, resettable: true, agents: agents.list()}
  assert.equal(readMachineInfo(info).agents[0]!.welcome, undefined)
  assert.throws(() => readMachineInfo({...info, agents: [{...info.agents[0], welcome: {suggestions: [5]}}]}), /Invalid agent/)
  const instance = await agents.describe(id)
  assert.deepEqual(readInstances({items: [instance], cursor: 0, more: false}).items[0]!.welcome, welcome)
})
