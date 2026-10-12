import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {Agents} from '../machine/agents.ts'
import {packageBundle} from '../machine/package.ts'
import {buildComposition} from '../native/build.ts'
import type {Binding} from '../machine/control/step.ts'
import {Server} from '../server/http.ts'
import {Api} from '../clients/shared/api.ts'
import {pendingAgentSetupStatus, reviewPendingAgent} from '../clients/app/src/pending-agent-setup.ts'

const bytes = packageBundle(buildComposition([{path: 'entry.md', content: `---
name: entry
description: A configured composition waiting for exact access review.
language: javascript
tools: [external]
---
export default (_, tools) => tools.external({})`}], 'entry', [], ['external']),
{name: 'test/pending-setup', version: '1'}, {
  first: {title: 'First pending agent', description: 'First entry.', entry: 'entry'},
  second: {title: 'Second pending agent', description: 'Same bundle.', entry: 'entry'},
})
const limits = {calls: 4, steps: 16, concurrency: 1, timeout: 10000}, token = 'controlled-pending-setup-server-token'
const signal = () => AbortSignal.timeout(10000)

async function fixture(t: TestContext, options: {available?: boolean; allowed?: boolean} = {}) {
  const code = new JavaScript(), effects: string[] = []
  const binding = (id: string): Binding => ({id, version: 'original', tool: {
    definition: {name: id, description: 'Requires an explicit invocation.'},
    execute: async () => {effects.push(id); return {isError: false, content: id}}}})
  const grants = options.allowed === false ? ['external', 'unrelated'] : ['external', 'chosen.external', 'unrelated']
  const bindings = ['external', 'unrelated', ...(options.available === false ? [] : ['chosen.external'])].map(binding)
  const machine = await compose(new MemoryStore(), bindings, 1, {load: compositionLoader(new ModelCatalog([]), grants, code)})
  const root = await machine.admit(bytes)
  const selected = await machine.selectInstallation('original', 0, root, [], {external: 'chosen.external'})
  const clock = new SystemClock(), agents = new Agents(machine, {limits}, clock)
  const server = new Server(machine, agents, {token, limits}, clock), url = await server.listen()
  t.after(async () => {await server.close(); await machine.close(); await code.close()})
  return {machine, effects, selected, agents, url, api: new Api({url, token}, fetch, 'poll'),
    pending: {installation: selected.id, version: selected.version}}
}

test('pending setup reviews exactly the original bundle and authored connections without selecting or starting', async t => {
  const f = await fixture(t), before = f.machine.selections
  const proposal = await reviewPendingAgent(f.api, f.pending, signal())
  assert.ok(proposal.prepared && proposal.review)
  assert.deepEqual(Object.values(proposal.inspection.package.agents!).map(agent => agent.title), ['First pending agent', 'Second pending agent'])
  assert.deepEqual(proposal.inspection.permissions.filter(item => !item.optional).map(item => item.id), ['chosen.external'])
  assert.equal(proposal.inspection.permissions.find(item => item.id === 'unrelated')?.optional, true)
  assert.deepEqual(proposal.prepared.installation.permissions, ['chosen.external'])
  assert.deepEqual(proposal.prepared.installation.connections, {external: 'chosen.external'})
  assert.deepEqual(f.machine.selections, before, 'Discarding this local review requires no selection or rollback')
  assert.deepEqual(f.agents.list(), []); assert.equal(await pendingAgentSetupStatus(f.api, proposal, signal()), 'pending')
  await f.api.applyInstallation(f.pending.installation, f.pending.version, proposal.prepared.root, proposal.review.review, signal())
  assert.equal(await pendingAgentSetupStatus(f.api, proposal, signal()), 'selected')
  assert.equal(f.agents.list().length, 2); assert.ok(f.agents.list().every(agent => agent.available))
  assert.deepEqual(f.machine.executions, []); assert.deepEqual(f.effects, [])
})

