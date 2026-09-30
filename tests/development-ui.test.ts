import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { developmentFixture } from './fixtures/development.ts'
import { Host } from '../composition/host.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Api } from '../clients/shared/api.ts'
import { Conversation } from '../clients/app/src/conversation.ts'
import { developmentNames } from '../composition/development.ts'

test('shipped developer creates, tests and revises mixed agents through shared conversations on the same machine', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-development-ui-')), path = join(directory, 'machine.sqlite')
  const token = 'development-ui-owner-token-at-least-32-characters'
  let fixture = await developmentFixture(path)
  const serverFor = () => new Host(fixture.machine, { entry: fixture.assembly.entry, exports: fixture.assembly.exports,
    limits: fixture.assembly.limits, token, ...(fixture.executionId ? { executionId: fixture.executionId } : {}) }, new SystemClock())
  let server = serverFor()
  const url = await server.listen(), api = new Api({ url, token }, fetch), storage = new Map<string, string>()
  let sequence = 0
  const clientFor = () => new Conversation(api, { read: async key => storage.get(key) ?? null,
    write: async (key, value) => { storage.set(key, value) } }, () => `input-${++sequence}`)
  let client = clientFor()
  t.after(async () => { client.close(); await server.close(); await fixture.host.close(); rmSync(directory, { recursive: true, force: true }) })
  const until = async (condition: () => boolean) => {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) { if (condition()) return; await delay(10) }
    assert.fail('Development conversation did not reach its expected state: ' + JSON.stringify(client.snapshot()))
  }
  const send = async (text: string, expected: string) => {
    await client.edit({ text, attachments: [] })
    await client.send()
    await until(() => client.snapshot().messages.some(message => message.role === 'assistant' && message.content === expected))
  }
  await client.connect()
  assert.deepEqual(client.snapshot().agents!.map(agent => agent.name), ['assistant', 'developer'])
  assert.ok(!fixture.assembly.entry!.permissions.includes('developer_work'), 'Assistant does not implicitly own the developer composition')
  await client.edit({ text: 'Assistant draft', attachments: [] })
  const developer = client.snapshot().agents!.find(agent => agent.name === 'developer')!
  await client.select(developer.id)
  assert.equal(fixture.requests.length, 0, 'Selecting a developer starts no inference')
  const developerExecution = client.snapshot().executionId!
  await send('Create a notebook agent.', 'Verified notebook first revision.')
  assert.deepEqual(client.snapshot().messages.filter(message => message.role === 'assistant').map(message => message.content),
    ['Checking the requested agent.', 'Waiting for accepted work.', 'Verified notebook first revision.'])
  const work = fixture.machine.executions.find(execution => execution.target.definition.name === 'developer_work')!
  assert.deepEqual(work.calls.filter(call => call.target?.kind === 'step').map(call => call.target!.definition.name), ['task'])
  const step = fixture.machine.executions.find(execution => execution.target.definition.name === 'developer_step')!
  assert.deepEqual(step.calls.filter(call => call.target?.kind === 'step').map(call => call.target!.definition.name), ['developer_build', 'developer_check'])
  assert.equal((work.outcome?.content as { attempts: number }).attempts, 1, 'Acceptance does not trigger another build')
  assert.ok(step.calls.filter(call => call.target?.definition.name === 'inspect_agent').every(call => call.outcome?.status === 'completed'))
  await client.refreshAgents()
  const first = client.snapshot().agents!.find(agent => agent.name === 'notebook')!
  assert.ok(first.conversation && first.available)
  assert.equal(fixture.machine.installations.length, 1)
  assert.ok(fixture.machine.installations[0]!.installation.permissions.every(id => !developmentNames.includes(id)))
  assert.ok(fixture.machine.executions.some(execution => execution.target.definition.name === 'format_note' && execution.outcome?.content === 'first: TRIAL'))
  const trial = fixture.machine.executions.find(execution => execution.requestId?.startsWith('agent:'))!
  assert.equal(trial.waitingInput, true)
  assert.ok(!client.snapshot().instances!.some(instance => instance.id === trial.id), 'Development tests are executions, not opened user instances')
  const hidden = await fetch(`${url}/instances/${encodeURIComponent(trial.id)}`, {headers: {authorization: `Bearer ${token}`}})
  assert.equal(hidden.status, 409)
  await hidden.text()
  await client.select(first.id)
  assert.notEqual(client.snapshot().executionId, trial.id, 'Testing and human conversation have independent lifetimes')
  const firstInstance = client.snapshot().instanceId!
  await send('first use', 'first: FIRST USE')
  await client.edit({ text: 'Keep this draft', attachments: [] })
  await client.select(developer.id)
  assert.equal(client.snapshot().executionId, developerExecution)
  await send('Revise the notebook prefix.', 'Verified notebook second revision.')
  const revisionWork = fixture.machine.executions.findLast(execution => execution.target.definition.name === 'developer_work')!
  const revisionInput = await fixture.machine.value(revisionWork.input!) as { goal: string; previous: { installations: string[] } }
  assert.equal(revisionInput.goal, 'Revise the notebook prefix.')
  const priorRoot = fixture.machine.installations[0]!.root
  assert.deepEqual(revisionInput.previous.installations, [priorRoot])
  const revisionStep = fixture.machine.executions.findLast(execution => execution.target.definition.name === 'developer_step')!
  const review = revisionStep.calls.find(call => call.target?.definition.name === 'developer_check')!
  const inspected = (await fixture.machine.value(review.args!) as any).evidence
  const codeAt = (root: string) => {
    const artifact = inspected.find((item: any) => /^artifact:\d+$/.test(item.id) && item.content.root === root)
    return inspected.find((item: any) => item.id.startsWith(artifact.id + '/source:') && item.content.definition.name === 'format_note').content.code
  }
  assert.match(codeAt(priorRoot), /first:/, 'The checker receives the actual baseline, not only the revised artifact')
  assert.match(codeAt(fixture.machine.installations[1]!.root), /second:/)
  await client.refreshAgents()
  const second = client.snapshot().agents!.find(agent => agent.description === 'Notebook second revision.')!
  assert.equal(first.id, second.id, 'Updating keeps one logical launcher entry')
  assert.notEqual(first.target, second.target)
  assert.equal(client.snapshot().agents!.filter(agent => agent.name === 'notebook').length, 1)
  await client.launch(second.id)
  await send('second use', 'second: SECOND USE')
  await client.selectInstance(firstInstance)
  assert.equal(client.snapshot().draft.text, 'Keep this draft')
  await send('old still works', 'first: OLD STILL WORKS')
  await client.edit({text: 'Draft after removal', attachments: []})
  await client.removeAgent(second.id)
  assert.ok(!client.snapshot().agents!.some(agent => agent.id === second.id))
  await client.select(developer.id)
  await client.selectInstance(firstInstance)
  assert.equal(client.snapshot().draft.text, 'Draft after removal')
  await send('removed still works', 'first: REMOVED STILL WORKS')
  await client.cancel()
  await send('resume after removal', 'first: RESUME AFTER REMOVAL')
  await client.select(developer.id)
  await client.edit({ text: 'Next revision later', attachments: [] })
  const messages = client.snapshot().messages, snapshot = await fixture.machine.export(), machineId = fixture.machine.id
  client.close(); await server.close(); await fixture.host.close()
  fixture = await developmentFixture(path, fixture.bytes)
  assert.equal(fixture.machine.id, machineId)
  assert.deepEqual(await fixture.machine.export(), snapshot, 'Reopening does not rewrite history or install another copy')
  assert.equal(fixture.requests.length, 0)
  server = serverFor()
  await server.listen(Number(new URL(url).port))
  client = clientFor()
  await client.connect()
  assert.deepEqual(client.snapshot().messages, messages)
  assert.equal(client.snapshot().draft.text, 'Next revision later')
  assert.equal(client.snapshot().executionId, developerExecution)
  await client.refreshAgents()
  assert.ok(client.snapshot().instances!.every(instance => !fixture.machine.inspect(instance.id).requestId?.startsWith('agent:')),
    'Reopening must not promote retained test executions into user instances')
  assert.ok(fixture.machine.inspect(trial.id), 'Test evidence remains inspectable in history')
  await client.select(fixture.assembly.entry!.target)
  assert.equal(client.snapshot().draft.text, 'Assistant draft')
  assert.equal(fixture.requests.length, 0)
})
