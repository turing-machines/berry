import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {Usage} from '../../machine/usage.ts'
import {describeModels} from '../../composition/models.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'

export default scenario({id: 'usage-accounting', version: '1', boundary: 'contract', modelMode: 'controlled', timeoutMs: 60000, evidenceBytes: 16777216,
  description: 'Synthetic provider costs exercise the real Usage owner: threshold refusal, concurrent dispatch, unknown charge, exact receipt and reopening. Synthetic money is never written to the nightly spending projection.',
  async run(context) {
    const history = await History.open(new MemoryStore(), () => 'usage-evaluation', {log: context.log})
    context.defer('history', () => history.close())
    context.collect('history', async () => context.evidence.save('history.bundle', await history.export(), 'application/json'))
    const descriptor = {...describeModels([new OpenRouterComponent()]).models.find(model => model.connection === modelDefaults.generation.request)!,
      pricing: [{quantity: 'input_tokens', unit: 'million_tokens', currency: 'USD', amount: '1'}, {quantity: 'output_tokens', unit: 'million_tokens', currency: 'USD', amount: '1'}]}
    const usage = new Usage(new State(history), history.revision, '3', context.log)
    let dispatches = 0
    const tool = usage.bind(descriptor, {definition: {name: 'generate', description: 'Controlled provider receipt'}, execute: async () => {
      dispatches++; return {isError: false, content: {usage: {prompt_tokens: 1000000, completion_tokens: 0}}}
    }})
    const call = (id: string) => ({id, signal: context.signal})
    await Promise.all([tool.execute(null, call('first')), tool.execute(null, call('second'))])
    assert.equal((await tool.execute(null, call('first'))).isError, true)
    const known = await usage.read() as {usd: string; completed: number}
    assert.equal(known.usd, '2'); assert.equal(known.completed, 2)
    const uncertain = usage.bind(descriptor, {definition: {name: 'generate', description: 'Controlled uncertain provider'}, execute: async () => {dispatches++; throw new Error('Lost provider receipt')}})
    await assert.rejects(uncertain.execute(null, call('uncertain')), /Lost provider receipt/)
    assert.equal((await tool.execute(null, call('blocked'))).isError, true)
    const before = await usage.read() as {unknown: number; outstanding: number}
    assert.equal(before.unknown, 1); assert.equal(before.outstanding, 1); assert.equal(dispatches, 3)
    const reopenedHistory = await History.open(new MemoryStore(), () => 'unused', {log: context.log, bundle: await history.export()})
    context.defer('reopened', () => reopenedHistory.close())
    const reopened = new Usage(new State(reopenedHistory), reopenedHistory.revision, '3', context.log)
    assert.deepEqual(await reopened.read(), before)
    await context.evidence.json('acceptance', {passed: true, dispatches, known, uncertain: before, basis: 'synthetic contract fixture, not real provider spending'})
  },
  graders: [{id: 'usage-contract', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; dispatches: number}>('acceptance')
    return {status: result.passed && result.dispatches === 3 ? 'pass' : 'fail', explanation: 'Unknown and duplicate dispatches are refused by the original accounting owner and remain unknown after reopening.', evidence: ['acceptance', 'history.bundle']}
  }}],
})
