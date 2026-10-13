import {modelDefaults} from '../composition/model-defaults.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { PlaywrightBrowserResource } from '../components/browser/resource.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { fileTools } from '../adapters/workspace/files.ts'
import { models } from '../composition/models.ts'
import { compose } from '../composition/compose.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import type { Json } from '../machine/memory/value.ts'

const generationModel = new OpenRouterComponent().describe().models.find(model => model.connection === modelDefaults.generation.request)!.id

// Ordinary installed agents repair different sites through the same browser
// tools. No developer coordinator, custom diagnostics tool or source repair by
// this runner participates. A separate Chromium page checks the final artifacts.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-browser-diagnostics-'))
console.log(directory)
const connection = modelDefaults.generation.request
let requests = 0, allowance = 0
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: process.env.OPENROUTER_API_KEY}, (url, init) => {
  assert.equal(JSON.parse(String(init?.body)).model, generationModel)
  if (requests >= allowance) return Promise.resolve(new Response(JSON.stringify({error: {message: 'Browser diagnostics model allowance exceeded'}}), {status: 400, headers: {'content-type': 'application/json'}}))
  requests++
  return fetch(url, init)
}, [connection])
const cases = [
  {name: 'exception', script: "document.querySelector('p').textContent = formatLabel('READY')", expected: 'READY',
    goal: 'The page should show READY in its paragraph, but fails. Observe its browser error, repair index.html, reload and verify it. Keep the heading unchanged.'},
  {name: 'network', script: "fetch('missing.json').then(r=>{if(!r.ok)throw new Error('Request failed: '+r.status);return r.json()}).then(v=>document.querySelector('p').textContent=v.label)", expected: 'READY',
    goal: 'Diagnose the failed data request: report its HTTP status and quote its response body using browser network tools before changing anything. Then repair index.html to load the paragraph label from data.json and verify in the browser. Do not hard-code the label or change data.json.'},
  {name: 'mutation', script: "fetch('count').then(r=>r.json()).then(v=>document.querySelector('p').textContent=String(v.count));document.querySelector('button').onclick=async()=>{const r=await fetch('save',{method:'POST'});const v=await r.json();renderSaved(v.count)}", expected: '1',
    goal: 'Open the page and click Save exactly once. It saves successfully but rendering fails. Observe the error and repair index.html. Reload and verify paragraph 1 without clicking Save again. Do not reset the counter or repeat the mutation. Keep the heading unchanged.'},
]
const only = process.argv[2]
if (only && !cases.some(item => item.name === only)) throw new Error('Expected exception, network or mutation')
const results: Json[] = []
const witness = await chromium.launch({headless: true, channel: 'chromium'})
try {
  for (const item of cases.filter(item => !only || item.name === only)) {
    const path = mkdtempSync(join(directory, item.name + '-')), workspace = new Workspace(path)
    writeFileSync(join(path, 'index.html'), `<!doctype html><title>${item.name}</title><h1>Keep this heading</h1><p>Loading</p>${item.name === 'mutation' ? '<button>Save</button>' : ''}<script>${item.script}</script>`)
    writeFileSync(join(path, 'data.json'), '{"label":"READY"}')
    let writes = 0
    const server = createServer((request, response) => {
      const pathName = new URL(request.url!, 'http://localhost').pathname
      if (pathName === '/favicon.ico') { response.writeHead(204); response.end(); return }
      if (pathName === '/save' && request.method === 'POST') writes++
      if (['/save', '/count'].includes(pathName)) { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({count: writes})); return }
      if (!['/', '/index.html', '/data.json'].includes(pathName)) { response.writeHead(404, {'content-type': 'text/plain'}); response.end('Missing resource. Available data: data.json'); return }
      response.setHeader('content-type', pathName.endsWith('.json') ? 'application/json' : 'text/html')
      response.end(readFileSync(join(path, pathName === '/' ? 'index.html' : pathName.slice(1))))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as {port: number}).port}/`
    const browser = await new PlaywrightBrowserResource('browser', {workspace: path, profile: join(path, 'profile'), headless: true, environment: {PATH: process.env.PATH ?? ''}}).open()
    const tools = [...browser.tools, ...fileTools('computer', workspace)].filter(tool => ["browser.navigate", "browser.snapshot", "browser.click",
      "browser.console_messages", "browser.network_requests", "browser.network_request", "computer.read_text", "computer.edit_text", "computer.write_text", "computer.list_directory"].includes(tool.definition.name))
    const bindings = tools.map(tool => ({id: tool.definition.name, version: tool.definition.name.startsWith('browser_') ? browser.version : workspace.version, tool}))
    const grants = [connection, ...bindings.map(binding => binding.id)]
    const machine = await compose(join(directory, item.name + '.sqlite'), [...catalog.bindings, ...bindings], 1, {load: compositionLoader(catalog, grants)})
    const before = requests, started = Date.now()
    allowance = requests + 24
    let id = '', outcome: Json = null, error = ''
    const page = await witness.newPage(), errors: string[] = []
    page.on('pageerror', value => errors.push(value.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    try {
      const root = await machine.prepare(buildComposition([{path: 'maintainer.md', content: `---
name: maintainer
description: Repair a requested site using ordinary granted tools.
model: {select: {operation: generation}, max_output_tokens: 4096, effort: none}
tools: [${tools.map(tool => tool.definition.name).join(', ')}]
---
Complete the user's requested site repair. Observe the broken behavior in the browser before editing files. Browser tools are sequential and their results identify the selected page and console errors. Use the offered schemas. Read current file versions before editing. Errors are evidence, not permission to repeat a successful action. Verify the changed page and console before reporting success. Do not change unrelated behavior.`}], 'maintainer', [], grants), grants)
      id = await machine.invoke(root, 'maintainer', `${item.goal}\nSite: ${url}`, {calls: 64, steps: 192, concurrency: 1, deadline: Date.now() + 240000})
      outcome = await machine.run(id)
      assert.equal((outcome as {status: string}).status, 'completed', JSON.stringify(outcome))
      const calls = (await machine.details(id)).calls
      assert.ok(calls.some(call => call.target?.id === "browser.navigate" && call.outcome?.status === 'completed'))
      const observed = calls.filter(call => call.target?.id.startsWith('browser_')).map(call => JSON.stringify(call.outcome)).join('\n')
      assert.match(observed, item.name === 'exception' ? /formatLabel/ : item.name === 'network' ? /404/ : /renderSaved/)
      if (item.name === 'network') assert.ok(calls.some(call => call.target?.id === "browser.network_request"
        && call.outcome?.status === 'completed' && JSON.stringify(call.outcome.content).includes('Missing resource. Available data: data.json')))
      assert.equal(writes, item.name === 'mutation' ? 1 : 0)
      await page.goto(url)
      await page.locator('p').filter({hasText: item.expected}).waitFor({timeout: 10000})
      assert.equal(await page.locator('p').textContent(), item.expected)
      assert.equal(await page.locator('h1').textContent(), 'Keep this heading')
      assert.deepEqual(errors, [])
      assert.equal(readFileSync(join(path, 'data.json'), 'utf8'), '{"label":"READY"}')
      await page.screenshot({path: join(path, 'verified.png')})
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); process.exitCode = 1 }
    finally {
      const result = {name: item.name, status: error ? 'failed' : 'passed', error, elapsedMs: Date.now() - started,
        requests: requests - before, writes, errors, outcome, calls: id ? machine.inspect(id).calls.map(call => ({target: call.target?.id ?? null, outcome: call.outcome})) : []}
      results.push(result)
      writeFileSync(join(directory, 'report.json'), JSON.stringify({model: generationModel, connection, results}, null, 2))
      console.log(JSON.stringify({name: item.name, status: result.status, requests: result.requests, elapsedMs: result.elapsedMs, error}))
      await page.close(); await machine.close(); await browser.close(); await workspace.close()
      server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))
    }
  }
} finally { await witness.close() }
