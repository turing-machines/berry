import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, writeFileSync, rmSync, existsSync} from 'node:fs'
import {join, dirname} from 'node:path'
import {tmpdir} from 'node:os'

test('test runner reuses compilation without reusing results, preserves owned caches and disables caching for coverage', t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-test-runner-'))
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const path = join(directory, 'fixture.test.mjs'), cache = join(directory, 'cache')
  const run = (settings: NodeJS.ProcessEnv) => {
    const env = {...process.env, ...settings}
    delete env.BERRY_TEST_SHARD
    delete env.NODE_TEST_CONTEXT
    const result = spawnSync(process.execPath, ['scripts/test.ts', path], {env, encoding: 'utf8', timeout: 30000})
    assert.ifError(result.error)
    assert.equal(result.signal, null, result.stderr)
    return result
  }
  const fixture = (success: boolean) => writeFileSync(path, `import {test} from 'node:test'
    import assert from 'node:assert/strict'
    import {getCompileCacheDir} from 'node:module'
    test('executed', () => { console.log('CACHE ' + JSON.stringify(getCompileCacheDir() ?? null)); assert.equal(${success}, true) })`)
  const reportedCache = (output: string) => {
    const match = output.match(/# CACHE (.*)/)
    assert.ok(match, output)
    return JSON.parse(match[1]!) as string | null
  }
  fixture(true)
  const enabled = {NODE_COMPILE_CACHE: cache, NODE_DISABLE_COMPILE_CACHE: undefined, NODE_V8_COVERAGE: undefined}
  const first = run(enabled)
  assert.equal(first.status, 0, first.stdout + first.stderr)
  assert.equal(dirname(reportedCache(first.stdout)!), cache)
  assert.ok(existsSync(cache), 'A caller-owned cache survives')
  fixture(false)
  const changed = run(enabled)
  assert.equal(changed.status, 1, changed.stdout + changed.stderr)
  assert.match(changed.stdout, /not ok 1 - executed/, 'Changed source executes and its failure propagates')
  fixture(true)
  const automatic = run({...enabled, NODE_COMPILE_CACHE: undefined})
  assert.equal(automatic.status, 0, automatic.stdout + automatic.stderr)
  assert.equal(existsSync(dirname(reportedCache(automatic.stdout)!)), false, 'Invocation-owned cache is removed')
  const coverage = run({...enabled, NODE_V8_COVERAGE: join(directory, 'coverage')})
  assert.equal(coverage.status, 0, coverage.stdout + coverage.stderr)
  assert.equal(reportedCache(coverage.stdout), null)
  assert.ok(existsSync(cache), 'Coverage cannot remove a caller-owned cache')
})
