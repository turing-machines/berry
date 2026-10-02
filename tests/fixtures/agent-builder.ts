import {readFileSync} from 'node:fs'
import type {TestContext} from 'node:test'
import {parseSource} from '../../native/parse.ts'
import {composeRoutines} from '../../composition/native.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import type {Json} from '../../machine/memory/value.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {setup, limits} from '../helpers.ts'

export const builderSource = (name: string) => parseSource(readFileSync('bundles/agent-builder/' + name + '.md', 'utf8'))
export const simplePlan = () => ({
  components: [{id: 'worker', contract: 'Return the uppercase input.', dependsOn: [] as string[]}],
  requirements: [
    {id: 'source', kind: 'source', description: 'Correct uppercase source.', procedure: 'Inspect the complete worker.', components: ['worker']},
    {id: 'behavior', kind: 'behavior', description: 'Uppercase input.', procedure: 'Invoke with hello and observe HELLO.', components: ['worker']},
  ],
  changes: [{id: 'create', description: 'Implement the worker.', components: ['worker'], requirements: ['source', 'behavior'], dependsOn: [] as string[]}],
})
export const simpleCandidate = (root = 'prepared:one') => ({decision: 'ready', summary: 'Candidate retained.',
  artifacts: [{component: 'worker', root, sources: ['worker'], resources: []}], services: [], selections: []})
export const retained = (root = 'prepared:one') => ({root, available: true, permissions: [], resources: [],
  composition: {entry: 'worker'}, sources: [{definition: {name: 'worker'}, language: 'javascript',
    code: 'export default input => input.toUpperCase()'}]})

type Overrides = Partial<Record<'plan_development' | 'implement_change' | 'observe_requirement' | 'review_requirement'
  | 'inspect_agent' | 'inspect_services', (input: any) => any>>
export async function runDevelopment(t: TestContext, overrides: Overrides = {}, goal = 'Create an uppercase worker.', implementation?: string) {
  const code = new JavaScript()
  let inspectImplementation: ((target: string) => any) | undefined
  const calls: {name: string; input: any}[] = []
  const implementations: Record<string, (input: any) => any> = {
    plan_development: () => simplePlan(),
    implement_change: () => simpleCandidate(),
    observe_requirement: input => ({summary: 'Observed HELLO.', tests: ['run:' + input.artifacts[0].root], limitations: []}),
    review_requirement: () => ({decision: 'accepted'}),
    inspect_agent: input => input.target.startsWith('prepared:') ? retained(input.target)
      : input.target.startsWith('run:') ? {root: input.target.slice(4), executionId: input.target,
        calls: [], more: false, cursor: 0, outcome: {status: 'completed', content: 'HELLO'}}
      : inspectImplementation?.(input.target) ?? {executionId: input.target, calls: [], more: false, cursor: 0},
    inspect_services: () => ({items: []}),
    ...overrides,
  }
  const external = Object.entries(implementations).map(([name, execute]) => ({id: implementation && name === 'implement_change' ? 'implementation_effect' : name, version: '1', tool: {
    definition: {name: implementation && name === 'implement_change' ? 'implementation_effect' : name, description: 'Controlled ' + name, input: {type: 'object' as const}},
    async execute(input: Json) {
      calls.push({name, input: structuredClone(input)})
      const result = await execute(input)
      return result?.isError === undefined ? {isError: false, content: result as Json} : result
    },
  }}))
  const catalog = new ModelCatalog([])
  const advance = builderSource('advance_development')
  const sources = [{...advance, module: 'advance_development.md', modules: {
    'plan.js': readFileSync('bundles/agent-builder/plan.js', 'utf8'),
    'evidence.js': readFileSync('bundles/agent-builder/evidence.js', 'utf8'),
  }}, parseSource('---\nname: verify_requirement\ndescription: Independently recorded observation\nlanguage: javascript\ninput:\n  type: object\ntools:\n  - observe_requirement\n---\nexport default (input,tools) => tools.observe_requirement(input)')]
  if (implementation) sources.push(parseSource('---\nname: implement_change\ndescription: Independently recorded implementation\nlanguage: javascript\ninput:\n  type: object\ntools:\n  - implementation_effect\n---\n' + implementation))
  const grants = [...external.map(item => item.id), ...catalog.bindings.map(item => item.id), ...sources.map(item => item.definition.name)]
  const {routines} = composeRoutines(sources as Parameters<typeof composeRoutines>[0], catalog, external, grants, new Map(), false, new Map(), code)
  const {control} = await setup([...external, ...catalog.bindings, ...routines.map(item => item.binding)])
  if (implementation) inspectImplementation = target => {
    if (!control.executions.some(item => item.id === target && item.target.definition.name === 'implement_change')) return undefined
    const view = control.view(target)
    return {executionId: target, more: false, cursor: 0, calls: view.calls.map(call => ({id: call.id,
      name: call.target!.definition.name, status: call.outcome?.status ?? 'running', args: call.args, outcome: call.outcome}))}
  }
  t.after(async () => {await control.close(); await code.close()})
  const execution = await control.start('advance_development', {goal, context: [], previous: {}, carry: {}, problems: [], rounds: 0}, grants,
    {...limits, calls: 1000, steps: 3000})
  const outcome = await control.run(execution)
  return {outcome, calls, control, execution, result: outcome.content as any}
}
