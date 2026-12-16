import assert from 'node:assert/strict'
import {join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {ApiError, type Berry, type HistoryEntry, type SessionEvent} from '../../sdk/node/index.ts'
import {launch} from '../../tests/fixtures/cli-runtime.ts'
import {sessionHistory} from '../fixtures/session-history.ts'
import {scenario} from '../scenario.ts'

// An output can already be visible while its producer is still running.
// Stop only after the continuation accepting the next message is durable.
async function waiting(client: Berry, id: string, signal: AbortSignal) {
  for (;;) {
    const session = await client.readSession(id, signal)
    assert.equal(session.call.outcome, null)
    if (session.status === 'waiting-for-input') return
    await delay(10, undefined, {signal})
  }
}

export default scenario({
  id: 'resident-isolation', version: '1', description: 'Ten sessions restore their own counters and deduplicate accepted input across host process loss.',
  boundary: 'api', modelMode: 'none', timeoutMs: 120000, evidenceBytes: 33554432,
  async run(context) {
    const {signal, profile, evidence} = context
    const file = resolve('evals/fixtures/resident/berry.json'), store = join(profile, 'history.sqlite')
    const open = () => launch({signal, after: close => context.defer('runtime', async () => {await close()})}, profile, file, store)
    let host = await open()
    const counters = []
    for (let index = 0; index < 10; index++) {
      const {sessionId: id} = await host.client.startSession({binding: host.entries.main!, input: index * 100, requestId: 'resident-' + index, persist: true}, signal)
      const first = await host.client.writeSessionInput(id, {value: 3, requestId: 'first'}, signal)
      assert.deepEqual(await host.client.writeSessionInput(id, {value: 3, requestId: 'first'}, signal), first)
      let firstOutput
      for await (const event of host.client.streamSessionEvents(id, {}, signal)) {
        if (event.type !== 'output') continue
        firstOutput = event.value
        break
      }
      assert.equal(firstOutput, index * 100 + 3)
      await waiting(host.client, id, signal)
      counters.push({id, first})
    }
    await host.stop(true)
    host = await open()
    for (const [index, {id, first}] of counters.entries()) {
      assert.deepEqual(await host.client.writeSessionInput(id, {value: 3, requestId: 'first'}, signal), first)
      await assert.rejects(host.client.writeSessionInput(id, {value: 4, requestId: 'first'}, signal), (error: unknown) => error instanceof ApiError && error.problem.status === 409)
      await host.client.writeSessionInput(id, {value: 7, requestId: 'second'}, signal)
      await host.client.closeSessionInput(id, signal)
      await evidence.json('outputs/' + index, await Array.fromAsync(host.client.streamSessionEvents(id, {}, signal)))
      await evidence.json('history/' + index, await Array.fromAsync(sessionHistory(host.client, id, signal)))
    }
    await evidence.json('sessions', counters.map(counter => counter.id))
  },
  graders: [{id: 'independent-context', version: '1', required: true, async assess(evidence) {
    const sessions = await evidence.json<string[]>('sessions')
    assert.equal(sessions.length, 10)
    assert.equal(new Set(sessions).size, 10)
    const records = ['sessions']
    for (const index of sessions.keys()) {
      const outputs = 'outputs/' + index, history = 'history/' + index
      const events = await evidence.json<SessionEvent[]>(outputs)
      const total = index * 100 + 10
      assert.deepEqual(events.filter(event => event.type === 'output' || event.type === 'outcome').map(event => [event.type, event.value]), [
        ['output', index * 100 + 3], ['output', total], ['outcome', {status: 'completed', value: total}],
      ])
      const entries = await evidence.json<HistoryEntry[]>(history)
      assert.deepEqual(entries.filter(entry => entry.type === 'io.input').map(entry => entry.content), [3, 7])
      records.push(outputs, history)
    }
    return {status: 'pass', explanation: 'Each counter accepted two distinct messages, restored its own sum and published each update once.', evidence: records}
  }}],
})
