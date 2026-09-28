import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JavaScript } from '../adapters/code/javascript.ts'
import type { Tool } from '../machine/control/tool.ts'
import type { Json } from '../machine/memory/value.ts'
import { parseSource } from '../routines/parse.ts'
import { limits, setup } from './helpers.ts'

const javascript = new JavaScript()
after(() => javascript.close())
const source = (name: string) => parseSource(readFileSync(new URL(`../bundles/development/${name}.md`, import.meta.url), 'utf8'))
const work = source('work'), build = source('build'), check = source('check')
assert.ok('questions' in check && check.questions)
const questions = check.questions
const verdict = (failed: readonly string[] = []) => Object.fromEntries(Object.entries(questions).map(([name, question]) => {
  assert.equal(question.type, 'choice')
  const choice = failed.includes(name) ? Object.keys(question.criteria!).find(label => label !== 'complete')! : 'complete'
  return [name, {type: 'choice', choice, confidence: 1,
    probabilities: Object.fromEntries(Object.keys(question.criteria!).map(label => [label, label === choice ? 1 : 0]))}]
}))
const report = { summary: 'Observed artifact.', installations: ['installation'], tests: ['execution'], selections: [] }
const goal = 'Create and test the requested agent.'
const artifact = {root: 'installation', available: true, composition: {}, sources: [{language: 'javascript', code: 'Observed source.'}]}
const observation = {root: 'installation', executionId: 'execution', calls: [], cursor: 0, more: false,
  outcome: {status: 'completed', content: 'Observed test.'}}

async function run(t: TestContext, overrides: Partial<Record<'developer_build' | 'inspect_agent' | 'developer_check' | 'select_agent', Tool['execute']>> = {},
  previous: { installations?: string[]; summary?: string; tests?: string[] } = {}, context: Json[] = []) {
  assert.ok('code' in work)
  const implementations: Record<string, Tool['execute']> = {
    developer_build: async () => ({ isError: false, content: report }),
    inspect_agent: async args => ({ isError: false, content: (args as { target: string }).target === 'installation'
      ? artifact : observation }),
    developer_check: async () => ({isError: false, content: verdict()}),
    select_agent: async args => ({isError: false, content: args as Json}),
    ...overrides,
  }
  const definitions = [build.definition, { name: 'inspect_agent', description: 'Controlled artifact observation.',
    input: { type: 'object' as const }, output: { type: 'object' as const } }, check.definition,
    {name: 'select_agent', description: 'Controlled selection receipt', input: {type: 'object' as const}, output: {type: 'object' as const}}]
  const { control } = await setup([
    { id: 'developer_work', version: '1', definition: work.definition, step: javascript.compile(work.code) },
    ...definitions.map(definition => ({ id: definition.name, version: '1', tool: { definition, execute: implementations[definition.name]! } })),
  ])
  t.after(() => control.close())
  const id = await control.start('developer_work', { goal, previous, context }, work.tools, { ...limits, calls: 30, steps: 60 })
  const outcome = await control.run(id)
  return { outcome, calls: control.view(id).calls }
}

test('developer preserves builder and checker failures without retrying them as task revisions', async t => {
  for (const target of ['developer_build', 'developer_check'] as const) {
    const { outcome, calls } = await run(t, {developer_check: async () => ({isError: false, content: verdict(['code_correctness'])}),
      [target]: async () => ({ isError: true, content: 'Observed dependency failure.' }) })
    if (target === 'developer_build') assert.deepEqual(outcome, { status: 'failed', content: 'Observed dependency failure.' })
    else {
      assert.equal(outcome.status, 'completed')
      assert.equal((outcome.content as any).done, false)
      assert.deepEqual((outcome.content as any).report, report)
      assert.match((outcome.content as any).problems[0], /Observed dependency failure/)
    }
    assert.equal(calls.filter(call => call.target!.definition.name === 'developer_build').length, 1)
  }
})

