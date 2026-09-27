import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JavaScript } from '../adapters/code/javascript.ts'
import type { Tool } from '../machine/control/tool.ts'
import { parseSource } from '../routines/parse.ts'
import { limits, setup } from './helpers.ts'

const javascript = new JavaScript()
after(() => javascript.close())
const source = (name: string) => parseSource(readFileSync(new URL(`../bundles/development/${name}.md`, import.meta.url), 'utf8'))
const work = source('work'), build = source('build'), check = source('check')
const report = { summary: 'Observed artifact.', installations: ['installation'], tests: ['execution'] }
const goal = 'Create and test the requested agent.'

async function run(t: TestContext, overrides: Partial<Record<'developer_build' | 'inspect_agent' | 'developer_check', Tool['execute']>> = {},
  previous: { installations?: string[]; summary?: string; tests?: string[] } = {}) {
  assert.ok('code' in work)
  const implementations: Record<string, Tool['execute']> = {
    developer_build: async () => ({ isError: false, content: report }),
    inspect_agent: async args => ({ isError: false, content: (args as { target: string }).target === 'installation'
      ? { root: 'installation', available: true, composition: {} }
      : { executionId: 'execution', outcome: { status: 'completed', content: 'Observed test.' } } }),
    developer_check: async () => ({ isError: false, content: { problems: [] } }),
    ...overrides,
  }
  const definitions = [build.definition, { name: 'inspect_agent', description: 'Controlled artifact observation.',
    input: { type: 'object' as const }, output: { type: 'object' as const } }, check.definition]
  const { control } = await setup([
    { id: 'developer_work', version: '1', definition: work.definition, step: javascript.compile(work.code) },
    ...definitions.map(definition => ({ id: definition.name, version: '1', tool: { definition, execute: implementations[definition.name]! } })),
  ])
  t.after(() => control.close())
  const id = await control.start('developer_work', { goal, previous }, work.tools, { ...limits, calls: 30, steps: 60 })
  const outcome = await control.run(id)
  return { outcome, calls: control.view(id).calls }
}

test('developer preserves builder and checker failures without retrying them as task revisions', async t => {
  for (const target of ['developer_build', 'developer_check'] as const) {
    const { outcome, calls } = await run(t, { [target]: async () => ({ isError: true, content: 'Observed dependency failure.' }) })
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
          ? { root: matched ? 'baseline' : 'unrelated', available: false, composition: {} }
          : target === 'installation' ? { root: target, available: true, composition: {} }
          : { executionId: target } }
      },
      developer_check: async args => {
        const evidence = (args as { evidence: { target: string; outcome: { content: { available: boolean } } }[] }).evidence
        assert.equal(evidence.find(item => item.target === 'baseline')!.outcome.content.available, false)
        return { isError: false, content: { problems: [] } }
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
        return {isError: false, content: empty ? {summary: 'No artifacts.', installations: [], tests: []} : report}
      },
      inspect_agent: async args => ({isError: false, content: (args as {target: string}).target === 'installation'
        ? {root: 'installation', available: true, composition: {}}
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
