import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp, rm, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

test('WSL maintenance preserves native exit codes and progress across both streams', {skip: process.platform !== 'win32'}, () => {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', fileURLToPath(new URL('../evals/host/test-compact-wsl.ps1', import.meta.url))], {windowsHide: true, encoding: 'utf8', timeout: 30000})
  assert.equal(result.status, 0, result.stdout + result.stderr)
})

test('host admission distinguishes warm operation, sustained heat, stale sensors and resource pressure', {skip: process.platform !== 'linux'}, () => {
  // supervisor.py, apply-policy.py and test_storage.py share this host gate.
  const result = spawnSync('python3', ['-m', 'unittest', 'discover', '-s', 'evals/host', '-p', 'test_*.py'], {encoding: 'utf8', timeout: 10000})
  assert.equal(result.status, 0, result.stdout + result.stderr)
})

test('the workload CLI dispatches from a linked checkout and preserves command failure', {skip: process.platform !== 'linux'}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-workload-entry-'))
  try {
    const entry = join(directory, 'workload.ts')
    await symlink(new URL('../scripts/workload.ts', import.meta.url), entry)
    const result = spawnSync(process.execPath, [entry, '--', process.execPath, '-e',
      'console.log(JSON.stringify({cwd: process.cwd(), args: process.argv.slice(1)})); process.exitCode = 7', 'one argument'],
    {cwd: directory, encoding: 'utf8', timeout: 30000})
    assert.equal(result.status, 7, result.stdout + result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), {cwd: directory, args: ['one argument']})
  } finally {await rm(directory, {recursive: true, force: true})}
})
