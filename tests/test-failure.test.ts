import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawnSync} from 'node:child_process'
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// A failed candidate retains every selected result and ends. Replaying whole
// files consumed the rest of CI's deadline without changing its failed result.
for (const shard of [undefined, '1/1']) test(`a failed ${shard ?? 'unsharded'} run executes every selected file once and retains its original failure`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-test-failure-')), attempts = join(root, 'attempts')
  t.after(() => rm(root, {recursive: true, force: true}))
  for (const name of ['runtime', 'adapters', 'packages', 'compilers', 'utils', 'tests']) await mkdir(join(root, name))
  const names = ['first-failure', 'second-failure', 'success']
  for (const name of names) await writeFile(join(root, `tests/${name}.test.ts`),
    `import {test} from 'node:test'; import {appendFileSync} from 'node:fs'; import assert from 'node:assert/strict'
     test(${JSON.stringify(name)}, () => {appendFileSync(${JSON.stringify(attempts)}, ${JSON.stringify(name + '\n')});
       ${name === 'success' ? '' : `assert.fail(${JSON.stringify(name)})`}})`)
  const result = spawnSync(process.execPath, [join(process.cwd(), 'scripts/test.ts'), ...names.map(name => `tests/${name}.test.ts`)],
    {cwd: root, encoding: 'utf8', env: {...process.env, ...(shard ? {BERRY_TEST_SHARD: shard} : {}), BERRY_TEST_LOG_ROOT: join(root, 'logs')}, timeout: 120000})
  assert.equal(result.status, 1, result.stderr)
  assert.deepEqual((await readFile(attempts, 'utf8')).trim().split('\n').sort(), names)
  const logs = await readdir(join(root, 'logs'))
  assert.equal(logs.length, 1, 'One invocation retains one original test process')
  const directory = join(root, 'logs', logs[0]!)
  assert.equal(JSON.parse(await readFile(join(directory, 'run.json'), 'utf8')).status, 'fail')
  const tap = await readFile(join(directory, 'tests.tap'), 'utf8')
  assert.match(tap, /# pass 1\n# fail 2\n/)
  for (const name of names) assert.ok(tap.includes(name))
})
