import assert from 'node:assert/strict'
import {test} from 'node:test'
import {execFileSync} from 'node:child_process'
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {qualify} from '../evals/qualification.ts'
import {snapshot} from '../evals/snapshot.ts'
import {testFiles} from '../scripts/test-files.ts'

test('qualification retains an original check failure and never proceeds to a build or scenario', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-qualification-test-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  await mkdir(join(root, 'evals/scenarios'), {recursive: true})
  await mkdir(join(root, 'clients/desktop/node_modules'), {recursive: true})
  await mkdir(join(root, 'tests')); await writeFile(join(root, 'tests/selected.test.ts'), '// Captured selection\n')
  await writeFile(join(root, '.gitignore'), 'node_modules/\nclients/desktop/.downloads/\n')
  await writeFile(join(root, 'package.json'), JSON.stringify({name: 'berry-qualification-fixture', type: 'module', scripts: {check: 'node check.mjs'}}))
  await writeFile(join(root, 'check.mjs'), `import assert from 'node:assert/strict'
    import {execFileSync} from 'node:child_process'
    const files = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {encoding: 'utf8'})
    assert.ok(!files.includes('.downloads'), 'Build cache must not enter another source capture')
    assert.deepEqual(process.argv.slice(2), ['tests/selected.test.ts'], 'Only the declared check scope is dispatched')
    console.log('CACHE_EXCLUDED')
    process.exit(17)
  `)
  await writeFile(join(root, 'selection.json'), JSON.stringify({description: 'Check failure', tests: ['tests/selected.test.ts'], cases: [{scenario: 'evals/scenarios/fixture.ts'}]}))
  await writeFile(join(root, 'evals/scenarios/fixture.ts'), `export default {
    id: 'fixture', version: '1', description: 'The failed check must prevent this subject from starting.',
    boundary: 'desktop', modelMode: 'none', timeoutMs: 1000, evidenceBytes: 1000,
    async run() {throw new Error('Subject must not start')},
    graders: [{id: 'result', version: '1', required: true, assess() {throw new Error('Grader must not start')}}]
  }`)
  const git = (...args: string[]) => execFileSync('git', args, {cwd: root, stdio: 'pipe'})
  git('init', '-q'); git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')
  const result = await qualify({root, suite: 'selection.json', signal: new AbortController().signal})
  t.after(() => rm(result.directory, {recursive: true, force: true}))
  assert.equal(result.report.status, 'error')
  assert.deepEqual(result.report.check, {scope: 'suite', tests: ['tests/selected.test.ts']})
  const check = result.report.steps.at(-1)!
  assert.equal(check.name, 'check', result.report.error)
  assert.equal(check.code, 17)
  assert.equal(check.status, 'error')
  assert.ok(check.elapsedMs! >= 0)
  assert.equal(result.report.artifact, undefined)
  assert.equal(result.report.experiment, undefined)
  assert.equal(JSON.parse(await readFile(join(result.directory, 'qualification.json'), 'utf8')).status, 'error')
  assert.match(await readFile(check.log!, 'utf8'), /CACHE_EXCLUDED/)
  await assert.rejects(qualify({root, suite: 'selection.json', directory: result.directory, signal: new AbortController().signal}), {code: 'EEXIST'})
  const selection = JSON.parse(await readFile(join(root, 'selection.json'), 'utf8')); delete selection.tests
  await writeFile(join(root, 'selection.json'), JSON.stringify(selection))
  const missing = await qualify({root, suite: 'selection.json', signal: new AbortController().signal})
  t.after(() => rm(missing.directory, {recursive: true, force: true}))
  assert.match(missing.report.error!, /Declare the suite tests/)
  assert.equal(missing.report.steps.some(step => step.name === 'check'), false, 'Missing scope cannot silently dispatch a full check')
  const shard = process.env.BERRY_TEST_SHARD
  try {
    process.env.BERRY_TEST_SHARD = '1/2'
    const partial = await qualify({root, suite: 'selection.json', check: 'full', signal: new AbortController().signal})
    t.after(() => rm(partial.directory, {recursive: true, force: true}))
    assert.match(partial.report.error!, /unset BERRY_TEST_SHARD/)
    assert.equal(partial.report.steps.length, 0, 'A shard cannot qualify incomplete coverage or incur build work')
  } finally {
    if (shard === undefined) delete process.env.BERRY_TEST_SHARD
    else process.env.BERRY_TEST_SHARD = shard
  }
})

