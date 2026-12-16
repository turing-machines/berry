import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, rm, writeFile, cp} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {ciStage} from '../scripts/ci-stage.ts'

test('CI resumes successful stages across checkouts, but failed, changed and corrupt stages execute', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-ci-stage-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const original = {...process.env}
  Object.assign(process.env, {CI: 'true', GITEA_ACTIONS: 'true', BERRY_CI_CACHE_ROOT: directory, BERRY_BUILD_CACHE: join(directory, 'cache'), GITHUB_REPOSITORY: 'fixture/ci'})
  t.after(() => {for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original)})
  const first = join(directory, 'first'), next = join(directory, 'next')
  await mkdir(first)
  await writeFile(join(first, 'input'), 'same product')
  const command = [process.execPath, '--input-type=module', '-e', 'import {writeFileSync} from "node:fs"; writeFileSync("artifact", "verified"); console.log("qualified")']
  const options = {name: 'qualification', root: first, inputs: ['input'], outputs: ['artifact'], command, minutes: 1}
  assert.equal((await ciStage(options)).reused, false)
  const failed = {...options, name: 'activation-check', outputs: [], command: [process.execPath, '-e', 'console.error("original failure"); process.exit(1)']}
  await assert.rejects(ciStage(failed), /activation-check failed/)
  assert.match(await readFile(join(first, 'ci-evidence/activation-check/output.log'), 'utf8'), /original failure/)
  await mkdir(next); await cp(join(first, 'input'), join(next, 'input'))
  assert.equal((await ciStage({...options, root: next})).reused, true, 'An unchanged successful predecessor is restored with its artifact')
  assert.equal(await readFile(join(next, 'artifact'), 'utf8'), 'verified')
  assert.equal((await ciStage({...failed, root: next, command, outputs: ['artifact']})).reused, false, 'The fixed stage must execute')
  await writeFile(join(next, 'artifact'), 'corrupt')
  assert.equal((await ciStage({...options, root: next})).reused, false)
  await writeFile(join(next, 'input'), 'changed product')
  assert.equal((await ciStage({...options, root: next})).reused, false)
  assert.equal((await ciStage({...options, root: next, environment: {MODE: 'different'}})).reused, false)
  await writeFile(join(next, 'test.ts'), "import './input'\n")
  await writeFile(join(next, 'neighbor.ts'), 'unrelated source')
  execFileSync('git', ['init', '-q'], {cwd: next})
  execFileSync('git', ['add', 'test.ts', 'input', 'neighbor.ts'], {cwd: next})
  const scoped = {...options, root: next, sources: ['test.ts'], inputs: []}
  assert.equal((await ciStage(scoped)).reused, false)
  await writeFile(join(next, 'neighbor.ts'), 'unrelated source changed')
  assert.equal((await ciStage(scoped)).reused, true, 'Unchanged transitive inputs reuse the original successful check')
  await writeFile(join(next, 'input'), 'dependency changed')
  assert.equal((await ciStage(scoped)).reused, false, 'A changed imported dependency requires qualification')
  await writeFile(join(next, 'selected.test.ts'), "import './subject.ts'\n")
  await writeFile(join(next, 'subject.ts'), 'export const value = 1\n')
  execFileSync('git', ['add', 'selected.test.ts', 'subject.ts'], {cwd: next})
  const native = {name: 'native', root: next, command: [process.execPath, '--test', 'selected.test.ts'], minutes: 1}
  assert.equal((await ciStage(native)).reused, false)
  await writeFile(join(next, 'neighbor.ts'), 'another unrelated change')
  assert.equal((await ciStage(native)).reused, true, 'Node test stages infer their dependency closure')
  await writeFile(join(next, 'subject.ts'), 'export const value = 2\n')
  assert.equal((await ciStage(native)).reused, false)
  // --exact-inputs honors an explicitly declared input closure without implicitly scanning cwd.
  const cliArgs = [fileURLToPath(new URL('../scripts/ci-stage.ts', import.meta.url)), 'exact-cli', '--exact-inputs', '--input', 'input', '--output', 'artifact', '--', ...command]
  const firstExact = JSON.parse(execFileSync(process.execPath, cliArgs, {cwd: next, encoding: 'utf8'}).trim().split('\n').at(-1)!)
  assert.equal(firstExact.reused, false)
  await writeFile(join(next, 'neighbor.ts'), 'ignored by exact inputs')
  const secondExact = JSON.parse(execFileSync(process.execPath, cliArgs, {cwd: next, encoding: 'utf8'}).trim().split('\n').at(-1)!)
  assert.equal(secondExact.reused, true)
  process.env.CI = 'false'
  assert.equal((await ciStage({...options, root: next})).reused, false, 'Local selected tests always execute')
})
