import {HttpServiceDriver} from '../composition/http-service.ts'

import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { agentFixture } from '../tests/fixtures/agent-ui.ts'
import { Host } from '../composition/host.ts'
import { Hosting } from '../composition/hosting.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { buildComposition } from '../native/build.ts'
import { Development } from '../composition/development.ts'
import { developmentAccess } from '../composition/development.ts'
import { Agents } from '../machine/agents.ts'

const directory = mkdtempSync(join(tmpdir(), 'berry-web-ui-'))
console.log(`Web UI acceptance: ${directory}`)
const fixture = await agentFixture(join(directory, 'machine.sqlite'))
const hosting = new Hosting(fixture.machine, new SystemClock(), [new HttpServiceDriver(fixture.machine, new SystemClock())])
const tools = new Development(developmentAccess(fixture.machine), ['openrouter-haiku'],
  {calls: 8, steps: 32, concurrency: 1, timeout: 180000}, new SystemClock()).bindings
const created = await fixture.machine.admit(buildComposition([{path: 'preview.md', content: `---
name: preview
title: Uninstalled preview
description: A created conversation used before installation.
model: {select: {operation: generation}}
conversation: true
port: {input: true, output: true, limits: {messages: 64, bytes: 1048576, pending: 8}}
---
preview`}], 'preview'))
const start = tools.find(binding => binding.id === "machine.package.start")!
assert.ok('tool' in start)
const preview = await start.tool.execute({root: created, entry: 'preview', open: true}, {id: 'preview-view', signal: new AbortController().signal})
assert.equal(preview.isError, false)
const agents = new Agents(fixture.machine, {entry: fixture.entry,
  limits: {calls: 16, steps: 64, concurrency: 2, timeout: 180000}}, new SystemClock())
const finite = await agents.start(fixture.finite.id, 'Finish the finite task', 'finite-view')
assert.equal((await fixture.machine.run(finite)).status, 'completed')
const root = await fixture.machine.prepare(buildComposition([], null, [], [], [], [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from(`<!doctype html>
<html><head><title>Counter</title></head><body><h1>Counter</h1><output id="count"></output><button>Increment</button>
<script>let count=Number(localStorage.getItem('count')||0); const output=document.querySelector('output'); output.textContent=count;
document.querySelector('button').onclick=()=>{output.textContent=++count;localStorage.setItem('count',count)};</script></body></html>`).toString('base64')}]), [])
for (let i = 0; i < 9; i++) {
  const stopped = await hosting.services.start('First site', 'http', {name: 'First site', root: {$ref: root}, index: 'file:///index.html'}, true, 'stopped-' + i)
  await hosting.services.stop(stopped.id)
}
const first = await hosting.services.start('First site', 'http', {name: 'First site', root: {$ref: root}, index: 'file:///index.html'}, true, 'first')
await hosting.services.start('Second site', 'http', {name: 'Second site', root: {$ref: root}, index: 'file:///index.html'}, true, 'second')
const desktop = process.env.BERRY_DESKTOP_EXECUTABLE
const { serveAssets } = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = desktop ? undefined : await serveAssets(resolve('clients/app/dist'), 0)
const client = assets?.url ?? 'http://127.0.0.1:17891', token = randomBytes(32).toString('hex')
const host = new Host(fixture.machine, {token, entry: fixture.entry, clientOrigin: client,
  limits: {calls: 16, steps: 64, concurrency: 2, timeout: 180000}}, new SystemClock(), [hosting.resource, hosting.scheduleResource])
try {
  const machine = await host.listen()
  const translate = desktop && process.platform !== 'win32' ? (path: string) => {
    const result = spawnSync('wslpath', ['-w', path], {encoding: 'utf8'}); assert.equal(result.status, 0); return result.stdout.trim()
  } : (path: string) => path
  const configuration = join(directory, 'configuration.json')
  writeFileSync(configuration, JSON.stringify({client, machine, token, first: first.id, artifacts: translate(directory), ...(desktop ? {executable: desktop} : {})}), {mode: 0o600})
  const node = desktop ? process.env.BERRY_WINDOWS_NODE : process.execPath
  if (!node) throw new Error('BERRY_WINDOWS_NODE is required')
  const child = spawn(node, [translate(resolve('clients/app/scripts/web.mjs')), translate(configuration)], {stdio: 'inherit', timeout: 120000})
  const status = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('exit', resolve)})
  assert.equal(status, 0)
  assert.equal(fixture.requests.length, 2, 'Only the finite fixture and explicit preview message invoke a model; view and site actions do not')
  assert.equal(fixture.machine.selections.some(item => item.preparation === (preview.content as {root: string}).root), false, 'Opening and interacting with a created agent never installs it')
  assert.equal((await hosting.services.list() as any[]).filter(item => item.desired === 'running').length, 1)
  console.log('PASS lifecycle UI: waiting conversation retained, terminal work excluded from sidebar and inspectable in Resources, persistent view preferences, independent stop/close; viewing does not invoke models')
} finally {await host.close(); await assets?.close()}
