import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HostComponents } from '../composition/components.ts'
import { buildAssembly, openAssembly, startAssembly } from '../composition/assembly.ts'

if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-browser-live-'))
console.log(`Browser model acceptance: ${directory}`)
const workspace = join(directory, 'workspace'), state = join(directory, 'machine.sqlite')
mkdirSync(workspace)
let saved = '', writes = 0
const site = createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html')
  if (request.url?.startsWith('/save')) {
    saved = new URL(request.url, 'http://localhost').searchParams.get('note') ?? ''
    writes++
    response.end(`<h1>Saved note: ${saved}</h1>`)
  } else response.end(`<!doctype html><title>Berry browser acceptance</title><h1>Notebook</h1>
    <p>Compare the colored bars in the chart.</p><canvas width="320" height="240"></canvas>
    <form action="/save"><label>Note<input name="note"></label><button>Save note</button></form>
    <script>const c=document.querySelector('canvas').getContext('2d');c.fillStyle='white';c.fillRect(0,0,320,240);
    for(const [x,y,h,color]of [[30,130,80,'red'],[130,30,180,'blue'],[230,90,120,'green']]){c.fillStyle=color;c.fillRect(x,y,60,h)}</script>`)
})
await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${(site.address() as { port: number }).port}`
const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'PATHEXT', 'LANG'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
const installed = await new HostComponents({ workspace, state, environment, browser: { headless: process.platform !== 'win32' } }).open()
let requests = 0
const responses: number[] = []
const { assembly, machine } = await openAssembly(state, await buildAssembly(fileURLToPath(new URL('../assemblies/assistant.yaml', import.meta.url))),
  installed, { openrouter: process.env.OPENROUTER_API_KEY }, async (url, init) => {
    if (++requests > 12) throw new Error('Browser acceptance model allowance exceeded')
    const response = await fetch(url, init)
    responses.push(response.status)
    return response
  }, installed.code, undefined, installed.files)
const id = (await startAssembly(machine, { ...assembly, limits: { calls: 28, steps: 80, concurrency: 2, timeout: 180000 } }, Date.now()))!
const signal = AbortSignal.timeout(180000)
let running: Promise<unknown> | undefined
let report: Record<string, unknown> = { status: 'failed' }
try {
  await machine.send(id, { id: 'browser-task', content: `Open ${url} using browser tools. Take a screenshot and identify the tallest bar's color from the image. Fill the Note field with exactly "Cedar: <color>" (lowercase color), click Save note once, and read the resulting page to verify it. Report the saved note and URL. Do not use exec or files to solve this task.` })
  running = machine.run(id, signal)
  let answer: unknown
  for await (const page of machine.subscribe(id, { signal, limit: 128 })) {
    assert.equal(page.outcome, null, JSON.stringify(page.outcome))
    const completed = page.records.find(record => record.direction === 'output' && typeof record.content === 'object'
      && record.content !== null && 'type' in record.content && record.content.type === 'response.completed')
    if (completed) { answer = completed.content; break }
  }
  assert.ok(answer)
  assert.equal(saved.trim().toLowerCase(), 'cedar: blue')
  assert.equal(writes, 1)
  const calls = machine.inspect(id).calls.map(call => ({ target: call.target?.id, status: call.outcome?.status }))
  assert.ok(calls.some(call => call.target === 'browser_take_screenshot' && call.status === 'completed'))
  assert.ok(calls.some(call => call.target === 'browser_click' && call.status === 'completed'))
  assert.ok(!calls.some(call => call.target === 'exec'))
  report = { status: 'passed', platform: process.platform, requests, responses, saved, writes, calls, answer }
} catch (error) {
  report = { ...report, requests, responses, saved, writes, error: error instanceof Error ? error.message : String(error) }
  process.exitCode = 1
} finally {
  await machine.cancel(id)
  await running
  await machine.close()
  await installed.close()
  site.closeAllConnections()
  await new Promise<void>(resolve => site.close(() => resolve()))
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
}
console.log(JSON.stringify(report))
