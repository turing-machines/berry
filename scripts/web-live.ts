import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { chromium } from 'playwright-core'
import { models } from '../composition/models.ts'
import { compose } from '../composition/compose.ts'
import { Hosting } from '../composition/hosting.ts'
import { Host } from '../composition/host.ts'
import { developmentAccess } from '../composition/development.ts'
import { developmentTools } from '../routines/development.ts'
import { buildComposition } from '../routines/build.ts'
import { compositionLoader } from '../routines/load.ts'
import { parseSource } from '../routines/parse.ts'
import { stateTools } from '../machine/state.ts'
import type { Json } from '../machine/memory/value.ts'
import type { Binding } from '../machine/control/step.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { SystemClock } from '../adapters/clock/system.ts'

// Paid authoring quality is evaluated separately from deterministic lifecycle
// tests. Real browser actions, HTTP receipts and reopened State judge the output.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-web-live-'))
console.log(`Web authoring evaluations: ${directory}`)
const clock = new SystemClock(), code = new JavaScript(), reports: Json[] = []
let requests = 0
const connection = process.env.BERRY_WEB_THINKING === '1' ? 'openrouter-deepseek-flash' : 'openrouter-deepseek-flash-non-thinking'
const catalog = models(readFileSync('assemblies/models.yaml', 'utf8'), {openrouter: process.env.OPENROUTER_API_KEY}, (url, init) => {
  const request = JSON.parse(String(init?.body))
  assert.equal(request.model, 'deepseek/deepseek-v4-flash')
  assert.ok(++requests <= 12, 'Authoring request allowance exceeded')
  writeFileSync(join(directory, `request-${requests}.json`), JSON.stringify(request, null, 2))
  return fetch(url, init)
}, [connection])
const browser = await chromium.launch({headless: true, channel: 'chromium'})
const cases = [
  {name: 'static', goal: 'Build an offline static counter site. Separate index.html, app.js and style.css, using relative URLs. Heading Static counter. A button with exact accessible name Increment increases an element id=count from 0 to 1,2,... . No native routines or model calls. Show the count visibly.'},
  {name: 'tracker', goal: 'Build a calorie tracker with index.html and browser JavaScript plus one finite JavaScript routine named tracker, exported as entry. Use entry:"tracker", requirements:["get_state","set_state"]. The page has an input aria-label=Calories and a button with exact accessible name Add. Element id=total initially shows 0. Adding 300 then 100 persists a total of 400 through get_state/set_state at key calories. Reload reads and shows that same total. The stored value is {total:number}. Use the scoped HTTP API and wait for its execution outcome. Every new action gets a new requestId. The tracker input is an object {action:"read"|"add",amount?:number}; successful output is {total:number}. Implement versioned read then write with current version. Only get_state and set_state are external tools/requirements. Never assume the missing State value is an object. Frontend calls only the tracker export; get_state/set_state are backend calls and have no browser endpoints. Read actions do not write.'},
  {name: 'process', goal: 'Build an ordinary dependency-free Node web server as server.mjs. Listen on 127.0.0.1 at Number(process.argv[2]). Use node:http and node:fs/promises. Serve HTML with heading Process counter, button exact accessible name Increment, element id=count. GET /count returns JSON {count}. POST /increment increments and persists count in counter.json in cwd, then returns JSON {count}. GET / serves HTML whose JavaScript loads /count and invokes /increment. Restart must load the saved count. Return no Berry routines; this is an ordinary web application with its own backend.'},
]
const only = process.argv[2]
const artifact = process.argv[3]
if (artifact && !only) throw new Error('An artifact replay requires one case')
if (only && !cases.some(item => item.name === only)) throw new Error('Expected static, tracker or process')
const reference = parseSource(readFileSync('bundles/development/build.md', 'utf8'))
const instructions = 'instructions' in reference ? reference.instructions : ''
const section = (start: string, end: string) => {
  const from = instructions.indexOf(start), to = instructions.indexOf(end, from)
  assert.ok(from >= 0 && to > from, 'Native authoring reference boundaries changed')
  return instructions.slice(from, to)
}
const nativeReference = section('A source is a Markdown file', 'To reuse an installed library')
  + section('For exact logic, use', 'Translate required control flow')