test('context admission reduces review evidence and retries only the checker, preserving installed artifacts', async t => {
  let checks = 0, builds = 0
  const {outcome, calls} = await run(t, {
    developer_build: async () => {builds++; return {isError: false, content: report}},
    developer_check: async () => ++checks === 1
      ? {isError: true, content: {error: {type: 'context_length_exceeded', max_input_bytes: 64000}}}
      : {isError: false, content: verdict()},
  })
  assert.equal(builds, 1)
  assert.equal(checks, 2)
  assert.equal((outcome.content as any).done, true)
  assert.equal(calls.filter(c => c.target?.definition.name === 'select_agent').length, 0)
})

test('revision review can read an unavailable baseline, but cannot substitute a different installation', async t => {
  for (const matched of [true, false]) {
    const previous = { installations: ['baseline'], summary: 'Prior work.', tests: [] }
    const { outcome } = await run(t, {
      developer_build: async args => {
        // A later rejected attempt uses the last report; the initial attempt
        // must receive the caller's exact prior report.
        const received = (args as { previous: typeof previous }).previous
        assert.ok(received.installations[0] === 'baseline' || received.installations[0] === 'installation')
        return { isError: false, content: report }
      },
      inspect_agent: async args => {
        const target = (args as { target: string }).target
        return { isError: false, content: target === 'baseline'
          ? {...artifact, root: matched ? 'baseline' : 'unrelated', available: false}
          : target === 'installation' ? artifact : observation }
      },
      developer_check: async args => {
        const evidence = (args as {evidence: {id: string; text: string}[]}).evidence
        assert.equal(JSON.parse(evidence.find(item => item.id === 'artifact:2')!.text).available, false)
        return { isError: false, content: verdict() }
      },
    }, previous)
    assert.equal(outcome.status, 'completed')
    assert.equal((outcome.content as { done: boolean }).done, matched)
    assert.equal((outcome.content as { attempts: number }).attempts, matched ? 1 : 3)
  }
})

test('missing test observations return feedback without spending a checker call', async t => {
  for (const empty of [true, false]) {
    let builds = 0
    const {outcome, calls} = await run(t, {
      developer_build: async args => {
        const {problems} = args as {problems: string[]}
        assert.equal(problems.length, builds++ ? 1 : 0)
        return {isError: false, content: empty ? {...report, summary: 'No artifacts.', installations: [], tests: []} : report}
      },
      inspect_agent: async args => ({isError: false, content: (args as {target: string}).target === 'installation'
        ? artifact
        : {executionId: 'unrelated', outcome: {status: 'completed', content: 'Claimed result.'}}}),
      developer_check: async () => { throw new Error('Invalid observations must not reach the checker') },
    })
    assert.equal(outcome.status, 'completed')
    assert.equal((outcome.content as {done: boolean}).done, false)
    assert.equal((outcome.content as {attempts: number}).attempts, 3)
    assert.equal(builds, 3)
    assert.ok(!calls.some(call => call.target?.definition.name === 'developer_check'))
  }
})

test('an invalid report test receives its exact field, identity and inspection error before correction without artifact changes', async t => {
  let builds = 0, checks = 0
  const invalid = {...report, tests:['execution','service:live-process']}
  const {outcome} = await run(t, {
    developer_build: async args => {
      const input = args as {problems:string[];previous:Json}
      if (builds++) {
        assert.deepEqual(input.previous, invalid)
        assert.equal(input.problems.length, 1)
        assert.match(input.problems[0]!, /report\.tests\[1\].*service:live-process.*Execution not found/)
        assert.match(input.problems[0]!, /without rebuilding/)
      }
      return {isError:false,content:builds === 1 ? invalid : report}
    },
    inspect_agent: async args => {
      const target = (args as {target:string}).target
      return target === 'service:live-process' ? {isError:true,content:{error:'Execution not found'}}
        : {isError:false,content:target === 'installation' ? artifact : observation}
    },
    developer_check: async () => {checks++;return {isError:false,content:verdict()}},
  })
  assert.equal(builds, 2)
  assert.equal(checks, 1, 'Invalid report never spends semantic review')
  assert.equal((outcome.content as any).done, true)
  assert.deepEqual((outcome.content as any).report, report)
})

