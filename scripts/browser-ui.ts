import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { PlaywrightBrowserResource } from '../components/browser/resource.ts'
import { Host } from '../composition/host.ts'
import { Machine } from '../machine/machine.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { History } from '../machine/history/history.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { ask, configuration } from '../tests/fixtures/server-bindings.ts'

const directory = mkdtempSync(join(tmpdir(), 'berry-browser-ui-'))
console.log(`Browser dock artifacts: ${directory}`)
const { serveAssets } = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(resolve('clients/app/dist'), 0)
const browser = await new PlaywrightBrowserResource('browser', { workspace: directory, profile: join(directory, 'profile'), headless: true, environment: { PATH: process.env.PATH! } }).open()
const clock = new SystemClock()
const machine = new Machine((await Control.open((await History.open(new MemoryStore(), () => 'browser-ui')), new Bindings([ask]), clock, 1)))
const server = new Host(machine, { ...configuration, clientOrigin: assets.url }, clock, [browser.view])
let saved = '', writes = 0
const site = createServer((request, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8')
  if (request.url?.startsWith('/save')) {
    writes++; saved = new URL(request.url, 'http://localhost').searchParams.get('note') ?? ''
    response.end(`<title>Saved notebook</title><h1>Saved: ${saved}</h1>`)
  } else response.end(`<!doctype html><title>Shared notebook</title><style>body{margin:0;font-family:sans-serif}input{position:absolute;left:24px;top:80px;width:240px;height:36px}button{position:absolute;left:24px;top:140px;height:36px}</style><h1>Shared notebook</h1><form action="/save"><input aria-label="Note" name="note"><button>Save note</button></form>`)
})
try {
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
  const base = await server.listen()
  const file = join(directory, 'configuration.json')
  writeFileSync(file, JSON.stringify({ client: assets.url, machine: base, token: configuration.token,
    site: `http://127.0.0.1:${(site.address() as { port: number }).port}`, artifacts: directory }), { mode: 0o600 })
  const child = spawn(process.execPath, ['clients/app/scripts/browser-verify.mjs', file], { stdio: 'inherit', timeout: 90000 })
  const status = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
  assert.equal(status, 0)
  assert.equal(saved, 'Cedar café')
  assert.equal(writes, 1)
  const result = await browser.tools.find(tool => tool.definition.name === "browser.snapshot")!.execute({}, { id: 'verify', signal: AbortSignal.timeout(10000) })
  assert.match(JSON.stringify(result.content), /Saved: Cedar café/)
  console.log('PASS browser dock: streamed pixels, keyboard, tabs, hide/reopen, narrow layout and shared tool observation')
} finally {
  await server.close(); await browser.close(); await assets.close()
  site.closeAllConnections(); await new Promise<void>(resolve => site.close(() => resolve()))
}
