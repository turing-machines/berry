import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {buildComposition} from '../native/build.ts'
import {compositionLoader} from '../composition/native.ts'
import {compose} from '../composition/compose.ts'
import {models} from '../composition/models.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import type {Source} from '../native/compile.ts'
import type {Binding} from '../machine/control/step.ts'

// A long task is a series of bounded invocations. This witness runs a two-position
// chain under a connection allowance of three calls: the first position spends
// its calls on a Tool and its own inference, the last call is an inference
// without tools that must return the final report, and the next position, with
// no call left, ends with a structured refusal that carries its exact input.
// The caller then has everything it needs to continue the same work.
const budget = () => ({calls: 128, steps: 256, concurrency: 4, deadline: Date.now() + 30000})
const source = (name: string, header: string, body: string): Source => ({path: name + '.md', content: `---\nname: ${name}\ndescription: Checkpoint witness.\n${header}\n---\n${body}`})
const answer = (content: string) => Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content}}], usage: {prompt_tokens: 10, completion_tokens: 5}})
const invoke = (name: string, args: unknown) => Response.json({choices: [{finish_reason: 'tool_calls', message: {role: 'assistant', content: '',
  tool_calls: [{id: 'wire-' + Math.random().toString(36).slice(2, 8), type: 'function', function: {name, arguments: JSON.stringify(args)}}]}}], usage: {prompt_tokens: 10, completion_tokens: 5}})

async function fixture(t: TestContext, respond: (body: any, index: number) => Response, grants = ['openrouter-deepseek-v4.1-flash'], tools: readonly Binding[] = []) {
  const directory = mkdtempSync(join(tmpdir(), 'berry-checkpoint-')), runtime = new JavaScript(), requests: any[] = []
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture'}, async (_url, init) => {
    const body = JSON.parse(String(init?.body)); requests.push(body)
    return respond(body, requests.length - 1)
  })
  grants = [...grants, ...tools.map(tool => tool.id)]
  const machine = await compose(join(directory, 'history.sqlite'), () => [...catalog.bindings, ...tools], 4, {load: compositionLoader(catalog, grants, runtime, new Map())})
  t.after(async () => {await machine.close(); await runtime.close(); rmSync(directory, {recursive: true, force: true})})
  return {machine, requests, grants}
}

test('an allowance ends at a checkpoint: the final call answers without tools and the next position returns its input', async t => {
  const f = await fixture(t, (body, index) => {
    const names: string[] = body.tools?.map((tool: any) => tool.function.name) ?? []
    if (body.tool_choice === 'none') names.length = 0
    const last = body.messages.at(-1)
    const budget = /"calls":(\d+)/.exec(body.messages.findLast((m: any) => typeof m.content === 'string' && m.content.startsWith('Execution budget'))?.content ?? '')?.[1]
    if (budget === '1') {
      // The definitions stay on the wire; the choice forbids calling them.
      assert.equal(body.tool_choice, 'none', 'The final call of the allowance offers no tool call')
      assert.match(last.content, /final call of the allowance/)
      return answer(JSON.stringify({report: 'checkpoint', step: index}))
    }
    if (names.includes('count')) return invoke('count', {n: index})
    return answer('unexpected ' + index)
  })
  const sources = [
    source('coordinator', 'language: javascript\ntools:\n  - work:\n      limits:\n        calls: 3\n        steps: 12\n        concurrency: 1\n        timeout: 20000',
      "export default async (input, t) => { try { return await t.work(input) } catch (error) { return {caught: error.message ?? String(error)} } }"),
    source('work', 'model:\n  select:\n    operation: generation\n    interaction: request\ntools: [count]\noutput:\n  type: object\n  properties:\n    report:\n      type: string\n    step:\n      type: integer\n  required: [report, step]\n  additionalProperties: false\nnext:\n  to: review\n  input:\n    report: $.output', 'Count once, then report.'),
    source('review', 'model:\n  select:\n    operation: generation\n    interaction: request\ninput:\n  type: object\n  properties:\n    report:\n      type: object\n  required: [report]\n  additionalProperties: false', 'Review the report.'),
    source('count', 'language: javascript\ninput:\n  type: object\n  properties:\n    n:\n      type: integer\n  required: [n]\n  additionalProperties: false', 'export default (input) => ({counted: input.n})'),
  ]
  const root = await f.machine.prepare(buildComposition(sources, 'coordinator'), f.grants)
  const id = await f.machine.invoke(root, 'coordinator', 'go', budget())
  const outcome = await f.machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const child = (await f.machine.details(f.machine.inspect(id).calls[0]!.childId!))
  assert.equal(child.limits.calls, 3)
  assert.equal(child.position?.target.definition.name, 'review')
  // Three calls: inference (count proposed), the count Tool, the final inference without tools.
  assert.deepEqual(child.calls.map(call => call.target?.definition.name), ['generate', 'count', 'generate'])
  assert.equal(child.outcome!.status, 'failed')
  assert.deepEqual(child.outcome!.content, {reason: 'Call allowance exhausted before inference', position: 'review',
    input: {report: {report: 'checkpoint', step: 1}}})
  assert.equal(f.requests.length, 2, 'The second position never reached the model')
})

