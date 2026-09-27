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
    assert.deepEqual(outcome, { status: 'failed', content: 'Observed dependency failure.' })
    assert.equal(calls.filter(call => call.target!.definition.name === 'developer_build').length, 1)
  }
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
