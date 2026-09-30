import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {models} from '../composition/models.ts'
import {readToolChoice, type ToolChoice} from '../machine/models/tool-choice.ts'
import type {GenerationInput, GenerationTurn} from '../machine/models/generation.ts'
import type {ToolDefinition} from '../machine/control/tool-definition.ts'
import type {Json} from '../machine/memory/value.ts'

const tools: readonly ToolDefinition[] = ['alpha', 'beta', 'gamma'].map(name => ({name, description: 'Record ' + name,
  input: {type: 'object', properties: {value: {type: 'string'}}, required: ['value'], additionalProperties: false}}))
const input: GenerationInput = {instructions: 'Use the declared tools to complete the task.', input: 'Keep prior work.', tools, turns: []}
const declarations = readFileSync('assemblies/models.yaml', 'utf8')

test('tool choice validates names and normalizes the mask without mutating definitions', () => {
  const original = JSON.stringify(tools)
  assert.deepEqual(readToolChoice({type: 'allowed_tools', tools: ['gamma', 'alpha']}, tools),
    {type: 'allowed_tools', tools: ['alpha', 'gamma']})
  assert.equal(readToolChoice({type: 'allowed_tools', tools: ['gamma', 'beta', 'alpha']}, tools), 'auto')
  assert.equal(readToolChoice({type: 'allowed_tools', tools: []}, tools), 'none')
  for (const invalid of [{type: 'allowed_tools', tools: ['alpha', 'alpha']}, {type: 'allowed_tools', tools: ['unknown']},
    {type: 'allowed_tools', tools: ['alpha'], force: true}, {type: 'allowed_tools', tools: null}, 'required']) {
    assert.throws(() => readToolChoice(invalid as ToolChoice, tools), /distinct declared/)
  }
  assert.equal(JSON.stringify(tools), original)
})

for (const provider of ['openrouter', 'anthropic'] as const) {
  test(provider + ' preserves schemas and prior messages when masking all calls, and refuses unsupported subsets', async () => {
    const sent: Record<string, Json>[] = []
    const catalog = models(declarations, {[provider]: 'fixture'}, async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)))
      return Response.json(provider === 'openrouter'
        ? {choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'done'}}]}
        : {content: [{type: 'text', text: 'done'}], stop_reason: 'end_turn'})
    }, [provider === 'openrouter' ? 'openrouter-haiku' : 'anthropic-haiku'])
    const model = catalog.resolve({provider, id: provider === 'openrouter' ? 'anthropic/claude-haiku-4.5' : 'claude-haiku-4-5-20251001'},
      {operation: 'generation', tools: true, structured_output: false})
    const prepare = (request: GenerationInput, temperature = 0.1) => model.generation.prepare(request,
      {...model.settings, temperature}) as {body: Record<string, Json>; tools: readonly ToolDefinition[]}
    const first = prepare(input)
    const continuation: Json = provider === 'openrouter'
      ? {role: 'assistant', content: null, reasoning_details: [{type: 'reasoning.encrypted', data: 'opaque-signature'}],
        tool_calls: [{id: 'prior', type: 'function', function: {name: 'alpha', arguments: '{"value":"retained"}'}}]}
      : [{type: 'thinking', thinking: 'Retained reasoning', signature: 'opaque-signature'},
        {type: 'tool_use', id: 'prior', name: 'alpha', input: {value: 'retained'}}]
    const turn: GenerationTurn = {response: {status: 'tool_calls', text: '',
      calls: [{id: 'prior', name: 'alpha', args: {value: 'retained'}}], continuation, usage: {}, metadata: null},
      results: [{id: 'prior', outcome: {status: 'completed', content: 'saved'}}]}
    const next = {...input, turns: [turn]}
    const baseline = prepare(next)
    const masked = prepare({...next, toolChoice: 'none'}, 0.5)
    assert.deepEqual(masked.tools, first.tools)
    assert.deepEqual(masked.body.tools, first.body.tools)
    assert.deepEqual(masked.body.messages, baseline.body.messages)
    assert.deepEqual((masked.body.messages as Json[]).slice(0, (first.body.messages as Json[]).length), first.body.messages)
    assert.equal(masked.body.system, first.body.system)
    assert.deepEqual(masked.body.tool_choice, provider === 'openrouter' ? 'none' : {type: 'none'})
    assert.ok(JSON.stringify(masked.body.messages).includes('opaque-signature'))
    assert.deepEqual(prepare({...next, toolChoice: {type: 'allowed_tools', tools: ['gamma', 'alpha', 'beta']}}), baseline)
    assert.throws(() => prepare({...next, toolChoice: {type: 'allowed_tools', tools: ['alpha', 'beta']}}), /does not support.*allowed_tools/)
    assert.equal(sent.length, 0, 'Unsupported masks must fail before provider IO')
    const result = await model.generation.execute(masked, {id: 'masked', signal: new AbortController().signal})
    assert.equal(result.isError, false)
    assert.deepEqual(sent, [masked.body], 'The SDK must preserve the mask and all definitions on the wire')
  })
}
