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
import { buildComposition } from '../routines/build.ts'

const directory = mkdtempSync(join(tmpdir(), 'berry-web-ui-'))
console.log(`Web UI acceptance: ${directory}`)
const fixture = await agentFixture(join(directory, 'machine.sqlite'))
const hosting = new Hosting(fixture.machine, new SystemClock())
const root = await fixture.machine.install(buildComposition([], null, [], [], [], [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from(`<!doctype html>
<html><head><title>Counter</title></head><body><h1>Counter</h1><output id="count"></output><button>Increment</button>
<script>let count=Number(localStorage.getItem('count')||0); const output=document.querySelector('output'); output.textContent=count;
document.querySelector('button').onclick=()=>{output.textContent=++count;localStorage.setItem('count',count)};</script></body></html>`).toString('base64')}]), [])
await hosting.services.start('First site', 'http', {name: 'First site', root: {$ref: root}, index: 'file:///index.html'}, true, 'first')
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
  writeFileSync(configuration, JSON.stringify({client, machine, token, artifacts: translate(directory), ...(desktop ? {executable: desktop} : {})}), {mode: 0o600})
  const node = desktop ? process.env.BERRY_WINDOWS_NODE : process.execPath
  if (!node) throw new Error('BERRY_WINDOWS_NODE is required')
  const child = spawn(node, [translate(resolve('clients/app/scripts/web.mjs')), translate(configuration)], {stdio: 'inherit', timeout: 120000})
  const status = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('exit', resolve)})
  assert.equal(status, 0)
  assert.equal(fixture.requests.length, 0, 'Viewing and operating a site must never invoke a model')
  assert.equal((await hosting.services.list() as any[]).filter(item => item.desired === 'running').length, 1)
  console.log('PASS web surfaces: isolated origins, scoped credentials, sidebar/launcher, independent view and service lifetimes, no inference')
} finally {await host.close(); await assets?.close()}
