import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {selectTests} from '../scripts/test-selection.ts'
import {selectCases, planSuite} from '../evals/suite.ts'

test('test selection requires explicit scope and expands reviewed suites without running unrelated files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-test-selection-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  for (const name of ['machine', 'adapters', 'components', 'native', 'utils', 'tests']) await mkdir(join(root, name))
  const selected = 'tests/affected.test.ts', unrelated = 'tests/unrelated.test.ts'
  for (const name of [selected, unrelated]) await writeFile(join(root, name), '')
  await writeFile(join(root, 'suite.json'), JSON.stringify({description: 'Affected behavior', tests: [selected], cases: [{scenario: 'evals/fixtures/lifecycle.ts'}]}))
  assert.throws(() => selectTests(root, []), /Select affected/)
  assert.deepEqual(selectTests(root, ['--all']), [selected, unrelated])
  assert.deepEqual(selectTests(root, [selected, selected]), [selected])
  assert.deepEqual(selectTests(root, ['--suite', 'suite.json']), [selected])
  assert.deepEqual(selectTests(root, ['--test-name-pattern', 'affected', selected]), ['--test-name-pattern=affected', selected])
  assert.throws(() => selectTests(root, ['--experimental-test-coverage']), /Select affected/)
  for (const args of [['--all', selected], ['tests/missing.test.ts'], ['--suite'], ['--suite', 'suite.json', '--all']])
    assert.throws(() => selectTests(root, args))
})

test('an API-only case selection removes the desktop requirement before build planning', async () => {
  const selected = {description: 'Mixed boundaries', tests: ['tests/test-selection.test.ts'], cases: [
    {scenario: 'evals/fixtures/lifecycle.ts'}, {scenario: 'evals/scenarios/desktop-smoke.ts'},
  ]}
  const narrowed = selectCases(selected, ['evals/fixtures/lifecycle.ts'])
  const plan = await planSuite(process.cwd(), narrowed)
  assert.equal(plan.desktop, false)
  assert.equal(plan.cases.length, 1)
  assert.deepEqual(plan.tests, selected.tests, 'Narrowing journeys cannot silently reduce declared unit coverage')
  assert.equal(selectCases(selected), selected)
  for (const paths of [[], ['evals/scenarios/unknown.ts'], ['evals/fixtures/lifecycle.ts', 'evals/fixtures/lifecycle.ts']])
    assert.throws(() => selectCases(selected, paths), /distinct scenario paths/)
})

test('empty test/check CLI refuses before compiler, test-worker or desktop dispatch', () => {
  for (const script of ['scripts/test.ts', 'scripts/check.ts']) {
    const result = spawnSync(process.execPath, [script], {encoding: 'utf8'})
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Select affected test files/)
    assert.equal(result.stdout, '')
  }
  const plan = spawnSync(process.execPath, ['scripts/check.ts', '--plan', 'tests/test-selection.test.ts'], {encoding: 'utf8'})
  assert.equal(plan.status, 0, plan.stderr)
  assert.deepEqual(JSON.parse(plan.stdout).tests, ['tests/test-selection.test.ts'])
  assert.equal(JSON.parse(plan.stdout).desktop, false)
})
