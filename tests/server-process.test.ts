import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { token } from './fixtures/server-bindings.ts'
import { HostComponents } from '../composition/components.ts'
import { buildAssembly, openAssembly } from '../composition/assembly.ts'
import {MachinePermissions} from '../machine/permissions.ts'

async function launch(t: TestContext, args: string[], environment: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...environment } })
  let out = '', err = ''
  const exited = once(child, 'exit')
  const closed = once(child, 'close')
  const diagnostic = () => ({program: args[0], pid: child.pid, exitCode: child.exitCode, signal: child.signalCode, stderr: err.slice(-4096)})
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    await closed
    t.diagnostic(JSON.stringify(diagnostic()))
  })
  child.stderr.on('data', data => { err += data })
  const ready = new Promise<{ url: string; machineId: string; executionId?: string }>((resolve, reject) => {
    child.stdout.on('data', data => {
      out += data
      let newline: number
      while ((newline = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, newline)
        out = out.slice(newline + 1)
        try {
          const address = JSON.parse(line)
          // These execution/recovery checks require admitted startup work.
          // The earlier readable phase independently admits History/UI reads.
          if (address.phase !== 'readable') resolve(address)
        } catch (error) { reject(error) }
      }
    })
    child.once('error', reject)
    child.once('close', (code, signal) => reject(new Error(err || `Server exited before listening (code=${code}, signal=${signal ?? 'none'})`)))
  })
  const timeout = AbortSignal.any([t.signal, AbortSignal.timeout(30_000)])
  const address = await Promise.race([ready, new Promise<never>((_, reject) => {
    timeout.addEventListener('abort', () => reject(new Error('Server startup timed out')), { once: true })
  })])
  const request = async (path: string, body?: unknown) => {
    const response = await fetch(address.url + path, { method: body === undefined ? 'GET' : 'POST',
      signal: AbortSignal.timeout(5000), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    assert.ok(response.ok, `HTTP ${response.status}: ${await (!response.ok ? response.text() : Promise.resolve(''))}`)
    return response.json() as Promise<any>
  }
  const observe = async (id: string, until: (page: any) => boolean, after = 0) => {
    // This stream spans the whole interaction, including model and file calls.
    // It is a restart/receipt witness, not a five-second response-time check.
    const response = await fetch(`${address.url}/ports/${encodeURIComponent(id)}/events?after=${after}`, {
      headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.any([t.signal, AbortSignal.timeout(30_000)]),
    })
    let buffer = '', last: unknown
    const decoder = new TextDecoder()
    for await (const chunk of response.body!) {
      buffer += decoder.decode(chunk, { stream: true })
      let index: number
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const page = JSON.parse(block.split('\n').find(line => line.startsWith('data: '))!.slice(6))
        last = page
        if (until(page)) return page
      }
    }
    throw new Error(`Server closed before expected observation: ${JSON.stringify(last)}`)
  }
  return { ...address, child, exited, request, observe, diagnostic }
}

function workspace(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'berry-server-process-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const state = join(directory, 'machine.sqlite'), effects = join(directory, 'effects.txt')
  const recorded = () => {
    const db = new DatabaseSync(state, { readOnly: true })
    try {
      return db.prepare('SELECT envelope FROM commits ORDER BY sequence').all()
        .flatMap(row => JSON.parse(row.envelope as string).commit.events) as Record<string, any>[]
    } finally { db.close() }
  }
  return { directory, state, effects, recorded }
}

