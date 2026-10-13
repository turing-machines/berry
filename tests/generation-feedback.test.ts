import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {models} from '../composition/models.ts'
import {composeRoutines} from '../composition/native.ts'
import {parseRoutine} from '../native/parse.ts'
import {readGeneration} from '../machine/models/generation.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {setup, limits, tool, flush} from './helpers.ts'

const declarations = [new OpenRouterComponent(), new AnthropicComponent()]

test('generation feedback recovers reasoning exhaustion, empty output and invalid JSON without replaying effects under either SDK', async t => {
  for (const provider of ['openrouter', 'anthropic']) for (const failure of ['length', 'empty', 'schema', 'cardinality']) {
    const requests: any[] = []
    let effects = 0
    const effect = tool(async () => {effects++; return {isError: false, content: 'Durably saved once'}}, 'effect')
    const catalog = models(declarations, {[provider]: 'fixture-key'}, async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      requests.push(body)
      const first = requests.length === 1, broken = requests.length === 2
      const text = failure === 'cardinality' ? JSON.stringify({items: Array.from({length: broken ? 9 : 8}, (_, i) => i)})
        : broken ? failure === 'schema' ? '{"done":"wrong"}' : '' : '{"done":true}'
      if (requests.length === 3) {
        assert.match(JSON.stringify(body.messages), /guidance/)
        assert.match(JSON.stringify(body.messages), /Routine: main; model connection:/)
        assert.match(JSON.stringify(body.messages), /Correction attempt 1 of 2/)
        assert.match(JSON.stringify(body.messages), /does not renew/)
        assert.match(JSON.stringify(body.messages), /Durably saved once/)
        assert.equal(JSON.stringify(body.messages).includes('Unfinished private reasoning'), false)
        assert.equal(body.max_tokens, requests[0].max_tokens)
        if (failure === 'cardinality') assert.match(JSON.stringify(body.messages), /array length >= 8 and <= 8; received 9/)
      }
      return Response.json(provider === 'openrouter' ? {
        choices: [{finish_reason: first ? 'tool_calls' : broken && failure === 'length' ? 'length' : 'stop', message: {
          role: 'assistant', content: first ? null : text,
          ...(first ? {tool_calls: [{id: 'save', type: 'function', function: {name: 'effect', arguments: '{}'}}]} : {}),
          ...(broken && failure === 'length' ? {reasoning: 'Unfinished private reasoning'} : {}),
        }}], usage: {prompt_tokens: 100, completion_tokens: broken ? 1024 : 10, completion_tokens_details: {reasoning_tokens: broken ? 1024 : 0}},
      } : {
        stop_reason: first ? 'tool_use' : broken && failure === 'length' ? 'max_tokens' : 'end_turn',
        content: first ? [{type: 'tool_use', id: 'save', name: 'effect', input: {input: '{}'}}]
          : broken && failure === 'length' ? [{type: 'thinking', thinking: 'Unfinished private reasoning', signature: 'retained'}]
            : text ? [{type: 'text', text}] : [], usage: {input_tokens: 100, output_tokens: broken ? 1024 : 10},
      })
    }, [provider === 'openrouter' ? 'openrouter-deepseek-flash' : 'anthropic-haiku'])
    // Both providers exercise the same Tool arguments and output contract.
    assert.ok('tool' in effect)
    const binding = {...effect, tool: {...effect.tool, definition: {...effect.tool.definition, input: {type: 'object' as const}}}}
    const output = failure === 'cardinality'
      ? '{type: object, properties: {items: {type: array, minItems: 8, maxItems: 8, items: {type: integer}}}, required: [items], additionalProperties: false}'
      : '{type: object, properties: {done: {type: boolean}}, required: [done], additionalProperties: false}'
    const source = parseRoutine('---\nname: main\ndescription: Correct received output\nmodel: {select: {operation: generation}}\ntools: [effect]\noutput: ' + output + '\n---\nSave once, then report completion.')
    const [routine] = composeRoutines([source], catalog, [binding], [...catalog.bindings.map(item => item.id), 'effect']).routines
    const f = await setup([...catalog.bindings, binding, routine!.binding])
    t.after(() => f.control.close())
    const id = await f.control.start('main', 'Work', routine!.permissions, limits)
    assert.deepEqual(await f.control.run(id), {status: 'completed', content: failure === 'cardinality'
      ? {items: Array.from({length: 8}, (_, i) => i)} : {done: true}}, `${provider}/${failure}`)
    assert.equal(requests.length, 3)
    assert.equal(effects, 1)
    const inference = (await f.control.details(id)).calls.filter(call => call.target?.definition.name === 'generate')
    assert.equal(inference.length, 3)
    const response = readGeneration(inference[1]!.outcome!.content)
    assert.equal(response.status, failure === 'length' ? 'incomplete' : 'completed')
    if (failure === 'schema' || failure === 'cardinality') assert.match(response.error!, /schema/)
  }
})

test('corrective attempts survive restart and stop at their recorded bound or remaining call allowance', async t => {
  for (const capacity of [20, 1]) {
    let requests = 0
    const catalog = models(declarations, {openrouter: 'fixture-key'}, async () => {
      requests++
      return Response.json({choices: [{finish_reason: 'length', message: {role: 'assistant', content: '', reasoning: 'private'}}]})
    }, ['openrouter-minimax-m3'])
    const source = parseRoutine('---\nname: main\ndescription: Bounded correction\nmodel: {select: {operation: generation}}\n---\nDo the task.')
    const [routine] = composeRoutines([source], catalog, [], catalog.bindings.map(item => item.id)).routines
    const bindings = [...catalog.bindings, routine!.binding], first = await setup(bindings)
    const id = await first.control.start('main', 'Work', routine!.permissions, {...limits, calls: capacity})
    while (!first.control.view(id).calls[0]?.outcome) {await first.control.pump(); await flush()}
    const bytes = await Array.fromAsync(first.store.read())
    await first.control.close()
    const restored = await setup(bindings, new MemoryStore(bytes))
    t.after(() => restored.control.close())
    assert.equal((await restored.control.run(id)).status, 'failed')
    assert.equal(requests, capacity === 1 ? 1 : 3)
    const facts = restored.control.view(id).calls
    assert.equal(facts.filter(call => call.dispatched).length, requests)
  }
})
