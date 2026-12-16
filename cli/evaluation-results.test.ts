import assert from 'node:assert/strict'
import {test} from 'node:test'
import headless from '@xterm/headless'
import {displayUSD, EvaluationResults} from './evaluation-results.ts'
import {sessionTable} from './output.ts'
import {TerminalRows, terminalWidth} from './terminal-rows.ts'
import {tableRow, TerminalTable} from './terminal-table.ts'
import type {CaseResult} from '../evals/cases.ts'

test('streamed results share column edges and retain the measurements when the terminal narrows', () => {
  const paths = ['cited-report', 'product-revenue']
  const results = new EvaluationResults(paths, 1, false)
  const trial: CaseResult = {id: 'trial', directory: '.', scenario: paths[0]!, caseIndex: 0, repetition: 1, variant: 'agent',
    status: 'pass', elapsedMs: 26800, subjectSpend: {confirmedUSD: '0.004800948', complete: true}, errors: []}
  const [header, rule, short] = results.row(trial, 100).split('\n')
  const long = results.row({...trial, scenario: paths[1]!, caseIndex: 1,
    assessment: {id: 'assessment', sessionId: 'review-session', charges: [], trialId: trial.id, evidence: 'sealed', revision: 'grader', at: 'now', status: 'pass',
      grades: [{id: 'answer', version: '1', required: true, status: 'pass', explanation: 'Correct answer', evidence: ['delivered']}]},
  }, 100)
  assert.match(rule!, /^─+$/)
  assert.equal(long.split('\n').length, 1)
  assert.doesNotMatch(header!, /Grader Cost/)
  for (const [heading, value] of [['First Response', 'unobserved'], ['Duration', '26.8s'], ['Agent Cost', '$0.0048']] as const) {
    const edge = header!.indexOf(heading) + heading.length
    for (const line of [short!, long]) assert.equal(line.indexOf(value) + value.length, edge)
  }
  assert.match(long, /^PASS +product-revenue/)
  const narrow = results.row(trial, 34)
  assert.match(narrow, /^Result +PASS\nCase +cited-report\n/)
  assert.match(narrow, /Agent Cost +\$0\.0048/)
  assert.ok(narrow.split('\n').every(line => line.length <= 34))
  assert.match(results.row(trial, 100), /^Result +Case/)
  assert.equal(tableRow(['界', 'e\u0301', '12'], [3, 2, 3], 2), '界   e\u0301    12')
  assert.equal(TerminalTable.format(['Name', 'Value'], [['界', 'MiXeD']]), 'Name  Value\n───────────\n界    MiXeD')
})

test('narrow session tables keep a copyable ID and fit wide titles in the available cells', () => {
  const table = sessionTable([{id: 'sha256:' + '123456789abc'.padEnd(64, '0'), title: '界'.repeat(80),
    createdAt: 0, agent: 'berry.coder', status: 'waiting-for-input', persist: true}], 40)
  assert.match(table, /^Session ID +Title +Status\n─+\n123456789abc +界+… +WFI$/)
  assert.ok(table.split('\n').every(row => terminalWidth(row) < 40))
})

test('model grader and total costs use all original charges and round only the displayed amount', () => {
  const results = new EvaluationResults(['sample'], 1, true)
  const trial: CaseResult = {id: 'trial', directory: '.', scenario: 'sample', caseIndex: 0, repetition: 1, variant: 'agent',
    status: 'pass', elapsedMs: 100, subjectSpend: {confirmedUSD: '0.000051', complete: true}, errors: [],
    assessment: {id: 'assessment', sessionId: 'evaluation', trialId: 'trial', evidence: 'sealed', revision: 'grader', at: 'now', status: 'pass', grades: [],
      charges: [{role: 'grader', provider: 'provider', model: 'judge', call: 'a', attempt: 1, usd: '0.000051'},
        {role: 'scenario', provider: 'provider', model: 'driver', call: 'b', attempt: 1, usd: '0.0002'}]}}
  assert.match(results.row(trial, 120), /Agent Cost +Grader Cost +Total Cost\n─+\n.*\$0\.0001 +\$0\.0001 +\$0\.0003$/)
  assert.match(results.row({...trial, assessment: {...trial.assessment!, charges: [{...trial.assessment!.charges[0]!, usd: null}]}}, 120), /unknown +unknown$/)
  assert.equal(displayUSD('1.23445'), '$1.2345')
  assert.equal(displayUSD('0'), '$0.0000')
})

test('narrowing a live terminal clears reflowed status lines while preserving completed results', async () => {
  const terminal = new headless.Terminal({cols: 80, rows: 24, convertEol: true, allowProposedApi: true})
  try {
    let pending = 'PASS  first case\n'
    const output = {columns: 80, rows: 24, write(text: string) {pending += text; return true}}
    const screen = new TerminalRows(output)
    const flush = async () => {
      await new Promise<void>(done => terminal.write(pending, done))
      pending = ''
    }
    screen.draw(['Running second case', '  Last event    runtime · Model request started (1.1s ago)', '界'.repeat(25)])
    await flush()
    terminal.resize(35, 24)
    output.columns = 35
    screen.draw(['Running third case'])
    await flush()
    screen.draw([])
    await flush()
    const buffer = terminal.buffer.active
    const lines = Array.from({length: buffer.length}, (_, i) => buffer.getLine(i)?.translateToString(true))
    assert.deepEqual(lines.filter(Boolean), ['PASS  first case'])
  } finally {terminal.dispose()}
})
