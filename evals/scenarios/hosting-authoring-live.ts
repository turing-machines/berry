import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {scenario} from '../scenario.ts'
import {compose} from '../../composition/compose.ts'
import {models} from '../../composition/models.ts'
import {modelDefaults} from '../../composition/model-defaults.ts'
import {compositionLoader} from '../../composition/native.ts'
import {Hosting} from '../../composition/hosting.ts'
import {HttpServiceDriver} from '../../composition/http-service.ts'
import {ProcessServiceDriver} from '../../components/computer/service.ts'
import {LocalComputerResource} from '../../components/computer/resource.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Usage} from '../../machine/usage.ts'
import {buildComposition} from '../../native/build.ts'
import type {CompositionLoader} from '../../machine/installations.ts'
import type {Service} from '../../machine/services.ts'
import type {Json} from '../../machine/memory/value.ts'

export default scenario({id: 'hosting-authoring-live', version: '1', boundary: 'api', modelMode: 'live', timeoutMs: 240000, evidenceBytes: 33554432,
  description: 'A real configured model authors a static site and a persistent Node API. Both run privately through actual Services; the browser and restart are checked without model repairs.',
  async run(context) {
    const budget = String(context.input.budgetUSD), preflight = context.input.preflight === true
    assert.ok(Number(budget) > 0 && Number(budget) <= 1, 'Supply a finite live allowance up to USD 1')
    assert.ok(preflight || process.env.OPENROUTER_API_KEY, 'The configured model credential is required')
    const clock = new SystemClock(), code = new JavaScript(), workspace = new Workspace(context.workspace)
    const computer = new LocalComputerResource('computer', {PATH: process.env.PATH ?? ''}, clock, undefined, undefined, join(context.directory, 'owners'))
    const connection = modelDefaults.generation.request, permissions = [connection, 'machine.service.start', 'machine.service.serve']
    const requests: {model: string; status?: number}[] = []
    let native!: CompositionLoader, hosting!: Hosting, usage!: Usage
    const load: CompositionLoader = (...args) => native(...args)
    load.describe = (...args) => native.describe?.(...args) ?? {}
    const machine = await compose(join(context.directory, 'machine.sqlite'), machine => {
      usage = new Usage(machine.state!, machine.revision, budget, context.log)
      const catalog = models([new OpenRouterComponent()], {openrouter: process.env.OPENROUTER_API_KEY ?? 'preflight'}, async (url, init) => {
        assert.equal(preflight, false); assert.ok(requests.length < 2, 'One bounded authoring turn; no silent repair loop')
        const record = {model: String(JSON.parse(String(init?.body)).model), status: 0}; requests.push(record)
        const response = await fetch(url, init); record.status = response.status; return response
      }, [connection], usage, [connection])
      native = compositionLoader(catalog, permissions, code)
      hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock), new ProcessServiceDriver(machine, clock, workspace, computer)])
      return [...catalog.bindings, ...hosting.bindings]
    }, 1, {clock, load, log: context.log})
    context.defer('owners', async () => {await hosting.close(); await machine.close(); await computer.close(); await workspace.close(); await code.close()})
    context.collect('requests', () => context.evidence.json('requests', requests))
    context.collect('usage', async () => {await context.evidence.json('usage', await usage.read())})
    context.collect('history', async () => {await context.evidence.save('history.bundle', await machine.export(), 'application/json')})
    const author = {path: 'author.md', content: `---
name: author
description: Create two independent ordinary web applications.
model: {select: {operation: generation}, max_output_tokens: 4096}
output:
  type: object
  properties:
    html: {type: string}
    server: {type: string}
  required: [html, server]
  additionalProperties: false
---
Return complete executable UTF-8 source in two fields, without Markdown fences. No dependencies, credentials, network downloads or Berry administrative API. Follow the input contract exactly.`}
    const root = await machine.prepare(buildComposition([author], 'author'), [connection])
    // Check the browser dependency before spending on source generation. The
    // canonical runner supplies its read-only cache with --browser-directory.
    const browser = await chromium.launch({headless: true, channel: 'chromium'})
    context.defer('browser', () => browser.close())
    const limits = {calls: 4, steps: 16, concurrency: 1, deadline: Date.now() + 180000}
    const goals = 'html: an offline HTML page with title Private counter, h1 Private counter, button with exact accessible name Increment and visible element id=count initially 0. Clicking increments the displayed count. Inline CSS and JavaScript, no external resources, use a data URL favicon. server: an ES module for Node 24 using only node:http and node:fs/promises. Listen on 127.0.0.1 at Number(process.argv[2]). GET / returns a simple HTML page containing Private API. GET /count returns JSON {count}. POST /increment durably increments count in counter.json in cwd and returns JSON {count}. Load the persisted count at startup. Await file persistence before replying. Request bodies are unused. Reject unsupported paths. This is an ordinary private HTTP server, independent of the static page. Never call process.exit except on fatal startup failure.'
    if (preflight) {await context.evidence.json('result', {preflight: true, requests: 0}); return}
    const outcome = await machine.run(await machine.invoke(root, 'author', goals, limits))
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const artifact = outcome.content as {html: string; server: string}
    await context.evidence.json('authored', artifact)
    const call = async (tool: string, input: Json) => {
      const entry = {path: 'launch.md', content: `---\nname: launch\ndescription: Admit one private service.\nlanguage: javascript\ninput: {type: object}\noutput: {type: object}\ntools: [${tool}]\n---\nexport default (input, tools) => tools[${JSON.stringify(tool)}](input)`}
      const root = await machine.prepare(buildComposition([entry], 'launch', [], [tool]), [tool])
      const result = await machine.run(await machine.invoke(root, 'launch', input, limits))
      assert.equal(result.status, 'completed', JSON.stringify(result))
      const service = result.content as unknown as Service
      assert.equal(service.status, 'running', JSON.stringify(service))
      return service
    }
    const siteRoot = await machine.prepare(buildComposition([], null, [], [], [], [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from(artifact.html).toString('base64')}]), [])
    const site = await call('machine.service.serve', {name: 'Private counter', root: siteRoot, index: 'file:///index.html', restore: true})
    const siteUse = await hosting.services.endpoint(site.id, context.signal)
    const page = await browser.newPage(), failures: string[] = []
    page.on('pageerror', error => failures.push(error.message))
    await page.goto(siteUse.endpoint.url)
    assert.equal(await page.locator('#count').innerText(), '0')
    await page.getByRole('button', {name: 'Increment', exact: true}).click()
    await page.getByRole('button', {name: 'Increment', exact: true}).click()
    assert.equal(await page.locator('#count').innerText(), '2'); assert.deepEqual(failures, [])
    await context.evidence.save('static.png', await page.screenshot(), 'image/png')
    await page.close()
    assert.equal((await hosting.services.record(site.id))?.status, 'running', 'Closing a view keeps hosting alive')
    await writeFile(join(context.workspace, 'server.mjs'), artifact.server)
    const reservation = createServer()
    await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
    const port = (reservation.address() as {port: number}).port
    await new Promise<void>(resolve => reservation.close(() => resolve()))
    const url = `http://127.0.0.1:${port}/`
    const server = await call('machine.service.start', {name: 'Private API', command: process.execPath, args: ['server.mjs', String(port)], url, restore: true})
    assert.deepEqual(await (await fetch(url + 'count', {signal: context.signal})).json(), {count: 0})
    assert.deepEqual(await (await fetch(url + 'increment', {method: 'POST', signal: context.signal})).json(), {count: 1})
    const old = await hosting.services.endpoint(server.id, context.signal)
    await hosting.services.restart(server.id)
    assert.equal(old.signal.aborted, true)
    assert.equal((await hosting.services.record(server.id))?.incarnation, 1)
    assert.deepEqual(await (await fetch(url + 'count', {signal: context.signal})).json(), {count: 1})
    assert.deepEqual(await (await fetch(url + 'increment', {method: 'POST', signal: context.signal})).json(), {count: 2})
    assert.equal((await hosting.services.record(site.id))?.status, 'running')
    await context.evidence.json('result', {preflight: false, static: true, process: true, persisted: true, independent: true,
      private: true, inferenceOnRestart: false, requests: requests.length, connection})
  },
  graders: [{id: 'hosting-authoring', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('result')
    return {status: result.preflight ? 'inconclusive' : ['static', 'process', 'persisted', 'independent', 'private'].every(key => result[key] === true)
      && result.inferenceOnRestart === false && Number(result.requests) >= 1 && Number(result.requests) <= 2 ? 'pass' : 'fail',
      explanation: 'A live model supplied both sources; real browser clicks, HTTP mutation and process restart verified behavior. No real-media, Cloud ingress or unrestricted authoring claim.',
      evidence: result.preflight ? ['result', 'requests', 'usage', 'history.bundle'] : ['result', 'requests', 'usage', 'authored', 'static.png', 'history.bundle']}
  }}],
})
