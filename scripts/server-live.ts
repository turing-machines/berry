import {modelDefaults} from '../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join} from 'node:path'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { stringify } from 'yaml'
import { Host } from '../composition/host.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { HostComponents } from '../composition/components.ts'
import { buildAssembly, openAssembly, checkAssembly } from '../composition/assembly.ts'

// One finite paid task, including observer reconnect and completed-machine reopen.
// Keep failures and their journal; do not retry model quality until it passes.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-server-live-'))
console.log(`Host acceptance artifacts: ${directory}`)
const state = join(directory, 'machine.sqlite'), inputFile = join(directory, 'input.png')
const installed = await new HostComponents().open(), token = randomBytes(32).toString('hex')
const requests: { status: number }[] = [], pages: any[] = []
let attempts = 0, server: Host | undefined
let report: Record<string, unknown> = { status: 'failed' }
try {
  const image = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-filter_threads', '1',
    '-f', 'lavfi', '-i', 'color=white:s=320x240', '-vf',
    'drawbox=x=30:y=130:w=60:h=80:color=red:t=fill,drawbox=x=130:y=30:w=60:h=180:color=blue:t=fill,drawbox=x=230:y=90:w=60:h=120:color=green:t=fill',
    '-frames:v', '1', '-threads', '1', inputFile], { timeout: 10000, encoding: 'utf8' })
  assert.equal(image.status, 0, image.stderr || image.error?.message)
  writeFileSync(join(directory, 'main.md'), `---\n${stringify({ name: 'server-check', description: 'Check HTTP media, tools and streaming.',
    input: { type: 'object' }, model: { select: { operation: 'generation', interaction: 'stream', input_modalities: ['image'] }, max_output_tokens: 512 },
    tools: ['word-count'], port: { input: true, output: true, limits: { messages: 128, bytes: 1_048_576, pending: 4 } },
  })}---\nIdentify the tallest bar from the supplied image. Before calling a tool, briefly describe what you will check. Call word-count exactly once with the text "one two three". Report the observed color and the returned count in one sentence.\n`)
  writeFileSync(join(directory, 'package.yaml'), stringify({kind: 'agent', name: 'test/server-check', version: '1', title: 'Server check', description: 'Check HTTP media, tools and streaming.', entry: 'server-check'}))
  writeFileSync(join(directory,'word-count.md'),readFileSync('bundles/text/count/word-count.md','utf8'))
  writeFileSync(join(directory, 'assembly.yaml'), stringify({
    models: { preference: [modelDefaults.generation.stream] },
    capabilities: [], packages: {"berry/openrouter": {version: "2"}, "test/server-check": {version: "1", source: './package.yaml'}}, entry: "test/server-check",
    permissions: [modelDefaults.generation.stream], limits: { calls: 6, steps: 16, concurrency: 2, timeout: 60000 },
  }))
  const bytes = await buildAssembly(join(directory, 'assembly.yaml'))
  const open = () => openAssembly(state, bytes, installed, { openrouter: process.env.OPENROUTER_API_KEY! }, async (url, init) => {
    if (++attempts > 3) throw new Error('Provider request allowance exceeded')
    const response = await fetch(url, init)
    requests.push({ status: response.status })
    return response
  })
  const {machine, assembly} = await open()
  checkAssembly(machine, assembly)
  server = new Host(machine, { entry: assembly.entry, limits: assembly.limits, token }, new SystemClock())
  let base = await server.listen()
  const request = async (path: string, body?: unknown) => {
    const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(65000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    assert.ok(response.ok, `HTTP ${response.status}`)
    return response
  }
  const start = { requestId: 'paid-server-task', input: { parts: [
    { text: 'Which bar is tallest, and what word count does the tool return?' },
    { mediaType: 'image/png', raw: readFileSync(inputFile).toString('base64') },
  ] } }
  const receipt = await (await request('/executions', start)).json() as { executionId: string }
  const id = encodeURIComponent(receipt.executionId)
  const observe = async (after: number, disconnect: boolean) => {
    const response = await request(`/ports/${id}/events?after=${after}&limit=1`)
    let buffer = ''
    for await (const bytes of response.body!) {
      buffer += new TextDecoder().decode(bytes)
      let end: number
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const event = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const page = JSON.parse(event.split('\n').find(line => line.startsWith('data: '))!.slice(6))
        pages.push(page)
        if (disconnect && page.records.length || page.outcome && !page.more) return page
      }
    }
    throw new Error('SSE closed without the expected page')
  }
  const first = await observe(0, true)
  assert.equal(first.outcome, null, 'Expected real streamed output before completion')
  assert.deepEqual(await (await request('/executions', start)).json(), receipt)
  const terminal = await observe(first.cursor, false)
  report = { ...report, executionId: receipt.executionId, outcome: terminal.outcome, requests, attempts, fragments: terminal.cursor }
  assert.equal(terminal.outcome.status, 'completed')
  assert.match(terminal.outcome.content, /blue/i)
  assert.match(terminal.outcome.content, /\b3\b/)
  assert.equal(machine.inspect(receipt.executionId).calls.filter(call => call.target?.definition.name === 'word-count').length, 1)
  assert.deepEqual(pages.flatMap(page => page.records.map((record: any) => record.sequence)),
    Array.from({ length: terminal.cursor }, (_, index) => index + 1))
  await server.close()
  const db = new DatabaseSync(state, { readOnly: true })
  let events: Record<string, any>[]
  try { events = db.prepare('SELECT record FROM commits ORDER BY sequence').all().flatMap(row => JSON.parse(String(row.record)).commit.events) }
  finally { db.close() }
  assert.equal(events.filter(event => event.type === 'execution.started').length, 1)
  assert.equal(events.filter(event => event.type === 'execution.completed').length, 1)
  const {machine: reopened} = await open()
  checkAssembly(reopened, assembly)
  server = new Host(reopened, { entry: assembly.entry, limits: assembly.limits, token }, new SystemClock())
  const before = attempts, revision = reopened.revision
  base = await server.listen()
  assert.deepEqual(await (await request('/executions', start)).json(), receipt)
  assert.deepEqual((await (await request(`/executions/${id}`)).json() as any).outcome, terminal.outcome)
  assert.equal(reopened.revision, revision)
  assert.equal(attempts, before)
  report = { ...report, status: 'passed', completedReopen: 'same receipt and outcome; no append or inference' }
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
