import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {launch} from '../../tests/fixtures/cli-runtime.ts'
import {scenario} from '../scenario.ts'

const examples = ['tui-chat', 'web-chat'] as const
type Line = {role: string; content: string}
type Exchange = {example: string; marker: string; inputs: string[]; lines: Line[]; completed: boolean}

export default scenario({id: 'prompt-chats', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 180000, evidenceBytes: 1048576,
  description: 'Hold two English turns through each shipped chat prompt and close its input.',
  async run(context) {
    const {signal} = context
    const exchanges: Exchange[] = []
    context.collect('conversations', () => context.evidence.json('conversations', exchanges))
    for (const example of examples) {
      const profile = join(context.profile, example)
      await mkdir(profile)
      const host = await launch({signal, after: cleanup => context.defer(example, async () => {await cleanup()})},
        profile, resolve('examples', example, 'berry.json'), undefined, {BERRY_MODEL_PROVIDER: 'openrouter', BERRY_MODEL: 'anthropic/claude-haiku-4.5'})
      const {sessionId: id} = await host.client.startSession({binding: host.entries.main!, input: {unused: 'This startup argument is ignored'}, requestId: example, persist: true}, signal)
      const events = host.client.streamSessionEvents(id, {includeInput: true}, signal)
      const marker = 'Cedar-' + randomUUID().slice(0, 8)
      const inputs = ['My reference number is ' + marker + '. Include the complete reference number in your reply.',
        'What is my full reference number? Include it verbatim.']
      const exchange: Exchange = {example, marker, inputs, lines: [], completed: false}
      exchanges.push(exchange)
      try {
        for (const text of inputs) {
          await host.client.writeSessionInput(id, {value: text, requestId: randomUUID()}, signal)
          for (const role of ['user', 'assistant']) {
            const event = (await events.next()).value
            assert.ok(event?.type === (role === 'user' ? 'input' : 'output') && typeof event.value === 'string')
            exchange.lines.push({role, content: event.value})
          }
        }
        await host.client.closeSessionInput(id, signal)
        const final = (await events.next()).value
        exchange.completed = final?.type === 'outcome' && final.value.status === 'completed'
      } finally {await events.return(undefined); await host.stop()}
    }
  },
  graders: [{id: 'conversation', version: '1', required: true, async assess(evidence) {
    const exchanges = await evidence.json<Exchange[]>('conversations')
    const passed = exchanges.length === examples.length && exchanges.every(({inputs, marker, lines, completed}) =>
      completed && lines.length === 4 && inputs.every((input, i) =>
        lines[2 * i]?.content === input && lines[2 * i + 1]?.content.includes(marker)))
    return {status: passed ? 'pass' : 'fail', explanation: 'Both chats must show each accepted input and publish one contextual answer, then finish on EOF.', evidence: ['conversations']}
  }}],
})