test('HTTP receipts and native questions survive SIGKILL; reopening accepts one answer without repeating the question', async t => {
  const w = workspace(t)
  const args = ['tests/fixtures/server-process.ts', w.state, 'native', w.effects]
  const first = await launch(t, args)
  const receipt = await first.request('/sessions', { requestId: 'durable-start', input: {} })
  await first.observe(receipt.executionId, page => page.cursor === 2)
  first.child.kill('SIGKILL')
  await first.exited
  const second = await launch(t, args)
  assert.equal(second.machineId, first.machineId)
  assert.deepEqual(await second.request('/sessions', { requestId: 'durable-start', input: {} }), receipt)
  const encoded = encodeURIComponent(receipt.executionId)
  const answer = { messages: [{ id: 'answer', content: { format: 'JSON' } }] }
  assert.deepEqual(await second.request(`/ports/${encoded}/messages`, answer), { sequences: [3] })
  const completed = await second.observe(receipt.executionId, page => page.outcome !== null)
  assert.deepEqual(completed.outcome, { status: 'completed', content: [{ format: 'JSON' }] })
  assert.equal(completed.cursor, 4)
  second.child.kill('SIGTERM')
  assert.equal((await second.exited)[0], 0)
  const events = w.recorded()
  assert.equal(events.filter(event => event.type === 'execution.started').length, 1)
  assert.equal(events.filter(event => event.type === 'port.message').length, 4)
  assert.equal(events.filter(event => event.type === 'execution.stepped' && event.consumeMessages?.includes('answer')).length, 1)
})

test('HTTP process death after an external effect restores unknown and never repeats that effect', async t => {
  const w = workspace(t)
  const args = ['tests/fixtures/server-process.ts', w.state, 'external', w.effects]
  const first = await launch(t, args)
  const receipt = await first.request('/sessions', { requestId: 'external-start' })
  await first.observe(receipt.executionId, page => page.cursor === 1)
  first.child.kill('SIGKILL')
  await first.exited
  const second = await launch(t, args)
  const result = await second.observe(receipt.executionId, page => page.outcome !== null)
  assert.equal(result.outcome.status, 'unknown')
  assert.deepEqual(await second.request('/sessions', { requestId: 'external-start' }), receipt)
  second.child.kill('SIGTERM')
  await second.exited
  assert.equal(readFileSync(w.effects, 'utf8').trim().split('\n').length, 1)
  const events = w.recorded()
  assert.equal(events.filter(event => event.type === 'call.dispatched').length, 1)
  assert.equal(events.filter(event => event.type === 'call.completed').length, 1)
})

test('the composition entrypoint serves a built bundle after source removal without model credentials', async t => {
  const w = workspace(t)
  const assembly = join(w.directory, 'assembly.yaml')
  const source = join(w.directory, 'report')
  mkdirSync(source)
  writeFileSync(join(source, 'package.yaml'), "kind: agent\nname: test/report\nversion: \"1\"\ntitle: Word Report\ndescription: Count the words in supplied text.\nentry: count_report\n")
  writeFileSync(join(source,'word-count.md'),readFileSync('bundles/text/count/word-count.md','utf8'))
  writeFileSync(join(source, 'count_report.md'), `---
name: count_report
description: Call the word counter and format its result.
language: javascript
input: {type: string}
output: {type: string}
tools: [word-count]
---
export default async function(input, tools) { return 'Words: ' + await tools['word-count'](input) }`)
  writeFileSync(assembly, 'capabilities: []\npackages: {test/report: {version: "1", source: ./report/package.yaml}}\nentry: test/report\npermissions: []\nlimits:\n  calls: 4\n  steps: 8\n  concurrency: 2\n  timeout: 10000\n')
  const bundle = join(w.directory, 'startup.bundle')
  writeFileSync(bundle, await buildAssembly(assembly))
  unlinkSync(assembly)
  rmSync(source, {recursive: true})
  const host = await launch(t, [resolve('composition/serve.ts'), w.state, '--bundle', bundle], {
    BERRY_SERVER_TOKEN: token, BERRY_SERVER_PORT: '0', OPENROUTER_API_KEY: '', ANTHROPIC_API_KEY: '',
  })
  const started = await host.request('/sessions', { requestId: 'code', input: 'one two three' })
  const until = Date.now() + 5000
  let view: any
  do {
    view = await host.request('/executions/' + encodeURIComponent(started.executionId))
    if (view.outcome) break
    await new Promise(resolve => setTimeout(resolve, 20))
  } while (Date.now() < until)
  assert.equal(view.outcome?.status, 'completed')
  assert.equal(view.outcome.content, 'Words: 3')
  host.child.kill('SIGTERM')
  assert.equal((await host.exited)[0], 0)
})