// The live long-horizon trial ended a whole chain with "Program proposed an
// invalid transition: Shared call allowance exhausted" when the observer's
// final answer transferred to the classifier with no call left. A classifier
// position checkpoints like a generator: its exact input, no inference.
test('a classifier position with no call left ends at the checkpoint instead of an invalid transition', async t => {
  const f = await fixture(t, body => {
    assert.ok(!('questions' in body), 'The classifier never reached the model')
    return answer(JSON.stringify({report: 'done'}))
  }, ['openrouter-deepseek-v4.1-flash', 'openrouter-jev'])
  const sources = [
    source('coordinator', 'language: javascript\ntools:\n  - work:\n      limits:\n        calls: 1\n        steps: 12\n        concurrency: 1\n        timeout: 20000',
      'export default async (input, t) => { try { return await t.work(input) } catch (error) { return {caught: error.message ?? String(error)} } }'),
    source('work', 'model:\n  select:\n    operation: generation\n    interaction: request\noutput:\n  type: object\n  properties:\n    report:\n      type: string\n  required: [report]\n  additionalProperties: false\nnext:\n  to: decide\n  input:\n    report: $.output', 'Report.'),
    source('decide', 'model:\n  select:\n    operation: classification\ninput:\n  type: object\n  properties:\n    report:\n      type: object\n  required: [report]\n  additionalProperties: false\noutput:\n  type: object\n  properties:\n    decision:\n      type: string\n      enum: [accept, revise]\n  required: [decision]\n  additionalProperties: false', 'Decide whether the report is complete.'),
  ]
  const root = await f.machine.prepare(buildComposition(sources, 'coordinator'), f.grants)
  const id = await f.machine.invoke(root, 'coordinator', 'go', budget())
  const outcome = await f.machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const child = (await f.machine.details(f.machine.inspect(id).calls[0]!.childId!))
  assert.equal(child.position?.target.definition.name, 'decide')
  assert.deepEqual(child.calls.map(call => call.target?.definition.name), ['generate'])
  assert.equal(child.outcome!.status, 'failed')
  assert.deepEqual(child.outcome!.content, {reason: 'Call allowance exhausted before inference', position: 'decide', input: {report: {report: 'done'}}})
  assert.equal(f.requests.length, 1)
})

