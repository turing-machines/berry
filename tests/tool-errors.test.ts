import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { models } from '../composition/models.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseRoutine, parseSource } from '../native/parse.ts'
import { readGeneration } from '../machine/models/generation.ts'
import { validateDefinition, validateInput, type ToolDefinition } from '../machine/control/tool-definition.ts'
import type { Json } from '../machine/memory/value.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { setup, limits, flush } from './helpers.ts'

const declarations = [new OpenRouterComponent(), new AnthropicComponent()]
test('authoring diagnostics identify misplaced model settings and the corrected source parses', () => {
  const header = '---\nname: check\ndescription: Judge supplied evidence.\n'
  const body = '\n---\nJudge the supplied candidate.'
  assert.throws(() => parseSource(header + 'model: {select: {operation: generation}}\neffort: none' + body),
    /\$\.effort: unsupported native source field.*inside model, alongside select/)
  // Prose in a code body is refused with the line the parser stopped at.
  assert.throws(() => parseSource(header + 'language: javascript\n---\n\nWorkflow entry. Reads the file.\nexport default () => 1'),
    /not a valid ECMAScript 2023 module: Unexpected token at body line 2, column 10: "Workflow entry\. Reads the file\."\. The body after the frontmatter contains JavaScript only/)
  // A routine written without model or language is read as instructions; the diagnostic says so.
  assert.throws(() => parseSource(header + 'input: {type: string}' + body),
    /\$\.input: unsupported native source field.*neither model nor language.*A callable routine declares model with select, or language: javascript/)
  assert.throws(() => parseSource(header + 'language: javascript\nmodel: {select: {operation: generation}}\n---\nexport default () => 1'),
    /\$\.model: unsupported native source field.*it is a code routine/)
  assert.throws(() => parseSource(header + 'model: {select: {operation: generation, effort: none}}' + body),
    /model\.select\.effort: unsupported requirement.*alongside select, not inside it/)
  assert.throws(() => parseSource(header + 'model: {select: {operation: generation, max_output_tokens: 1024}}' + body),
    /model\.select\.max_output_tokens: unsupported requirement/)
  const corrected = parseRoutine(header + 'model: {select: {operation: generation}, effort: none, max_output_tokens: 1024}' + body)
  assert.ok('model' in corrected)
  assert.equal(corrected.model.effort, 'none')
  assert.equal(corrected.model.max_output_tokens, 1024)
})

test('untyped schema accepts JSON while retaining enums and rejecting unsupported validation', () => {
  const generic = {name:'forward',description:'Forward JSON.',input:{}}
  validateDefinition(generic)
  for (const value of [null, 42, true, 'text', [1], {items:[{count:2}]}]) validateInput(generic, value)
  assert.throws(() => validateInput(generic, undefined))
  assert.throws(() => validateInput(generic, NaN))
  validateDefinition({...generic,input:{enum:[null, 'text']}})
  assert.throws(() => validateInput({...generic,input:{enum:[null, 'text']}}, 42), /expected one of/)
  assert.throws(() => validateDefinition({...generic,input:{properties:{count:{type:'integer'}}}}), /Unsupported schema keyword/)
})
const definition: ToolDefinition = { name: 'echo', description: 'Echo a supplied value.',
  input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } }
const native = (provider: string) => parseRoutine(`---
name: main
description: Exercise tool error recovery.
model: {provider: ${provider}, id: ${provider === 'anthropic' ? 'claude-haiku-4-5-20251001' : 'anthropic/claude-haiku-4.5'}}
tools: [echo]
---
Use the tool, then answer.
`)