test('a built server bundle binds the explicit workspace after its sources are removed', async t => {
  const w = workspace(t), selected = join(w.directory, 'selected'), source = join(w.directory, 'reader')
  mkdirSync(selected); mkdirSync(source)
  writeFileSync(join(selected, 'fixture.txt'), 'The explicitly selected workspace')
  writeFileSync(join(source, 'package.yaml'), 'kind: agent\nname: test/reader\nversion: "1"\ntitle: Workspace reader\ndescription: Read the selected workspace.\nentry: read_selected\n')
  writeFileSync(join(source, 'read_selected.md'), `---
name: read_selected
description: Read one file from the configured workspace.
language: javascript
input: {type: string}
output: {type: string}
tools: [computer.read_text]
---
export default async function(input, tools) { return (await tools['computer.read_text']({path: input})).content }`)
  const assembly = join(w.directory, 'assembly.yaml'), bundle = join(w.directory, 'startup.bundle')
  writeFileSync(assembly, 'capabilities: [computer.read_text]\npackages:\n  berry/local-computer: {version: "3"}\n  test/reader: {version: "1", source: ./reader/package.yaml}\nentry: test/reader\npermissions: [computer.read_text]\nlimits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}\n')
  writeFileSync(bundle, await buildAssembly(assembly))
  unlinkSync(assembly); rmSync(source, {recursive: true})
  const host = await launch(t, [resolve('composition/serve.ts'), w.state, '--bundle', bundle, selected], {
    BERRY_SERVER_TOKEN: token, BERRY_SERVER_PORT: '0', OPENROUTER_API_KEY: '', ANTHROPIC_API_KEY: '',
  })
  const started = await host.request('/sessions', {requestId: 'selected-workspace', input: 'fixture.txt'})
  let view: any
  const until = Date.now() + 5000
  do {
    view = await host.request('/executions/' + encodeURIComponent(started.executionId))
    if (view.outcome) break
    await new Promise(resolve => setTimeout(resolve, 20))
  } while (Date.now() < until)
  assert.equal(view.outcome?.status, 'completed')
  assert.equal(view.outcome.content, 'The explicitly selected workspace')
  host.child.kill('SIGTERM')
  assert.equal((await host.exited)[0], 0)
})

test('server startup refuses an explicit ceiling change incompatible with an active host Step before listening or advancing the journal', async t => {
  const w = workspace(t)
  const installed = await new HostComponents().open()
  const declaration=join(w.directory,'initial.yaml')
  writeFileSync(declaration,'capabilities: [machine.ui.call, machine.state.read]\nentry: null\npermissions: [machine.state.read]\nlimits: {calls: 8, steps: 16, concurrency: 2, timeout: 10000}\n')
  const {machine} = await openAssembly(w.state, await buildAssembly(declaration), installed, {}, fetch)
  await machine.start('machine.ui.call', {target:machine.targets.find(item=>item.id==='machine.state.read')!,value:{key:'fixture'}}, ['machine.state.read'],
    { calls: 8, steps: 16, concurrency: 2, deadline: Date.now() + 10000 })
  const authority = new MachinePermissions(machine.state!)
  await authority.select((await authority.read()).version, [])
  await machine.close()
  await installed.close()
  const before = w.recorded()
  const changed = join(w.directory, 'changed.yaml')
  writeFileSync(changed, 'capabilities: [machine.ui.call, machine.state.read]\nentry: null\npermissions: []\nlimits: {calls: 8, steps: 16, concurrency: 2, timeout: 10000}\n')
  await assert.rejects(launch(t, ['composition/serve.ts', w.state, changed], {
    BERRY_SERVER_TOKEN: token, BERRY_SERVER_PORT: '0',
  }), /"errorCode":"BERRY_PERMISSION_REVOKED"/)
  assert.deepEqual(w.recorded(), before)
})

