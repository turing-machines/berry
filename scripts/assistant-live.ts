import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {modelDefaults} from '../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import {History} from '../machine/history/history.ts'
import {FileStore} from '../adapters/stores/file.ts'
import { Host } from '../composition/host.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { HostComponents } from '../composition/components.ts'
import { buildAssembly, openAssembly, startAssembly } from '../composition/assembly.ts'

const generationModel = new OpenRouterComponent().describe().models.find(model => model.connection === modelDefaults.generation.request)!.id

// Two paid conversation turns, one reopen, at most eight provider requests.
// Failures remain artifacts; there is no retry-until-pass behavior.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-assistant-live-'))
console.log(`Assistant acceptance artifacts: ${directory}`)
const workspace = join(directory, 'workspace'), state = join(directory, 'machine.sqlite')
mkdirSync(workspace)
writeFileSync(join(workspace, 'note.txt'), 'pending\n')
const installed = await new HostComponents({ workspace, state, environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' } }).open()
const token = randomBytes(32).toString('hex'), requests: { status: number; model: string }[] = [], pages: any[] = []
let attempts = 0, server: Host | undefined
let report: Record<string, unknown> = { status: 'failed' }
try {
  const image = join(directory, 'chart.png')
  const fixture = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-filter_threads', '1',
    '-f', 'lavfi', '-i', 'color=white:s=320x240', '-vf',
    'drawbox=x=30:y=130:w=60:h=80:color=red:t=fill,drawbox=x=130:y=30:w=60:h=180:color=blue:t=fill,drawbox=x=230:y=90:w=60:h=120:color=green:t=fill',
    '-frames:v', '1', '-threads', '1', image], { timeout: 10000, encoding: 'utf8' })
  assert.equal(fixture.status, 0, fixture.stderr || fixture.error?.message)
  const bytes = await buildAssembly('assemblies/assistant/machine.yaml')
  const open = () => openAssembly(state, bytes, installed, { openrouter: process.env.OPENROUTER_API_KEY! }, async (url, init) => {
    if (++attempts > 8) throw new Error('Provider request allowance exceeded')
    const body = JSON.parse(String(init?.body))
    assert.equal(body.model, body.questions ? 'typesafe/jev-1.13' : generationModel)
    const response = await fetch(url, init)
    requests.push({ status: response.status, model: body.model })
    return response
  }, installed.code, undefined, installed.files)
  const { assembly: loaded, machine: firstMachine } = await open()
  const assembly = { ...loaded, limits: { calls: 20, steps: 64, concurrency: 2, timeout: 120000 } }
  let machine = firstMachine
  const id = (await startAssembly(machine, assembly, Date.now()))!, encoded = encodeURIComponent(id)
  server = new Host(machine, { entry: assembly.entry, entrySelection: assembly.entrySelection, startup: assembly.startup, limits: assembly.limits, token, executionId: id }, new SystemClock())
  let base = await server.listen()
  const idle = async () => {
    const deadline = Date.now() + 5000
    while (!machine.inspect(id).waitingInput && !machine.inspect(id).outcome && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(machine.inspect(id).waitingInput, true, 'The conversation must settle at its input boundary')
  }
  const request = async (path: string, body?: unknown) => {
    const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(125000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    assert.ok(response.ok, `HTTP ${response.status}`)
    return response
  }
  const answer = async (after: number) => {
    const response = await request(`/ports/${encoded}/events?after=${after}&limit=1`)
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const bytes of response.body!) {
      buffer += decoder.decode(bytes, { stream: true })
      let end: number
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const event = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const page = JSON.parse(event.split('\n').find(line => line.startsWith('data: '))!.slice(6))
        pages.push(page)
        assert.equal(page.outcome, null, 'The conversation must remain open')
        const completed = page.records.find((record: any) => record.direction === 'output' && record.content?.type === 'response.completed')
        if (completed) return { cursor: page.cursor, response: completed.content.response }
      }
    }
    throw new Error('SSE closed before an assistant answer')
  }
  assert.equal(attempts, 0)
  await idle()
  const initialLimits = machine.inspect(id).limits
  await (await request(`/ports/${encoded}/messages`, { messages: [{ id: 'first',
    content: 'For this conversation, our project is named Cedar. Reply with the project name; do not use tools yet.' }] })).json()
  const first = await answer(0)
  assert.match(first.response.content, /Cedar/i)
  const firstAttempts = attempts, firstRevision = machine.revision
  await server.close()
  machine = (await open()).machine
  assert.equal(await startAssembly(machine, assembly, Date.now()), id)
  server = new Host(machine, { entry: assembly.entry, entrySelection: assembly.entrySelection, startup: assembly.startup, limits: assembly.limits, token, executionId: id }, new SystemClock())
  base = await server.listen()
  assert.equal(machine.revision, firstRevision)
  assert.equal(attempts, firstAttempts)
  const followUp = { messages: [{ id: 'follow-up', content: { parts: [
    { text: 'Identify the tallest bar in this chart. Read note.txt, replace its contents with one line "<project name>: <bar color>" using the name from earlier in our conversation, then read the file again to verify the change. Report what you observed.' },
    { mediaType: 'image/png', raw: readFileSync(image).toString('base64') },
  ] } }] }
  const receipt = await (await request(`/ports/${encoded}/messages`, followUp)).json()
  assert.deepEqual(await (await request(`/ports/${encoded}/messages`, followUp)).json(), receipt)
  const second = await answer(first.cursor)
  report = { ...report, executionId: id, first: first.response, second: second.response }
  assert.match(second.response.content, /Cedar/i)
  assert.match(second.response.content, /blue/i)
  assert.equal(readFileSync(join(workspace, 'note.txt'), 'utf8').trim().toLowerCase(), 'cedar: blue')
  await idle()
  const view = machine.inspect(id)
  assert.deepEqual(view.limits, initialLimits)
  assert.equal(view.waitingInput, true)
  const writes = view.calls.filter(call => ["computer.write_text", "computer.edit_text"].includes(call.target?.id ?? '') && call.outcome?.status === 'completed')
  assert.equal(writes.length, 1)
  const reads = view.calls.filter(call => call.target?.id === "computer.read_text" && call.outcome?.status === 'completed')
  assert.ok(reads.length >= 2)
  assert.ok(pages.some(page => page.records.some((record: any) => record.direction === 'output' && typeof record.content === 'string')))
  await (await request(`/executions/${encoded}/cancel`, {})).json()
  await server.close()
  const history = await History.open(new FileStore(state, {readOnly: true}), () => assert.fail('Original history must exist'))
  let events: any[], values: Record<string, any>
  try {
    events = history.commits.flatMap(commit => commit.events)
    const refs = [...new Set(events.filter(event => event.type === 'port.message').map(event => String(event.message.content)))]
    values = Object.fromEntries(await Promise.all(refs.map(async ref => [ref, await history.value(ref)])))
  } finally {await history.close()}
  const outputs = events.filter(event => event.type === 'port.message' && event.portId === id && event.message.direction === 'output')
  assert.equal(outputs.filter(event => values[event.message.content]?.type === 'response.completed').length, 2)
  assert.equal(events.filter(event => event.type === 'execution.started').length, 1)
  assert.equal(events.filter(event => event.type === 'execution.stepped' && event.consumeMessages?.includes('follow-up')).length, 1)
  report = { ...report, status: 'passed', outputRecords: outputs.length, writes: writes.length, reads: reads.length,
    restart: 'same execution, context, limits and cursor; no repeated inference or answer' }
} catch (error) {
  report = { ...report, status: 'failed', detail: error instanceof Error ? error.message : 'Acceptance failed' }
  process.exitCode = 1
} finally {
  await server?.close()
  await installed.close()
  report = { ...report, attempts, requests }
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  writeFileSync(join(directory, 'pages.json'), JSON.stringify(pages, null, 2) + '\n')
  console.log(JSON.stringify(report))
}
