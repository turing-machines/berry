import {test} from 'node:test'
import assert from 'node:assert/strict'
import {contextTool} from '../composition/context.ts'
import type {ExecutionView} from '../machine/control/execution.ts'
import {targetOf} from '../machine/control/step.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {buildComposition} from '../native/build.ts'

test('conversation projection preserves current-input provenance outside recent turns without copying Tool results', async t => {
  const message = {id: 'original', content: {parts: [{text: 'Route this exact input'},
    {mediaType: 'image/png', raw: Buffer.alloc(400000, 17).toString('base64')}]}}
  const turns = Array.from({length: 12}, (_, i) => ({id: 'turn-' + i, ...(i === 0 ? {messages: [message]} : {}),
    response: {text: 'Public response ' + i, calls: [{id: 'proposal-' + i, name: 'large', args: {data: 'x'.repeat(65536)}}]},
    results: [{id: 'result-' + i, outcome: {status: 'completed', content: {data: 'y'.repeat(65536)}}}]}))
  const context = {turns, pending: {id: 'pending', response: {text: '', calls: []}}}
  const calls = [{id: 'turn-0', target: {id: 'model', definition: {name: 'generate'}}, childId: null},
    {id: 'route-first', target: {id: 'route', definition: {name: 'route_request'}}, childId: 'earlier'},
    {id: 'route-current', target: {id: 'route', definition: {name: 'route_request'}}, childId: 'current'}]
  const caller = {id: 'caller', ports: {caller: {records: [{...message, direction: 'input'}], pending: []}}, input: 'original-input', calls} as unknown as ExecutionView
  const access = {atCall: async (id: string) => id === 'read' ? {parentCallId: 'route-current'} as ExecutionView : caller,
    value: async () => ({parts: [{text: 'Earlier invocation input'}, {mediaType: 'image/png', raw: message.content.parts[1]!.raw!}]}),
    describeState: async () => ({context})}
  const full = contextTool(access, 1), reader = contextTool(access)
  assert.ok('tool' in full && 'tool' in reader)
  const call = {id: 'read', signal: AbortSignal.timeout(30000)}
  const old = await full.tool.execute({}, call), exact = await reader.tool.execute({}, call)
  assert.deepEqual(exact, old, 'Unprojected original observations stay exact')
  assert.notDeepEqual(targetOf(reader), targetOf(full), 'The added reader contract has its own Target')
  await assert.rejects(full.tool.execute({recent: 3}, call), /unexpected recent/)
  const result = await reader.tool.execute({recent: 3}, call)
  const data = result.content as any
  assert.deepEqual(data.turns.map((turn: any) => turn.id), ['turn-0', 'turn-9', 'turn-10', 'turn-11'])
  assert.deepEqual(data.messages, [message])
  assert.equal(Object.hasOwn(data, 'input'), false, 'Earlier invocation media remains selectable, outside the current request view')
  assert.equal(data.turns[0].messages[0].id, message.id)
  assert.equal(data.turns[0].messages[0].content.parts[0].text, 'Route this exact input')
  assert.equal(JSON.stringify(data.turns).includes('"raw"'), false, 'Historical media is described, not copied')
  assert.deepEqual(data.evidence.messages[0], data.turns[0].messages[0])
  assert.deepEqual(data.calls.map((call: any) => call.id), calls.map(call => call.id))
  assert.equal(data.callId, 'route-current')
  assert.ok(JSON.stringify(data).length < JSON.stringify(message).length + 8192, 'Exact current media crosses once; history uses evidence')
  assert.ok(JSON.stringify(old).length > 1500000)
  assert.equal((await reader.tool.execute({recent: 0, select: ['$.input']}, call)).isError, true)
  const runtime = new JavaScript(); t.after(() => runtime.close())
  const step = await runtime.compile('export default input => ({original: input.messages[0], boundary: input.turns[0].id, calls: input.calls})')({
    state: null, input: result.content, calls: [], results: [], messages: [], budget: {calls: 1, steps: 1, time_ms: 10000}})
  assert.deepEqual(step.result?.content, {original: message, boundary: 'turn-0', calls: data.calls})
})

test('a context reader upgrade preserves selected preparations and their exact accepted reader', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-context-upgrade-')), runtime = new JavaScript()
  t.after(async () => {await runtime.close(); await rm(directory, {recursive: true, force: true})})
  await writeFile(join(directory, 'assembly.yaml'), 'capabilities: [get_context]\npackages: []\npermissions: [get_context]\nentry: null\nlimits: {calls: 16, steps: 64, concurrency: 1, timeout: 30000}\n')
  const bytes = await buildAssembly(join(directory, 'assembly.yaml'))
  const noNetwork: typeof fetch = async () => {throw new Error('No inference in this witness')}
  const program = buildComposition([{path: 'read.md', content: '---\nname: read\ndescription: Read accepted input\nlanguage: javascript\ntools: [get_context]\n---\nexport default (_, tools) => tools.get_context({select:["$.input"]})'}], 'read', [], ['get_context'])
  const store = new MemoryStore()
  let expected: ReturnType<typeof targetOf> | undefined
  const original = await openAssembly(store, bytes, {bind: async machine => {
    const reader = contextTool({atCall: id => machine.queries.atCall(id), value: ref => machine.value(ref),
      describeState: view => machine.describeState(view)}, 1)
    expected = targetOf(reader)
    return [reader]
  }}, {}, noNetwork, runtime)
  const root = await original.machine.prepare(program, ['get_context'])
  await original.machine.selectInstallation('reader', 0, root)
  const selection = original.machine.selections, prepared = original.machine.installations[0]!.installation
  const journal = await Array.fromAsync(store.read())
  await original.machine.close()
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
  const upgraded = await openAssembly(new MemoryStore(journal), bytes, host, {}, noNetwork, runtime)
  try {
    const machine = upgraded.machine
    assert.deepEqual(machine.selections, selection)
    assert.deepEqual(machine.installations.find(item => item.root === root)!.installation, prepared)
    assert.equal(machine.installations.find(item => item.root === root)!.available, true)
    assert.notDeepEqual(machine.targets.find(target => target.id === 'get_context'), expected)
    const fresh = await machine.prepare(program, ['get_context'])
    assert.notEqual(fresh, root)
    for (const preparation of [root, fresh]) {
      const id = await machine.invoke(preparation, 'read', {text: 'Original retained input'},
        {calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 30000})
      const outcome = await machine.run(id)
      assert.equal(outcome.status, 'completed')
      assert.deepEqual((outcome.content as any).values['$.input'], {text: 'Original retained input'})
      assert.deepEqual(machine.inspect(id).calls[0]!.target,
        preparation === root ? expected : machine.targets.find(target => target.id === 'get_context'))
    }
    assert.deepEqual(machine.selections, selection)
  } finally {await host.close(); await upgraded.machine.close()}
})
