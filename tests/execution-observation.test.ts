import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {compose} from '../composition/compose.ts'
import {developmentAccess} from '../composition/development.ts'
import {Development} from '../composition/development.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import {JavaScript} from '../adapters/code/javascript.ts'

test('an owner observes only its own child subtree, with paginated actual Tool evidence', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-execution-observation-'))
  const definition = (name: string) => ({name, description: 'Execution observation witness', input: {}, output: {}})
  const bindings: Binding[] = [
    {id: 'echo', version: '1', tool: {definition: definition('echo'), execute: async args => ({isError: false, content: args as Json})}},
    {id: 'generate', version: '1', tool: {definition: definition('generate'), execute: async args => ({isError: false, content: args as Json})}},
    ...['worker', 'leaf'].map((name): Binding => ({id: name, version: '1', definition: definition(name), step: ({state, input, results, calls}) => {
      if (state === null) return {state: true, consume: [], calls: [
        ...(name === 'leaf' ? [{target: 'generate', args: 'private transport '.repeat(65536)}] : []),
        {target: name === 'worker' ? 'leaf' : 'echo', args: input!},
      ]}
      return {state, consume: results.map(result => result.id), calls: [],
        ...(calls.every(call => call.outcome) ? {result: calls.at(-1)!.outcome!} : {})}
    }})),
    {id: 'owner', version: '1', definition: definition('owner'), step: ({state, calls, results}) => {
      const consume = results.map(result => result.id)
      if (state === null) return {state: 'children', consume, calls: [{target: 'worker', args: 'owned'}, {target: 'worker', args: 'sibling'}]}
      if (state === 'children') {
        if (calls.some(call => !call.outcome)) return {state, consume, calls: []}
        return {state: 'observed', consume, calls: [{target: 'inspect_agent', args: {target: calls[0]!.childId!}}]}
      }
      return {state, consume, calls: [], result: results[0]!.outcome}
    }},
    {id: 'unrelated', version: '1', definition: definition('unrelated'), step: ({state, input, results}) => state === null
      ? {state: true, consume: [], calls: [{target: 'inspect_agent', args: {target: input!}}]}
      : {state, consume: results.map(result => result.id), calls: [], result: results[0]!.outcome}},
  ]
  const machine = await compose(join(directory, 'machine.sqlite'), machine => [...bindings,
    ...new Development(developmentAccess(machine), [], {calls: 32, steps: 64, concurrency: 4, timeout: 30000}, new SystemClock()).bindings], 4)
  t.after(async () => {await machine.close(); rmSync(directory, {recursive: true, force: true})})
  const permissions = ['worker', 'leaf', 'echo', 'generate', 'inspect_agent'], budget = {calls: 32, steps: 64, concurrency: 4, deadline: Date.now() + 30000}
  const id = await machine.start('owner', null, permissions, budget)
  const result = await machine.run(id)
  assert.equal(result.status, 'completed')
  const child = machine.inspect(id).calls[0]!.childId!
  const observed = result.content as {executionId: string; calls: {name: string; args: Json; outcome: Json}[]}
  assert.equal(observed.executionId, child)
  assert.deepEqual(observed.calls.map(call => call.name), ['leaf', 'generate', 'echo'])
  assert.ok(observed.calls.filter(call => call.name !== 'generate').every(call => call.args === 'owned'))
  assert.deepEqual(observed.calls[2]!.outcome, {status: 'completed', content: 'owned'})
  assert.ok(JSON.stringify(observed).length < 4000, 'Inference transport must be excluded before a coordinator receives its input')
  assert.equal('args' in observed.calls[1]!, false)
  assert.equal('outcome' in observed.calls[1]!, false)
  assert.equal(JSON.stringify(observed).includes('sibling'), false)
  const options = {signal: new AbortController().signal, limit: 1}
  const first = await machine.queries.observe(child, options)
  assert.equal(first.more, true)
  const last = await machine.queries.observe(child, {...options, after: first.cursor + 1})
  assert.equal(last.more, false)
  assert.equal(last.calls[0]!.name, 'echo')
  assert.equal('args' in last.calls[0]!, false, 'Default activity observation excludes Tool request bodies')
  assert.equal('outcome' in last.calls[0]!, false)
  const excluded = await machine.queries.observe(child, {...options, details: {exclude: ['echo']}, after: first.cursor + 1})
  assert.equal('args' in excluded.calls[0]!, false)
  assert.equal('outcome' in excluded.calls[0]!, false)
  const stranger = await machine.start('unrelated', child, permissions, budget)
  const rejected = await machine.run(stranger)
  assert.equal(rejected.status, 'failed')
  assert.match(JSON.stringify(rejected.content), /not an owned child/)
  assert.match(JSON.stringify(rejected.content), /provenance, not inspection authority/)
})

