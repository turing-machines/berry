import {modelDefaults} from '../../composition/model-defaults.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'
import {writeJson} from '../evidence.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {Usage} from '../../machine/usage.ts'
import {describeModels} from '../../composition/models.ts'

export default scenario({
  id: 'nightly-accounting-witness', version: '1', boundary: 'contract', modelMode: 'controlled', timeoutMs: 10000, evidenceBytes: 1048576,
  description: 'Exercise the real Usage owner with a controlled provider, including dispatch refusal and uncertain transport effects. No network requests.',
  async run(context) {
    const history = await History.open(new MemoryStore(), () => 'nightly-accounting-witness')
    context.defer('history', () => history.close())
    const owner = new Usage(new State(history), history.revision, context.executionProfile?.budgetUSD)
    const observe = async (finalized: boolean) => writeJson(join(context.directory, 'usage.json'), {at: new Date().toISOString(), finalized, usage: await owner.read()})
    context.defer('usage', () => observe(true))
    const catalog = describeModels([new OpenRouterComponent(), new AnthropicComponent()])
    const original = catalog.models.find(item => item.connection === modelDefaults.generation.request)!
    const descriptor = {...original, pricing: [{quantity: 'input_tokens', unit: 'million_tokens', currency: 'USD', amount: '1'},
      {quantity: 'output_tokens', unit: 'million_tokens', currency: 'USD', amount: '1'}]}
    let dispatched = 0
    const operation = owner.bind(descriptor, {definition: {name: 'generate', description: 'Controlled accounting witness'}, execute: async () => {
      dispatched++
      if (context.input.unknown) throw new Error('Controlled connection loss after dispatch')
      return {isError: false, content: {usage: {prompt_tokens: 1000000, completion_tokens: 0}}}
    }})
    for (const id of ['first', 'second']) await operation.execute(null, {id, signal: context.signal}).catch(() => undefined)
    await observe(false)
    if (context.input.holdMs) await delay(Number(context.input.holdMs), undefined, {signal: context.signal})
    const usage = await owner.read()
    await writeJson(join(context.directory, 'usage.json'), {at: new Date().toISOString(), finalized: true, usage})
    await context.evidence.json('result', {dispatched, usage})
  },
  graders: [{id: 'accounting', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{dispatched: number}>('result')
    return {status: result.dispatched === 1 ? 'pass' : 'fail', explanation: 'The second dispatch is refused by the existing Usage threshold or unknown-charge policy.', evidence: ['result']}
  }}],
})
