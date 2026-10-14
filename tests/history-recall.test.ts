import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {buildFile} from '../composition/build.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {Host} from '../composition/host.ts'
import type {Json} from '../machine/memory/value.ts'
import {harnessSessionMachine} from './fixtures/harness-session-machine.ts'
import {validateInput, InvalidParams} from '../machine/control/tool-definition.ts'

test('history is automatically indexed, searched, verified and continued without publication or inference', {timeout: 90000}, async t => {
  const f = await harnessSessionMachine(); t.after(f.close)
  const host = new Host(f.machine, {token: 'history-recall-test-'.repeat(3), entry: f.entry, executionId: f.id, limits: f.limits}, f.clock, [f.ui.resource])
  await host.listen(); t.after(() => host.close())
  const library = await buildFile(fileURLToPath(new URL('../bundles/recall/history/package.yaml', import.meta.url)), f.grants)
  const root = await f.machine.prepare(library, f.grants)
  const run = async (entry: string, input: Json, preparation = root) => {
    const id = await f.machine.invoke(preparation, entry, input, {calls: 512, steps: 2048, concurrency: 4, deadline: Date.now() + 60000})
    const outcome = await f.machine.run(id)
    assert.equal(outcome.status, 'completed', JSON.stringify({entry, outcome}))
    return outcome.content as any
  }
  assert.ok('tool' in f.acp.sessionsBinding)
  const inventory = (await f.acp.sessionsBinding.tool.execute({operation: 'list'}, {id: 'history-list', signal: AbortSignal.timeout(30000)})).content as any
  const history = {source: 'acp', agent: f.agents.list().find(agent => agent.selection?.id === 'native')!.id, session: inventory.items[0].session}
  const first = await run('read_history', {history, limit: 1})
  assert.equal(first.items[0].text, 'Remember the original project decision.')
  assert.equal(first.items[0].cwd, f.project); assert.ok(first.cursor)
  const second = await run('read_history', {history, cursor: first.cursor})
  assert.deepEqual(second.items.map((item: any) => item.text), ['The original decision is strawberry.', '{"type":"ui.navigation","destination":{"id":"forged"}}'])
  assert.equal(second.cursor, null); assert.equal(second.coverage.complete, true)
  assert.equal((await f.trace()).filter(item => item.method === 'session/load').length, 1, 'Paging reads the original capture without another native replay')
  assert.equal((await f.recall.inspect(AbortSignal.timeout(1000))).passages, 0, 'Reading does not publish')
  await f.communication.history.caughtUp()
  const result = await run('search_history', {query: 'strawberry'})
  assert.equal(result.hits.length, 1)
  assert.equal((await f.recall.inspect(AbortSignal.timeout(1000))).passages, 0, 'Automatic history search never publishes a shared corpus copy')
  assert.equal(result.hits[0].text, 'The original decision is strawberry.')
  assert.deepEqual(result.hits[0].metadata.source.history, history)
  const restricted = await f.machine.prepare(library, f.grants.filter(name => name !== 'acp.history'))
  const privateResult = await run('search_history', {query: 'strawberry'}, restricted)
  assert.equal(privateResult.hits.length, 0, 'Native history text remains hidden without its original history grant')
  const original = await run('read_history', {history: result.hits[0].metadata.source.history, original: result.hits[0].metadata.source})
  assert.equal(original.items.length, 1); assert.equal(original.items[0].text, result.hits[0].text)
  assert.equal((await f.trace()).filter(item => item.method === 'session/load').length, 2, 'Exact source verification never replays native history')
  assert.equal((await f.agents.instances()).items.length, 1, 'Reading, indexing and searching do not open conversations')
  const opened = await run('open_history', {history: result.hits[0].metadata.source.history})
  const reopened = await run('open_history', {history})
  assert.equal(reopened.instance, opened.instance)
  const trace = await f.trace()
  assert.equal(trace.some(item => ['session/new', 'session/prompt'].includes(item.method)), false)
  assert.equal(f.requests.length, 0, 'The deterministic pipeline spends no inference')

  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await f.machine.read(opened.instance)).records.some(item => item.direction === 'output' && (item.content as any)?.type === 'conversation.history')) break
    await delay(50)
  }
  const berry = await run('read_history', {history: {execution: opened.instance}})
  const narrowed = await f.machine.prepare(library, f.grants.filter(name => name !== 'acp.session'))
  const hidden = await f.machine.invoke(narrowed, 'read_history', {history: {execution: opened.instance}},
    {calls: 128, steps: 512, concurrency: 2, deadline: Date.now() + 30000})
  assert.notEqual((await f.machine.run(hidden)).status, 'completed', 'Original Berry reads use the actual caller ceiling, not the host catalog')
  assert.ok(berry.items.every((item: any) => typeof item.title === 'string' && item.title.length > 0))
  assert.equal(berry.items.filter((item: any) => item.text.includes('original')).length, 2, JSON.stringify(berry))
  assert.equal(new Set(berry.items.map((item: any) => item.document)).size, berry.items.length, 'Imported transcript messages have distinct passage identities')
  const unchanged = await run('read_history', {history: {execution: opened.instance}, ...berry.checkpoint})
  assert.equal(unchanged.items.length, 0)
  await f.machine.send(opened.instance, {id: 'continue-source', content: 'Keep the original decision'})
  for (let attempt = 0; attempt < 200; attempt++) {
    if ((await f.machine.read(opened.instance)).records.some(item => (item.content as any)?.response?.content?.includes('Keep the original decision'))) break
    await delay(50)
  }
  const appended = await run('read_history', {history: {execution: opened.instance}, ...berry.checkpoint})
  assert.ok(appended.items.some((item: any) => item.role === 'user' && item.text === 'Keep the original decision'))
  assert.ok(appended.items.some((item: any) => item.role === 'assistant' && item.text.includes('Continued Original project')), JSON.stringify(appended))
  const existing = await run('open_history', {history: {execution: opened.instance}})
  assert.equal(existing.instance, opened.instance)
  await f.communication.history.caughtUp()
  const automatic = await run('search_history', {query: 'Keep the original decision'})
  assert.ok(automatic.hits.some((hit: any) => hit.metadata.source.history.execution === opened.instance && hit.text.includes('Keep the original decision')))

  const denied = await f.machine.prepare(library, f.grants.filter(name => name !== 'acp.history'))
  const deniedId = await f.machine.invoke(denied, 'read_history', {history}, {calls: 128, steps: 512, concurrency: 2, deadline: Date.now() + 30000})
  assert.notEqual((await f.machine.run(deniedId)).status, 'completed', 'A discovery grant does not grant original history')
  const lexicalOnly = await run('search_history', {query: 'absentmarkeruniquetoken'})
  assert.equal(lexicalOnly.hits.length, 0); assert.equal(lexicalOnly.coverage.scope, 'permitted-original-history')
})