test('child inspection preserves full authoring evidence and shares the invocation media projection', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-media-inspection-'))
  const runtime = new JavaScript()
  const raw = Buffer.alloc(800000, 7).toString('base64')
  const revision = 'source revision'.repeat(30000)
  const definition = (name: string) => ({name, description: 'Media inspection witness', input: {}, output: {}})
  const bindings: Binding[] = [
    {id: 'read_media_file', version: '1', tool: {definition: definition('read_media_file'), execute: async () => ({isError: false,
      content: {parts: [{text: 'Actual test photograph'}, {mediaType: 'image/jpeg', raw}]}})}},
    {id: 'write_file', version: '1', tool: {definition: definition('write_file'), execute: async () => ({isError: false, content: 'written'})}},
    {id: 'read_text_file', version: '1', tool: {definition: definition('read_text_file'), execute: async () => ({isError: false, content: {text: revision, version: 'exact-revision'}})}},
    {id: 'browser_snapshot', version: '1', tool: {definition: definition('browser_snapshot'), execute: async () => ({isError: false,
      content: {parts: [{text: '### Snapshot\nDiary saved; 95 kcal'}]}})}},
    {id: 'builder', version: '1', definition: definition('builder'), step: ({state, results, calls}) => state === null
      ? {state: true, consume: [], calls: [{target: 'read_media_file', args: null}, {target: 'write_file', args: revision}, {target: 'browser_snapshot', args: null}, {target: 'read_text_file', args: {path: 'record.json'}}]}
      : {state, consume: results.map(result => result.id), calls: [],
        ...(calls.every(call => call.outcome) ? {result: {status: 'completed', content: 'built'}} : {})}},
    {id: 'coordinator', version: runtime.version, definition: definition('coordinator'), step: runtime.compile(`
      export default async function(input, tools, context) { const call = tools.builder(null); await call; return tools.inspect_agent({target: (await context.receipt(call)).executionId, evidence: input}) }`, {tools:['builder','inspect_agent']})},
  ]
  const machine = await compose(join(directory, 'machine.sqlite'), machine => [...bindings,
    ...new Development(developmentAccess(machine), [], {calls: 32, steps: 64, concurrency: 4, timeout: 30000}, new SystemClock()).bindings], 4)
  t.after(async () => {await machine.close(); await runtime.close(); rmSync(directory, {recursive: true, force: true})})
  const grants = ['builder', 'read_media_file', 'read_text_file', 'write_file', 'browser_snapshot', 'inspect_agent']
  const id = await machine.start('coordinator', true, grants,
    {calls: 32, steps: 64, concurrency: 4, deadline: Date.now() + 30000})
  const result = await machine.run(id)
  assert.equal(result.status, 'completed', JSON.stringify(result.content))
  assert.ok(JSON.stringify(result.content).length < revision.length * 2 + 6000)
  assert.match(JSON.stringify(result.content), /800000/)
  assert.match(JSON.stringify(result.content), /not a recognition result/)
  assert.match(JSON.stringify(result.content), /Diary saved; 95 kcal/)
  const calls = (result.content as any).calls
  assert.equal(calls.find((call: any) => call.name === 'write_file').args, revision)
  const read = calls.find((call: any) => call.name === 'read_text_file')
  assert.deepEqual(read.args, {path: 'record.json'})
  assert.deepEqual(read.outcome, {status: 'completed', content: {text: revision, version: 'exact-revision'}})
  const child = machine.inspect(machine.inspect(id).calls[0]!.childId!)
  assert.equal((child.calls[0]!.outcome!.content as {parts: {raw?: string}[]}).parts[1]!.raw, raw)
  const exactId = await machine.start('coordinator', false, grants,
    {calls: 32, steps: 64, concurrency: 4, deadline: Date.now() + 30000})
  const exact = await machine.run(exactId)
  assert.equal(exact.status, 'completed', JSON.stringify(exact.content).slice(0,300))
  assert.equal((exact.content as any).calls[0].outcome.content.parts[1].raw, raw, 'evidence:false has the same meaning for a child and a prepared invocation')
})
