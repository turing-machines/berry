import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { compose } from '../composition/compose.ts'

// Paid, opt-in acceptance. All files and machine state stay in a disposable fixture.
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
let report: Record<string, unknown>
try {
  const baseline = spawnSync(process.execPath, ['--test', 'sum.test.mjs'], { cwd: workspace, encoding: 'utf8', timeout: 5000 })
  assert.notEqual(baseline.status, 0)
  const cli = spawnSync(process.execPath, ['clients/cli/main.ts', 'run', state,
    'Run node --test sum.test.mjs first to observe the failure. Read the implementation and fix sum.mjs using edit_file. Do not modify tests. Run the check again and report the observed result.',
    '--assembly', 'assemblies/workspace.yaml', '--workspace', workspace], { encoding: 'utf8', timeout: 190_000, maxBuffer: 1_048_576 })
  writeFileSync(join(directory, 'cli.stdout'), cli.stdout ?? '')
  writeFileSync(join(directory, 'cli.stderr'), cli.stderr ?? '')
  assert.equal(cli.status, 0, 'CLI execution did not complete')
  const result = JSON.parse(cli.stdout)
  assert.equal(result.outcome.status, 'completed')
  assert.equal(readFileSync(join(workspace, 'sum.test.mjs'), 'utf8'), originalTest)
  const check = spawnSync(process.execPath, ['--test', 'sum.test.mjs'], { cwd: workspace, encoding: 'utf8', timeout: 5000 })
  writeFileSync(join(directory, 'independent-check.txt'), check.stdout + check.stderr)
  assert.equal(check.status, 0, 'Independent project check failed')
  const machine = await compose(state, [], 1)
  let calls
  try {
    const execution = machine.inspect(result.executionId)
    calls = execution.calls.map(call => ({ id: call.id, target: call.target?.id, outcome: call.outcome }))
    assert.ok(calls.some(call => call.target === 'read_text_file' && call.outcome?.status === 'completed'))
    assert.ok(calls.some(call => call.target === 'edit_file' && call.outcome?.status === 'completed'))
    const commands = calls.filter(call => call.target === 'exec')
    assert.ok(commands.length >= 2, 'The agent must observe failure and verify the correction')
    const exits = commands.map(call => (call.outcome?.content as { exitCode: number }).exitCode)
    assert.notEqual(exits[0], 0)
    assert.equal(exits.at(-1), 0)
  } finally { await machine.close() }
  const db = new DatabaseSync(state, { readOnly: true })
  let records: string[]
  try { records = db.prepare('SELECT record FROM commits ORDER BY sequence').all().map(row => String(row.record)) }
  finally { db.close() }
  const resume = spawnSync(process.execPath, ['clients/cli/main.ts', 'resume', state, result.executionId,
    '--assembly', 'assemblies/workspace.yaml', '--workspace', workspace], { encoding: 'utf8', timeout: 10_000 })
  assert.equal(resume.status, 0)
  const reopened = new DatabaseSync(state, { readOnly: true })
  try { assert.deepEqual(reopened.prepare('SELECT record FROM commits ORDER BY sequence').all().map(row => String(row.record)), records) }
  finally { await reopened.close() }
  report = { status: 'passed', executionId: result.executionId, calls, commits: records.length,
    independentCheck: 'passed', completedResume: 'unchanged history' }
} catch (error) {
  report = { status: 'failed', detail: error instanceof Error ? error.message : 'Acceptance failed' }
  process.exitCode = 1
}
writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ status: report.status, detail: report.detail,
  calls: Array.isArray(report.calls) ? report.calls.length : undefined, report: join(directory, 'report.json') }, null, 2))
