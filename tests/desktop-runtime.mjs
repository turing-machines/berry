import {LocalComputerResource} from '../components/computer/resource.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { DesktopMachine } from '../clients/desktop/machine.mjs'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { Processes } from '../components/computer/processes.ts'
import { processTools } from '../components/computer/tools.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { chromium } from 'playwright-core'

const runtime = resolve(process.argv[2])
const directory = mkdtempSync(join(tmpdir(), 'berry-native-runtime-'))
console.log(`Native runtime acceptance: ${directory}`)
const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'PATHEXT'].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []))
const browserDirectory = join(directory, 'browser')
const browser = await chromium.launchPersistentContext(browserDirectory, {
  channel: 'chromium', headless: true, args: ['--remote-debugging-port=0'],
})
const [browserPort, browserPath] = readFileSync(join(browserDirectory, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/)
const options = { directory, runtime, environment: { ...environment, BERRY_SERVER_PORT: '0' }, origin: 'http://127.0.0.1:17891',
  browserEndpoint: `ws://127.0.0.1:${browserPort}${browserPath}`, credentials: async () => ({ OPENROUTER_API_KEY: 'controlled-no-inference' }) }
const machine = new DesktopMachine(options), attached = new DesktopMachine(options)
let processes, workspace
async function initialized(connection) {
  const signal = AbortSignal.timeout(30000)
  while (true) {
    const info = await (await fetch(connection.url + '/machine', {
      headers: {authorization: `Bearer ${connection.token}`}, signal,
    })).json()
    if (!info.initializing) return info
    await new Promise(resolve => setTimeout(resolve, 20))
    signal.throwIfAborted()
  }
}
try {
  const [first, duplicate] = await Promise.all([machine.ensure(), machine.ensure()])
  assert.deepEqual(first, duplicate)
  assert.deepEqual(await attached.ensure(), first)
  await attached.stop()
  const info = await initialized(first)
  assert.ok(info.executionId)
  workspace = new Workspace(join(directory, 'workspace'))
  processes = new Processes(workspace, new SystemClock(), new LocalComputerResource('computer', environment, new SystemClock()))
  const exec = processTools('computer', processes)[0]
  const call = { id: 'native-test', signal: AbortSignal.timeout(10000) }
  const result = await exec.execute({ command: process.execPath, args: ['-e', 'process.stdout.write(process.platform)'] }, call)
  assert.equal(result.content.stdout, process.platform)
  assert.equal(result.content.exitCode, 0)
  const timeout = await exec.execute({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], timeout: 100 }, call)
  assert.equal(timeout.content.timedOut, true)
  const written = await workspace.write('native.txt', 'Native file IO', undefined, call.signal)
  assert.equal((await workspace.read('native.txt', call.signal)).content, 'Native file IO')
  await workspace.write('native.txt', 'Updated', written.version, call.signal)
  assert.equal((await workspace.read('native.txt', call.signal)).content, 'Updated')
  await machine.stop()
  assert.equal(existsSync(join(directory, 'connection.json')), false)
  // A different launcher must not silently replace the machine's capabilities.
  options.environment.PATH = 'C:\\different-launcher-environment'
  options.environment.LANG = 'changed-launcher-locale'
  const next = await machine.ensure()
  const reopened = await initialized(next)
  assert.equal(reopened.machineId, info.machineId)
  assert.equal(reopened.executionId, info.executionId)
  console.log(`PASS ${process.platform}: native startup, one backend, attached owner, exec, timeout, file IO, shutdown and reopening`)
} finally { try { await processes?.close(); await workspace?.close(); await machine.stop() } finally { await browser.close() } }
