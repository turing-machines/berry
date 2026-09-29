import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JavaScript } from '../adapters/code/javascript.ts'
import type { Tool } from '../machine/control/tool.ts'
import type { StepInput, StepHandler } from '../machine/control/step.ts'
import type { Json } from '../machine/memory/value.ts'
import { parseSource } from '../routines/parse.ts'
import { limits, setup } from './helpers.ts'

const javascript = new JavaScript()
after(() => javascript.close())
const source = (name: string) => parseSource(readFileSync(new URL(`../bundles/development/${name}.md`, import.meta.url), 'utf8'))
const work = source('work'), build = source('build'), check = source('check')
const sourceCheck = source('check_sources'), runtimeCheck = source('check_runtime')
assert.ok('questions' in sourceCheck && sourceCheck.questions && 'questions' in runtimeCheck && runtimeCheck.questions)
const questions = Object.fromEntries(Object.entries({...sourceCheck.questions, ...runtimeCheck.questions}).sort(([a], [b]) => a.localeCompare(b)))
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

async function run(t: TestContext, overrides: Partial<Record<'developer_build' | 'inspect_agent' | 'inspect_services' | 'developer_check' | 'install_agent', Tool['execute']>> = {},
  previous: { installations?: string[]; summary?: string; tests?: string[] } = {}, context: Json[] = []) {
  assert.ok('code' in work)
  const implementations: Record<string, Tool['execute']> = {
    developer_build: async () => ({ isError: false, content: report }),
    inspect_agent: async args => ({ isError: false, content: (args as { target: string }).target === 'installation'
      ? artifact : observation }),
    developer_check: async () => ({isError: false, content: verdict()}),
    install_agent: async args => ({isError: false, content: args as Json}),
    inspect_services: async () => ({isError: false, content: {items: []}}),
    ...overrides,
  }
  const definitions = [build.definition, { name: 'inspect_agent', description: 'Controlled artifact observation.',
    input: { type: 'object' as const }, output: { type: 'object' as const } }, check.definition,
    {name: 'install_agent', description: 'Controlled selection receipt', input: {type: 'object' as const}, output: {type: 'object' as const}},
    {name: 'inspect_services', description: 'Current service observation', input: {type: 'object' as const}, output: {type: 'object' as const}}]
  const { control } = await setup([
    { id: 'developer_work', version: '1', definition: work.definition, step: javascript.compile(work.code) },
    ...definitions.map(definition => ({ id: definition.name, version: '1', tool: { definition, execute: implementations[definition.name]! } })),
  ])
  t.after(() => control.close())
  const id = await control.start('developer_work', { goal, previous, context }, work.tools, { ...limits, calls: 30, steps: 60 })
  const outcome = await control.run(id)
  return { outcome, calls: control.view(id).calls }
}

async function observeServices(step: StepHandler, input: StepInput, snapshot: Json, status: 'completed' | 'failed' = 'completed') {
  const requested = await step(input)
  assert.deepEqual(requested.calls, [{target: 'inspect_services', args: {}}])
  const outcome = {status, content: snapshot}
  return step({...input, state: requested.state, results: [{id: 'current-services', outcome}],
    calls: [...input.calls, {id: 'current-services', target: null, args: null, childId: null, dispatched: true, outcome}]})
}