test('review rejects unrelated revisions, unfinished tests and untested callable artifacts before inference', async t => {
  for (const test of [{...observation, root: 'old-installation'}, {...observation, outcome: null}, null]) {
    const {outcome, calls} = await run(t, {
      developer_build: async () => ({isError: false, content: {...report, tests: test ? report.tests : []}}),
      inspect_agent: async args => ({isError: false, content: (args as {target: string}).target === 'installation' ? artifact : test}),
    })
    assert.equal((outcome.content as {done: boolean}).done, false)
    assert.equal(calls.filter(call => call.target?.definition.name === 'developer_check').length, 0)
  }
})

test('review gathers all call pages and preserves the test association before inference', async t => {
  const {outcome, calls} = await run(t, {
    inspect_agent: async args => {
      const {target, after} = args as {target: string; after?: number}
      return {isError: false, content: target === 'installation' ? artifact
        : {...observation, calls: [{name: after ? 'last' : 'first'}], cursor: after ? 2 : 1, more: !after}}
    },
    developer_check: async args => {
      const records = (args as {evidence: {id: string; text: string}[]}).evidence
      const test = JSON.parse(records.find(item => item.id === 'test:1')!.text)
      assert.equal(test.artifact, 'artifact:1')
      assert.deepEqual(test.calls, [{name: 'first'}, {name: 'last'}])
      assert.equal(records[0]!.text, goal)
      assert.ok(records.some(record => record.text.endsWith('Observed source.')))
      return {isError: false, content: verdict()}
    },
  })
  assert.equal((outcome.content as {done: boolean}).done, true)
  assert.equal(calls.filter(call => call.target?.definition.name === 'inspect_agent').length, 3)
  assert.equal(calls.filter(call => call.target?.definition.name === 'developer_build').length, 1)
})

test('call pagination cannot loop on a stale cursor or switch test revisions', async t => {
  for (const changeRoot of [false, true]) {
    const {outcome, calls} = await run(t, {
      inspect_agent: async args => {
        const {target, after} = args as {target: string; after?: number}
        return {isError: false, content: target === 'installation' ? artifact
          : {...observation, root: after && changeRoot ? 'other' : 'installation', cursor: 1, more: true}}
      },
    })
    assert.equal((outcome.content as {done: boolean}).done, false)
    assert.equal(calls.filter(call => call.target?.definition.name === 'developer_check').length, 0)
    assert.equal(calls.filter(call => call.target?.definition.name === 'inspect_agent').length, 9)
  }
})

test('instruction libraries need no fabricated execution and baseline tests cannot certify a new callable revision', async t => {
  const library = {...artifact, sources: [{instructions: 'Instructions for a person.'}]}
  const accepted = await run(t, {
    developer_build: async () => ({isError: false, content: {...report, tests: []}}),
    inspect_agent: async () => ({isError: false, content: library}),
  })
  assert.equal((accepted.outcome.content as {done: boolean}).done, true)
  const rejected = await run(t, {
    inspect_agent: async args => {
      const {target} = args as {target: string}
      return {isError: false, content: target === 'execution' ? {...observation, root: 'baseline'} : {...artifact, root: target}}
    },
  }, {installations: ['baseline']})
  assert.equal((rejected.outcome.content as {done: boolean}).done, false)
  assert.equal(rejected.calls.filter(call => call.target?.definition.name === 'developer_check').length, 0)
})