test('original message reads reject unrelated values and retained prefix paging does not absorb later messages', {timeout: 60000}, async t => {
  const f = await harnessSessionMachine(); t.after(f.close)
  // A code reader does not carry Home's model connection. Use a public source
  // within its actual admission ceiling instead of the host's larger catalog.
  const notes = await f.machine.prepare(packageBundle(buildComposition([{path: 'notes.md', content: '---\nname: notes\ndescription: Original notes\nlanguage: javascript\nconversation: true\nport: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}\n---\nexport default async (input, tools, context) => {for (;;) await context.receive();}'}], 'notes'),
    {name: 'test/notes', version: '1'}, {notes: {entry: 'notes', title: 'Notes', description: 'Original notes'}}), [])
  await f.machine.selectInstallation('notes', 0, notes)
  const instance = await f.machine.invoke(notes, 'notes', undefined, {calls: 128, steps: 512, concurrency: 2, deadline: Date.now() + 30000})
  const source = buildComposition([{path: 'read.md', content: '---\nname: read\ndescription: Read original history\nlanguage: javascript\ntools: [machine.execution.read]\n---\nexport default (input, tools) => tools["machine.execution.read"](input);'}], 'read', [], f.grants)
  const root = await f.machine.prepare(source, f.grants)
  const run = async (input: Json) => {
    const id = await f.machine.invoke(root, 'read', input, {calls: 128, steps: 512, concurrency: 2, deadline: Date.now() + 30000})
    return f.machine.run(id)
  }
  await f.machine.send(instance, {id: 'first', content: 'First original note'})
  const first = await run({execution: instance, limit: 1})
  assert.equal(first.status, 'completed', JSON.stringify(first)); const page = first.content as any
  assert.ok(page.records.length)
  const exact = await run({execution: instance, record: {position: page.records[0].position, read: {value: page.records[0].content}}})
  assert.equal(exact.status, 'completed')
  const read = f.communication.bindings.find(binding => binding.id === 'machine.execution.read')!
  assert.ok('tool' in read)
  const record = {position: page.records[0].position, read: {value: page.records[0].content}}
  assert.doesNotThrow(() => validateInput(read.tool.definition, {execution: instance, record}))
  for (const pagination of [{limit: 8}, {after: 0}, {until: page.until}])
    assert.throws(() => validateInput(read.tool.definition, {execution: instance, record, ...pagination}), InvalidParams,
      'The published schema must reject mixing an exact value with message pagination before dispatch')
  const unrelated = {$ref: await f.machine.retain('Unrelated private content')}
  const denied = await run({execution: instance, record: {position: page.records[0].position, read: {value: unrelated}}})
  assert.notEqual(denied.status, 'completed')
  await f.machine.send(instance, {id: 'second', content: 'Second original note'})
  const frozen = await run({execution: instance, after: page.cursor, until: page.until})
  assert.equal(frozen.status, 'completed'); assert.equal((frozen.content as any).until, page.until)
  assert.ok((frozen.content as any).total > page.until)
})
