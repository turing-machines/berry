import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceCapture} from '../composition/build.ts'
import {buildComposition, readComposition} from '../native/build.ts'
import {parseRoutine, parseSource} from '../native/parse.ts'
import {nextNames, toolNames} from '../native/links.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {ClassificationOutput} from '../machine/models/classification-output.ts'
import {composeRoutines} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {buildAssembly} from '../composition/assembly.ts'
import {setup, limits} from './helpers.ts'

const guides = (await new SourceCapture().sources('bundles/authoring/patterns'))
const selector = [{path: 'choose_pattern.md', content: readFileSync('bundles/authoring/choose_pattern.md', 'utf8')}]
const examples = guides.flatMap(guide => [...guide.content.matchAll(/```markdown\n([\s\S]*?)\n```/g)]
  .map(match => ({path: /^name: (.+)$/m.exec(match[1]!)![1] + '.md', content: match[1]!})))

test('pattern selection captures every inert guide by exact reference and examples compile independently', () => {
  const {memory, root} = importBundle(buildComposition([...selector, ...guides], 'choose_pattern'))
  const composition = readComposition(ref => memory.get(ref), root)
  assert.equal(composition.routines.length, 1, 'Reading guides must not bind their fenced examples')
  const choose = composition.routines[0]!
  assert.equal(choose.definition.name, 'choose_pattern')
  assert.equal(choose.next, 'load')
  const choices = new ClassificationOutput(choose.definition.output!).questions.from!
  const guideNames = new Set(guides.map(guide => parseSource(guide.content).definition.name))
  assert.equal(Object.keys(choices.criteria!).length, guideNames.size)
  for (const ref of Object.keys(choices.criteria!)) {
    const selected = composition.sources.get(ref)!
    assert.ok(selected && !('model' in selected.source) && !('code' in selected.source))
    assert.ok(guideNames.delete(selected.source.definition.name))
  }
  assert.equal(guideNames.size, 0)
  assert.equal(examples.length, guides.length - 1, 'Each pattern has a native example; the catalog is an index')
  for (const example of examples) {
    const source = parseRoutine(example.content)
    const requirements = [...new Set([...toolNames(source), ...nextNames(source.next)])]
      .filter(name => name !== source.definition.name && name !== 'load')
    const built = importBundle(buildComposition([example], source.definition.name, [], requirements))
    const compiled = readComposition(ref => built.memory.get(ref), built.root)
    for (const routine of compiled.routines) if ('model' in routine && routine.model.select?.operation === 'classification') {
      new ClassificationOutput(routine.definition.output!)
    }
  }
})

test('both shipping assemblies retain the selector and its content closure', async () => {
  for (const path of ['examples/machines/agent-builder/machine.yaml', 'assemblies/assistant/machine.yaml']) {
    const graph = importBundle(await buildAssembly(path))
    const assembly = graph.memory.get(graph.root) as any
    assert.ok(!assembly.permissions.includes('choose_pattern'), 'Internal calls are not host grants')
    const packaged = graph.memory.get(assembly.packages.find((item: any) => item.id === 'berry/agent-builder').content.$ref) as {content: {$ref: string}}
    const composition = readComposition(ref => graph.memory.get(ref), packaged.content.$ref)
    for (const name of ['agent_builder', 'develop']) {
      const source = composition.routines.find(item => item.definition.name === name)!
      assert.ok(toolNames(source).includes('choose_pattern'), name)
    }
    for (const [name, required] of Object.entries({develop: ["computer.retain_directory", "computer.export_directory"],
      verify: ["machine.service.start", "machine.service.stop"]})) {
      const source = composition.routines.find(item => item.definition.name === name)!
      for (const tool of required) {
        assert.ok(toolNames(source).includes(tool), `${path}: ${name} must offer ${tool} to perform its assigned work`)
        assert.ok(assembly.permissions.includes(tool), `${path}: ${tool} must be granted, not merely described`)
      }
    }
    // The builder imports the shared authoring library: one retained closure supplies the selector, the guides and the catalog.
    const imported = composition.definition.imports!.flatMap(item => 'composition' in item
      && ['choose_pattern', 'native_authoring', 'application_authoring', 'model_composition'].includes(item.name) ? [item.composition.$ref] : [])
    assert.equal(imported.length, 4)
    assert.equal(new Set(imported).size, 1)
    const library = readComposition(ref => graph.memory.get(ref), imported[0]!)
    assert.equal([...library.sources.values()].filter(item => item.source.definition.name === 'patterns.composition_patterns').length, 1)
  }
})

test('the documented Best-of-N keeps every candidate and can refuse all candidates', async t => {
  const code = new JavaScript()
  t.after(() => code.close())
  const source = parseRoutine(examples.find(item => item.path === 'example_best_of_n.md')!.content)
  const requests: unknown[] = []
  const external = [
    {id: 'propose', version: '1', tool: {definition: {name: 'propose', description: 'Controlled proposal'},
      async execute(input: any) {requests.push(input.request); return {isError: false, content: input.attempt}}}},
    {id: 'evaluate', version: '1', tool: {definition: {name: 'evaluate', description: 'Controlled verifier'},
      async execute(input: any) {return {isError: false, content: {accepted: input.candidate.valid, score: input.candidate.score}}}}},
  ]
  const grants = [...external.map(item => item.id), source.definition.name]
  const bound = composeRoutines([source], new ModelCatalog([]), external, grants, new Map(), false, new Map(), code)
  const {control} = await setup([...external, ...bound.bindings])
  t.after(() => control.close())
  const request = {goal: 'Select a valid answer.', evidence: ['Exact original evidence.']}
  const attempts = [{valid: false, score: 100}, {valid: true, score: 2}, {valid: true, score: 7}]
  const invoke = async (attempts: {valid: boolean; score: number}[]) =>
    control.run(await control.start(source.definition.name, {request, attempts}, grants, {...limits, calls: 30, steps: 60}))
  const result = await invoke(attempts)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.deepEqual((result.content as any).selected, attempts[2])
  assert.equal((result.content as any).evaluated.length, 3)
  assert.deepEqual(requests, [request, request, request])
  const rejected = await invoke([{valid: false, score: 100}])
  assert.equal(rejected.status, 'completed', JSON.stringify(rejected))
  assert.equal((rejected.content as any).selected, null)
  assert.equal((rejected.content as any).evaluated.length, 1)
})