test('each failed classification criterion reaches the builder without diagnostic generation', async t => {
  for (const failed of [[], ['code_correctness'], ['required_behavior', 'observed_tests']]) {
    let builds = 0
    const expected = Object.entries(verdict(failed)).filter(([, answer]) => answer.choice !== 'complete')
      .map(([name, answer]) => name + ': ' + answer.choice)
    const {outcome, calls} = await run(t, {
      developer_build: async args => {
        if (builds++) assert.deepEqual((args as {problems: string[]}).problems, expected)
        return {isError: false, content: report}
      },
      developer_check: async () => ({isError: false, content: verdict(failed)}),
    })
    assert.equal(outcome.status, 'completed')
    assert.equal((outcome.content as {done: boolean}).done, !failed.length)
    assert.equal(builds, failed.length ? 3 : 1)
    assert.equal(calls.filter(call => call.target?.definition.name === 'developer_check').length, builds)
  }
})

test('earlier user decisions reach both builder and checker separately from the current goal', async t => {
  const context = [{role: 'user', content: 'The library prefix must be V1:.'}, {role: 'assistant', content: 'Understood.'}]
  const {outcome} = await run(t, {
    developer_build: async args => {
      assert.deepEqual((args as {context: Json[]}).context, context)
      assert.equal((args as {goal: string}).goal, goal)
      return {isError: false, content: report}
    },
    developer_check: async args => {
      const records = (args as {evidence: {id: string; text: string}[]}).evidence
      assert.equal(records[0]!.text, goal)
      assert.deepEqual(records.filter(item => item.id.startsWith('conversation:')).map(item => JSON.parse(item.text)), context)
      return {isError: false, content: verdict()}
    },
  }, {}, context)
  assert.equal((outcome.content as {done: boolean}).done, true)
})

test('only accepted work selects deliverables; a selection conflict ends without another build', async t => {
  const selections = [{id: 'notebook', version: 17, root: 'installation'}]
  for (const mode of ['accepted', 'rejected', 'conflict'] as const) {
    let reviewed = false, published = 0
    const {outcome, calls} = await run(t, {
      developer_build: async () => ({isError: false, content: {...report, selections}}),
      developer_check: async args => {
        const records = (args as {evidence: {id: string; text: string}[]}).evidence
        assert.deepEqual(JSON.parse(records.find(item => item.id === 'artifact:1')!.text).proposedSelections, selections)
        reviewed = true
        return {isError: false, content: verdict(mode === 'rejected' ? ['interfaces'] : [])}
      },
      select_agent: async args => {
        assert.equal(reviewed, true)
        assert.deepEqual(args, selections[0])
        published++
        return {isError: mode === 'conflict', content: mode === 'conflict' ? 'Selection changed' : args as Json}
      },
    })
    assert.equal(published, mode === 'rejected' ? 0 : 1)
    assert.equal((outcome.content as {done: boolean}).done, mode === 'accepted')
    assert.equal(calls.filter(call => call.target?.definition.name === 'developer_build').length, mode === 'rejected' ? 3 : 1)
  }
})

