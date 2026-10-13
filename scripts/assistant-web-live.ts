import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {mkdtempSync, mkdirSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {chromium} from 'playwright-core'
import {HostComponents} from '../composition/components.ts'
import {buildAssembly, openAssembly, startAssembly} from '../composition/assembly.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {Json} from '../machine/memory/value.ts'

// Exercise the shipped assistant and tools, not a smaller authoring prompt.
// The evaluator observes artifacts; only the assistant may create or repair them.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-assistant-web-'))
console.log(directory)
const workspace = join(directory, 'workspace'), state = join(directory, 'machine.sqlite')
mkdirSync(workspace)
const reservation = createServer()
await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
const port = (reservation.address() as {port: number}).port
await new Promise<void>(resolve => reservation.close(() => resolve()))
const url = `http://127.0.0.1:${port}/`
const goal = `Create a polished, complete website inspired by Blade Runner 2049 in a directory named blade-runner-site. Use separate index.html, style.css and script.js files. Include a cinematic hero, at least three content sections, atmospheric colors, original text, responsive desktop and mobile layouts, and a button named Activate scanner that changes visible text to SCANNING. Do not use external CDNs or placeholder assets. Launch it as a persistent local service at ${url}. Open it with browser tools and test the button. Acceptance requires no failed HTTP requests and no browser console or page errors, including missing favicon requests. Fix any problems you observe and verify again, then give me the working URL. Finish the implementation; do not stop at a plan.`
writeFileSync(join(directory, 'goal.txt'), goal)
const installed = await new HostComponents({workspace, state, environment: {PATH: process.env.PATH ?? '', LANG: 'C.UTF-8'}}).open()
const requests: {model: string; maxOutputTokens: number; status: number}[] = []
let budgetError = ''
const opened = await openAssembly(state, await buildAssembly('assemblies/assistant/machine.yaml'), installed,
  {openrouter: process.env.OPENROUTER_API_KEY}, async (url, init) => {
    if (requests.length >= 64) {
      budgetError = 'Evaluation provider request budget exhausted (64); this is not a provider HTTP error'
      throw new Error(budgetError)
    }
    const body = JSON.parse(String(init?.body))
    assert.equal(body.model, 'minimax/minimax-m3', 'Exercise the selected generation model')
    assert.equal(body.max_tokens, 16384, 'Exercise the actual shipped output budget')
    const response = await fetch(url, init)
    requests.push({model: body.model, maxOutputTokens: body.max_tokens, status: response.status})
    return response
  }, installed.code, undefined, installed.files)
const {machine} = opened
const assembly = {...opened.assembly, limits: {calls: 192, steps: 512, concurrency: 2, timeout: 600000}}
const id = (await startAssembly(machine, assembly, Date.now()))!
const host = new Host(machine, {entry: assembly.entry, entrySelection: assembly.entrySelection, startup: assembly.startup, limits: assembly.limits,
  token: randomBytes(32).toString('hex'), executionId: id}, new SystemClock(), installed.channels(machine))
const browser = await chromium.launch({headless: true, channel: 'chromium'})
const page = await browser.newPage(), errors: string[] = [], responses: {url: string; status: number}[] = []
page.on('pageerror', error => errors.push(error.message))
page.on('console', message => {if (message.type() === 'error') errors.push(message.text())})
page.on('response', response => {responses.push({url: response.url(), status: response.status()})})
const messages: Json[] = []
let error = '', answer: Json = null
const started = Date.now()
try {
  await host.listen()
  await machine.send(id, {id: 'create-site', content: goal})
  for await (const event of machine.subscribe(id, {signal: AbortSignal.timeout(610000), limit: 128})) {
    assert.equal(event.outcome, null, JSON.stringify(event.outcome))
    for (const record of event.records) if (record.direction === 'output' && typeof record.content === 'object'
      && record.content !== null && 'type' in record.content && record.content.type === 'response.completed') {
      messages.push(record.content)
      answer = record.content
    }
    if (messages.length && machine.inspect(id).status === 'idle') break
  }
  assert.ok(answer, 'Assistant must finish with an answer')
  const calls = (await machine.details(id)).calls
  assert.ok(calls.some(call => call.target?.id === "machine.service.start" && call.outcome?.status === 'completed'), 'The assistant must start a persistent service')
  assert.ok(calls.some(call => call.target?.id === "browser.click" && call.outcome?.status === 'completed'), 'The assistant must check the interaction itself')
  assert.ok(calls.some(call => call.target?.id === "browser.navigate" && call.outcome?.status === 'completed'))
  assert.equal(calls.some(call => (call.outcome?.content as {status?: string})?.status === 'incomplete'), false)
  const service = installed.channels(machine).find(resource => resource.name === 'services')!
  const services = await service.read(new AbortController().signal) as {items: {status: string; observation: {url?: string}}[]}
  assert.ok(services.items.some(item => item.status === 'running' && item.observation.url && new URL(item.observation.url).href === url), 'The service must remain available after the assistant answer')
  await page.goto(url)
  await page.getByRole('button', {name: /^Activate scanner$/i}).click()
  await page.getByText('SCANNING', {exact: true}).waitFor({timeout: 10000})
  assert.ok(await page.locator('section').count() >= 3)
  assert.ok(responses.some(response => new URL(response.url).pathname.endsWith('/style.css') && response.status === 200))
  assert.ok(responses.some(response => new URL(response.url).pathname.endsWith('/script.js') && response.status === 200))
  assert.ok(responses.every(response => !/^https?:$/.test(new URL(response.url).protocol)
    || new URL(response.url).origin === new URL(url).origin), 'The site must not depend on external assets')
  assert.deepEqual(responses.filter(response => response.status >= 400), [])
  assert.deepEqual(errors, [])
  await page.screenshot({path: join(directory, 'desktop.png'), fullPage: true})
  await page.setViewportSize({width: 390, height: 844})
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Mobile layout must not overflow horizontally')
  await page.screenshot({path: join(directory, 'mobile.png'), fullPage: true})
} catch (cause) {error = budgetError || (cause instanceof Error ? cause.message : String(cause)); process.exitCode = 1}
finally {
  const report = {status: error ? 'failed' : 'passed', error, directory, elapsedMs: Date.now() - started, requests, url,
    answer, messages, errors, responses, execution: machine.inspect(id)}
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({status: report.status, error, elapsedMs: report.elapsedMs, requests: requests.length, models: [...new Set(requests.map(request => request.model))]}))
  await browser.close(); await host.close(); await installed.close()
}
