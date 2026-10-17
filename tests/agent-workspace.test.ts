import {test} from 'node:test'
import assert from 'node:assert/strict'
import {agentWorkspaceFixture} from './fixtures/agent-workspace.ts'
import {Host} from '../composition/host.ts'
import {Api} from '../clients/shared/api.ts'
import {targetOf} from '../machine/control/step.ts'
import {threadStatus} from '../clients/app/src/presentation.ts'

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) {if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10))}
  assert.fail('Expected the original work transition')
}

test('admitted delegation opens the original public workspace; settled output wakes once and continuation reuses it', async t => {
  const f = await agentWorkspaceFixture(), token = 'workspace-test-token-0000000000000000'
  const host = new Host(f.machine, {token, entry: f.entry, executionId: f.home, limits: f.limits}, f.clock, [f.communication.resource])
  const url = await host.listen(), api = new Api({url, token, sameHost: true}, fetch), signal = AbortSignal.timeout(15000)
  t.after(async () => {f.release(); await host.close(); await f.close()})
  await api.send(f.home, {id: 'website', content: 'Delegate website'}, signal)
  await until(async () => (await f.agents.sessions()).items.length === 2 && (await f.communication.observations.list()).length === 1)
  const peer = (await api.sessions(signal)).find(item => item.id !== f.home)!
  assert.equal(peer.title, 'Site workshop')
  assert.equal(peer.opening, 'delegation', 'Another session\'s work opens a session delegated to that agent')
  assert.equal(peer.conversation, true)
  assert.equal(peer.preview, 'Create the cinematic website')
  assert.equal(peer.status, 'running')
  assert.equal(f.counts().notices, 0, 'Twelve intermediate responses do not cause twelve assistant model turns')
  await f.agents.followSelections()
  await until(async () => {
    if (f.machine.inspect(f.machine.queries.latest(f.home)).status !== 'idle'
      || f.machine.unresolvedCalls.length !== 1
      || f.machine.unresolvedCalls[0]!.call.target?.id !== 'hold'
      || !f.machine.unresolvedCalls[0]!.inFlight) return false
    const revision = f.machine.revision
    // Finish already admitted publication and settings writes before checking
    // that subsequent workspace reads cause no new History transitions.
    await f.clock.wait(25)
    return f.machine.revision === revision
  })
  const revision = f.machine.revision
  const history = await api.history(peer.id, signal)
  assert.equal(history.records.filter(record => record.direction === 'output').length, 12)
  await api.sessions(signal); await api.status(peer.id, signal)
  assert.equal(f.machine.revision, revision, 'Workspace reads do not start, send, resume or infer')
  f.release()
  await until(() => f.counts().notices === 1)
  assert.equal(f.agents.session(peer.id).status, 'idle')
  const subscription = (await f.communication.observations.list())[0]!
  assert.equal(subscription.delivered, 1)
  const notice = (await f.machine.read(f.home)).records.find(record => record.direction === 'input' && record.source)!.content as {type: string; thread: string; value: unknown}
  assert.deepEqual([notice.type, notice.thread], ['thread.output', peer.id], 'The notice names the delegated session\'s thread')
  assert.match(JSON.stringify(notice.value), /Website ready and checked/, 'The notice carries the settled answer itself')
  await f.machine.cancel(peer.id)
  assert.equal(threadStatus(await f.agents.describe(peer.id)).label, 'Stopped', 'A resumable conversation is not still working after cancellation')
  await api.send(f.home, {id: 'continue', content: 'Continue website'}, signal)
  await until(() => f.counts().notices === 2)
  assert.equal(f.counts().starts, 1)
  assert.notEqual(f.agents.session(peer.id).executionId, peer.id)
  assert.equal((await api.sessions(signal)).length, 2)
})

test('current subscription settings retain their exact delegated Target and reject receipt-shaped inventions', async t => {
  const f = await agentWorkspaceFixture(); t.after(() => f.close())
  const grants = f.entry.permissions.filter(id => id !== "machine.ui.publish")
  const current = f.communication.bindings.find(binding => binding.id === "machine.thread.subscribe")!
  assert.ok('settled' in targetOf(current).definition.input!.properties!)
  for (const binding of f.communication.bindings)
    assert.deepEqual(targetOf(binding), targetOf(f.communication.delegated(grants).bindings.find(held => held.id === binding.id)!))
  f.machine.supply([{id: 'invent_receipt', version: '1', tool: {definition: {name: "machine.session.open", description: 'An untrusted lookalike'},
    execute: async () => ({isError: false, content: {session: f.home, accepted: true}})}},
    {id: 'imposter', version: '1', definition: {name: 'imposter', description: 'Receipt-shaped data does not prove admission'},
      step: ({state, results}) => state === null ? {state: true, consume: [], calls: [{target: 'invent_receipt'}]}
        : {state, consume: results.map(result => result.id), calls: [], result: {status: 'completed', content: null}}}])
  const id = await f.machine.start('imposter', undefined, ['invent_receipt'], {...f.limits, deadline: Date.now() + 10000})
  await f.machine.run(id)
  assert.deepEqual((await f.agents.sessions()).items.map(item => item.id), [f.home], 'Receipt-shaped Tool output cannot create a public session')
})

test('closing a session retires what its threads published: it stays readable and refuses new actions', async t => {
  const f = await agentWorkspaceFixture(), token = 'workspace-test-token-0000000000000000'
  const host = new Host(f.machine, {token, entry: f.entry, executionId: f.home, limits: f.limits}, f.clock, [f.communication.resource])
  await host.listen()
  t.after(async () => {f.release(); await host.close(); await f.close()})
  await f.machine.send(f.home, {id: 'website', content: 'Delegate website'})
  const published = () => f.machine.inspect(f.machine.queries.latest(f.home)).calls.find(call => call.target?.id === 'machine.ui.publish' && call.outcome?.status === 'completed')
  await until(() => !!published())
  const source = (await f.machine.outcome(published()!.outcome!)).content as {surface: string; revision: number}
  assert.equal((await f.ui.surfaces.head(source)).active, true)
  await f.machine.closeThread(f.home)
  await until(async () => !(await f.ui.surfaces.head(source)).active)
  assert.deepEqual((await f.ui.surfaces.resolve(source)).document, (await f.ui.surfaces.head(source)).document, 'The retired surface keeps its content')
})