test('unavailable or excluded access stays inspectable without preparing, selecting or widening the saved grant', async t => {
  for (const options of [{available: false}, {allowed: false}]) await t.test(JSON.stringify(options), async t => {
    const f = await fixture(t, options), before = f.machine.selections, revision = f.machine.revision
    const proposal = await reviewPendingAgent(f.api, f.pending, signal())
    assert.equal(proposal.inspection.permissions[0]!.available, false)
    assert.equal(proposal.prepared, undefined); assert.equal(proposal.review, undefined)
    assert.deepEqual(f.machine.selections, before); assert.deepEqual(f.machine.installations, [])
    assert.equal(f.machine.revision, revision); assert.deepEqual(f.effects, [])
  })
})

test('a removed or changed original selection refuses review and stale confirmation cannot resurrect it', async t => {
  const f = await fixture(t), proposal = await reviewPendingAgent(f.api, f.pending, signal())
  assert.ok(proposal.prepared && proposal.review)
  const removed = await f.machine.selectInstallation(f.pending.installation, f.pending.version, null)
  const preparations = f.machine.installations
  await assert.rejects(reviewPendingAgent(f.api, f.pending, signal()), /selection changed/)
  await assert.rejects(f.api.applyInstallation(f.pending.installation, f.pending.version, proposal.prepared.root, proposal.review.review, signal()), /version|review|changed/)
  assert.equal(await pendingAgentSetupStatus(f.api, proposal, signal()), 'changed')
  assert.deepEqual(f.machine.selections, [removed]); assert.deepEqual(f.machine.installations, preparations)
  assert.deepEqual(f.machine.executions, []); assert.deepEqual(f.effects, [])
})

test('lost acknowledgement is reconciled from the exact selection with one write and no repeated preparation', async t => {
  const f = await fixture(t)
  let writes = 0, loseRead = false
  const api = new Api({url: f.url, token}, async (url, init) => {
    if (loseRead && String(url).endsWith('/installations')) throw new TypeError('Controlled read outage')
    const response = await fetch(url, init)
    if (String(url).endsWith('/installations/original') && init?.body && String(init.body).includes('"review"')) {
      writes++; assert.equal(response.status, 200); loseRead = true
      throw new TypeError('Controlled acknowledgement loss')
    }
    return response
  }, 'poll')
  const proposal = await reviewPendingAgent(api, f.pending, signal())
  assert.ok(proposal.prepared && proposal.review)
  const preparations = f.machine.installations
  await assert.rejects(api.applyInstallation(f.pending.installation, f.pending.version, proposal.prepared.root, proposal.review.review, signal()))
  await assert.rejects(pendingAgentSetupStatus(api, proposal, signal()))
  assert.equal(writes, 1)
  loseRead = false
  assert.equal(await pendingAgentSetupStatus(api, proposal, signal()), 'selected')
  assert.equal(await pendingAgentSetupStatus(api, proposal, signal()), 'selected')
  assert.equal(writes, 1); assert.deepEqual(f.machine.installations, preparations)
  assert.deepEqual(f.machine.executions, []); assert.deepEqual(f.effects, [])
})

test('unconfirmed dispatch does not infer success from the unchanged pending selection', async t => {
  const f = await fixture(t)
  let writes = 0
  const api = new Api({url: f.url, token}, async (url, init) => {
    if (String(url).endsWith('/installations/original') && init?.body && String(init.body).includes('"review"')) {
      writes++; throw new TypeError('Controlled failure before admission')
    }
    return fetch(url, init)
  }, 'poll')
  const proposal = await reviewPendingAgent(api, f.pending, signal())
  assert.ok(proposal.prepared && proposal.review)
  await assert.rejects(api.applyInstallation(f.pending.installation, f.pending.version, proposal.prepared.root, proposal.review.review, signal()))
  assert.equal(await pendingAgentSetupStatus(api, proposal, signal()), 'pending')
  assert.equal(await pendingAgentSetupStatus(api, proposal, signal()), 'pending')
  assert.equal(writes, 1); assert.deepEqual(f.machine.selections, [f.selected])
  assert.deepEqual(f.machine.executions, []); assert.deepEqual(f.effects, [])
})
