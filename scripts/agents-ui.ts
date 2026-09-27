import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { agentFixture } from '../tests/fixtures/agent-ui.ts'
import { Host } from '../composition/host.ts'
import { SystemClock } from '../adapters/clock/system.ts'

const directory = mkdtempSync(join(tmpdir(), 'berry-agents-ui-'))
console.log(`Agent UI acceptance: ${directory}`)
const fixture = await agentFixture(join(directory, 'machine.sqlite'), true)
const desktop = process.env.BERRY_DESKTOP_EXECUTABLE
const { serveAssets } = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = desktop ? undefined : await serveAssets(resolve('clients/app/dist'), 0)
const client = assets?.url ?? 'http://127.0.0.1:17891'
const token = randomBytes(32).toString('hex')
const server = new Host(fixture.machine, { token, entry: fixture.entry, clientOrigin: client,
  limits: { calls: 16, steps: 64, concurrency: 2, timeout: 180000 } }, new SystemClock())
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
    { stdio: 'inherit', timeout: 120000 })
  const status = await new Promise<number | null>((done, fail) => { child.once('error', fail); child.once('exit', done) })
  assert.equal(status, 0)
  assert.equal(fixture.requests.length, 3, 'Opening, switching and reloading issue no extra inference')
  assert.equal(fixture.machine.executions.filter(execution => !execution.previousExecutionId).length, 2)
  assert.equal(fixture.machine.executions.filter(execution => execution.previousExecutionId).length, 1)
  console.log('PASS shared Conversation UI: native eligibility, two independent agents, drafts, stop/continue, reload, no duplicate work')
} finally { await server.close(); await assets?.close() }