// A model may propose more calls than its allowance has left. Control would
// refuse the whole batch and end the position without a checkpoint; the
// routine runs the calls that fit, refuses the rest with their reason, and the
// final call still returns the answer.
test('a batch larger than the remaining allowance runs what fits and refuses the rest, then the final call answers', async t => {
  const f = await fixture(t, (body, index) => {
    const last = body.messages.at(-1)
    if (body.tool_choice === 'none') {
      const refused = body.messages.filter((m: any) => m.role === 'tool' && /Tool was not executed: this position's allowance has 3 call\(s\) left/.test(m.content))
      assert.equal(refused.length, 1, 'Exactly the third call was refused with its reason')
      return answer(JSON.stringify({report: 'bounded', step: index}))
    }
    assert.equal(last.role, 'user')
    return Response.json({choices: [{finish_reason: 'tool_calls', message: {role: 'assistant', content: '', tool_calls: [1, 2, 3].map(n =>
      ({id: 'wire-' + n, type: 'function', function: {name: 'count', arguments: JSON.stringify({n})}}))}}], usage: {prompt_tokens: 10, completion_tokens: 5}})
  })
  const sources = [
    source('coordinator', 'language: javascript\ntools:\n  - work:\n      limits:\n        calls: 4\n        steps: 12\n        concurrency: 2\n        timeout: 20000',
      'export default async (input, t) => t.work(input)'),
    source('work', 'model:\n  select:\n    operation: generation\n    interaction: request\ntools: [count]\noutput:\n  type: object\n  properties:\n    report:\n      type: string\n    step:\n      type: integer\n  required: [report, step]\n  additionalProperties: false', 'Count three times, then report.'),
    source('count', 'language: javascript\ninput:\n  type: object\n  properties:\n    n:\n      type: integer\n  required: [n]\n  additionalProperties: false', 'export default (input) => ({counted: input.n})'),
  ]
  const root = await f.machine.prepare(buildComposition(sources, 'coordinator'), f.grants)
  const id = await f.machine.invoke(root, 'coordinator', 'go', budget())
  const outcome = await f.machine.run(id)
  assert.deepEqual(outcome, {status: 'completed', content: {report: 'bounded', step: 1}}, JSON.stringify(outcome))
  const child = f.machine.inspect(f.machine.inspect(id).calls[0]!.childId!)
  assert.deepEqual(child.calls.map(call => call.target?.definition.name), ['generate', 'count', 'count', 'generate'])
  assert.equal(f.requests.length, 2)
})

// A chain continued from its classifier must still reach a position that
// publishes: a classifier may declare an output port, so the invocation it
// starts is port-compatible with every position of the chain. Without it the
// transfer failed as "Transfer requires compatible invocation ports".
test('a chain started at a classifier with an output port transfers to a publishing position', async t => {
  const f = await fixture(t, body => {
    if ('questions' in body) {
      const questions = body.questions as Record<string, {criteria: Record<string, string>}>
      return Response.json({model: body.model, answers: Object.fromEntries(Object.entries(questions).map(([name, question]) =>
        [name, {type: 'choice', choice: 'revise', confidence: 1, probabilities: Object.fromEntries(Object.keys(question.criteria).map(label => [label, label === 'revise' ? 1 : 0]))}])),
        usage: {input_tokens: 10, output_tokens: 1}})
    }
    return answer(JSON.stringify({report: 'revised'}))
  }, ['openrouter-deepseek-v4.1-flash', 'openrouter-jev'])
  const port = 'port:\n  input: false\n  output: true\n  limits:\n    messages: 64\n    bytes: 65536\n    pending: 4\n'
  const sources = [
    source('coordinator', 'language: javascript\ntools:\n  - decide:\n      output: true\n' + port, 'export default async (input, t) => t.decide(input)'),
    source('decide', 'model:\n  select:\n    operation: classification\ninput:\n  type: object\n  properties:\n    report:\n      type: string\n  required: [report]\n  additionalProperties: false\n' + port
      + 'output:\n  type: object\n  properties:\n    decision:\n      type: string\n      enum: [accept, revise]\n  required: [decision]\n  additionalProperties: false\nnext:\n  select: $.output.decision\n  cases:\n    revise: work\n  input: $.input', 'Decide whether the report is complete.'),
    source('work', 'model:\n  select:\n    operation: generation\n    interaction: request\ninput:\n  type: object\n' + port + 'output:\n  type: object\n  properties:\n    report:\n      type: string\n  required: [report]\n  additionalProperties: false', 'Revise the report.'),
  ]
  const root = await f.machine.prepare(buildComposition(sources, 'coordinator'), f.grants)
  const id = await f.machine.invoke(root, 'coordinator', {report: 'draft'}, budget())
  const outcome = await f.machine.run(id)
  assert.deepEqual(outcome, {status: 'completed', content: {report: 'revised'}}, JSON.stringify(outcome))
  const chain = f.machine.inspect(f.machine.inspect(id).calls[0]!.childId!)
  assert.equal(chain.target.definition.name, 'decide')
  assert.equal(chain.position?.target.definition.name, 'work')
})

// A transfer to a Tool is itself a call. A live chain decided "accepted" with
// its last call and then failed at install_agent with "Shared call allowance
// exhausted", losing the decision. A position whose transfer may name a Tool
// keeps one call for it and checkpoints before deciding.
test('a position keeps a call for a transfer to a Tool and checkpoints before deciding without one', async t => {
  let counted = 0
  const count: Binding = {id: 'count', version: '1', tool: {definition: {name: 'count', description: 'Count', input: {type: 'object', properties: {n: {type: 'integer'}}, required: ['n'], additionalProperties: false}},
    async execute() { counted++; return {isError: false, content: 'counted'} }}}
  const f = await fixture(t, body => {
    assert.ok(!('questions' in body), 'The classifier never decided with no call left for its transfer')
    return answer('unexpected')
  }, ['openrouter-deepseek-v4.1-flash', 'openrouter-jev'], [count])
  const sources = [
    source('coordinator', 'language: javascript\ntools:\n  - decide:\n      limits:\n        calls: 1\n        steps: 12\n        concurrency: 1\n        timeout: 20000',
      'export default async (input, t) => { try { return await t.decide(input) } catch (error) { return error.outcome } }'),
    source('decide', 'model:\n  select:\n    operation: classification\ninput:\n  type: object\noutput:\n  type: object\n  properties:\n    decision:\n      type: string\n      enum: [accept, revise]\n  required: [decision]\n  additionalProperties: false\nnext:\n  select: $.output.decision\n  cases:\n    accept: count\n  input: $.input', 'Decide.'),
  ]
  const root = await f.machine.prepare(buildComposition(sources, 'coordinator', [], ['count']), f.grants)
  const id = await f.machine.invoke(root, 'coordinator', {n: 1}, budget())
  const outcome = await f.machine.run(id)
  assert.deepEqual(outcome, {status: 'completed', content: {status: 'failed', content: {reason: 'Call allowance exhausted before inference', position: 'decide', input: {n: 1}}}}, JSON.stringify(outcome))
  assert.equal(f.requests.length, 0)
  assert.equal(counted, 0)
})

// With one call left a position that offers tools could only answer blind. A
// live observer did exactly that, reporting every requirement unobserved, and
// the decision had to send the same candidate back. The position checkpoints
// before its first inference instead; a position without tools still answers.
test('a tool-using position with one call left checkpoints before its first inference; one without tools answers', async t => {
  const f = await fixture(t, body => {
    assert.ok(!body.tools?.length, 'The tool-using position never asked the model')
    return answer('Answered without tools.')
  })
  const sources = [
    source('coordinator', 'language: javascript\ntools:\n  - work:\n      limits:\n        calls: 1\n        steps: 12\n        concurrency: 1\n        timeout: 20000\n  - plain:\n      limits:\n        calls: 1\n        steps: 12\n        concurrency: 1\n        timeout: 20000',
      'export default async (input, t) => { const out = {}; for (const name of ["work", "plain"]) { try { out[name] = await t[name](input) } catch (error) { out[name] = error.outcome } } return out }'),
    source('work', 'model:\n  select:\n    operation: generation\n    interaction: request\ntools: [count]', 'Count, then report.'),
    source('plain', 'model:\n  select:\n    operation: generation\n    interaction: request', 'Answer.'),
    source('count', 'language: javascript\ninput:\n  type: object\n  properties:\n    n:\n      type: integer\n  required: [n]\n  additionalProperties: false', 'export default (input) => ({counted: input.n})'),
  ]
  const root = await f.machine.prepare(buildComposition(sources, 'coordinator'), f.grants)
  const id = await f.machine.invoke(root, 'coordinator', 'go', budget())
  const outcome = await f.machine.run(id)
  assert.deepEqual(outcome, {status: 'completed', content: {
    work: {status: 'failed', content: {reason: 'Call allowance exhausted before inference', position: 'work', input: 'go'}},
    plain: 'Answered without tools.'}}, JSON.stringify(outcome))
  assert.equal(f.requests.length, 1)
})
