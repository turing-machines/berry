import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'

test('host admission distinguishes warm operation, sustained heat, stale sensors and resource pressure', {skip: process.platform !== 'linux'}, () => {
  const result = spawnSync('python3', ['-m', 'unittest', 'discover', '-s', 'evals/host', '-p', 'test_*.py'], {encoding: 'utf8', timeout: 10000})
  assert.equal(result.status, 0, result.stdout + result.stderr)
})