test('changed distribution defaults cannot revoke saved authority or prevent an admitted host Step from completing', async t => {
  const w = workspace(t), installed = await new HostComponents().open()
  const declaration=join(w.directory,'initial.yaml')
  writeFileSync(declaration,'capabilities: [machine.ui.call, machine.state.read]\nentry: null\npermissions: [machine.state.read]\nlimits: {calls: 8, steps: 16, concurrency: 2, timeout: 10000}\n')
  const {machine} = await openAssembly(w.state, await buildAssembly(declaration), installed, {}, fetch)
  // This checks retained authority through restart, not host startup latency.
  // The finite operation deadline also bounds observation under the shared guard.
  const deadline = Date.now() + 30000
  const execution = await machine.start('machine.ui.call', {target:machine.targets.find(item=>item.id==='machine.state.read')!,value:{key:'fixture'}}, ['machine.state.read'],
    {calls: 8, steps: 16, concurrency: 2, deadline})
  await machine.close(); await installed.close()
  const changed = join(w.directory, 'changed.yaml')
  writeFileSync(changed, 'capabilities: [machine.ui.call, machine.state.read]\nentry: null\npermissions: []\nlimits: {calls: 8, steps: 16, concurrency: 2, timeout: 10000}\n')
  const host = await launch(t, ['composition/serve.ts', w.state, changed], {BERRY_SERVER_TOKEN: token, BERRY_SERVER_PORT: '0'})
  let observed
  do {
    observed = await host.request('/executions/' + encodeURIComponent(execution))
    if (!observed.outcome) await new Promise(resolve => setTimeout(resolve, 20))
  } while (!observed.outcome && Date.now() < deadline)
  assert.deepEqual(observed.outcome, {status: 'completed', content: {version:0,value:null}},
    JSON.stringify({observed, exitCode: host.child.exitCode, signal: host.child.signalCode}))
  host.child.kill('SIGTERM')
  assert.equal((await host.exited)[0], 0)
})

test('the shipped assistant assembly boots and reopens its idle conversation without inference', async t => {
  const w = workspace(t)
  // Both starts use one immutable revision even while source authoring proceeds.
  const bundle = join(w.directory, 'assistant.bundle')
  writeFileSync(bundle, await buildAssembly('assemblies/assistant/machine.yaml'))
  const args = ['composition/serve.ts', w.state, '--bundle', bundle]
  const environment = { BERRY_SERVER_TOKEN: token, BERRY_SERVER_PORT: '0', OPENROUTER_API_KEY: 'fixture-not-used' }
  const first = await launch(t, args, environment)
  assert.ok(first.executionId)
  const metadata = await first.request('/machine')
  assert.equal(metadata.executionId, first.executionId)
  assert.deepEqual(metadata.agents.map((agent: {name: string}) => agent.name).sort(), ['agent-builder', 'assistant'])
  assert.equal(metadata.agents.every((agent: {available: boolean}) => agent.available), true)
  let view = await first.request('/executions/' + encodeURIComponent(first.executionId))
  for (let attempt = 0; !view.waitingInput && attempt < 100; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10))
    view = await first.request('/executions/' + encodeURIComponent(first.executionId))
  }
  assert.equal(view.target.definition.name, 'assistant')
  assert.equal(metadata.agents.find((agent: {id: string}) => agent.id === metadata.entry)?.target, view.target.id)
  assert.equal(view.waitingInput, true)
  assert.deepEqual(view.calls, [])
  first.child.kill('SIGKILL')
  await first.exited
  const second = await launch(t, args, environment)
  assert.equal(second.executionId, first.executionId)
  const restored = await second.request('/executions/' + encodeURIComponent(second.executionId!))
  assert.deepEqual(restored.limits, view.limits)
  assert.deepEqual(restored.calls, [])
  second.child.kill('SIGTERM')
  await second.exited
  assert.equal(w.recorded().filter(event => event.type === 'execution.started').length, 1)
})