test('review obtains fresh service evidence even on the last attempt without spending another builder revision', async () => {
  assert.ok('code' in work)
  const step = javascript.compile(work.code)
  const started = {id:'start',name:'start_service',status:'completed',args:{},outcome:{status:'completed',content:{id:'service'}}}
  const input: StepInput = {input:{goal,previous:{}}, calls:[],results:[],messages:[],budget:{calls:30,steps:30,time_ms:1000},
    state:{phase:'inspect',attempts:3,report,builders:['builder'],observations:{installation:artifact,execution:observation,
      builder:{executionId:'builder',calls:[started]}},pending:[],offset:0}}
  const snapshot = {items:[{id:'service',desired:'running',status:'running',configuration:{recipient:{root:{$ref:'installation'}}}}]}
  const output = await observeServices(step, input, snapshot)
  assert.equal(output.calls[0]!.target,'developer_check')
  assert.equal((output.state as any).attempts,3)
  const evidence = (output.calls[0]!.args as any).evidence
  assert.deepEqual(evidence.find((part: any) => part.id === 'work').content.calls.at(-1).outcome.content,snapshot)
  const failed = await observeServices(step,input,{error:'Observation unavailable'},'failed')
  assert.equal(failed.calls.length,0)
  assert.equal((failed.result!.content as any).done,false)
  assert.match(JSON.stringify(failed.result),/Observation unavailable/)
})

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

test('context refusal preserves all test evidence and never starts a private lossy review retry', async t => {
  let checks = 0, builds = 0
  const {outcome, calls} = await run(t, {
    developer_build: async () => {builds++; return {isError: false, content: report}},
    inspect_agent: async args => ({isError: false, content: (args as {target: string}).target === 'installation'
      ? artifact : {...observation, calls: [{id: 'test-call', name: 'example', status: 'completed', args: 'input',
        outcome: {status: 'completed', content: 'Observed test.'}}]}}),
    developer_check: async () => ++checks === 1
      ? {isError: true, content: {error: {type: 'context_length_exceeded', max_input_bytes: 64000}}}
      : {isError: false, content: verdict()},
  })
  assert.equal(builds, 1)
  assert.equal(checks, 1)
  assert.equal((outcome.content as any).done, false)
  assert.equal(calls.filter(c => c.target?.definition.name === 'install_agent').length, 0)
})

