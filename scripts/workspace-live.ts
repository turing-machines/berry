import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { Api } from '../clients/shared/api.ts'

// Paid, opt-in acceptance through the ordinary host and owner client.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-workspace-live-'))
const workspace = join(directory, 'project'), state = join(directory, 'machine.sqlite')
mkdirSync(workspace)
const originalTest = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sum } from './sum.mjs'
test('adds numbers', () => { assert.equal(sum(2, 3), 5); assert.equal(sum(-1, 1), 0) })
`
writeFileSync(join(workspace, 'sum.mjs'), 'export function sum(a, b) { return a - b }\n')
writeFileSync(join(workspace, 'sum.test.mjs'), originalTest)
console.log(`Workspace acceptance artifacts: ${directory}`)
const token = randomBytes(32).toString('hex'), signal = AbortSignal.timeout(210000)
const child = spawn(process.execPath, ['composition/serve.ts', state, 'examples/machines/workspace/machine.yaml', workspace], {
  env: {...process.env, BERRY_SERVER_TOKEN: token, BERRY_SERVER_PORT: '0'}, stdio: ['ignore', 'pipe', 'pipe'],
})
let errors = '', output = '', report: Record<string, unknown>
child.stderr.on('data', value => { errors += value })
const exited = once(child, 'exit')
try {
  const ready = await new Promise<{url: string}>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, {once: true})
    child.once('error', reject)
    child.once('exit', () => reject(new Error(errors || 'Host stopped before readiness')))
    child.stdout.on('data', value => {
      output += value
      if (output.includes('\n')) {
        signal.removeEventListener('abort', abort)
        try { resolve(JSON.parse(output.split('\n')[0]!)) } catch (error) { reject(error) }
      }
    })
  })
  const api = new Api({url: ready.url, token}, fetch)
  const baseline = spawnSync(process.execPath, ['--test', 'sum.test.mjs'], {cwd: workspace, encoding: 'utf8', timeout: 5000})
  assert.notEqual(baseline.status, 0)
  const input = "Run node --test sum.test.mjs first to observe the failure. Read the implementation and fix sum.mjs using computer.edit_text. Do not modify tests. Run the check again and report the observed result."
  const id = await api.start('repair', signal, input)
  for (;;) {
    const execution = await api.inspect(id, signal)
    if (execution.outcome) { assert.equal(execution.outcome.status, 'completed'); break }
    await delay(1000, undefined, {signal})
  }
  const observation = await api.calls(id, signal)
  writeFileSync(join(directory, 'calls.json'), JSON.stringify(observation, null, 2))
  assert.equal(readFileSync(join(workspace, 'sum.test.mjs'), 'utf8'), originalTest)
  const check = spawnSync(process.execPath, ['--test', 'sum.test.mjs'], {cwd: workspace, encoding: 'utf8', timeout: 5000})
  writeFileSync(join(directory, 'independent-check.txt'), check.stdout + check.stderr)
  assert.equal(check.status, 0, 'Independent project check failed')
  const calls = observation.calls
  assert.ok(calls.some(call => call.name === "computer.read_text" && call.status === 'completed'))
  assert.ok(calls.some(call => call.name === "computer.edit_text" && call.status === 'completed'))
  assert.ok(calls.filter(call => call.name === "computer.exec").length >= 2)
  const before = await api.inspect(id, signal)
  assert.equal(await api.start('repair', signal, input), id)
  assert.deepEqual(await api.inspect(id, signal), before)
  report = {status: 'passed', executionId: id, calls: calls.length, independentCheck: 'passed', retry: 'same accepted execution'}
} catch (error) {
  report = {status: 'failed', detail: error instanceof Error ? error.message : 'Acceptance failed'}
  process.exitCode = 1
} finally {
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 10000)
  try { await exited } finally { clearTimeout(timer) }
  writeFileSync(join(directory, 'host.stderr'), errors)
}
writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({...report, report: join(directory, 'report.json')}, null, 2))