for (const provider of ['openrouter', 'anthropic']) {
  const anthropic = provider === 'anthropic'
  const response = (calls: readonly { id: string; name: string; args: Json; raw?: string }[]) => anthropic
    ? { content: calls.length ? calls.map(call => ({ type: 'tool_use', id: call.id, name: call.name, input: call.args }))
      : [{ type: 'text', text: 'done' }], stop_reason: calls.length ? 'tool_use' : 'end_turn' }
    : { choices: [{ finish_reason: calls.length ? 'tool_calls' : 'stop', message: { role: 'assistant', content: calls.length ? null : 'done',
      ...(calls.length ? { tool_calls: calls.map(call => ({ id: call.id, type: 'function',
        function: { name: call.name, arguments: call.raw ?? JSON.stringify(call.args) } })) } : {}) } }] }

  test(`${provider} records invalid tool proposals, joins mixed results in order and repairs after restart`, async () => {
    const invoked: unknown[] = []
    let requests = 0
    const failures: unknown[] = []
    const batch = [
      { id: 'bad-type', name: 'echo', args: { text: 17 } },
      { id: 'first', name: 'echo', args: { text: 'first' } },
      { id: 'unknown', name: 'not_offered', args: {} },
      { id: 'bad-json', name: 'echo', args: 'not an object', raw: '{' },
      { id: 'last', name: 'echo', args: { text: 'last' } },
    ]
    const catalog = models(declarations, { [provider]: 'fixture' }, async (url, init) => {
      const body = await new Request(url, init).json()
      requests++
      try {
        if (requests === 2) {
          const messages = body.messages.slice(0, -1) // The fresh budget follows the complete tool exchange.
          const results = anthropic ? messages.at(-1).content : messages.slice(-batch.length)
          assert.deepEqual(results.map((r: any) => r.tool_use_id ?? r.tool_call_id), batch.map(call => call.id))
          assert.match(results[0].content, /\$\.text: expected string/)
          assert.equal(results[1].content, 'first')
          assert.match(results[2].content, /not offered/)
          assert.match(results[3].content, anthropic ? /expected object/ : /Expected valid JSON/)
          assert.equal(results[4].content, 'last')
          if (anthropic) assert.deepEqual(results.map((r: any) => r.is_error), [true, false, true, true, false])
          const original = anthropic ? messages.at(-2).content : messages.at(-batch.length - 1)
          const expected = response(batch) as any
          if (!anthropic) {
            // Only the rejected malformed proposal needs a wire-safe carrier;
            // valid proposals and the paired rejection keep their identities.
            expected.choices[0].message.tool_calls[3].function.arguments = JSON.stringify({invalid_json_arguments: '{'})
          }
          assert.deepEqual(original, anthropic ? expected.content : expected.choices[0].message)
        }
      } catch (error) { failures.push(error) }
      return Response.json(response(requests === 1 ? batch : requests === 2
        ? [{ id: 'fixed', name: 'echo', args: { text: 'corrected' } }] : []))
    })
    const echo = { id: 'echo', version: '1', tool: { definition, execute: async (args: unknown) => {
      invoked.push(args)
      return { isError: false, content: (args as { text: string }).text }
    } } }
    const permissions = [anthropic ? 'anthropic-haiku' : 'openrouter-haiku', 'echo']
    const routine = composeRoutines([native(provider)], catalog, [echo], permissions).routines[0]!
    const bindings = [...catalog.bindings, echo, routine.binding]
    const store = new MemoryStore()
    let { control } = await setup(bindings, store)
    const id = await control.start('main', 'Perform the task.', routine.permissions, limits)
    try {
      await control.pump()
      for (let pass = 0; pass < 100 && !control.view(id).calls[0]?.outcome; pass++) {await control.pump(); await flush()}
      assert.equal(control.view(id).calls[0]?.outcome?.status, 'completed')
      const generation = readGeneration((await control.details(id)).calls[0]!.outcome!.content)
      if (!anthropic) assert.equal((generation.continuation as any).tool_calls[3].function.arguments, '{')
      assert.equal(generation.calls[0]!.error, undefined, 'Input schema validation belongs to Control')
      assert.equal(generation.calls[2]!.args, undefined, 'Rejected transport proposals cannot carry executable arguments')
      await control.close()
      const records: string[] = []
      for await (const record of store.read()) records.push(record)
      const restored = await setup(bindings, new MemoryStore(records))
      control = restored.control
      assert.deepEqual(await control.run(id), { status: 'completed', content: 'done' })
      assert.deepEqual(invoked, [{ text: 'first' }, { text: 'last' }, { text: 'corrected' }])
      assert.equal(requests, 3, 'Restart does not repeat the original generation')
      const rejected = control.view(id).calls.find(call => call.target?.id === 'echo' && call.outcome?.status === 'failed')!
      assert.equal(rejected.dispatched, false)
      assert.equal(rejected.childId, null)
      assert.deepEqual(await control.value(rejected.args!), { text: 17 })
      assert.deepEqual(failures, [])
    } finally { await control.close() }
  })

  for (const repeated of [false, true]) test(`${provider} handles an entirely rejected batch within the existing allowance (${repeated ? 'exhaustion' : 'repair'})`, async () => {
    let requests = 0, invoked = 0
    const catalog = models(declarations, { [provider]: 'fixture' }, async () => {
      requests++
      return Response.json(response(repeated || requests === 1 ? [{ id: 'unknown', name: 'not_offered', args: {} }] : []))
    })
    const echo = { id: 'echo', version: '1', tool: { definition, execute: async () => {
      invoked++
      return { isError: false, content: 'must not execute' }
    } } }
    const routine = composeRoutines([native(provider)], catalog, [echo],
      [anthropic ? 'anthropic-haiku' : 'openrouter-haiku', 'echo']).routines[0]!
    const { control } = await setup([...catalog.bindings, echo, routine.binding])
    try {
      const id = await control.start('main', '', routine.permissions, { ...limits, calls: 3 })
      assert.equal((await control.run(id)).status, repeated ? 'failed' : 'completed')
      assert.equal(requests, repeated ? 3 : 2)
      assert.equal(invoked, 0)
    } finally { await control.close() }
  })
}

test('code calls receive the same schema-derived diagnostics as direct input validation', async () => {
  const inputs: Json[] = [{}, { text: 17 }, { text: 'ok', extra: true }]
  let invoked = 0
  const echo = { id: 'echo', version: '1', tool: { definition, execute: async () => {
    invoked++
    return { isError: false, content: 'must not execute' }
  } } }
  const { control } = await setup([echo, { id: 'main', version: '1', definition: { name: 'main', description: 'Check rejection diagnostics.' },
    step: ({ state, results }) => state === null
      ? { state: true, consume: [], calls: inputs.map(args => ({ target: 'echo', args })) }
      : { state, consume: results.map(result => result.id), calls: [], result: { status: 'completed', content: 'done' } } }])
  try {
    const id = await control.start('main', '', ['echo'], limits)
    await control.run(id)
    for (const [index, call] of control.view(id).calls.entries()) {
      let reason = ''
      try { validateInput(definition, inputs[index]) } catch (error) { reason = (error as Error).message }
      assert.ok(reason)
      assert.deepEqual(await control.outcome(call.outcome!), { status: 'failed', content: `Call was rejected before dispatch: ${reason}` })
      assert.equal(call.dispatched, false)
    }
    assert.equal(invoked, 0)
  } finally { await control.close() }
})
