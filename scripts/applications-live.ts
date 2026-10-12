import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {HttpServiceDriver} from '../composition/http-service.ts'
import {ProcessServiceDriver} from '../components/computer/service.ts'
import {workspaceBuildInput} from '../composition/build.ts'
import {stringify} from 'yaml'
import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {appendFile, readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:net'
import {chromium} from 'playwright-core'
import {models} from '../composition/models.ts'
import {compose} from '../composition/compose.ts'
import {Hosting} from '../composition/hosting.ts'
import {Host} from '../composition/host.ts'
import {developmentAccess} from '../composition/development.ts'
import {Development} from '../composition/development.ts'
import {buildComposition} from '../native/build.ts'
import {compositionLoader} from '../composition/native.ts'
import {parseSource} from '../native/parse.ts'
import {stateTools} from '../machine/state.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {Json} from '../machine/memory/value.ts'
import type {Recipient} from '../machine/endpoint.ts'
import {authorSource} from './fixtures/web-authoring.ts'
import {applicationGoals} from './fixtures/application-goals.ts'

// Authoring uses a real model. Application behavior is judged by independent
// assertions over HTTP, browser actions, process IO and retained machine facts.
const [only, artifact, option] = process.argv.slice(2)
const repair = option === '--repair'
if (only && !applicationGoals.some(item => item.name === only) || artifact && !only || option && (!artifact || !repair))
  throw new Error('Usage: eval:applications [webhook|listener|scheduled] [authored.json] [--repair]')
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-applications-live-'))
console.log(`Application evaluations: ${directory}`)
const clock = new SystemClock(), code = new JavaScript(), reports: Json[] = []
const connection = 'openrouter-minimax-m3'
let requests = 0
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: process.env.OPENROUTER_API_KEY}, (url, init) => {
  const request = JSON.parse(String(init?.body))
  assert.equal(request.model, 'minimax/minimax-m3')
  assert.ok(++requests <= 12, 'Application authoring evaluation allowance exceeded')
  writeFileSync(join(directory, `request-${requests}.json`), JSON.stringify(request, null, 2))
  return fetch(url, init)
}, [connection])
const allowance = {calls: 128, steps: 384, concurrency: 4, timeout: 300000}
const limits = () => ({calls: allowance.calls, steps: allowance.steps, concurrency: allowance.concurrency, deadline: Date.now() + allowance.timeout})
async function until<T>(read: () => Promise<T> | T, ready: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 15000
  for (;;) {
    const value = await read()
    if (ready(value)) return value
    assert.ok(Date.now() < deadline, `Application observation timed out; last observation: ${JSON.stringify(value).slice(0, 4000)}`)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}
const browser = await chromium.launch({headless: true, channel: 'chromium'})
try {
  for (const item of applicationGoals.filter(item => !only || item.name === only)) {
    let previous: Json = null, feedback = '', passed = false
    for (let attempt = 1; attempt <= (artifact && !repair ? 1 : 3) && !passed; attempt++) {
      const path = join(directory, `${item.name}-${attempt}`)
      mkdirSync(path)
      const workspace = new Workspace(path)
      const grants = [connection, "machine.state.read", "machine.state.write", "machine.package.build", "machine.package.prepare", "machine.service.serve", "machine.service.start", "machine.service.stop", "machine.service.connect", "machine.schedule.create", "machine.schedule.pause"]
      let hosting!: Hosting
      const open = () => compose(`${path}.sqlite`, machine => {
        hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock), new ProcessServiceDriver(machine, clock, workspace, new LocalComputerResource('computer', {PATH: process.env.PATH ?? ''}, clock))])
        return [...catalog.bindings, ...stateTools(machine.state!, 'user'), ...hosting.bindings,
          ...new Development(developmentAccess(machine), grants, allowance, clock, undefined, workspaceBuildInput(workspace)).bindings]
      }, 4, {load: compositionLoader(catalog, grants, code)})
      let machine = await open(), host: Host | undefined, produced = false
      const errors: string[] = [], firstBatch = new Map<string, number>()
      const page = await browser.newPage({viewport: {width: 1000, height: 700}})
      page.on('pageerror', error => errors.push(error.message))
      page.on('console', message => {if (message.type() === 'error') errors.push(message.text())})
      page.on('response', response => {if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`)})
      const unwatch = machine.watch(() => {
        for (const view of machine.executions) if (view.target.definition.name === 'receive' && view.calls.length && !firstBatch.has(view.id)) firstBatch.set(view.id, view.calls.length)
      })
      const started = Date.now(), before = requests
      let installation = '', serviceId = '', invokeRoot = '', url = ''
      const call = async (target: string, args: Json): Promise<any> => {
        const result = await machine.run(await machine.invoke(invokeRoot, 'invoke', {target, args}, limits()))
        assert.equal(result.status, 'completed', JSON.stringify(result))
        return result.content
      }
      const boot = async () => {
        const entry = machine.installations.find(value => value.root === invokeRoot)!.installation.exports[0]!
        host = new Host(machine, {token: 'e'.repeat(32), entry, limits: allowance}, clock, [hosting.resource, hosting.scheduleResource])
        await host.listen()
      }
      const reopen = async () => {await host!.close(); host = undefined; machine = await open(); await boot()}
      const serviceURL = async (id: string) => ((await hosting.services.list() as any[]).find(value => value.id === id)).observation.url as string
      const attach = async (recipient: Recipient) => call("machine.service.connect", {id: serviceId, recipient})
      const httpResult = async (executionId: string) => {
        const response = await fetch(url + 'results/' + encodeURIComponent(executionId), {signal: AbortSignal.timeout(5000)})
        assert.equal(response.status, 200, await response.clone().text())
        return await response.json() as {executionId: string; outcome: Json | null}
      }
      const observe = <T>(read: () => Promise<T> | T, ready: (value: T) => boolean) => until(async () => {
        const diagnostics = hosting.connections.observations() as {errors: Json[]}
        assert.deepEqual(diagnostics.errors, [], 'Process connection failed')
        const failed = (await hosting.services.list() as any[]).find(value => value.id === serviceId && value.status === 'failed')
        assert.ok(!failed, `Process failed: ${JSON.stringify(failed)}`)
        return read()
      }, ready)
      try {
        const author = await machine.prepare(buildComposition([authorSource(item.entry)], 'author'), [connection])
        const result: {status: string; content: Json} = artifact && attempt === 1 ? {status: 'completed', content: JSON.parse(readFileSync(artifact, 'utf8'))} : await machine.run(await machine.invoke(author, 'author',
          item.goal + (feedback ? `\nPrevious artifact: ${JSON.stringify(previous)}\nObserved failure: ${feedback}\nCorrect the failure and preserve working behavior.` : ''), limits()))
        assert.equal(result.status, 'completed', JSON.stringify(result))
        const authored = result.content as {files: {path: string; mimeType: string; text: string}[]; sources: {path: string; content: string}[]; entry: string; requirements: string[]}
        previous = authored; produced = true
        writeFileSync(`${path}.authored.json`, JSON.stringify(authored, null, 2))
        assert.equal(authored.entry, item.entry)
        assert.ok(authored.sources.length)
        for (const source of authored.sources) assert.ok('code' in parseSource(source.content), 'Exact computation must be JavaScript, not a model prompt')
        assert.deepEqual([...authored.requirements].sort(), item.name === 'scheduled' ? ["machine.state.read", "machine.state.write"] : [])
        invokeRoot = await machine.prepare(buildComposition([{path: 'invoke.md', content: `---
name: invoke
description: Invoke an explicitly granted tool in a recorded evaluation execution.
language: javascript
input: {type: object}
output: {type: object}
tools: ${JSON.stringify(grants)}
---
export default async function(input, tools) { return tools[input.target](input.args) }`}], 'invoke', [], grants), grants)
        const resources = authored.files.map(file => ({uri: `file:///${file.path}`, mimeType: file.mimeType, path: '../' + file.path}))
          for (const file of authored.files) await workspace.write(file.path, file.text, undefined, new AbortController().signal)
          for (const source of authored.sources) await workspace.write('native/' + source.path, source.content, undefined, new AbortController().signal)
          await workspace.write('native/package.yaml', stringify({exports: authored.entry ? [authored.entry] : [], resources}), undefined, new AbortController().signal)
          const built = await call("machine.package.build", {manifest: 'native/package.yaml'})
        installation = (await call("machine.package.prepare", {root: built.root, permissions: authored.requirements})).root
        await boot()
        const runtimeRequests = requests
        if (item.name !== 'scheduled') {
          assert.ok(authored.files.some(file => file.path === (item.name === 'webhook' ? 'server.mjs' : 'listener.mjs')), 'Missing required process entry file')
          let port = 0
          if (item.name === 'webhook') {
            const reservation = createServer(); await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
            port = (reservation.address() as {port: number}).port
            await new Promise<void>(resolve => reservation.close(() => resolve()))
            url = `http://127.0.0.1:${port}/`
          }
          serviceId = (await call("machine.service.start", {name: item.name, command: process.execPath,
            args: item.name === 'webhook' ? ['server.mjs', String(port)] : ['listener.mjs'], restore: true, ...(url ? {url} : {})})).id
        }
        if (item.name === 'webhook') {
          const recipient = {root: installation, entry: item.entry, limits: allowance}
          await attach(recipient)
          await observe(() => fetch(url + 'health', {signal: AbortSignal.timeout(2000)}).then(response => response.ok).catch(() => false), Boolean)
          const post = (id: string, values: number[]) => fetch(url + 'webhook', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({id, content: {values}}), signal: AbortSignal.timeout(15000)})
          const samples = [[3, -2, 11], [9, 1], [-5, -1], [0, 0], [17, 2, -3], [42]]
          const receipts = await Promise.all(samples.map(async (values, index) => {
            const response = await post(`event-${index}`, values)
            assert.equal(response.status, 202, await response.clone().text())
            const receipt = await response.json() as {executionId: string}
            assert.equal(typeof receipt.executionId, 'string', 'HTTP 202 must include the executionId from the machine stdin acceptance; wait for that receipt before responding')
            assert.ok(machine.inspect(receipt.executionId), 'A process must not fabricate its own executionId')
            return receipt
          }))
          for (const [index, receipt] of receipts.entries()) {
            const response = await observe(() => httpResult(receipt.executionId), value => !!value.outcome)
            assert.deepEqual(response.outcome, {status: 'completed', content: {sum: samples[index]!.reduce((a, b) => a + b, 0), maximum: Math.max(...samples[index]!)}})
            assert.equal(firstBatch.get(receipt.executionId), 2, 'Both child calls must be admitted in the first batch')
            const children = machine.inspect(receipt.executionId).calls
            assert.deepEqual(children.map(value => value.target?.definition.name).sort(), ['maximum', 'sum'])
            assert.ok(children.every(value => value.childId && value.outcome?.status === 'completed'))
          }
          assert.equal(new Set(receipts.map(value => value.executionId)).size, samples.length)
          assert.equal((await (await post('event-0', samples[0]!)).json() as {executionId: string}).executionId, receipts[0]!.executionId)
          const conflict = await post('event-0', [999]).catch(error => {
            throw new Error('The webhook must retain the original id/content association after completion and reject changed content with HTTP 409 before writing stdout. Do not delete that association when an outcome arrives.', {cause: error})
          })
          assert.equal(conflict.status, 409)
          assert.equal(machine.executions.filter(value => value.target.definition.name === 'receive').length, samples.length)
          const invalid = await fetch(url + 'webhook', {method: 'POST', body: '{', signal: AbortSignal.timeout(5000)})
          assert.equal(invalid.status, 400)
          await reopen(); await attach(recipient)
          await observe(() => fetch(url + 'health', {signal: AbortSignal.timeout(2000)}).then(response => response.ok).catch(() => false), Boolean)
          assert.equal((await (await post('event-0', samples[0]!)).json() as {executionId: string}).executionId, receipts[0]!.executionId,
            'Replay must use the durable machine receipt. Forward the ORIGINAL webhook id unchanged as stdout id; never replace it with randomUUID. A process-local Map does not survive restart.')
          await observe(() => httpResult(receipts[0]!.executionId), value => !!value.outcome)
          assert.equal(machine.executions.filter(value => value.target.definition.name === 'receive').length, samples.length)
          await call("machine.service.stop", {id: serviceId})
          await assert.rejects(fetch(url + 'health'))
        } else if (item.name === 'listener') {
          const resident = await machine.invoke(installation, item.entry, {}, limits())
          await attach({execution: resident})
          const readReplies = async () => (await readFile(join(path, 'replies.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line))
          const updates = async () => (await readReplies()).filter(value => value.kind === 'message').map(value => value.content)
          const frame = (id: string, value: number) => JSON.stringify({id, content: {value}}) + '\n'
          // The source splits a frame across writes, and later re-delivers one ID.
          const first = frame('one', 4)
          await appendFile(join(path, 'queue.jsonl'), first.slice(0, 8))
          await new Promise(resolve => setTimeout(resolve, 250))
          assert.deepEqual(await updates(), [])
          await appendFile(join(path, 'queue.jsonl'), first.slice(8) + frame('two', -1))
          await observe(updates, value => value.at(-1)?.count === 2)
          assert.deepEqual((await updates()).at(-1), {total: 3, count: 2})
          await appendFile(join(path, 'queue.jsonl'), frame('one', 4) + frame('three', 8))
          await observe(readReplies, values => values.filter(value => value.id === 'one' && value.accepted).length === 2 && values.filter(value => value.kind === 'message').at(-1)?.content.count === 3)
          assert.deepEqual((await updates()).at(-1), {total: 11, count: 3})
          await machine.send(resident, {id: 'direct-input', content: {value: 5}})
          await observe(updates, value => value.at(-1)?.count === 4)
          assert.deepEqual((await updates()).at(-1), {total: 16, count: 4})
          const other = await machine.invoke(installation, item.entry, {}, limits())
          await machine.send(other, {id: 'other', content: {value: 2}})
          const second = await observe(() => machine.read(other), value => value.records.some(record => record.direction === 'output'))
          assert.deepEqual(second.records.find(record => record.direction === 'output')!.content, {total: 2, count: 1})
          await machine.cancel(other)
          await reopen()
          assert.equal((hosting.connections.observations() as any).connections.length, 0, 'Process pipes require explicit reattachment')
          // The restarted source replays its file; the same service scope deduplicates all old inputs.
          await attach({execution: resident})
          await appendFile(join(path, 'queue.jsonl'), frame('four', 6))
          const retained = await observe(() => machine.read(resident), value => (value.records.filter(record => record.direction === 'output').at(-1)?.content as any)?.count === 5)
          assert.deepEqual(retained.records.filter(record => record.direction === 'output').at(-1)!.content, {total: 22, count: 5})
          assert.equal(machine.inspect(resident).outcome, null)
          await call("machine.service.stop", {id: serviceId})
          assert.equal(machine.inspect(resident).outcome, null, 'Stopping one source does not cancel its recipient')
          await machine.send(resident, {id: 'after-stop', content: {value: 1}})
          const final = await observe(() => machine.read(resident), value => (value.records.filter(record => record.direction === 'output').at(-1)?.content as any)?.count === 6)
          assert.deepEqual(final.records.filter(record => record.direction === 'output').at(-1)!.content, {total: 23, count: 6})
          await machine.cancel(resident)
        } else {
          serviceId = (await call("machine.service.serve", {name: 'Dashboard', root: installation, index: 'file:///index.html'})).id
          const table = (await call("machine.service.serve", {name: 'Table', root: installation, index: 'file:///table.html'})).id
          url = await serviceURL(serviceId)
          await page.goto(url)
          await page.waitForFunction(() => document.querySelector('#ticks')?.textContent?.trim() === '0')
          const schedule = await call("machine.schedule.create", {name: 'Background monitor', root: installation, entry: item.entry, input: {action: 'tick'}, start: Date.now() + 100,
            interval: 1000, until: Date.now() + 30000, maxRuns: 8, missed: 'latest', limits: allowance})
          await observe(async () => (await machine.state!.get('user', 'monitor')).value as any, value => value?.ticks >= 2)
          await call("machine.schedule.pause", {id: schedule.id})
          await observe(() => machine.executions.filter(value => value.requestId?.startsWith('schedule:')), values => values.every(value => !!value.outcome))
          const saved = await machine.state!.get('user', 'monitor')
          const ticks = (saved.value as any).ticks
          assert.ok(ticks >= 2 && ticks < 8)
          const occurrences = machine.executions.filter(value => value.requestId?.startsWith('schedule:'))
          assert.equal(occurrences.length, ticks)
          assert.ok(occurrences.every(value => value.outcome?.status === 'completed' && !value.target.port))
          await page.getByRole('button', {name: 'Refresh', exact: true}).click()
          await page.waitForFunction(value => document.querySelector('#ticks')?.textContent?.trim() === String(value), ticks)
          await page.screenshot({path: `${path}.dashboard.png`})
          const tableURL = await serviceURL(table)
          assert.notEqual(new URL(url).origin, new URL(tableURL).origin)
          await page.goto(tableURL)
          await page.waitForFunction(value => document.querySelector('#ticks')?.textContent?.trim() === String(value), ticks)
          await page.setViewportSize({width: 390, height: 844})
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
          await page.screenshot({path: `${path}.table.png`, fullPage: true})
          await new Promise(resolve => setTimeout(resolve, 1200))
          assert.deepEqual(await machine.state!.get('user', 'monitor'), saved, 'Paused work and read-only views do not mutate data')
          await reopen()
          await page.goto(await serviceURL(serviceId))
          await page.waitForFunction(value => document.querySelector('#ticks')?.textContent?.trim() === String(value), ticks)
          await new Promise(resolve => setTimeout(resolve, 1200))
          assert.deepEqual(await machine.state!.get('user', 'monitor'), saved)
          assert.equal(machine.executions.filter(value => value.requestId?.startsWith('schedule:')).length, occurrences.length)
          assert.equal(((await hosting.schedules.read() as any).items).find((value: any) => value.id === schedule.id).status, 'paused')
          await call("machine.service.stop", {id: serviceId})
          assert.equal((await fetch(await serviceURL(table))).status, 200, 'Stopping one view does not stop the other')
        }
        assert.equal(requests, runtimeRequests, 'These exact operations, idle waiting and recovery require no inference')
        assert.deepEqual(errors, [])
        assert.deepEqual((hosting.connections.observations() as any).errors, [])
        passed = true
        reports.push({case: item.name, attempt, status: 'passed', milliseconds: Date.now() - started, providerRequests: requests - before, runtimeProviderRequests: requests - runtimeRequests, installation, serviceId})
      } catch (error) {
        feedback = error instanceof Error ? error.message : String(error)
        const evidence = {errors, text: (await page.locator('body').innerText().catch(() => '')).slice(0, 2000),
          connections: hosting.connections.observations(), services: (await hosting.services.list().catch(() => []) as any[]).map(value => ({name: value.name, status: value.status, reason: value.reason, observation: value.observation})),
          executions: await Promise.all(machine.executions.filter(value => !value.parentCallId && !['author', 'invoke'].includes(value.target.definition.name)).map(async value => ({id: value.id, name: value.target.definition.name, outcome: value.outcome,
            state: value.state ? await machine.value(value.state) : null,
            ...(value.target.port ? {port: await machine.read(value.id)} : {}),
            calls: value.calls.map(call => ({target: call.target?.definition.name, outcome: call.outcome}))})))}
        writeFileSync(`${path}.failure.json`, JSON.stringify({error: error instanceof Error ? error.stack : String(error), ...evidence}, null, 2))
        feedback += `\nObserved evidence: ${JSON.stringify(evidence)}`
        reports.push({case: item.name, attempt, status: 'failed', milliseconds: Date.now() - started, providerRequests: requests - before, reason: feedback})
      } finally {
        writeFileSync(`${path}.trace.json`, JSON.stringify({executions: machine.executions, services: await hosting.services.list().catch(() => []), schedules: await hosting.schedules.read().catch(() => null)}, null, 2))
        unwatch(); await page.close(); await host?.close(); await hosting.schedules.close(); await hosting.resource.close?.(); await machine.close(); await workspace.close()
      }
      writeFileSync(join(directory, 'report.json'), JSON.stringify({model: 'minimax/minimax-m3', artifact: artifact ?? null, repair, requests, reports}, null, 2))
      console.log(JSON.stringify(reports.at(-1)))
      if (!produced) break
    }
    if (!passed) process.exitCode = 1
  }
} finally {await browser.close(); await code.close()}
