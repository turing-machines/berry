import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {httpMCP, operation, payload} from './fixtures/mcp.ts'
import {higgsfieldJobs} from '../components/higgsfield/jobs.ts'
import {readContent} from '../machine/ports/content.ts'
import {buildComposition} from '../native/build.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {loadComposition} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {ControlledGeneration} from './fixtures/model-resource.ts'
import type {GenerationInput} from '../machine/models/generation.ts'
import {limits, setup} from './helpers.ts'

const job = 'ab583566-3258-4a32-bd88-a0937544f770'
async function peer(t: TestContext, terminal = 'completed') {
  const f = await httpMCP(t, {binding: higgsfieldJobs, readOnly: ['jobs_wait']})
  f.setTools(['generate_video', 'jobs_wait'].map(name => ({name, description: name,
    inputSchema: {type: 'object', additionalProperties: true}})))
  await f.mcp.refresh('remote')
  let polls = 0, quotations = 0, submitted = 0, held = false
  const release = Promise.withResolvers<void>(), observing = Promise.withResolvers<void>()
  t.after(() => release.resolve())
  f.intercept((message, response) => {
    if (message.method !== 'tools/call') return false
    const args = message.params.arguments
    const data = message.params.name === 'generate_video'
      ? args.params?.get_cost ? (quotations++, {cost: {credits_exact: 10}})
        : (submitted++, {results: [{id: job, model: 'kling3_0', status: 'pending', type: 'video'}]})
      : {jobs: [{index: 0, job_id: job, model: 'kling3_0', status: ++polls < 10 ? 'in_progress' : terminal,
        type: polls < 10 ? 'image' : 'video', ...(polls >= 10 && terminal === 'completed' ? {result_url: 'https://example.invalid/original.mp4'} : {})}], all_terminal: polls >= 10}
    if (message.params.name === 'jobs_wait') {
      assert.deepEqual(args.jobs, [{index: 0, job_id: job}]); observing.resolve()
    }
    const respond = () => response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id,
      result: {structuredContent: data, content: [{type: 'text', text: JSON.stringify(data)}]}}))
    if (held && message.params.name === 'jobs_wait') void release.promise.then(respond); else respond()
    return true
  })
  return {f, observing: observing.promise, get polls() {return polls}, get submissions() {return submitted}, get quotations() {return quotations},
    hold() {held = true}, release() {held = false; release.resolve()}}
}

test('real pending/job result shapes complete inside one business call and two model requests', {timeout: 30000}, async t => {
  const p = await peer(t), requests: GenerationInput[] = []
  p.hold()
  const models = new ModelCatalog([new ControlledGeneration({connection: 'model', version: '1', provider: 'controlled', id: 'direct',
    operation: 'generation', interaction: 'request', tools: true, structured_output: true, input_modalities: ['text'], output_modalities: ['text'],
    context_length: 32000, max_output_tokens: 1000, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
    defaults: {max_output_tokens: 500}, pricing: null, source: 'Original Higgsfield trace shapes', observed_at: '2026-10-13'}, {
    definition: {name: 'generate', description: 'Controlled decision'}, prepare: input => input,
    execute: async value => {
      const input = value as GenerationInput; requests.push(input)
      assert.equal(input.tools.some(tool => tool.name === 'load_tool'), false)
      return {isError: false, content: {status: requests.length === 1 ? 'tool_calls' : 'completed', text: requests.length === 1 ? '' : 'Completed',
        calls: requests.length === 1 ? [{id: 'video', name: 'generate_video', args: {params: {model: 'kling3_0'}}}] : [], continuation: null, usage: {}, metadata: null}}
    },
  })])
  const bytes = buildComposition([{path: 'main.md', content: '---\nname: main\ndescription: Generate the requested video\nmodel: {select: {operation: generation}}\nport: {input: false, output: true, limits: {messages: 32, bytes: 1048576, pending: 4}}\n---\nUse the offered generation Tool.'}], 'main')
  const {root, memory} = importBundle(bytes)
  const prepared = loadComposition(id => memory.get(id), root, models, [p.f.binding], ['model', 'resource'])
  const {control, history} = await setup([p.f.binding, ...prepared.bindings])
  t.after(() => control.close())
  await history.admit(bytes)
  for (const capture of prepared.captures!) await history.retain(capture)
  const entry = prepared.exports[0]!, id = await control.start(entry.target, 'A test video', entry.permissions, {...limits, steps: 80})
  const running = control.run(id)
  await p.observing
  assert.equal(p.submissions, 1)
  assert.equal(requests.length, 1, 'No inference while the external call is pending')
  p.release()
  assert.deepEqual(await running, {status: 'completed', content: 'Completed'})
  assert.equal(requests.length, 2)
  assert.equal(p.polls, 10)
  assert.equal(p.submissions, 1)
  const view = (await control.details(id))
  assert.deepEqual(view.calls.map(call => call.target!.definition.name), ['generate', 'generate_video', 'generate'])
  const result = view.calls[1]!.outcome!
  assert.deepEqual(readContent(result.content)!.parts.filter(part => 'url' in part), [{url: 'https://example.invalid/original.mp4', mediaType: 'video/mp4'}])
  assert.equal(view.ports[view.calls[1]!.id]!.records.length, 1, 'The business call delivers one native attachment')
})

