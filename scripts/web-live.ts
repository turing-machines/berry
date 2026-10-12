import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {HttpServiceDriver} from '../composition/http-service.ts'
import {ProcessServiceDriver} from '../components/computer/service.ts'
import {workspaceBuildInput} from '../composition/build.ts'
import {stringify} from 'yaml'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createServer } from 'node:net'
import { chromium } from 'playwright-core'
import { models } from '../composition/models.ts'
import { compose } from '../composition/compose.ts'
import { Hosting } from '../composition/hosting.ts'
import { Host } from '../composition/host.ts'
import { developmentAccess } from '../composition/development.ts'
import { Development } from '../composition/development.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import { parseSource } from '../native/parse.ts'
import { authorSource } from './fixtures/web-authoring.ts'
import { stateTools } from '../machine/state.ts'
import type { Json } from '../machine/memory/value.ts'
import type { Binding } from '../machine/control/step.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { address } from '../machine/memory/value.ts'

// Paid authoring quality is evaluated separately from deterministic lifecycle
// tests. Real browser actions, HTTP receipts and reopened State judge the output.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-web-live-'))
console.log(`Web authoring evaluations: ${directory}`)
const clock = new SystemClock(), code = new JavaScript(), reports: Json[] = []
let requests = 0
const connection = 'openrouter-minimax-m3'
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: process.env.OPENROUTER_API_KEY}, (url, init) => {
  const request = JSON.parse(String(init?.body))
  assert.equal(request.model, 'minimax/minimax-m3')
  assert.ok(++requests <= 32, 'Web evaluation request allowance exceeded')
  writeFileSync(join(directory, `request-${requests}.json`), JSON.stringify(request, null, 2))
  return fetch(url, init)
}, [connection])
const cases = [
  {name: 'calories', goal: `Build a complete photo calorie diary with a web interface. Package index.html, app.js and style.css with relative URLs. Export a finite JavaScript entry calorie_diary and a separate model routine analyze_food; generation uses MiniMax M3 with image capability. Requirements are machine.state.read, machine.state.write and openrouter-minimax-m3. The diary input is {action:"read"|"add",id?:string,parts?:array}. For add, forward {parts:input.parts} to analyze_food so the actual image reaches the vision model. Never stringify or discard image content. analyze_food returns {food:string,calories:number,protein:number,fat:number,carbs:number,uncertainty:string}. Estimate nutrition and communicate uncertainty rather than claiming exact measurement.
Persist {entries:[{id,food,calories,protein,fat,carbs,uncertainty}],total:number} under State key calorie_diary. A missing value is an empty diary. Read does not invoke models or write. Add requires an id and an image media part; reject missing images before inference or mutation. Read State and return unchanged if that entry id already exists, before calling the model. Otherwise analyze once, then use observed State version for CAS append; on CAS conflict re-read and merge without repeating inference. Preserve failed child outcomes and never save invented success.
The web page must have a file input with exact aria-label Food photo and an Analyze button. Read the selected file as canonical base64 and POST the image content through the scoped api/calls/calorie_diary route, then poll its outcome. Each user action has a stable requestId, and each addition a stable entry id. Show readable food, calories, protein, fat, carbs and uncertainty. Element id=entry-count contains only the entry count, initially 0; id=total contains only numeric total calories. A read on page load/reload restores the diary without inference. Disable Analyze while processing, show visible errors, and reject non-image files before calling the backend. No external CDN or owner credentials. Include a favicon without failed requests. Build a usable responsive layout. Do not hard-code food or nutritional answers; this evaluation will upload an unseen food photograph.`},
  {name: 'static', goal: 'Build an offline static counter site. Separate index.html, app.js and style.css, using relative URLs. Heading Static counter. A button with exact accessible name Increment increases an element id=count from 0 to 1,2,... . No native routines or model calls. Show the count visibly.'},
  {name: 'tracker', goal: "Build a calorie tracker with index.html and browser JavaScript plus one finite JavaScript routine named tracker, exported as entry. Use entry:\"tracker\", requirements:[\"machine.state.read\",\"machine.state.write\"]. The page has an input aria-label=Calories and a button with exact accessible name Add. Element id=total initially shows 0. Adding 300 then 100 persists a total of 400 through machine.state.read/machine.state.write at key calories. Reload reads and shows that same total. The stored value is {total:number}. Use the scoped HTTP API and wait for its execution outcome. Every new action gets a new requestId. The tracker input is an object {action:\"read\"|\"add\",amount?:number}; successful output is {total:number}. Implement versioned read then write with current version. Only machine.state.read and machine.state.write are external tools/requirements. Never assume the missing State value is an object. Frontend calls only the tracker export; machine.state.read/machine.state.write are backend calls and have no browser endpoints. Read actions do not write."},
  {name: 'process', goal: 'Build an ordinary dependency-free Node web server as server.mjs. Listen on 127.0.0.1 at Number(process.argv[2]). Use node:http and node:fs/promises. Serve HTML with heading Process counter, button exact accessible name Increment, element id=count. GET /count returns JSON {count}. POST /increment increments and persists count in counter.json in cwd, then returns JSON {count}. GET / serves HTML whose JavaScript loads /count and invokes /increment. Restart must load the saved count. Return no Berry routines; this is an ordinary web application with its own backend.'},
]
cases.push({name: 'calories-process', goal: cases[0]!.goal + `
This variant MUST use an ordinary long-lived Node process between the browser and Berry. Include server.mjs (node:http, node:fs/promises, node:readline only), listening on 127.0.0.1 at Number(process.argv[2]) and serving the HTML/JS/CSS files from cwd. No direct Berry HTTP access or machine credentials. The evaluator connects this process's stdio to calorie_diary via machine.service.connect.
Your server implements the same relative api/calls/calorie_diary and api/executions/<encoded ID> HTTP routes used by the frontend. POST receives {requestId,input}; write one JSONL stdout frame {id:requestId,content:input}. Read stdin JSONL: {id,accepted:{executionId}} acknowledges the request, and {id,executionId,outcome} completes it. Return {executionId} to POST only after the matching acceptance. GET returns the recorded {executionId,outcome}, with outcome:null while waiting. Keep only transient reply correlations, never implement nutrition or durable diary state in the server. Logs go to stderr. Support multiple pending request IDs, preserve original IDs and inputs for retries, and bound HTTP bodies to 1 MiB. All uploaded image bytes must travel through stdout; never replace them with a URL or textual description. If stdin closes, fail pending HTTP requests instead of hanging. Serve a favicon or use an inline one. Restart begins with empty transport state and a fresh explicit stdio attachment; the diary itself remains in Berry State.`})
const only = process.argv[2]
const artifact = process.argv[3]
const repair = process.argv[4] === '--repair'
if (artifact && !only) throw new Error('An artifact replay requires one case')
if (process.argv[4] && (!artifact || !repair)) throw new Error('Use --repair only with an authored artifact')
if (only && !cases.some(item => item.name === only)) throw new Error('Expected calories, calories-process, static, tracker or process')
let photo: Buffer | undefined
if (!only || only.startsWith('calories')) {
  // Red Apple by Abhijit Tembhekar, CC BY 2.0; unchanged evaluation input.
  // https://commons.wikimedia.org/wiki/File:Red_Apple.jpg
  const url = 'https://upload.wikimedia.org/wikipedia/commons/1/15/Red_Apple.jpg'
  const response = await fetch(url, {signal: AbortSignal.timeout(30000)})
  assert.ok(response.ok && response.headers.get('content-type')?.startsWith('image/jpeg'))
  photo = Buffer.from(await response.arrayBuffer())
  assert.ok(photo.length > 1000 && photo.length < 1048576)
  writeFileSync(join(directory, 'food.jpg'), photo)
  writeFileSync(join(directory, 'food-source.txt'), `Red Apple — Abhijit Tembhekar. CC BY 2.0 https://creativecommons.org/licenses/by/2.0/\nSource: https://commons.wikimedia.org/wiki/File:Red_Apple.jpg\nDownload: ${url}\nUnmodified.\n`)
}
const browser = await chromium.launch({headless: true, channel: 'chromium'})
try {
  for (const item of cases.filter(item => !only || item.name === only)) {
    const diary = item.name.startsWith('calories'), processIO = item.name === 'calories-process'
    let feedback = '', passed = false, previous: Json = null
    for (let attempt = 1; attempt <= (artifact && !repair ? 1 : 3) && !passed; attempt++) {
      const path = join(directory, `${item.name}-${attempt}`)
      mkdirSync(path)
      const workspace = new Workspace(path)
      let hosting!: Hosting, bindings: readonly Binding[] = []
      const grants = ["machine.state.read", "machine.state.write", connection, "machine.service.connect"]
      const open = () => compose(`${path}.sqlite`, machine => {
        hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock), new ProcessServiceDriver(machine, clock, workspace, new LocalComputerResource('computer', {PATH: process.env.PATH ?? ''}, clock))])
        bindings = [...catalog.bindings, ...stateTools(machine.state!, 'user'), ...hosting.bindings,
          ...new Development(developmentAccess(machine), grants, {calls: 64, steps: 192, concurrency: 2, timeout: 300000}, clock, undefined, workspaceBuildInput(workspace)).bindings]
        return bindings
      }, 2, {load: compositionLoader(catalog, grants, code)})
      let machine = await open(), host: Host | undefined
      const page = await browser.newPage()
      const errors: string[] = [], httpErrors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
      page.on('response', response => {
        if (response.status() >= 400 && httpErrors.length < 8) httpErrors.push(`${response.request().method()} ${new URL(response.url()).pathname}: HTTP ${response.status()}`)
      })
      const started = Date.now(), before = requests
      let serviceId = '', installation = '', url = '', produced = false, expectedTotal = ''
      const submissions: {url: string; body: any}[] = []
      page.on('request', request => {
        if (request.method() === 'POST' && request.url().includes('api/calls/calorie_diary')) submissions.push({url: request.url(), body: request.postDataJSON()})
      })
      try {
        const root = await machine.prepare(buildComposition([authorSource(item.name === 'tracker' ? 'tracker' : diary ? 'calorie_diary' : '')], 'author'), [connection])
        const outcome: {status: string; content: Json} = artifact && attempt === 1 ? {status: 'completed', content: JSON.parse(readFileSync(artifact, 'utf8'))} : await machine.run(await machine.invoke(root, 'author',
          item.goal + (feedback ? `\nPrevious authored artifact: ${JSON.stringify(previous)}\nObserved failure: ${feedback}. Correct the failed fields/behavior and preserve the working parts. Native entry is a routine name, never an HTML file.` : ''),
          {calls: 2, steps: 8, concurrency: 1, deadline: Date.now() + 480000}))
        assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
        const authored = outcome.content as {files: {path: string; mimeType: string; text: string}[]; sources: {path: string; content: string}[]; entry: string; requirements: string[]}
        previous = authored
        produced = true
        writeFileSync(`${path}.authored.json`, JSON.stringify(authored, null, 2))
        if (diary) {
          const entry = authored.sources.map(source => parseSource(source.content)).find(source => source.definition.name === 'calorie_diary')
          assert.ok(entry && 'code' in entry, 'calorie_diary must have language: javascript and executable code. A model prompt cannot implement a no-inference State read or deterministic CAS loop.')
        }
        let seq = 0
        const call = async (name: string, input: Json) => {
          const binding = bindings.find(value => value.id === name)!
          assert.ok('tool' in binding)
          const result = await binding.tool.execute(input, {id: `eval-${item.name}-${++seq}`, signal: AbortSignal.timeout(30000)})
          assert.equal(result.isError, false, JSON.stringify(result.content))
          return result.content as any
        }
        if (item.name !== 'process') {
          const resources = authored.files.map(file => ({uri: `file:///${file.path}`, mimeType: file.mimeType, path: '../' + file.path}))
          for (const file of authored.files) await workspace.write(file.path, file.text, undefined, new AbortController().signal)
          for (const source of authored.sources) await workspace.write('native/' + source.path, source.content, undefined, new AbortController().signal)
          await workspace.write('native/package.yaml', stringify({exports: authored.entry ? [authored.entry] : [], resources}), undefined, new AbortController().signal)
          const built = await call("machine.package.build", {manifest: 'native/package.yaml'})
          installation = (await call("machine.package.prepare", {root: built.root, permissions: authored.requirements})).root
        }
        let port = 0
        if (item.name === 'process' || processIO) {
          const reservation = createServer(); await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
          port = (reservation.address() as {port: number}).port
          await new Promise<void>(resolve => reservation.close(() => resolve()))
          for (const file of authored.files) {
            await workspace.createDirectory(dirname(file.path), new AbortController().signal)
            if (item.name === 'process') await workspace.write(file.path, file.text, undefined, new AbortController().signal)
          }
          const service = await call("machine.service.start", {name: processIO ? 'Photo diary process' : 'Process counter', command: process.execPath, args: ['server.mjs', String(port)], url: `http://127.0.0.1:${port}/`, restore: true})
          serviceId = service.id
        } else {
          serviceId = (await call("machine.service.serve", {name: item.name, root: installation, index: 'file:///index.html'})).id
        }
        const attach = async () => {
          if (!processIO) return
          const wiring = await machine.prepare(buildComposition([{path: 'connect.md', content: `---
name: connect
description: Connect an explicit process to an installed recipient.
language: javascript
input: {type: object}
output: {type: object}
tools: ${JSON.stringify(grants)}
---
export default async function(input, tools) { return tools['machine.service.connect'](input) }`}], 'connect', [], grants), grants)
          const id = await machine.invoke(wiring, 'connect', {id: serviceId, recipient: {root: installation, entry: authored.entry,
            limits: {calls: 64, steps: 192, concurrency: 2, timeout: 300000}}},
            {calls: 128, steps: 384, concurrency: 2, deadline: Date.now() + 600000})
          const outcome = await machine.run(id)
          assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
        }
        const entry = machine.installations.find(value => value.root === root)!.installation.exports[0]!
        host = new Host(machine, {token: 'x'.repeat(32), entry, limits: {calls: 64, steps: 192, concurrency: 2, timeout: 300000}}, clock, [hosting.resource, hosting.scheduleResource])
        await host.listen()
        await attach()
        url = ((await hosting.services.list() as any[]).find(value => value.id === serviceId)).observation.url
        for (let retry = 0; ; retry++) {
          try { await page.goto(url, {timeout: 5000}); break } catch (error) { if (retry >= 30) throw error; await new Promise(resolve => setTimeout(resolve, 100)) }
        }
        if (diary) {
          const checkImages = async () => assert.deepEqual(await page.locator('img:visible').evaluateAll(images => images
            .filter(image => !(image as HTMLImageElement).naturalWidth).map(image => image.outerHTML)), [], 'Visible images must load; empty previews must be hidden')
          await page.waitForFunction(() => document.querySelector('#entry-count')?.textContent?.trim() === '0')
          await checkImages()
          const initialRequests = requests
          await page.reload()
          await page.waitForFunction(() => document.querySelector('#entry-count')?.textContent?.trim() === '0')
          assert.equal(requests, initialRequests, 'Viewing an empty diary does not invoke inference')
          const beforeInvalid = submissions.length
          await page.getByLabel('Food photo', {exact: true}).setInputFiles({name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('This is not an image')})
          if (await page.getByRole('button', {name: 'Analyze', exact: true}).isEnabled()) await page.getByRole('button', {name: 'Analyze', exact: true}).click()
          assert.equal(submissions.length, beforeInvalid, 'Non-image files are rejected before calling the backend')
          assert.equal(requests, initialRequests)
          await page.getByLabel('Food photo', {exact: true}).setInputFiles({name: 'food.jpg', mimeType: 'image/jpeg', buffer: photo!})
          await page.getByRole('button', {name: 'Analyze', exact: true}).click()
          const disconnected = Promise.withResolvers<never>()
          const observer = processIO ? setInterval(() => {
            const errors = (hosting.connections.observations() as {errors: Json[]}).errors
            if (errors.length) disconnected.reject(new Error(`Process connection failed: ${JSON.stringify(errors)}`))
          }, 100) : undefined
          try { await Promise.race([page.waitForFunction(() => document.querySelector('#entry-count')?.textContent?.trim() === '1', undefined, {timeout: 180000}), disconnected.promise]) }
          finally { clearInterval(observer) }
          assert.equal(requests, initialRequests + 1, 'One upload requires one vision inference')
          const sent = JSON.parse(readFileSync(join(directory, `request-${requests}.json`), 'utf8'))
          assert.ok(JSON.stringify(sent).includes(`data:image/jpeg;base64,${photo!.toString('base64')}`), 'Exact uploaded bytes reach the configured model')
          const saved = (await machine.state!.get('user', 'calorie_diary')).value as any
          assert.equal(saved.entries.length, 1)
          assert.match(saved.entries[0].food, /apple/i)
          for (const key of ['calories', 'protein', 'fat', 'carbs']) assert.ok(typeof saved.entries[0][key] === 'number' && saved.entries[0][key] >= 0)
          assert.ok(saved.total > 0 && saved.total < 1000 && saved.entries[0].uncertainty.trim())
          expectedTotal = String(saved.total)
          assert.equal((await page.locator('#total').innerText()).trim(), expectedTotal)
          const addition = submissions.find(value => value.body.input?.action === 'add')!
          assert.ok(addition)
          if (processIO) {
            const executions = machine.executions.filter(value => value.requestId?.startsWith('input:') && !value.parentCallId)
            const upload = executions.find(value => value.input === address(addition.body.input))
            assert.ok(upload, 'The exact upload must enter through the process endpoint')
            assert.equal(machine.executions.some(value => value.requestId?.startsWith('site:')), false, 'There is no direct site-to-machine bypass')
            writeFileSync(`${path}.trace.json`, JSON.stringify({serviceId, imageBytes: photo!.length, input: upload.input,
              executions: machine.queries.list({rootId: upload.id, limit: 128}).items.map(value => ({id: value.id,
                name: value.target.definition.name, parentCallId: value.parentCallId, outcome: value.outcome,
                calls: value.calls.map(call => ({id: call.id, target: call.target?.id, childId: call.childId, outcome: call.outcome}))}))}, null, 2))
          }
          const beforeReplay = requests
          const replay = async (body: any) => {
            const response = await page.request.post(addition.url, {data: body})
            assert.ok(response.ok(), await response.text())
            const {executionId} = await response.json()
            const outcome = await machine.run(executionId)
            assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
            return executionId
          }
          const first = await replay(addition.body)
          assert.equal(await replay(addition.body), first, 'Transport retry uses the same accepted execution')
          await replay({...addition.body, requestId: 'new-transport-same-entry'})
          assert.equal(requests, beforeReplay, 'An existing entry ID is not analyzed twice')
          assert.deepEqual((await machine.state!.get('user', 'calorie_diary')).value, saved)
          const invalid = await page.request.post(addition.url, {data: {requestId: 'missing-image', input: {action: 'add', id: 'invalid'}}})
          if (invalid.ok()) assert.equal((await machine.run((await invalid.json()).executionId)).status, 'failed')
          assert.equal(requests, beforeReplay)
          assert.deepEqual((await machine.state!.get('user', 'calorie_diary')).value, saved)
          await page.reload()
          await page.waitForFunction(() => document.querySelector('#entry-count')?.textContent?.trim() === '1')
          await checkImages()
          assert.equal(requests, beforeReplay)
          await page.setViewportSize({width: 390, height: 844})
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Mobile layout must not overflow horizontally')
          await page.screenshot({path: `${path}.mobile.png`, fullPage: true})
          await page.setViewportSize({width: 1280, height: 720})
        } else if (item.name === 'tracker') {
          await page.waitForFunction(() => document.querySelector('#total')?.textContent?.trim() === '0')
          await page.getByLabel('Calories', {exact: true}).fill('300')
          await page.getByRole('button', {name: 'Add', exact: true}).click()
          await page.waitForFunction(() => document.querySelector('#total')?.textContent?.trim() === '300')
          await page.getByLabel('Calories', {exact: true}).fill('100')
          await page.getByRole('button', {name: 'Add', exact: true}).click()
          await page.waitForFunction(() => document.querySelector('#total')?.textContent?.trim() === '400')
          assert.deepEqual((await machine.state!.get('user', 'calories')).value, {total: 400}, 'The UI must use real machine data, not only browser storage')
          assert.ok(machine.executions.flatMap(execution => execution.calls).filter(call => call.target?.id === "machine.state.write" && call.outcome?.status === 'completed').length >= 2)
        } else {
          await page.getByRole('button', {name: 'Increment', exact: true}).click()
          await page.waitForFunction(() => document.querySelector('#count')?.textContent?.trim() === '1')
        }
        await page.screenshot({path: `${path}.png`})
        const providerCount = requests
        if (item.name !== 'static') {
          await host.close(); host = undefined; machine = await open()
          host = new Host(machine, {token: 'x'.repeat(32), entry, limits: {calls: 64, steps: 192, concurrency: 2, timeout: 300000}}, clock, [hosting.resource, hosting.scheduleResource])
          await host.listen()
          await attach()
          url = ((await hosting.services.list() as any[]).find(value => value.id === serviceId)).observation.url
          for (let retry = 0; ; retry++) {
            try { await page.goto(url, {timeout: 5000}); break } catch (error) { if (retry >= 30) throw error; await new Promise(resolve => setTimeout(resolve, 100)) }
          }
          await page.waitForFunction(({selector, text}) => document.querySelector(selector)?.textContent?.trim() === text,
            {selector: item.name === 'tracker' || diary ? '#total' : '#count', text: item.name === 'tracker' ? '400' : diary ? expectedTotal : '1'})
        }
        assert.equal(requests, providerCount, 'Viewing, actions and recovery do not invoke a model')
        assert.deepEqual(errors, [])
        assert.deepEqual(httpErrors, [])
        passed = true
        reports.push({case: item.name, attempt, status: 'passed', milliseconds: Date.now() - started, providerRequests: requests - before, installation, serviceId})
      } catch (error) {
        const evidence = {httpErrors, errors, text: (await page.locator('body').innerText().catch(() => '')).slice(0, 2000),
          services: await hosting.services.list().catch(() => []),
          connections: hosting.connections.observations(),
          executions: machine.executions.filter(execution => execution.requestId?.startsWith('site:') || execution.requestId?.startsWith('input:')).map(execution => ({outcome: execution.outcome,
            calls: execution.calls.map(call => ({target: call.target?.id ?? null, outcome: call.outcome}))}))}
        writeFileSync(`${path}.failure.json`, JSON.stringify(evidence, null, 2))
        feedback = `${error instanceof Error ? error.message : String(error)}\nObserved browser and native execution evidence: ${JSON.stringify(evidence)}`
          + (item.name === 'tracker' ? "\nThe only site routes are relative api/calls/<export> and api/executions/<encoded executionId>. A leading slash bypasses the site's scoped base path; /api/tracker does not exist. Native guest JavaScript has no browser APIs such as crypto." : '')
        reports.push({case: item.name, attempt, status: 'failed', milliseconds: Date.now() - started, providerRequests: requests - before, reason: feedback})
      } finally {
        await page.close(); await host?.close(); await hosting.schedules.close(); await hosting.resource.close?.(); await machine.close(); await workspace.close()
      }
      writeFileSync(join(directory, 'report.json'), JSON.stringify({model: 'minimax/minimax-m3', connection, artifact: artifact ?? null, repair, requests, reports}, null, 2))
      console.log(JSON.stringify(reports.at(-1)))
      // Feedback can repair an artifact. A provider timeout or admission failure
      // supplies none; repeating the same request with a fresh deadline is not repair.
      if (!produced) break
    }
    if (!passed) process.exitCode = 1
  }
} finally { await browser.close(); await code.close() }