test('the personal assistant continues after SIGKILL with retained context, media, a real file Tool and one second answer', async t => {
  const w = workspace(t), project = join(w.directory, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'note.txt'), 'Project evidence: blue\n')
  const requests: any[] = [], failures: unknown[] = []
  const model = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      // The fixture sends every provider request here; a classification carries questions.
      if (body.questions && !body.messages) {
        // Each message is routed first; these ordinary requests are answered in the conversation.
        const answers = Object.fromEntries(Object.entries(body.questions as Record<string, {criteria: Record<string, string>}>).map(([name, question]) =>
          [name, {type: 'choice', choice: 'here', confidence: 1, probabilities: Object.fromEntries(Object.keys(question.criteria).map(label => [label, Number(label === 'here')]))}]))
        response.writeHead(200, {'content-type': 'application/json'})
        response.end(JSON.stringify({model: body.model, answers, usage: {input_tokens: 1, output_tokens: 1}}))
        return
      }
      requests.push(body)
      assert.equal(body.stream, true)
      const readers=body.tools.filter((tool:any)=>tool.function.name === 'computer_read_text')
      assert.equal(readers.length,1,'The controlled provider selects the exact advertised file reader')
      const reader=readers[0].function.name
      const count = requests.length
      assert.ok(count <= 3, 'No repeated inference')
      assert.match(body.messages[0].content, /Use machine\.catalog\.read only for facts\s+about this machine itself/, 'The authored assistant reads current machine facts through its granted Tool')
      assert.doesNotMatch(body.messages[0].content, /"rowBytesLimit"|"projectionComplete"/, 'The full machine catalog is not inserted into the assistant prompt')
      if (count === 1) t.diagnostic('Assistant instruction bytes with on-demand machine discovery: ' + Buffer.byteLength(body.messages[0].content))
      let delta: object, reason = 'stop'
      if (count === 1) delta = { role: 'assistant', content: 'I will remember Project Cedar.' }
      else if (count === 2) {
        assert.ok(body.messages.some((message: any) => message.role === 'assistant' && message.content === 'I will remember Project Cedar.'),
          'Stable instructions retain the exact native earlier answer across reopening')
        assert.equal(body.messages.at(-1).content[1].image_url.url, 'data:image/png;base64,YWJj')
        delta = { role: 'assistant', content: 'Reading the note.', tool_calls: [{ index: 0, id: 'read-note', type: 'function',
          function: { name: reader, arguments: JSON.stringify({ path: 'note.txt' }) } }] }
        reason = 'tool_calls'
      } else {
        assert.equal(body.messages[0].content, requests[1].messages[0].content,
          'Reading a file does not change machine orientation or invalidate native continuation')
        assert.deepEqual(body.messages.at(-2), {role: 'assistant', content: 'Reading the note.',
          tool_calls: [{id: 'read-note', type: 'function', function: {name: reader, arguments: JSON.stringify({path: 'note.txt'})}}]},
        'The new exchange retains its exact provider continuation under the unchanged prefix')
        const result = body.messages.at(-1)
        assert.equal(result.role, 'tool')
        assert.equal(result.tool_call_id, 'read-note')
        assert.match(result.content, /Project evidence: blue/)
        delta = { role: 'assistant', content: 'Project Cedar uses blue; the note confirms it.' }
      }
      response.setHeader('content-type', 'text/event-stream')
      response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`
        + `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: reason }], usage: { prompt_tokens: 30, completion_tokens: 10 } })}\n\n`
        + 'data: [DONE]\n\n')
    } catch (error) {
      failures.push(error)
      // A fixture assertion is not a transient provider outage. Fail once so
      // the original contract mismatch is not buried under retry failures.
      response.writeHead(400).end()
    }
  })
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    model.closeAllConnections()
    await model.close()
  })
  const endpoint = `http://127.0.0.1:${(model.address() as { port: number }).port}`
  const bundle = join(w.directory, 'assistant.bundle')
  writeFileSync(bundle, await buildAssembly('assemblies/assistant/machine.yaml'))
  const args = ['tests/fixtures/assistant-process.ts', w.state, project, endpoint, bundle]
  const first = await launch(t, args), id = first.executionId!, encoded = encodeURIComponent(id)
  const observe = async (owner: typeof first, until: (page: any) => boolean, after = 0) => owner.observe(id, until, after).catch(async error => {
    let view, inspectionError
    try {view = await owner.request(`/executions/${encoded}`)} catch (error) {inspectionError = String(error)}
    throw new Error(JSON.stringify({error: String(error), requests: requests.length, failures: failures.map(String),
      process: owner.diagnostic(), inspectionError, outcome: view?.outcome, waitingInput: view?.waitingInput,
      calls: view?.calls.slice(-6).map((call: any) => ({name: call.target?.id, status: call.outcome?.status,
        ...(call.outcome?.status === 'failed' ? {content: call.outcome.content} : {})}))}), {cause: error})
  })
  assert.equal(requests.length, 0)
  await first.request(`/ports/${encoded}/messages`, { messages: [{ id: 'first', content: 'Remember Project Cedar.' }] })
  const completed = (page: any) => page.records.some((record: any) => record.content?.type === 'response.completed')
  const initial = await observe(first, completed)
  assert.equal(initial.outcome, null)
  assert.equal(requests.length, 1)
  const initialView = await first.request(`/executions/${encoded}`)
  first.child.kill('SIGKILL')
  await first.exited
  const second = await launch(t, args)
  assert.equal(second.executionId, id)
  assert.equal(requests.length, 1)
  const input = { messages: [{ id: 'follow-up', content: { parts: [
    { text: 'Read note.txt and interpret this chart for the project we discussed.' }, { mediaType: 'image/png', raw: 'YWJj' },
  ] } }] }
  const accepted = await second.request(`/ports/${encoded}/messages`, input)
  assert.deepEqual(await second.request(`/ports/${encoded}/messages`, input), accepted)
  const final = await observe(second, page => page.records.some((record: any) =>
    record.content?.response?.content === 'Project Cedar uses blue; the note confirms it.'), initial.cursor)
  const answer = final.records.find((record: any) => record.content?.response?.content === 'Project Cedar uses blue; the note confirms it.')
  assert.equal(answer.content.response.content, 'Project Cedar uses blue; the note confirms it.')
  const transcript = await second.request(`/ports/${encoded}`)
  assert.deepEqual(transcript.records.filter((record: any) => record.content?.type === 'response.completed')
    .map((record: any) => record.content.response.content), ['I will remember Project Cedar.', 'Project Cedar uses blue; the note confirms it.'])
  const view = await second.request(`/executions/${encoded}`)
  assert.equal(view.waitingInput, true)
  assert.equal(view.outcome, null)
  assert.deepEqual(view.limits, initialView.limits)
  assert.equal(view.calls.filter((call: any) => call.target.id === "computer.read_text").length, 1)
  assert.equal(view.calls.filter((call: any) => call.target.id === "machine.catalog.read").length, 0, 'Machine discovery is on demand; this exchange needs only the file reader')
  assert.equal(view.calls.filter((call: any) => call.target.id === "machine.user.profile.read").length, 3, 'Each of the three decisions reads the current user profile')
  assert.equal(requests.length, 3)
  assert.deepEqual(failures, [])
  await second.request(`/threads/${encoded}/close`, {})
  second.child.kill('SIGTERM')
  await second.exited
  const events = w.recorded()
  assert.equal(events.filter(event => event.type === 'execution.started' && event.parentCallId === null).length, 1)
  assert.equal(events.filter(event => event.type === 'execution.stepped' && event.consumeMessages?.includes('follow-up')).length, 1)
  // Each message is first routed: the router reads its session and that
  // session's thread, discovers the other agents in the agent catalog, reads
  // the sessions it opened earlier and classifies once.
  assert.equal(events.filter(event => event.type === 'call.dispatched').length, 17,
    'Three profile reads, three inferences, the file read and two routing decisions of five calls each')
})