for (const status of ['completed', 'failed']) test(`job ${status} survives recovery without a new submission or model polling`, async t => {
  const p = await peer(t, status), selected = operation(p.f.binding, 'generate_video'), call = {id: 'original-business-call', signal: t.signal}
  const first = await selected.tool.execute({params: {}}, call)
  assert.equal(first.isError, status !== 'completed')
  assert.equal(payload(first).jobs[0].job_id, job)
  await p.f.reopen()
  const recovered = await operation(p.f.binding, 'generate_video').tool.recover!({params: {}}, call)
  assert.deepEqual(recovered, first)
  assert.equal(p.submissions, 1)
  assert.equal(p.polls, 10, 'Recovery reads retained observation receipts')
})

test('a quotation has no generation or job polling and duplicate structured text is projected once', async t => {
  const p = await peer(t)
  const result = await operation(p.f.binding, 'generate_video').tool.execute({params: {get_cost: true}}, {id: 'quote', signal: t.signal})
  assert.deepEqual(result.content, {parts: [{text: '{"cost":{"credits_exact":10}}'}]})
  assert.equal(p.quotations, 1); assert.equal(p.submissions, 0); assert.equal(p.polls, 0)
})

test('cancelling local observation retains the original job and recovery observes it without regenerating', {timeout: 30000}, async t => {
  const p = await peer(t), controller = new AbortController()
  p.hold()
  const work = operation(p.f.binding, 'generate_video').tool.execute({params: {}}, {id: 'cancelled-observation', signal: controller.signal})
  const failed = assert.rejects(work)
  await p.observing
  assert.equal(p.submissions, 1); assert.equal(p.polls, 1)
  controller.abort(); await failed; p.release()
  await p.f.reopen()
  const result = await operation(p.f.binding, 'generate_video').tool.recover!({params: {}}, {id: 'cancelled-observation', signal: t.signal})
  assert.equal(result?.isError, false)
  assert.equal(p.submissions, 1)
  assert.equal(payload(result!).jobs[0].job_id, job)
})

test('an uncertain submission is never replayed during recovery', async t => {
  const p = await peer(t)
  p.f.intercept((message, response) => {
    if (message.method !== 'tools/call') return false
    response.destroy(); return true
  })
  const call = {id: 'lost-submission', signal: t.signal}
  await assert.rejects(operation(p.f.binding, 'generate_video').tool.execute({params: {}}, call), /effects may have occurred|uncertain/i)
  await p.f.reopen()
  await assert.rejects(operation(p.f.binding, 'generate_video').tool.recover!({params: {}}, call), /effects may have occurred|uncertain/i)
  assert.equal(p.f.observed.effects, 1)
})
