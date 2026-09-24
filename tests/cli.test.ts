import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('CLI runs a real tool and a new process inspects and resumes the same machine', t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-cli-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'machine.sqlite')
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, ['apps/cli/main.ts', ...args], { encoding: 'utf8', timeout: 5_000 })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const first = run('run', path, 'Language machines run programs')
  assert.deepEqual(first.outcome, { status: 'completed', content: 'Words: 4' })
  const inspect = run('inspect', path)
  assert.equal(inspect.machineId, first.machineId)
  assert.equal(inspect.executions.length, 1)
  assert.deepEqual(run('resume', path, first.executionId), first)
  const second = run('run', path, 'Language machines run programs')
  assert.equal(second.machineId, first.machineId)
  assert.notEqual(second.executionId, first.executionId)
  assert.equal(run('inspect', path).executions.length, 2)
})
