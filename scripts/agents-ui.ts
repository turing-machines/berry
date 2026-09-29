import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { agentFixture } from '../tests/fixtures/agent-ui.ts'
import { Host } from '../composition/host.ts'
import { SystemClock } from '../adapters/clock/system.ts'

const directory = mkdtempSync(join(tmpdir(), 'berry-agents-ui-'))
console.log(`Agent UI acceptance: ${directory}`)
let fixture = await agentFixture(join(directory, 'machine.sqlite'), true)
const desktop = process.env.BERRY_DESKTOP_EXECUTABLE
const { serveAssets } = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = desktop ? undefined : await serveAssets(resolve('clients/app/dist'), 0)
const client = assets?.url ?? `http://127.0.0.1:${process.env.BERRY_CLIENT_PORT ?? '17891'}`
const token = randomBytes(32).toString('hex')
const host = () => new Host(fixture.machine, { token, entry: fixture.entry, clientOrigin: client,
  limits: { calls: 16, steps: 64, concurrency: 2, timeout: 180000 } }, new SystemClock())
let server = host()
try {
  const machine = await server.listen()
  const windows = (path: string) => {
    const result = spawnSync('wslpath', ['-w', path], { encoding: 'utf8' })
    assert.equal(result.status, 0)
    return result.stdout.trim()
  }
  const translate = desktop && process.platform !== 'win32' ? windows : (path: string) => path
  const configuration = join(directory, 'configuration.json')
  writeFileSync(configuration, JSON.stringify({ client, machine, token, artifacts: translate(directory),
    ...(desktop ? { executable: desktop } : {}) }), { mode: 0o600 })
  const node = desktop ? process.env.BERRY_WINDOWS_NODE : process.execPath
  if (!node) throw new Error('BERRY_WINDOWS_NODE is required for installed Windows acceptance')
  const child = spawn(node, [translate(resolve('clients/app/scripts/agents.mjs')), translate(configuration)],
    { stdio: 'inherit', timeout: 180000 })
  let finished = false
  const completion = new Promise<number | null>((done, fail) => { child.once('error', fail); child.once('exit', done) }).finally(() => { finished = true })
  // Test-only coordination outside the machine API. Close the real host and
  // reopen the same SQLite file and listening address before acknowledging.
  while (!finished && !existsSync(join(directory, 'restart-request'))) await delay(100)
  assert.equal(finished, false, 'The UI must reach the backend restart witness')
  const previousRequests = fixture.requests.length
  const before = fixture.machine.executions.length
  await server.close()
  fixture = await agentFixture(join(directory, 'machine.sqlite'))
  server = host()
  await server.listen(Number(new URL(machine).port))
  assert.equal(fixture.machine.executions.length, before)
  assert.equal(fixture.requests.length, 0, 'Restart cannot run idle inference')
  writeFileSync(join(directory, 'restart-ready'), 'ready')
  const status = await completion
  assert.equal(status, 0)
  assert.equal(previousRequests + fixture.requests.length, 7, 'Only explicit messages invoke inference, including after installation removal and restart')
  assert.equal(fixture.machine.executions.filter(execution => !execution.previousExecutionId).length, 3)
  assert.equal(fixture.machine.executions.filter(execution => execution.previousExecutionId).length, 3)
  console.log('PASS shared Conversation UI: close both views, restart SQLite host, find and reopen work, continue both without duplicate work')
} finally { await server.close(); await assets?.close() }
