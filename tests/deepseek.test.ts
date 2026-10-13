import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { models as configuredModels } from '../composition/models.ts'
import { readGeneration } from '../machine/models/generation.ts'
import type { Json } from '../machine/memory/value.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import { setup, limits } from './helpers.ts'

// Live DeepSeek builds answered with their own DSML tool-call markup as text
// whenever the model called a tool that was not offered: the serving route
// left the markup unparsed. Treated as an invalid representation, three such
// answers in a row ended the position; presented as a refused call, the model
// reads the refusal as a result and continues, as it does for any other
// proposal that cannot run.
const models: typeof configuredModels = (source, keys, send) => configuredModels(source, keys, send, ['openrouter-deepseek-v4.1-flash', 'openrouter-deepseek-v4.1-flash-stream'])
const source = [new OpenRouterComponent(), new AnthropicComponent()]

function reply(content: string | null, calls?: Json[]) {
  return { id: 'response', provider: 'DeepSeek', model: 'deepseek/deepseek-v4.1-flash', choices: [{ finish_reason: calls ? 'tool_calls' : 'stop',
    message: { role: 'assistant', content, ...(calls ? { tool_calls: calls } : {}) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }
}

function response(body: ReturnType<typeof reply>, stream: boolean): Response {
  if (!stream) return Response.json(body)
  const { message, finish_reason } = body.choices[0]!
  const delta = (value: Json, finish: string | null = null) => `data: ${JSON.stringify({ id: body.id, provider: body.provider, model: body.model,
    choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`
  const frames = [delta({ role: 'assistant' })]
  const content = message.content ?? ''
  for (let i = 0; i < content.length; i += 7) frames.push(delta({ content: content.slice(i, i + 7) }))
  if (message.tool_calls) frames.push(delta({ tool_calls: message.tool_calls.map((call, index) => ({ ...(call as object), index })) }))
  frames.push(delta({}, finish_reason), `data: ${JSON.stringify({ id: body.id, choices: [{ index: 0, delta: {}, finish_reason }], usage: body.usage })}\n\n`, 'data: [DONE]\n\n')
  return new Response(frames.join(''), { headers: { 'content-type': 'text/event-stream' } })
}

test('leaked DSML markup is a refused call beside the parsed calls, and the position continues from its result', async t => {
  for (const stream of [false, true]) {
    const requests: string[] = []
    let records = 0
    const leaked = 'Delivery workspace is clean. Installing the agent now.\n\n parameter name="id" string="true">inbox_triage'
    const parsed = { id: 'call-record', type: 'function', function: { name: 'record', arguments: JSON.stringify({ note: 'kept' }) } }
    const catalog = models(source, { openrouter: 'test-key' }, async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      requests.push(JSON.stringify(body.messages))
      if (requests.length === 1) return response(reply(leaked, [parsed]), stream)
      if (requests.length === 2) return response(reply("<｜DSML｜invoke name=\"machine.package.select\">\n<｜DSML｜parameter name=\"id\" string=\"true\">inbox_triage</｜DSML｜parameter>"), stream)
      return response(reply('Reported without installing.'), stream)
    })
    const record = { id: 'record', version: '1', tool: { definition: { name: 'record', description: 'Record a note', input: { type: 'object' as const, properties: { note: { type: 'string' as const } }, required: ['note'], additionalProperties: false } },
      async execute() { records++; return { isError: false, content: 'recorded' } } } }
    const program = parseRoutine(`---\nname: author\ndescription: Author\nmodel:\n  select: {operation: generation, interaction: ${stream ? 'stream' : 'request'}}\ntools: [record]\n---\nRecord, then report.`)
    const composed = composeRoutines([program], catalog, [record], [...catalog.bindings.map(b => b.id), 'record', 'author']).routines[0]!
    const c = await setup([...catalog.bindings, record, composed.binding])
    t.after(() => c.control.close())
    const id = await c.control.start('author', 'Do the work.', composed.permissions, limits)
    const outcome = await c.control.run(id)
    assert.deepEqual(outcome, { status: 'completed', content: 'Reported without installing.' }, JSON.stringify(outcome))
    assert.equal(records, 1, 'The parsed call beside the leaked markup ran')
    assert.equal(requests.length, 3, 'No correction attempt was spent on the markup')
    const first = readGeneration((await c.control.details(id)).calls[0]!.outcome!.content)
    assert.equal(first.status, 'tool_calls')
    assert.equal(first.error, undefined)
    assert.ok(!first.text.includes('string=') && !first.text.includes('parameter'), 'The markup never becomes text: ' + JSON.stringify(first.text))
    assert.deepEqual(first.calls.map(call => [call.id, call.name, 'error' in call]), [['markup', 'unparsed', true], ['call-record', 'record', false]])
    assert.match((first.calls[0] as { error: string }).error, /tool-call markup for a tool as text.*not offered to this routine.*Offered names: record/)
    const second = readGeneration((await c.control.details(id)).calls.find(call => call.target?.definition.name === 'generate' && call.id !== c.control.view(id).calls[0]!.id)!.outcome!.content)
    assert.deepEqual(second.calls.map(call => [call.id, call.name]), [['markup', "machine.package.select"]], 'The invoke tag names the tool when the route left it')
    // The model reads both refusals as tool results, in the request that followed each.
    assert.match(requests[1]!, /"tool_call_id":"markup"/)
    assert.match(requests[2]!, /machine\.package\.select.*not offered/)
  }
})