const guide = `Native format reference (applies to Berry routines only):\n${nativeReference}\n
For this authoring evaluation, return source artifacts rather than a development report. The required JSON is {files:[{path,mimeType,text}],sources:[{path,content}],entry:string,requirements:string[]}.
Files are ordinary UTF-8; the evaluation runner encodes them as bundle bytes and calls real build_agent, install_agent and serve Tools. Only Markdown routine definitions belong in sources. Never duplicate HTML, CSS or ordinary JS files in sources. Use sources:[],requirements:[],entry:"" for a static site or ordinary Node server. No Markdown wrapping.
Native routine source uses YAML frontmatter between --- lines: name, description, language: javascript, input/output JSON schemas, tools: [get_state,set_state]. Body exports function step({state,input,results}).
Initial state is null. Return {state:<retainedJSON>,consume:[],calls:[{target:'get_state',args:{key:'calories'}}]}.
Later results[0].outcome contains status and content. get_state returns {version,value}; missing value is null. set_state({key,version,value}) returns {version,value}. Declare output:{type:object}; finish with {state,consume:results.map(r=>r.id),calls:[],result:{status:'completed',content:{total:...}}}. Propagate non-completed outcomes unchanged. Host state tools are not JavaScript globals. Do not issue calls on every step; keep explicit phase in state.
Site native API: relative POST api/calls/tracker with application/json {requestId:crypto.randomUUID(),input:{action:'read'}} gives {executionId}. Poll relative GET api/executions/<encodeURIComponent(executionId)> until outcome is non-null. Read outcome.content.total only after status completed. Every request action needs its own ID. No owner token, no CORS, no external CDNs. Vanilla browser HTML/JS. Do not hard-code the unguessable serving path.`
try {
  for (const item of cases.filter(item => !only || item.name === only)) {
    let feedback = '', passed = false, previous: Json = null
    for (let attempt = 1; attempt <= (artifact ? 1 : 3) && !passed; attempt++) {
      const path = join(directory, `${item.name}-${attempt}`)
      mkdirSync(path)
      const workspace = new Workspace(path)
      let hosting!: Hosting, bindings: readonly Binding[] = []
      const grants = ['get_state', 'set_state', connection]
      const open = () => compose(`${path}.sqlite`, machine => {
        hosting = new Hosting(machine, clock, workspace, {PATH: process.env.PATH ?? ''})
        bindings = [...catalog.bindings, ...stateTools(machine.state!, 'user'), ...hosting.bindings,
          ...developmentTools(developmentAccess(machine), grants, {calls: 64, steps: 192, concurrency: 2, timeout: 300000}, clock)]
        return bindings
      }, 2, {load: compositionLoader(catalog, grants, code)})
      let machine = await open(), host: Host | undefined
      const page = await browser.newPage()
      const errors: string[] = [], httpErrors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('response', response => {
        if (response.status() >= 400 && httpErrors.length < 8) httpErrors.push(`${response.request().method()} ${new URL(response.url()).pathname}: HTTP ${response.status()}`)
      })
      const started = Date.now(), before = requests
      let serviceId = '', installation = '', url = '', produced = false
      try {
        const root = await machine.install(buildComposition([{path: 'author.md', content: `---
name: author
description: Author ordinary web applications.
model: {select: {operation: generation}, max_output_tokens: 16384, effort: ${process.env.BERRY_WEB_THINKING === '1' ? 'high' : 'none'}}
output:
  type: object
  properties:
    files: {type: array, items: {type: object, properties: {path: {type: string}, mimeType: {type: string}, text: {type: string}}, required: [path,mimeType,text], additionalProperties: false}}
    sources: {type: array, description: 'Only native Berry Markdown routines. Empty for a static site or Node server. Never HTML/CSS/JS assets.', items: {type: object, properties: {path: {type: string}, content: {type: string}}, required: [path,content], additionalProperties: false}}
    entry: {type: string, enum: [${JSON.stringify(item.name === 'tracker' ? 'tracker' : '')}], description: 'Native Berry routine name. Never an HTML or Node file.'}
    requirements: {type: array, items: {type: string}, description: 'External tool names. The tracker uses get_state and set_state; static sites and ordinary Node servers need no Berry tools.'}
  required: [files,sources,entry,requirements]
  additionalProperties: false
---
${guide}`}], 'author'), [connection])
        const outcome: {status: string; content: Json} = artifact ? {status: 'completed', content: JSON.parse(readFileSync(artifact, 'utf8'))} : await machine.run(await machine.startInstalled(root, 'author',
          item.goal + (feedback ? `\nPrevious authored artifact: ${JSON.stringify(previous)}\nObserved failure: ${feedback}. Correct the failed fields/behavior and preserve the working parts. Native entry is a routine name, never an HTML file.` : ''),
          {calls: 2, steps: 8, concurrency: 1, deadline: Date.now() + 480000}))
        assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
        const authored = outcome.content as {files: {path: string; mimeType: string; text: string}[]; sources: {path: string; content: string}[]; entry: string; requirements: string[]}
        previous = authored
        produced = true
        writeFileSync(`${path}.authored.json`, JSON.stringify(authored, null, 2))
        let seq = 0
        const call = async (name: string, input: Json) => {
          const binding = bindings.find(value => value.id === name)!
          assert.ok('tool' in binding)
          const result = await binding.tool.execute(input, {id: `eval-${item.name}-${++seq}`, signal: AbortSignal.timeout(30000)})
          assert.equal(result.isError, false, JSON.stringify(result.content))
          return result.content as any
        }
        let port = 0
        if (item.name === 'process') {
          const reservation = createServer(); await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
          port = (reservation.address() as {port: number}).port
          await new Promise<void>(resolve => reservation.close(() => resolve()))
          for (const file of authored.files) await workspace.write(file.path, file.text, undefined, new AbortController().signal)
          const service = await call('start_service', {name: 'Process counter', command: process.execPath, args: ['server.mjs', String(port)], url: `http://127.0.0.1:${port}/`, restore: true})
          serviceId = service.id
        } else {
          const built = await call('build_agent', {sources: authored.sources, ...(authored.entry ? {entry: authored.entry} : {}), requirements: authored.requirements,
            resources: authored.files.map(file => ({uri: `file:///${file.path}`, mimeType: file.mimeType, blob: Buffer.from(file.text).toString('base64')}))})
          installation = (await call('install_agent', {root: built.root, permissions: authored.requirements})).root
          serviceId = (await call('serve', {name: item.name, root: installation, index: 'file:///index.html'})).id
        }
        const entry = machine.installations.find(value => value.root === root)!.installation.exports[0]!
        host = new Host(machine, {token: 'x'.repeat(32), entry, limits: {calls: 64, steps: 192, concurrency: 2, timeout: 300000}}, clock, [hosting.resource, hosting.scheduleResource])
        await host.listen()
        url = ((await hosting.services.list() as any[]).find(value => value.id === serviceId)).observation.url
        for (let retry = 0; ; retry++) {
          try { await page.goto(url, {timeout: 5000}); break } catch (error) { if (retry >= 30) throw error; await new Promise(resolve => setTimeout(resolve, 100)) }
        }
        if (item.name === 'tracker') {
          await page.waitForFunction(() => document.querySelector('#total')?.textContent?.trim() === '0')
          await page.getByLabel('Calories', {exact: true}).fill('300')
          await page.getByRole('button', {name: 'Add', exact: true}).click()
          await page.waitForFunction(() => document.querySelector('#total')?.textContent?.trim() === '300')
          await page.getByLabel('Calories', {exact: true}).fill('100')
          await page.getByRole('button', {name: 'Add', exact: true}).click()
          await page.waitForFunction(() => document.querySelector('#total')?.textContent?.trim() === '400')
          assert.deepEqual((await machine.state!.get('user', 'calories')).value, {total: 400}, 'The UI must use real machine data, not only browser storage')
          assert.ok(machine.executions.flatMap(execution => execution.calls).filter(call => call.target?.id === 'set_state' && call.outcome?.status === 'completed').length >= 2)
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
          url = ((await hosting.services.list() as any[]).find(value => value.id === serviceId)).observation.url
          for (let retry = 0; ; retry++) {
            try { await page.goto(url, {timeout: 5000}); break } catch (error) { if (retry >= 30) throw error; await new Promise(resolve => setTimeout(resolve, 100)) }
          }
          await page.waitForFunction(({selector, text}) => document.querySelector(selector)?.textContent?.trim() === text,
            {selector: item.name === 'tracker' ? '#total' : '#count', text: item.name === 'tracker' ? '400' : '1'})
        }
        assert.equal(requests, providerCount, 'Viewing, actions and recovery do not invoke a model')
        assert.deepEqual(errors, [])
        passed = true
        reports.push({case: item.name, attempt, status: 'passed', milliseconds: Date.now() - started, providerRequests: requests - before, installation, serviceId})
      } catch (error) {
        const evidence = {httpErrors, errors, text: (await page.locator('body').innerText().catch(() => '')).slice(0, 2000),
          executions: machine.executions.filter(execution => execution.requestId?.startsWith('site:')).map(execution => ({outcome: execution.outcome,
            calls: execution.calls.map(call => ({target: call.target?.id ?? null, outcome: call.outcome}))}))}
        writeFileSync(`${path}.failure.json`, JSON.stringify(evidence, null, 2))
        feedback = `${error instanceof Error ? error.message : String(error)}\nObserved browser and native execution evidence: ${JSON.stringify(evidence)}`
          + (item.name === 'tracker' ? "\nThe only site routes are relative api/calls/<export> and api/executions/<encoded executionId>. A leading slash bypasses the site's scoped base path; /api/tracker does not exist. Native guest JavaScript has no browser APIs such as crypto." : '')
        reports.push({case: item.name, attempt, status: 'failed', milliseconds: Date.now() - started, providerRequests: requests - before, reason: feedback})
      } finally {
        await page.close(); await host?.close(); await hosting.schedules.close(); await hosting.services.close(); await machine.close(); await workspace.close()
      }
      writeFileSync(join(directory, 'report.json'), JSON.stringify({model: 'deepseek/deepseek-v4-flash', connection, artifact: artifact ?? null, requests, reports}, null, 2))
      console.log(JSON.stringify(reports.at(-1)))
      // Feedback can repair an artifact. A provider timeout or admission failure
      // supplies none; repeating the same request with a fresh deadline is not repair.
      if (!produced) break
    }
    if (!passed) process.exitCode = 1
  }
} finally { await browser.close(); await code.close() }
