import {test} from 'node:test'
import assert from 'node:assert/strict'
import {shareText} from '../machine/context/shared-text.ts'
import {encode, type Json} from '../machine/memory/value.ts'
import {classificationRequests} from '../machine/context/classification.ts'
import {ModelConstraintError} from '../machine/models/constraints.ts'
import {inputLimit} from '../machine/models/input.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {models} from '../composition/models.ts'
import {composeRoutines} from '../composition/native.ts'
import {parseRoutine} from '../native/parse.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {setup, limits, flush, modelRequest} from './helpers.ts'

// Independent reader of the documented presentation; it also catches cycles,
// invalid ranges and accidental interpretation of original marker-shaped data.
function expanded(presentation: any): Json {
  if (!presentation.presentation) return presentation
  const active = new Set<number>()
  const text = (index: number): string => {
    assert.ok(Number.isInteger(index) && index >= 0 && index < presentation.text.length && !active.has(index))
    active.add(index)
    const result = read(presentation.text[index])
    active.delete(index)
    assert.equal(typeof result, 'string')
    return result as string
  }
  const read = (value: any): Json => {
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(read)
    if (Object.keys(value).length === 1 && '$literal' in value) return value.$literal
    if (Object.keys(value).length === 1 && '$text' in value) {
      if (typeof value.$text === 'number') return text(value.$text)
      return value.$text.map((part: any) => {
        if (typeof part === 'string') return part
        // split, unlike the writer's regular expression, retains a final empty
        // entry; remove only that sentinel, preserving every newline byte.
        const source = text(part.at), rows = source.split('\n')
        const lines = rows.map((row, i) => row + (i < rows.length - 1 ? '\n' : ''))
        if (lines.at(-1) === '') lines.pop()
        const [start, end] = part.lines
        assert.ok(start >= 0 && end > start && end <= lines.length)
        return lines.slice(start, end).join('')
      }).join('')
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, read(item)]))
  }
  return read(presentation.value)
}

const observed = Array.from({length: 50}, (_, i) => `Observed row ${i}: Unicode \u{1f327} and exact \r\n`).join('')
const evidence = {goal: 'Verify the requested outcome, preserving every failure.', calls: Array.from({length: 12}, (_, i) => ({
  id: 'machine/call/' + i, owner: 'machine/independent/reviewer/with/long/identity',
  observation: `Page ${i}\n${observed}${i === 11 ? 'REQUIRED CHECK FAILED\n' : 'Check passed\n'}`,
}))}

test('shared context restores every original byte, final failure, type and marker-shaped object', () => {
  const input = {...evidence, literal: JSON.parse('{"$text":0}'), nested: {$literal: {$text: ['literal']}},
    adversarial: JSON.parse('{"__proto__":{"$text":1},"a/b~c":null}'), empty: '', zero: 0, boolean: false}
  const before = encode(input)
  const presented = shareText(input)
  assert.deepEqual(expanded(presented), input)
  assert.equal(encode(input), before, 'Presentation never rewrites the caller input')
  assert.ok(Buffer.byteLength(encode(presented)) < Buffer.byteLength(before) / 2)
  assert.match(encode(presented), /REQUIRED CHECK FAILED/)
})

test('classification prepares the complete shared state under the selected model capacity without inference', () => {
  const prepared: Json[] = []
  const model = {definition: {name: 'classify', description: 'Capacity witness'},
    prepare(input: any) {ModelConstraintError.check(inputLimit(input, 4000)); prepared.push(input); return input},
    async execute() {throw Error('Preparation must never dispatch inference')},
  }
  const questions = {done: {type: 'noul' as const, instructions: 'Are all required checks passing?'}}
  assert.throws(() => model.prepare({state: evidence, questions}), ModelConstraintError)
  const requests = classificationRequests(model, {state: evidence, questions}, {})
  assert.equal(requests.length, 1)
  assert.deepEqual(expanded((requests[0]!.args as any).state), evidence)
  assert.deepEqual(requests[0]!.questions, questions)
  assert.equal(prepared.length, 1)
})

test('fitting requests stay exact and irreducible state still refuses before partial review', () => {
  const model = {definition: {name: 'classify', description: 'Exact request witness'},
    prepare(input: any) {ModelConstraintError.check(inputLimit(input, 1000)); return input},
    async execute() {throw Error('No dispatch')},
  }
  const questions = {one: {type: 'noul' as const, instructions: 'First criterion'}, two: {type: 'noul' as const, instructions: 'Second criterion'}}
  const small = {state: {input: 'unchanged'}, questions}
  assert.deepEqual(classificationRequests(model, small, {})[0]!.args, small)
  assert.throws(() => classificationRequests(model, {state: 'x'.repeat(5000), questions}, {}), ModelConstraintError)
  let attempts = 0
  assert.throws(() => classificationRequests({...model, prepare() {attempts++; throw Error('Invalid schema')}}, small, {}), /Invalid schema/)
  assert.equal(attempts, 1)
})

test('bounded matching keeps unique text and large repetitive observations intact', () => {
  const values = Array.from({length: 160}, (_, i) => observed + `Unique terminal observation ${i}: ` + 'z'.repeat(i))
  const input = {values, ending: {status: 'failed', uncertainEffect: true}}
  assert.deepEqual(expanded(shareText(input)), input)
  const single = {input: 'z'.repeat(10000)}
  assert.equal(shareText(single), single)
})

test('native review retains its full input and exact shared request across restart without redispatch', async () => {
  let sent = 0
  const original = {...evidence, calls: Array.from({length: 80}, (_, i) => ({...evidence.calls[i % 12]!, id: 'call-' + i}))}
  const catalog = models([new OpenRouterComponent()], {openrouter: 'fixture'}, async (_url, init) => {
    sent++
    const request = JSON.parse(String(init?.body))
    assert.ok(request.state.presentation)
    assert.deepEqual((expanded(request.state) as any).input, original)
    return Response.json({model: 'typesafe/jev-1.13', answers: {accepted: {type: 'choice', choice: '0', confidence: 1,
      probabilities: {'0': 1, '1': 0}}}, usage: {input_tokens: 100, output_tokens: 0}})
  }, ['openrouter-jev'])
  const source = parseRoutine('---\nname: review\ndescription: Review complete evidence\nmodel: {select: {operation: classification}}\ninput: {type: object}\noutput: {type: object, properties: {accepted: {type: boolean}}, required: [accepted], additionalProperties: false}\n---\nAccept only if every required check passed.')
  const routine = composeRoutines([source], catalog, [], ['openrouter-jev']).routines[0]!
  const bindings = [...catalog.bindings, routine.binding]
  const first = await setup(bindings)
  const id = await first.control.start('review', original, routine.permissions, limits)
  for (let i = 0; i < 100 && !first.control.view(id).calls[0]?.outcome; i++) {await first.control.pump(); await flush()}
  const call = first.control.view(id).calls[0]!
  assert.equal(call.outcome?.status, 'completed', JSON.stringify(call.outcome))
  const accepted = await modelRequest(first.history, call.args!)
  assert.deepEqual(await first.control.value(first.control.view(id).input!), original)
  await first.control.close()
  const restored = await setup(bindings, new MemoryStore(await Array.fromAsync(first.store.read())), first.clock)
  try {
    assert.deepEqual(await restored.control.run(id), {status: 'completed', content: {accepted: false}})
    assert.deepEqual(await modelRequest(restored.history, call.args!), accepted)
    assert.equal(sent, 1)
  } finally {await restored.control.close()}
})
