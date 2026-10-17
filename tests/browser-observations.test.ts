import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PlaywrightBrowserResource } from '../components/browser/resource.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { compose } from '../composition/compose.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { readContent } from '../machine/ports/content.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import type { Json } from '../machine/memory/value.ts'

const text = (value: Json) => readContent(value)!.parts.flatMap(part => 'text' in part ? [part.text] : []).join('\n')

test('ordinary callers receive page errors, HTTP evidence and retained results for the selected site', {timeout: 90000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-browser-observations-'))
  let writes = 0, requests = 0
  const server = createServer((request, response) => {
    requests++
    if (request.url === '/missing') { response.writeHead(404, {'content-type': 'application/json'}); response.end('{"error":"missing invoice"}'); return }
    if (request.url === '/save') { writes++; response.end('saved'); return }
    if (request.url === '/favicon.ico') { response.writeHead(204); response.end(); return }
    response.setHeader('content-type', 'text/html')
    if (request.url === '/healthy') { response.end('<title>Healthy</title><h1>Healthy second site</h1><span hidden>Properly hidden</span><p hidden="until-found">Findable</p>'); return }
    response.end(`<!doctype html><title>Broken</title><h1>Broken first site</h1>
      <style>.preview {display:flex}</style><div hidden id="preview" class="preview">Not selected yet</div>
      <div hidden><span hidden style="display:block" id="hidden-by-parent">Ancestor stays hidden</span></div>
      <button onclick="fetch('/save').then(() => {console.error('save acknowledged, render failed');document.querySelector('p').textContent='Saved once'})">Save</button><p>Unsaved</p>
      <script>console.error('chart failed: missing data');fetch('/missing');throw new Error('render witness');</script>`)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as {port: number}).port}`
  const browser = await new PlaywrightBrowserResource('browser', {workspace: directory, profile: join(directory, 'profile'), headless: true,
    environment: {PATH: process.env.PATH ?? ''}}).open()
  const code = new JavaScript(), bindings = browser.tools.map(tool => ({id: tool.definition.name, version: browser.version, tool}))
  const grants = bindings.map(binding => binding.id), file = join(directory, 'machine.sqlite')
  const open = () => compose(file, () => bindings, 2, {load: compositionLoader(new ModelCatalog([]), grants, code)})
  let machine = await open()
  t.after(async () => { await machine.close(); await code.close(); await browser.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, {recursive: true, force: true}) })
  // No developer role, model prompt, or special review execution is involved.
  const install = (name: string) => machine.prepare(buildComposition([{path: `${name}.md`, content: `---
name: ${name}
description: Use the supplied ordinary browser operation and retain its result.
language: javascript
input: {type: object}
output: {type: object}
tools: [${grants.join(', ')}]
---
export default async function(input, tools) { return tools[input.target](input.args) }`}], name, [], grants), grants)
  const publisher = await install('publisher'), auditor = await install('auditor')
  const call = async (root: string, entry: string, target: string, args: Json) => {
    const id = await machine.invoke(root, entry, {target, args}, {calls: 2, steps: 8, concurrency: 1, deadline: Date.now() + 30000})
    const outcome = await machine.run(id)
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    return {id, content: outcome.content, text: text(outcome.content)}
  }
  const first = await call(publisher, 'publisher', "browser.navigate", {url})
  assert.match(first.text, /chart failed: missing data/)
  assert.match(first.text, /render witness/)
  assert.match(first.text, /404/)
  assert.match(first.text, /Observed browser page: .*"url"/)
  assert.match(first.text, /"visible_hidden_count":1/)
  assert.match(first.text, /"id":"preview","display":"flex"/)
  assert.doesNotMatch(first.text, /"id":"hidden-by-parent"/)
  const firstPage = browser.view.page!
  assert.equal(firstPage.url, url + '/')
  const button = /button "Save" \[ref=([^\]]+)\]/.exec((await call(publisher, 'publisher', "browser.snapshot", {})).text)?.[1]
  assert.ok(button)
  const saved = await call(publisher, 'publisher', "browser.click", {target: button})
  assert.match(saved.text, /save acknowledged, render failed/)
  assert.equal(writes, 1, 'A console error is observed data, not a failed mutation to retry')
  const late = await call(publisher, 'publisher', "browser.console_messages", {level: 'error'})
  assert.match(late.text, /save acknowledged, render failed/)
  const network = await call(publisher, 'publisher', "browser.network_requests", {static: true})
  assert.match(network.text, /missing.*404/)
  const index = /^(\d+)\. .*\/missing/m.exec(network.text)?.[1]
  assert.ok(index, network.text)
  const detail = await call(publisher, 'publisher', "browser.network_request", {index: Number(index), part: 'response-body'})
  assert.match(detail.text, /missing invoice/)
  const other = await call(auditor, 'auditor', "browser.tabs", {action: 'new', url: url + '/healthy'})
  assert.match(other.text, /"title":"Healthy"/)
  assert.doesNotMatch(other.text, /chart failed|render witness|save acknowledged/)
  assert.match(other.text, /"visible_hidden_count":0/)
  assert.notEqual(browser.view.page!.id, firstPage.id)
  const selected = await call(publisher, 'publisher', "browser.tabs", {action: 'select', index: 0})
  assert.equal(browser.view.page!.id, firstPage.id)
  assert.match(selected.text, /chart failed/)
  const clean = await call(publisher, 'publisher', "browser.navigate", {url: url + '/healthy'})
  assert.doesNotMatch(clean.text, /chart failed|render witness|save acknowledged/)
  const historical = await call(publisher, 'publisher', "browser.console_messages", {level: 'error', all: true})
  assert.match(historical.text, /Historical console diagnostics.*all:true/)
  assert.match(historical.text, /chart failed/)
  assert.equal(writes, 1)
  const recorded = (await machine.details(first.id))
  assert.equal(text(recorded.calls[0]!.outcome!.content), first.text)
  assert.equal(recorded.calls[0]!.target!.id, "browser.navigate")
  const before = requests
  await machine.close()
  machine = await open()
  assert.deepEqual(await machine.outcome(machine.inspect(first.id).outcome!), {status: 'completed', content: first.content})
  assert.equal(requests, before, 'Reopening retained evidence must not visit the site again')
})

// A finished site showed the person a blank panel while the agent's check of
// it passed: what a person sees on opening a page, and why not, is now part of
// every navigation's observation.
test('a navigation reports an empty first screen and each resource that failed, with its reason', {timeout: 90000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-browser-first-screen-'))
  const server = createServer((request, response) => {
    if (request.url === '/assets/officer.png') { response.writeHead(404); response.end('Not found'); return }
    if (request.url === '/favicon.ico') { response.writeHead(204); response.end(); return }
    if (request.url === '/heavy.css') { response.setHeader('content-type', 'text/css'); response.end('/*' + 'x'.repeat(2_000_000) + '*/'); return }
    response.setHeader('content-type', 'text/html')
    if (request.url === '/blank') { response.end('<!doctype html><title>Blank</title><body style="margin:0;background:#000"><div style="height:300vh"></div><p>Far below</p></body>'); return }
    if (request.url === '/heavy') { response.end('<!doctype html><title>Heavy</title><link rel="stylesheet" href="/heavy.css"><h1>Heavy site</h1>'); return }
    if (request.url === '/broken') { response.end('<!doctype html><title>Broken</title><h1>Archive</h1><img alt="Officer" src="/assets/officer.png">'); return }
    response.end('<!doctype html><title>Healthy</title><h1>Healthy site</h1>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as {port: number}).port}`
  const browser = await new PlaywrightBrowserResource('browser', {workspace: directory, profile: join(directory, 'profile'), headless: true,
    environment: {PATH: process.env.PATH ?? ''}}).open()
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, {recursive: true, force: true}) })
  const navigate = async (path: string) => {
    const result = await browser.tools.find(tool => tool.definition.name === 'browser.navigate')!.execute({url: url + path}, {id: path, signal: AbortSignal.timeout(30000)})
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return /Page rendering \(observed data, selected main frame\): (\{.*\})/.exec(text(result.content))?.[1]
  }
  const blank = JSON.parse((await navigate('/blank'))!)
  assert.equal(blank.first_screen, 'empty', 'Text only far below the first screen leaves it empty')
  const broken = JSON.parse((await navigate('/broken'))!)
  assert.equal(broken.first_screen, 'content')
  assert.deepEqual(broken.failed, [{url: url + '/assets/officer.png', reason: 'HTTP 404'}])
  const healthy = JSON.parse((await navigate('/healthy'))!)
  assert.equal(healthy.first_screen, 'content')
  assert.deepEqual(healthy.failed, [])
  assert.deepEqual(healthy.loading, [])
  const heavy = JSON.parse((await navigate('/heavy'))!)
  assert.ok(heavy.weight.bytes >= 2_000_004, JSON.stringify(heavy.weight))
  assert.deepEqual(heavy.weight.largest[0], {url: url + '/heavy.css', bytes: 2_000_004}, 'The weight names what a visitor downloads most')
})
