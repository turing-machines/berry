import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { agentBuilderFixture } from './fixtures/agent-builder-ui.ts'
import { Host } from '../composition/host.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Api } from '../clients/shared/api.ts'
import { Client } from '../clients/app/src/client.ts'
import { developmentNames } from '../composition/development.ts'

test('shipped Agent Builder creates, tests and revises mixed agents through shared conversations on the same machine', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-development-ui-')), path = join(directory, 'machine.sqlite')
  const token = 'development-ui-owner-token-at-least-32-characters'
  let fixture = await agentBuilderFixture(path)
  const serverFor = () => new Host(fixture.machine, { entry: fixture.assembly.entry,
    limits: fixture.assembly.limits, token, ...(fixture.executionId ? { executionId: fixture.executionId } : {}) }, new SystemClock())
  let server = serverFor()
  const url = await server.listen(), api = new Api({ url, token }, fetch), storage = new Map<string, string>()
  let sequence = 0
  const clientFor = () => new Client(api, { read: async key => storage.get(key) ?? null,
    write: async (key, value) => { storage.set(key, value) } }, () => `input-${++sequence}`)
  let client = clientFor()
  t.after(async () => { client.close(); await server.close(); await fixture.host.close(); rmSync(directory, { recursive: true, force: true }) })
  const until = async (condition: () => boolean) => {
    // The functional journey includes real child processes under shared host
    // backoff. Its finite observation allowance is not a UI latency assertion.
    const deadline = Date.now() + 120000
    while (Date.now() < deadline) { if (condition()) return; await delay(10) }
    t.diagnostic(JSON.stringify({client: client.snapshot(),
      work: fixture.machine.executions.map(item => ({id: item.id, name: item.target.definition.name,
        outcome: item.outcome, calls: fixture.machine.inspect(item.id).calls.map(call => ({name: call.target?.definition.name,
          outcome: call.outcome, dispatched: call.dispatched}))}))}))
    assert.fail('Development conversation did not reach its expected state; complete observations are retained in test diagnostics')
  }
  const send = async (text: string, expected: string) => {
    const count = client.conversation!.snapshot().messages.filter(message => message.role === 'assistant' && message.content === expected).length
    await client.conversation!.edit({ text, attachments: [] })
    await client.conversation!.send()
    await until(() => client.conversation!.snapshot().messages.filter(message => message.role === 'assistant' && message.content === expected).length > count)
  }
  await client.connect()
  assert.deepEqual(client.snapshot().agents!.map(agent => agent.name).sort(), ['agent-builder', 'assistant'])
  const assistant = client.snapshot().agents!.find(agent => agent.name === 'assistant')!
  assert.ok(!fixture.assembly.entry!.permissions.includes('develop'), 'Assistant does not implicitly own the developer composition')
  await client.conversation!.edit({ text: 'Assistant draft', attachments: [] })
  const developer = client.snapshot().agents!.find(agent => agent.name === 'agent-builder')!
  await client.select(developer.id)
  assert.equal(fixture.requests.length, 0, 'Selecting a developer starts no inference')
  const developerExecution = client.snapshot().executionId!
  await send('Create a notebook agent.', 'Verified and selected the requested revision.')
  const responses = client.conversation!.snapshot().messages.filter(message => message.role === 'assistant').map(message => message.content)
  assert.ok(!responses.includes('Checking the requested agent.'))
  assert.equal(responses.at(-1), 'Verified and selected the requested revision.')
  assert.ok(responses.slice(0, -1).every(message => message === 'Waiting for accepted work.'),
    'Pending work may report waiting; work completed before the next inference needs no intermediate answer')
  const work = fixture.machine.executions.find(execution => execution.target.definition.name === 'develop')!
  assert.deepEqual(await fixture.machine.value(work.input!), {goal: 'Create a notebook agent.'}, 'The conversation passes the request itself')
  assert.ok(!fixture.machine.executions.some(execution => execution.rootId === work.rootId && execution.target.definition.name === 'task'))
  assert.equal(fixture.machine.executions.filter(execution => execution.target.definition.name === 'develop').length, 1,
    'One invocation moves through develop, verify and evaluate; no sibling work is started')
  assert.deepEqual(fixture.machine.inspect(work.id).calls.slice(-2).map(call => call.target?.definition.name), ['classify', "machine.package.select"],
    'The accepted delivery classification is followed by exactly one recorded installation')
  await client.refreshAgents()
  const first = client.snapshot().agents!.find(agent => agent.name === 'notebook')!
  assert.ok(first.conversation && first.available)
  assert.equal(fixture.machine.installations.length, 3, 'Two ordinary preinstalled agents plus the authored candidate')
  const candidate = fixture.machine.installations.find(item => Object.hasOwn(item.agents, 'notebook'))!
  assert.ok(candidate.installation.permissions.every(id => !developmentNames.includes(id)))
  assert.ok((await Promise.all(fixture.machine.executions.filter(execution => execution.target.definition.name === 'format_note' && execution.outcome).map(execution => fixture.machine.outcome(execution.outcome!)))).some(outcome => outcome.content === 'first: TRIAL'))
  const trial = fixture.machine.executions.find(execution => execution.requestId?.startsWith('agent:'))!
  assert.equal(trial.waitingInput, true)
  assert.ok(!client.snapshot().sessions!.some(session => session.id === trial.id), 'Development tests are executions, not opened user sessions')
  const hidden = await fetch(`${url}/threads/${encodeURIComponent(trial.id)}`, {headers: {authorization: `Bearer ${token}`}})
  assert.equal(hidden.status, 409)
  await hidden.text()
  await client.select(first.id)
  assert.notEqual(client.snapshot().executionId, trial.id, 'Testing and human conversation have independent lifetimes')
  const firstSession = client.snapshot().threadId!
  await send('first use', 'first: FIRST USE')
  await client.conversation!.edit({ text: 'Keep this draft', attachments: [] })
  await client.select(developer.id)
  assert.equal(client.snapshot().executionId, developerExecution)
  await send('Revise the notebook prefix.', 'Verified and selected the requested revision.')
  const revisionWork = fixture.machine.executions.findLast(execution => execution.target.definition.name === 'develop')!
  assert.notEqual(revisionWork.id, work.id)
  assert.deepEqual(await fixture.machine.value(revisionWork.input!), {goal: 'Revise the notebook prefix.'})
  const inherited = (await fixture.machine.details(revisionWork.id)).calls.find(call => call.target?.definition.name === "machine.context.read")!.outcome!.content as any
  assert.ok(JSON.stringify(inherited).includes('Revise the notebook prefix.'))
  const priorRoot = candidate.root
  assert.ok(JSON.stringify(inherited).includes(priorRoot), 'The earlier installation receipt remains available through the ordinary context reader')
  const decisions = fixture.requests.filter(request => 'questions' in request).map(request => JSON.stringify(request))
  assert.equal(decisions.length, 2, 'One delivery decision per development')
  assert.ok(decisions[0]!.includes('first: TRIAL') && decisions[1]!.includes('second: TRIAL'), 'Each decision saw the observation of its own candidate')
  await client.refreshAgents()
  const second = client.snapshot().agents!.find(agent => agent.description === 'Notebook second revision.')!
  assert.equal(first.id, second.id, 'Updating keeps one logical launcher entry')
  assert.notEqual(first.target, second.target)
  assert.equal(client.snapshot().agents!.filter(agent => agent.name === 'notebook').length, 1)
  await client.launch(second.id)
  await send('second use', 'second: SECOND USE')
  await client.selectSession(firstSession)
  assert.equal(client.conversation!.snapshot().draft.text, 'Keep this draft')
  await send('old still works', 'first: OLD STILL WORKS')
  await client.conversation!.edit({text: 'Draft after removal', attachments: []})
  await client.removeAgent(second.id)
  assert.ok(!client.snapshot().agents!.some(agent => agent.id === second.id))
  await client.select(developer.id)
  await client.selectSession(firstSession)
  assert.equal(client.conversation!.snapshot().draft.text, 'Draft after removal')
  const retained = fixture.machine.inspect(firstSession), inference = fixture.requests.length
  await client.conversation!.edit({text: 'retained request', attachments: []})
  await client.conversation!.send()
  assert.ok(client.conversation!.snapshot().error, 'A removed grant owner refuses new work')
  assert.deepEqual(fixture.machine.inspect(firstSession), retained)
  assert.equal(fixture.requests.length, inference)
  // Restoring the explicit selection reopens admission without replacing the
  // retained session, its authored source, transcript or accepted grants.
  const removed = fixture.machine.selections.find(item => item.id === second.selection!.id)!
  const preparation = second.selection?.preparation
  assert.ok(preparation, 'Restoration requires the reviewed package preparation')
  await api.selectInstallation(removed.id, removed.version, preparation, AbortSignal.timeout(10000))
  await client.refreshAgents()
  await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.some(message => message.role === 'assistant' && message.content === 'first: RETAINED REQUEST'))
  assert.equal((await fixture.machine.read(firstSession)).records.filter(record => record.direction === 'input' && record.content === 'retained request').length, 1)
  // A turn that ended, as one stopped at its limit, continues on the next message.
  await fixture.machine.cancel(client.snapshot().executionId!)
  await send('resume after removal', 'first: RESUME AFTER REMOVAL')
  await client.select(developer.id)
  await client.conversation!.edit({ text: 'Next revision later', attachments: [] })
  const messages = client.conversation!.snapshot().messages, snapshot = await fixture.machine.export(), machineId = fixture.machine.id
  client.close(); await server.close(); await fixture.host.close()
  fixture = await agentBuilderFixture(path, fixture.bytes)
  assert.equal(fixture.machine.id, machineId)
  assert.deepEqual(await fixture.machine.export(), snapshot, 'Reopening does not rewrite history or install another copy')
  assert.equal(fixture.requests.length, 0)
  server = serverFor()
  await server.listen(Number(new URL(url).port))
  client = clientFor()
  await client.connect()
  assert.equal(client.snapshot().threadId, client.snapshot().home!.sessionId, 'A fresh main client opens Home')
  await client.select(developer.id)
  assert.deepEqual(client.conversation!.snapshot().messages, messages)
  assert.equal(client.conversation!.snapshot().draft.text, 'Next revision later')
  assert.equal(client.snapshot().executionId, developerExecution)
  await client.refreshAgents()
  assert.ok(client.snapshot().sessions!.every(session => !fixture.machine.inspect(session.id).requestId?.startsWith('agent:')),
    'Reopening must not promote retained test executions into user sessions')
  assert.ok(fixture.machine.inspect(trial.id), 'Test evidence remains inspectable in history')
  await client.select(assistant.id)
  assert.equal(client.conversation!.snapshot().draft.text, 'Assistant draft')
  assert.equal(fixture.requests.length, 0)
})