test('context admission never repeats an unchanged review or rebuilds artifacts to retry it', async t => {
  let checks = 0, builds = 0
  const {outcome} = await run(t, {
    developer_build: async () => {builds++; return {isError: false, content: report}},
    developer_check: async () => {checks++; return {isError: true, content: {error: {type: 'context_length_exceeded'}}}},
  })
  assert.equal(checks, 1)
  assert.equal(builds, 1)
  assert.equal((outcome.content as any).done, false)
  assert.deepEqual((outcome.content as any).report, report)
  assert.match((outcome.content as any).problems[0], /context_length_exceeded/)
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
        const evidence = (args as {evidence: {id: string; content: any}[]}).evidence
        assert.equal(evidence.find(item => item.id === 'artifact:2')!.content.available, false)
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
        : {...observation, calls: [{id: after ? '2' : '1', name: after ? 'last' : 'first', status: 'completed'}], cursor: after ? 2 : 1, more: !after}}
    },
    developer_check: async args => {
      const records = (args as {evidence: {id: string; content: any}[]}).evidence
      const test = records.find(item => item.id === 'test:1')!.content
      assert.equal(test.artifact, 'artifact:1')
      assert.deepEqual(test.calls, [{id: '1', name: 'first', status: 'completed'}, {id: '2', name: 'last', status: 'completed'}])
      assert.equal(records[0]!.content, goal)
      assert.ok(records.some(record => record.content.code === 'Observed source.'))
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
      const records = (args as {evidence: {id: string; content: any}[]}).evidence
      assert.equal(records[0]!.content, goal)
      assert.deepEqual(records.filter(item => item.id.startsWith('conversation:')).map(item => item.content), context)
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
        const records = (args as {evidence: {id: string; content: any}[]}).evidence
        assert.deepEqual(records.find(item => item.id === 'artifact:1')!.content.proposedSelections, selections)
        reviewed = true
        return {isError: false, content: verdict(mode === 'rejected' ? ['interfaces'] : [])}
      },
      install_agent: async args => {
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

test('review retains the last DOM observation after console or screenshot without a lossy capacity retry', async () => {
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
  const checked = await step({...base, state: {phase: 'inspect', attempts: 1, report, builders: ['builder'],
    observations: {installation: artifact, execution: {...observation, calls: [{id: 'call', name: 'example',
      status: 'completed', args: 'Repeated input', outcome: {status: 'completed', content: 'Repeated output'}}]}, builder},
    pending: [], offset: 0}, calls: [], results: []})
  const evidence = (checked.calls[0]!.args as any).evidence
  const original = evidence.find((item: any) => item.id === 'work').content
  assert.match(JSON.stringify(original), /Saved 187 kcal/)
  assert.match(JSON.stringify(original), /Saving/)
  assert.doesNotMatch(JSON.stringify(original), /\[ref=e1\]/)
  const reduced = await step({...base, state: checked.state, calls: [], results: [{id: 'check', outcome: {
    status: 'failed', content: {error: {type: 'context_length_exceeded', max_input_bytes: 64000}},
  }}]})
  assert.equal(reduced.calls.length, 0, 'Capacity refusal cannot discard evidence for a second checker request')
  assert.deepEqual((reduced.state as any).evidence.find((item: any) => item.id === 'work').content, original)
})

test('review preserves structured sources and observations without serializing JSON inside JSON', async t => {
  const retained = {language: 'javascript', definition: {name: 'quotes', input: {type: 'object'}},
    code: 'export function step({input}) { return {result: {status: "completed", content: input}} }\n'}
  const result = {records: [{label: 'A "quoted" label', path: 'C:\\workspace\\data.json', lines: 'first\nsecond'}]}
  const observed = {...observation, outcome: {status: 'completed', content: result}}
  let reviewed = false
  await run(t, {
    inspect_agent: async args => ({isError: false, content: (args as {target: string}).target === 'installation'
      ? {...artifact, sources: [retained]} : observed}),
    developer_check: async args => {
      const input = args as {evidence: {id: string; content: any}[]}
      const wire = JSON.parse(JSON.stringify(input))
      assert.deepEqual(wire.evidence.find((item: any) => item.id === 'artifact:1/source:1').content, retained)
      assert.deepEqual(wire.evidence.find((item: any) => item.id === 'test:1').content.outcome.content, result)
      assert.ok(input.evidence.every(item => !Object.hasOwn(item, 'text')))
      reviewed = true
      return {isError: false, content: verdict()}
    },
  })
  assert.equal(reviewed, true)
})

test('review snapshot changes reconstruct exact observations, failures and page identities', async () => {
  assert.ok('code' in work)
  const prefix = 'machine-history/'
  const page = JSON.stringify({id: 'page-1', url: 'http://site/', title: 'Diary'})
  const initial = ['### Snapshot', ...Array.from({length: 80}, (_, i) => '- row "Record ' + i + '"')]
  const changed = [...initial]
  changed.splice(5, 0, '- alert "Upload failed"')
  changed.splice(45, 2)
  const recovered = [...changed]
  recovered[5] = '- status "Saved"'
  recovered.push('- paragraph "Durable after restart"')
  const snapshots = [initial, changed, recovered, recovered].map(lines => lines.join('\n'))
  const calls = snapshots.map((text, index) => ({id: prefix + 'call/' + index,
    name: index ? 'browser_click' : 'browser_navigate', status: 'completed', args: {index},
    outcome: {status: 'completed', content: {parts: [{text: 'Observed browser page: ' + page}, {text}]}}}))
  const output = await javascript.compile(work.code)({input: {goal, previous: {}}, messages: [],
    budget: {calls: 30, steps: 30, time_ms: 1000}, calls: [], results: [],
    state: {phase: 'inspect', attempts: 1, report, builders: ['builder'], pending: [], offset: 0,
      observations: {installation: artifact, execution: observation, builder: {executionId: 'builder', calls}}}})
  const seen = (output.calls[0]!.args as any).evidence.find((item: any) => item.id === 'work').content
  assert.equal(seen.callPrefix, prefix)
  const reconstructed = new Map<string, string>()
  const pages = new Map<string, string>()
  for (const [index, call] of seen.calls.entries()) {
    assert.equal(seen.callPrefix + call.id, calls[index]!.id)
    assert.deepEqual(call.args, calls[index]!.args)
    const [identity, snapshot] = call.outcome.content.parts.map((part: any) => part.text)
    const definition = /^Observed browser page (\d+): (.+)$/.exec(identity)
    if (definition) pages.set(definition[1]!, definition[2]!)
    assert.equal(pages.get(definition?.[1] ?? identity.slice('Observed browser page: '.length)), page)
    let text = snapshot
    if (index > 0 && index < snapshots.length - 1) {
      assert.match(text, /^### Snapshot changes since call /)
      const [header, ...patch] = text.split('\n')
      const base = reconstructed.get(header.slice('### Snapshot changes since call '.length))!
      assert.ok(base)
      const lines = base.split('\n')
      let offset = 0, cursor = 0
      while (cursor < patch.length) {
        const hunk = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(patch[cursor++]!)!
        assert.ok(hunk)
        const removed = Number(hunk[2]), added = Number(hunk[4])
        const start = Number(hunk[1]) - (removed ? 1 : 0) + offset
        const old = patch.slice(cursor, cursor + removed).map((line: string) => {
          assert.equal(line[0], '-'); return line.slice(1)
        })
        cursor += removed
        const fresh = patch.slice(cursor, cursor + added).map((line: string) => {
          assert.equal(line[0], '+'); return line.slice(1)
        })
        cursor += added
        assert.deepEqual(lines.slice(start, start + removed), old)
        assert.equal(start, Number(hunk[3]) - (added ? 1 : 0))
        lines.splice(start, removed, ...fresh)
        offset += added - removed
      }
      text = lines.join('\n')
    }
    assert.equal(text, snapshots[index])
    assert.ok(typeof text === 'string')
    reconstructed.set(call.id, text)
  }
  assert.match(JSON.stringify(seen), /Upload failed/, 'An observed failure survives representation changes')
  assert.ok(JSON.stringify(seen).length < JSON.stringify(calls).length)
})

test('review accepts observed work whose repeated authoring details are excluded', async () => {
  assert.ok('code' in work)
  const calls = [
    {id: 'write', name: 'write_file', status: 'completed'},
    {id: 'read', name: 'read_text_file', status: 'completed'},
    {id: 'failure', name: 'edit_file', status: 'failed', outcome: {status: 'failed', content: 'No matching text'}},
    {id: 'browser', name: 'browser_snapshot', status: 'completed', args: {},
      outcome: {status: 'completed', content: {parts: [{text: '### Snapshot\n- heading "Saved"'}]}}},
  ]
  const output = await javascript.compile(work.code)({input: {goal, previous: {}}, messages: [],
    budget: {calls: 30, steps: 30, time_ms: 1000}, calls: [], results: [],
    state: {phase: 'inspect', attempts: 1, report, builders: ['builder'], pending: [], offset: 0,
      observations: {installation: artifact, execution: observation, builder: {executionId: 'builder', calls}}}})
  assert.equal(output.calls[0]!.target, 'developer_check')
  const evidence = (output.calls[0]!.args as any).evidence
  assert.deepEqual(evidence.find((item: any) => item.id === 'work').content.calls, calls.slice(2),
    'Successful construction receipts with deliberately excluded details add no review evidence')
})

test('review scopes runtime observations to exact live service receipts, retains failures and refuses an unproven window', async () => {
  assert.ok('code' in work)
  const step = javascript.compile(work.code)
  const call = (id: string, name: string, content: Json, status = 'completed') =>
    ({id, name, status, args: {}, outcome: {status, content}})
  const service = (id: string) => ({id, desired: 'running', status: 'running', configuration: {recipient: {root: {$ref: 'installation'}}}})
  const failure = call('old-failure', 'exec', 'Observed setup failure', 'failed')
  const exitFailure = call('process-failure', 'exec', {exitCode: 1, stderr: 'Process failed although Tool completed'})
  const recent = call('recent-failure', 'exec', 'Unresolved runtime error', 'failed')
  const browser = call('browser', 'browser_snapshot', {parts: [{text: '### Snapshot\n- heading "Observed application result"'}]})
  const previous = call('prototype', 'exec', 'Previous prototype output. '.repeat(4000))
  const uncertain = call('uncertain', 'exec', 'Lost acknowledgement of prior effect', 'unknown')
  const stopped = {id: 'prototype', name: 'Prototype', desired: 'stopped', status: 'stopped', reason: null,
    configuration: {command: 'node', args: ['Obsolete source'.repeat(4000)]}}
  for (const matched of [true, false]) {
    const builder = {executionId: 'builder', calls: [previous, failure, exitFailure, uncertain,
      call('start-a', 'start_service', {id: 'service-a'}),
      call('between', 'exec', 'Evidence after the first live service began'),
      call('start-b', 'start_service', {id: 'service-b'}), recent, browser,
      call('services', 'inspect_services', {items: [stopped, service('service-a'), service(matched ? 'service-b' : 'unobserved-service')]}),
    ]}
    const snapshot = builder.calls.at(-1)!.outcome.content
    const output = await observeServices(step, {input: {goal, previous: {}}, messages: [], budget: {calls: 30, steps: 30, time_ms: 1000},
      state: {phase: 'inspect', attempts: 1, report, builders: ['builder'],
        observations: {installation: artifact, execution: observation, builder}, pending: [], offset: 0}, calls: [], results: []}, snapshot)
    if (!matched) {
      assert.equal(output.calls[0]!.target, 'developer_build')
      assert.match(JSON.stringify(output.calls[0]!.args), /service-b.*missing from current observations/)
      continue
    }
    assert.equal(output.calls[0]!.target, 'developer_check')
    const evidence = (output.calls[0]!.args as any).evidence
    const seen = evidence.find((item: any) => item.id === 'work').content
    if (matched) {
      assert.equal(seen.window.from, 'start-a', 'Every current live service participates in the window')
      assert.deepEqual(seen.window.priorFailures, [
        {id: failure.id, name: failure.name, status: failure.status},
        {id: exitFailure.id, name: exitFailure.name, status: exitFailure.status,
          outcome: {status: 'completed', content: {exitCode: 1, signal: null, timedOut: false}}},
        uncertain,
      ], 'Known failures from prior prototypes remain indexed, separate from current evidence')
      assert.ok(!seen.calls.some((item: any) => item.id === 'prototype'))
      assert.ok(Buffer.byteLength(JSON.stringify(evidence)) < 64000)
    } else {
      assert.equal(seen.window, undefined)
      assert.deepEqual(seen.calls[0], previous, 'No matching receipt means no invented runtime boundary')
    }
    assert.deepEqual(seen.calls.find((item: any) => item.id === 'recent-failure'), recent)
    const items = seen.calls.find((item: any) => item.id === 'current-services').outcome.content.items
    assert.deepEqual(items[0], {id: 'prototype', name: 'Prototype', desired: 'stopped', status: 'stopped', reason: null})
    assert.deepEqual(items.slice(1), [service('service-a'), service(matched ? 'service-b' : 'unobserved-service')])
    assert.match(JSON.stringify(seen.calls), /Evidence after the first live service began/)
    assert.match(JSON.stringify(seen.calls), /Observed application result/)
    assert.match(JSON.stringify(evidence.find((item: any) => item.id.includes('/source:')).content), /Observed source/)
    assert.match(JSON.stringify(evidence.find((item: any) => item.id === 'test:1').content), /Observed test/)
  }
})

test('a failed replacement service cannot be certified by a healthy older process at the same URL', async () => {
  assert.ok('code' in work)
  const step = javascript.compile(work.code)
  const call = (id: string, name: string, content: Json) => ({id, name, status: 'completed', args: {}, outcome: {status: 'completed', content}})
  const services = {items: [
    {id: 'old', desired: 'running', status: 'running', configuration: {url: 'http://127.0.0.1:7331/', recipient: {root: {$ref: 'old-installation'}}}},
    {id: 'new', desired: 'running', status: 'failed', configuration: {url: 'http://127.0.0.1:7331/', recipient: {root: {$ref: 'installation'}}},
      observation: {exitCode: 1, stderr: 'Invalid executable argument'}},
  ]}
  for (const mode of ['failed', 'stale', 'running', 'stopped', 'wrong-root', 'io-failure'] as const) {
    const snapshot = structuredClone(services)
    if (mode === 'running' || mode === 'io-failure') snapshot.items[1]!.status = 'running'
    if (mode === 'wrong-root') {
      snapshot.items[1]!.status = 'running'
      snapshot.items[1]!.configuration.recipient.root.$ref = 'old-installation'
    }
    if (mode === 'stopped') snapshot.items[1]!.desired = 'stopped'
    const started = call('start', 'start_service', {id: 'new'})
    const inspected = call('inspect', 'inspect_services', {...snapshot,
      ...(mode === 'io-failure' ? {io: {errors: [{service: 'new', error: 'Recipient execution failed: Date is not defined'}]}} : {})})
    const calls = mode === 'stale' ? [inspected, started] : [started, inspected]
    calls.push(call('browser', 'browser_snapshot', {parts: [{text: '### Snapshot\n- heading "Healthy old UI"'}]}))
    const output = await observeServices(step, {input: {goal, previous: {}}, messages: [], budget: {calls: 30, steps: 30, time_ms: 1000}, calls: [], results: [],
      state: {phase: 'inspect', attempts: 2, report, builders: ['earlier', 'builder'], observations: {installation: artifact, execution: observation,
        earlier: {executionId: 'earlier', calls: calls.slice(0, 1)}, builder: {executionId: 'builder', calls: calls.slice(1)}}, pending: [], offset: 0}}, inspected.outcome.content)
    assert.equal(output.calls[0]!.target, ['failed', 'stale', 'wrong-root', 'io-failure'].includes(mode) ? 'developer_build' : 'developer_check')
    if (mode === 'failed') assert.match(JSON.stringify(output.calls[0]!.args), /Service new.*failed.*Invalid executable argument/)
    if (mode === 'stale') assert.match(JSON.stringify(output.calls[0]!.args), /Service new.*failed/, 'Fresh observation, not a missing read, identifies the actual defect')
    if (mode === 'wrong-root') assert.match(JSON.stringify(output.calls[0]!.args), /unreported prepared root old-installation/)
    if (mode === 'io-failure') assert.match(JSON.stringify(output.calls[0]!.args), /unresolved recipient\/IO failure.*Date is not defined/)
    if (mode === 'failed' || mode === 'stale') assert.deepEqual((output.state as any).builders, ['earlier', 'builder'], 'Report correction cannot erase earlier work')
  }
})

test('review removes duplicate manifest addresses while retaining all source and resource content', async t => {
  const retained = {...artifact, composition: {entry: 'app', routines: [{$ref: 'source'}], resources: [{uri:'file:///index.html', blob:{$ref:'bytes'}}],
    exports: ['app'], requirements: ['get_state']}, resources: [{uri:'file:///index.html', mimeType:'text/html', text:'<h1>Actual UI</h1>'}]}
  await run(t, {
    inspect_agent: async args => ({isError:false,content:(args as any).target === 'installation' ? retained : observation}),
    developer_check: async args => {
      const evidence = (args as any).evidence
      const value = evidence.find((item: any) => item.id === 'artifact:1').content
      assert.deepEqual(value.composition, {entry:'app',exports:['app'],requirements:['get_state']})
      assert.deepEqual(value.resources, retained.resources)
      assert.deepEqual(evidence.find((item: any) => item.id === 'artifact:1/source:1').content, retained.sources[0])
      return {isError:false,content:verdict()}
    },
  })
})