test('continuation reuses an exact successful check and preserves failed build attempts', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-qualification-resume-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  await mkdir(join(root, 'evals/scenarios'), {recursive: true})
  await mkdir(join(root, 'clients/desktop/node_modules'), {recursive: true})
  await writeFile(join(root, '.gitignore'), 'node_modules/\nclients/desktop/.downloads/\n')
  const counter = join(root, 'checks.txt')
  await writeFile(join(root, 'package.json'), JSON.stringify({name: 'fixture', type: 'module', scripts: {
    check: 'node check.mjs', 'desktop:build': 'node build.mjs'}}))
  await writeFile(join(root, 'check.mjs'), `import {appendFileSync} from 'node:fs'; import assert from 'node:assert/strict';
    assert.deepEqual(process.argv.slice(2), ['--all']); appendFileSync(${JSON.stringify(counter)}, 'check\n')`.replace("'check\n'", "'check\\n'"))
  await writeFile(join(root, 'build.mjs'), 'process.exit(19)')
  await writeFile(join(root, 'selection.json'), JSON.stringify({description: 'Build failure', cases: [{scenario: 'evals/scenarios/fixture.ts'}]}))
  await writeFile(join(root, 'evals/scenarios/fixture.ts'), `export default {
    id:'fixture', version:'1', description:'Must not reach a subject', boundary:'desktop', modelMode:'none', timeoutMs:1000, evidenceBytes:1000,
    async run(){throw Error('Must not run')}, graders:[{id:'result',version:'1',required:true,assess(){throw Error('Must not grade')}}]}`)
  const git = (...args: string[]) => execFileSync('git', args, {cwd: root, stdio: 'pipe'})
  git('init', '-q'); git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')
  const first = await qualify({root, suite: 'selection.json', cases: ['evals/scenarios/fixture.ts'], check: 'full', signal: new AbortController().signal})
  t.after(() => rm(first.directory, {recursive: true, force: true}))
  assert.equal(first.report.steps.at(-1)?.name, 'build', first.report.error)
  assert.equal(first.report.steps.at(-1)?.code, 19)
  const receipt = await readFile(join(first.directory, 'qualification.json'), 'utf8')
  const second = await qualify({root, suite: 'selection.json', resume: first.directory, signal: new AbortController().signal})
  t.after(() => rm(second.directory, {recursive: true, force: true}))
  assert.equal(second.report.steps.find(step => step.name === 'check')?.reusedFrom, first.directory, second.report.error)
  assert.deepEqual(second.report.caseSelection, first.report.caseSelection, 'Resume retains the reviewed case scope')
  assert.equal(second.report.steps.at(-1)?.code, 19)
  assert.equal(await readFile(counter, 'utf8'), 'check\n')
  assert.equal(await readFile(join(first.directory, 'qualification.json'), 'utf8'), receipt)
  await writeFile(join(first.report.source!.directory, 'build.mjs'), 'process.exit(0)')
  const third = await qualify({root, suite: 'selection.json', resume: first.directory, signal: new AbortController().signal})
  t.after(() => rm(third.directory, {recursive: true, force: true}))
  assert.match(third.report.error!, /Prepared source changed/)
  assert.equal(await readFile(counter, 'utf8'), 'check\n', 'Changed captures cannot reuse or restart qualification')
})

test('full qualification checks each file once, after passing journeys, and resumes without replay', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-qualification-order-'))
  let passed = false
  t.after(() => passed ? rm(directory, {recursive: true, force: true}) : console.error('Qualification fixture evidence: ' + directory))
  const {directory: root} = await snapshot(process.cwd(), join(directory, 'input'))
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  manifest.scripts = {check: 'node check.mjs', test: 'node check.mjs'}
  await writeFile(join(root, 'package.json'), JSON.stringify(manifest))
  await writeFile(join(root, 'check.mjs'), `console.log('TEST_FILES ' + JSON.stringify(process.argv.slice(2)))`)
  const inventory = testFiles(root)
  const files = async (log: string) => JSON.parse((await readFile(log, 'utf8')).split('\n').find(line => line.startsWith('TEST_FILES '))!.slice(11)) as string[]
  const git = (...args: string[]) => execFileSync('git', args, {cwd: root, stdio: 'pipe'})
  git('init', '-q'); git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')
  for (const mode of ['fail', 'pass', 'all']) {
    const selected = mode === 'all' ? inventory : ['tests/evaluation-suite.test.ts']
    await writeFile(join(root, 'selection.json'), JSON.stringify({description: 'Ordered checks',
      tests: selected, cases: [{scenario: 'evals/fixtures/lifecycle.ts', input: {mode: mode === 'fail' ? 'fail' : 'pass'}}]}))
    const {report} = await qualify({root, suite: 'selection.json', check: 'full', directory: join(directory, mode), signal: new AbortController().signal})
    const diagnostics = report.experiment ? await readFile(join(report.experiment, 'experiment.json'), 'utf8').catch(() => '') : ''
    assert.equal(report.status, mode === 'fail' ? 'error' : 'pass', report.error + '\n' + diagnostics)
    const checked = await files(report.steps.find(step => step.name === 'check')!.log!)
    assert.deepEqual(checked, selected)
    const names = report.steps.map(step => step.name)
    if (mode === 'fail') assert.equal(names.includes('full-check'), false)
    else {
      assert.ok(names.indexOf('full-check') > names.indexOf('scenarios'))
      const full = report.steps.find(step => step.name === 'full-check')!
      const remaining = full.log ? await files(full.log) : []
      assert.deepEqual(remaining, full.tests)
      assert.deepEqual([...checked, ...remaining].sort(), inventory, 'All files are executed exactly once')
      if (mode === 'all') assert.equal(full.log, undefined, 'Empty complement cannot start bare npm test')
      else {
        const resumed = await qualify({root, suite: 'selection.json', resume: join(directory, mode), directory: join(directory, 'resumed'), signal: new AbortController().signal})
        assert.equal(resumed.report.status, 'pass', resumed.report.error)
        assert.equal(resumed.report.experiment, undefined, 'Passing journeys are reused')
        for (const name of ['check', 'full-check']) {
          const step = resumed.report.steps.find(step => step.name === name)!
          assert.equal(step.reusedFrom, join(directory, mode))
          assert.equal(step.log, undefined, 'Passing checks do not spawn again')
        }
      }
    }
  }
  passed = true
})
