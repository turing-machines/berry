import assert from 'node:assert/strict'
import {join, resolve} from 'node:path'
import {ApiError, type Admission, type HistoryEntry, type SessionEvent} from '../../sdk/node/index.ts'
import {launch} from '../../tests/fixtures/cli-runtime.ts'
import {sessionHistory} from '../fixtures/session-history.ts'
import {scenario} from '../scenario.ts'

type Result = {first: Admission; retry: Admission; restored: Admission; separate: Admission; original: SessionEvent[]; independent: SessionEvent[]}

export default scenario({
  id: 'finite-recovery', version: '1', description: 'Run two parallel child calls, restart the CLI host and resolve the original admission without repeating either calculation.',
  boundary: 'api', modelMode: 'none', timeoutMs: 60000, evidenceBytes: 16777216,
  async run(context) {
    const {signal, profile, evidence} = context
    const file = resolve('evals/fixtures/finite/berry.json'), store = join(profile, 'history.sqlite')
    const open = () => launch({signal, after: close => context.defer('runtime', async () => {await close()})}, profile, file, store)
    let host = await open()
    const run = (input: number[], id: string) => host.client.startSession({binding: host.entries.main!, input, requestId: id, persist: true}, signal)
    const first = await run([2, 5, 9], 'original')
    const original = await Array.fromAsync(host.client.streamSessionEvents(first.sessionId, {}, signal))
    await evidence.json('history', await Array.fromAsync(sessionHistory(host.client, first.sessionId, signal)))
    const retry = await run([2, 5, 9], 'original')
    await host.stop(true)
    host = await open()
    const restored = await run([2, 5, 9], 'original')
    await assert.rejects(run([3, 7], 'original'), (error: unknown) => error instanceof ApiError && error.problem.status === 409)
    await evidence.json('restored-history', await Array.fromAsync(sessionHistory(host.client, restored.sessionId, signal)))
    const separate = await run([3, 7], 'independent')
    const independent = await Array.fromAsync(host.client.streamSessionEvents(separate.sessionId, {}, signal))
    await evidence.json('result', {first, retry, restored, separate, original, independent} satisfies Result)
  },
  graders: [
    {id: 'result', version: '1', required: true, async assess(evidence) {
      const {original, independent} = await evidence.json<Result>('result')
      assert.deepEqual(original.at(-1), {type: 'outcome', value: {status: 'completed', value: {sum: 16, maximum: 9}}})
      assert.deepEqual(independent.at(-1), {type: 'outcome', value: {status: 'completed', value: {sum: 10, maximum: 7}}})
      return {status: 'pass', explanation: 'Both sessions returned the sums and maxima of their own inputs.', evidence: ['result']}
    }},
    {id: 'durable-identity', version: '1', required: true, async assess(evidence) {
      const {first, retry, restored, separate} = await evidence.json<Result>('result')
      assert.deepEqual(retry, first)
      assert.deepEqual(restored, first)
      assert.notEqual(separate.sessionId, first.sessionId)
      const original = await evidence.json<HistoryEntry[]>('history')
      assert.deepEqual(await evidence.json('restored-history'), original)
      const root = original.find(entry => entry.type === 'call.input' && entry.parent == null)
      assert.ok(root)
      const children = original.filter(entry => entry.type === 'call.input' && entry.parent === root.call)
      assert.equal(children.length, 2)
      assert.equal(new Set(children.map(entry => entry.call)).size, 2)
      assert.equal(new Set(children.map(entry => entry.binding)).size, 2)
      const results = children.map(child => {
        assert.deepEqual(child.input, [2, 5, 9])
        const completed = original.filter(entry => entry.call === child.call && entry.type === 'call.outcome')
        assert.equal(completed.length, 1)
        return completed[0]!.outcome
      })
      assert.deepEqual(new Set(results), new Set([{status: 'completed', value: 16}, {status: 'completed', value: 9}]))
      return {status: 'pass', explanation: 'The original admission receipt and entire public History survived replay and restart, including both child results.',
        evidence: ['result', 'history', 'restored-history'], metrics: {childCalls: children.length}}
    }},
  ],
})