test('review retains the last DOM observation after console or screenshot and during context reduction', async () => {
  assert.ok('code' in work)
  const step = javascript.compile(work.code)
  const page = {text: '### Page\n- Page URL: http://site/\n### Snapshot\n- heading "Saved 187 kcal" [ref=e1]'}
  const browser = (id: string, name: string, parts: Json[]) => ({id, name, status: 'completed', args: {}, outcome: {status: 'completed', content: {parts}}})
  const builder = {executionId: 'builder', calls: [
    browser('click', 'browser_click', [{text: '### Page\n### Snapshot\n- heading "Saving" [ref=e1]'}]),
    browser('snapshot', 'browser_snapshot', [page]),
    browser('console', 'browser_console_messages', [{text: '### Result\nTotal messages: 0'}]),
    browser('screenshot', 'browser_take_screenshot', [{text: '### Result\nScreenshot saved'}]),
  ]}
  const base = {input: {goal, previous: {}}, messages: [], budget: {calls: 30, steps: 30, time_ms: 1000}}
  const checked = await step({...base, state: {phase: 'inspect', attempts: 1, report, builder: 'builder',
    observations: {installation: artifact, execution: observation, builder}, pending: [], offset: 0}, calls: [], results: []})
  const evidence = (checked.calls[0]!.args as any).evidence
  const original = JSON.parse(evidence.find((item: any) => item.id === 'work').text)
  assert.match(JSON.stringify(original), /Saved 187 kcal/)
  assert.match(JSON.stringify(original), /Saving/)
  assert.doesNotMatch(JSON.stringify(original), /\[ref=e1\]/)
  const reduced = await step({...base, state: checked.state, calls: [], results: [{id: 'check', outcome: {
    status: 'failed', content: {error: {type: 'context_length_exceeded', max_input_bytes: 64000}},
  }}]})
  const retried = (reduced.calls[0]!.args as any).evidence
  assert.deepEqual(JSON.parse(retried.find((item: any) => item.id === 'work').text), original,
    'Context recovery cannot certify UI behavior after deleting its only observed results')
})

test('review scopes runtime observations to exact live service receipts, retains failures and refuses an unproven window', async () => {
  assert.ok('code' in work)
  const step = javascript.compile(work.code)
  const call = (id: string, name: string, content: Json, status = 'completed') =>
    ({id, name, status, args: {}, outcome: {status, content}})
  const service = (id: string) => ({id, desired: 'running', configuration: {recipient: {root: {$ref: 'installation'}}}})
  const failure = call('old-failure', 'exec', 'Observed setup failure', 'failed')
  const recent = call('recent-failure', 'exec', 'Unresolved runtime error', 'failed')
  const browser = call('browser', 'browser_snapshot', {parts: [{text: '### Snapshot\n- heading "Observed application result"'}]})
  const previous = call('prototype', 'exec', 'Previous prototype output. '.repeat(4000))
  for (const matched of [true, false]) {
    const builder = {executionId: 'builder', calls: [previous, failure,
      call('start-a', 'start_service', {id: 'service-a'}),
      call('between', 'exec', 'Evidence after the first live service began'),
      call('start-b', 'start_service', {id: 'service-b'}), recent, browser,
      call('services', 'inspect_services', {items: [service('service-a'), service(matched ? 'service-b' : 'unobserved-service')]}),
    ]}
    const output = await step({input: {goal, previous: {}}, messages: [], budget: {calls: 30, steps: 30, time_ms: 1000},
      state: {phase: 'inspect', attempts: 1, report, builder: 'builder',
        observations: {installation: artifact, execution: observation, builder}, pending: [], offset: 0}, calls: [], results: []})
    assert.equal(output.calls[0]!.target, 'developer_check')
    const evidence = (output.calls[0]!.args as any).evidence
    const seen = JSON.parse(evidence.find((item: any) => item.id === 'work').text)
    if (matched) {
      assert.equal(seen.window.from, 'start-a', 'Every current live service participates in the window')
      assert.deepEqual(seen.window.priorFailures, [failure])
      assert.ok(!seen.calls.some((item: any) => item.id === 'prototype'))
      assert.ok(Buffer.byteLength(JSON.stringify(evidence)) < 64000)
    } else {
      assert.equal(seen.window, undefined)
      assert.deepEqual(seen.calls[0], previous, 'No matching receipt means no invented runtime boundary')
    }
    assert.deepEqual(seen.calls.find((item: any) => item.id === 'recent-failure'), recent)
    assert.match(JSON.stringify(seen.calls), /Evidence after the first live service began/)
    assert.match(JSON.stringify(seen.calls), /Observed application result/)
    assert.match(evidence.find((item: any) => item.id.includes('/source:')).text, /Observed source/)
    assert.match(evidence.find((item: any) => item.id === 'test:1').text, /Observed test/)
  }
})
