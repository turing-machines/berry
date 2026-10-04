import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {checkpointSources, scaleAllowances} from '../evals/scenarios/agent-builder/checkpoints.ts'
import {basename, join, resolve} from 'node:path'
import {parse} from 'yaml'
import {parseSource} from '../native/parse.ts'
import {isRoutine} from '../native/definition.ts'
import {buildAssembly} from '../composition/assembly.ts'
import {buildFile} from '../composition/build.ts'

const source = (name: string) => {
  const value = parseSource(readFileSync('bundles/agent-builder/' + name + '.md', 'utf8'), [])
  assert.ok(isRoutine(value), name)
  return value
}
const tools = (name: string) => source(name).tools.map(item => typeof item === 'string' ? item : Object.keys(item)[0]!)

test('Agent Builder is a generator, observer and classifier loop whose only code moves checkpoints exactly', async () => {
  const files = readdirSync('bundles/agent-builder')
  // Five loop routines, one shared instructions source, and three continuation
  // routines with their shared module: the loop decides, the code only carries
  // a checkpoint to the position it names without any model copying it.
  assert.deepEqual(files.sort(), ['agent_builder.md', 'berry.yaml', 'boundaries.md', 'conclude.md', 'continuation.mjs', 'continue_development.md', 'develop.md', 'evaluate.md', 'handoff.md', 'resume.md', 'verify.md'])
  const continuation = ['continue_development', 'handoff', 'resume']
  for (const file of files) {
    if (!file.endsWith('.md') || file === 'boundaries.md') continue
    const name = basename(file, '.md')
    assert.equal('language' in source(name), continuation.includes(name), file)
  }
  for (const name of continuation) {
    const body = readFileSync(`bundles/agent-builder/${name}.md`, 'utf8')
    assert.ok(body.includes("from './continuation.mjs'"), name + ' shares the checkpoint contract')
    assert.ok(!('model' in source(name)), name + ' calls no model of its own')
  }
  assert.ok(!isRoutine(parseSource(readFileSync('bundles/agent-builder/boundaries.md', 'utf8'), [])), 'The boundaries are instructions, not a routine')
  // Both working positions carry the same boundary text; neither restates it.
  for (const name of ['develop', 'verify']) assert.ok(readFileSync(`bundles/agent-builder/${name}.md`, 'utf8').includes('{{boundaries}}'), name)
  const operation = (name: string) => { const value = source(name); assert.ok('model' in value); return value.model.select?.operation }
  assert.deepEqual(['agent_builder', 'develop', 'verify', 'evaluate', 'conclude'].map(operation),
    ['generation', 'generation', 'generation', 'classification', 'generation'])
  // The machine, not a model, moves work between positions.
  assert.deepEqual(source('develop').next, {to: 'verify', input: {goal: '$.input.goal', candidate: '$.output'}})
  assert.deepEqual(source('verify').next, {to: 'evaluate', input: {goal: '$.input.goal', candidate: '$.input.candidate', observation: '$.output'}})
  const gate = source('evaluate')
  assert.ok('next' in gate && gate.next && typeof gate.next === 'object')
  assert.deepEqual(gate.next.cases, {accepted: 'install_agent', complete: 'conclude', revise: 'develop', observe: 'verify', blocked: 'conclude'})
  assert.equal(gate.next.select, '$.output')
  assert.equal((gate.next.input as any).cases.accepted, '$.input.candidate.selection', 'Acceptance transfers the proposed selection itself')
  assert.equal(source('conclude').next, undefined)
  assert.equal(source('agent_builder').next, undefined)
  // Installation is reachable only as the accepted branch of the classifier.
  for (const name of ['agent_builder', 'develop', 'verify', 'evaluate', 'conclude', 'continue_development', 'resume', 'handoff']) assert.ok(!tools(name).includes('install_agent'), name)
  // The builder settles its selection, and the observer validates it, by the rules of installation with no effect.
  for (const name of ['develop', 'verify']) assert.ok(tools(name).includes('check_installation'), name)
  // Continuation code can reach every position, because a checkpoint names the one to continue at.
  const positions = ['develop', 'verify', 'evaluate', 'conclude']
  assert.deepEqual(tools('continue_development'), ['get_state', 'set_state', ...positions])
  assert.deepEqual(tools('resume'), ['get_context', ...positions])
  // Scheduling an export requires its transitive authority, just like invoking it.
  assert.deepEqual(tools('handoff'), ['get_context', 'get_state', 'set_state', 'get_instance_context', 'inspect_schedules', 'create_schedule', 'continue_development'])
  for (const name of continuation) assert.equal(source(name).next, undefined)
  assert.deepEqual(parse(readFileSync('bundles/agent-builder/berry.yaml', 'utf8')).exports, ['continue_development', 'resume', 'handoff'])
  // Every position connection of the continuation code gives the position its own allowance.
  for (const name of ['resume', 'continue_development']) for (const tool of source(name).tools as any[]) {
    if (typeof tool === 'string') continue
    const [position, options] = Object.entries(tool)[0] as [string, any]
    assert.ok(positions.includes(position) && options.limits?.calls === 512, `${name} connects ${position} with its own allowance`)
  }
  assert.deepEqual(tools('evaluate'), [])
  assert.deepEqual(tools('conclude'), [])
  // The observer's independence rests on what it cannot do: it has no means to author or prepare.
  for (const tool of ['write_file', 'edit_file', 'build_agent', 'prepare_agent', 'create_directory', 'import_directory']) {
    assert.ok(tools('develop').includes(tool), tool)
    assert.ok(!tools('verify').includes(tool), tool)
  }
  // It can restore the shared State that a real journey changed; without that it looked for ways around its Tools.
  assert.ok(tools('verify').includes('get_state') && tools('verify').includes('set_state'))
  // Both can look at a rendered interface; the builder checks its own work before reporting.
  for (const tool of ['browser_take_screenshot', 'browser_snapshot', 'browser_click']) {
    assert.ok(tools('verify').includes(tool), tool)
    assert.ok(tools('develop').includes(tool), tool)
  }
  for (const path of ['assemblies/agent-builder.yaml', 'assemblies/assistant.yaml']) await buildAssembly(path)
})

test('the retained previous builder and the shared authoring library still compile', async () => {
  const catalog = parse(readFileSync('assemblies/agent-builder.yaml', 'utf8')).capabilities as string[]
  for (const manifest of ['bundles/agent-builder-old/berry.yaml', 'bundles/authoring/berry.yaml', 'bundles/authoring/patterns.yaml'])
    assert.ok((await buildFile(manifest, catalog)).length > 0, manifest)
})

test('authoring guide source names and basenames remain aligned', () => {
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, {withFileTypes: true})) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (path.endsWith('.md')) {
        const value = parseSource(readFileSync(path, 'utf8'), [])
        assert.equal(basename(path, '.md'), value.definition.name.split('.').at(-1), path)
      }
    }
  }
  visit('bundles/authoring')
  visit('bundles/agent-builder')
})

// Long-work evaluation scales only the builder's connection allowances; the host
// limits stay the shipped ones, because they also bound every public invocation
// of the delivered workflow.
test('the checkpoint evaluation sources are the shipped builder with scaled connection allowances', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-checkpoints-'))
  const {assembly, bundle} = checkpointSources(64, directory)
  const shipped = parse(readFileSync('assemblies/agent-builder.yaml', 'utf8')), generated = parse(readFileSync(assembly, 'utf8'))
  assert.deepEqual({...generated, models: {...generated.models, catalog: shipped.models.catalog}, packages: shipped.packages}, shipped)
  assert.equal(generated.packages.find((item: {id?: string}) => item.id === 'agent_builder').package, './agent-builder-64/berry.yaml')
  for (const file of readdirSync('bundles/agent-builder')) {
    const original = readFileSync(join('bundles/agent-builder', file), 'utf8'), copy = readFileSync(join(bundle, file), 'utf8')
    if (file === 'berry.yaml') { assert.equal(copy.replaceAll(`manifest: ${resolve('bundles')}/`, 'manifest: ../'), original); continue }
    assert.equal(scaleAllowances(original, 64), copy)
    assert.equal(copy.replace(/\b(calls|steps): \d+\b/g, 'N'), original.replace(/\b(calls|steps): \d+\b/g, 'N'), file + ' differs beyond its allowances')
  }
  assert.match(readFileSync(join(bundle, 'agent_builder.md'), 'utf8'), /calls: 64\n\s+steps: 192/)
  assert.match(readFileSync(join(bundle, 'resume.md'), 'utf8'), /calls: 64\n\s+steps: 192/)
  assert.doesNotMatch(readFileSync(join(bundle, 'agent_builder.md'), 'utf8'), /calls: 512/)
  await buildAssembly(assembly)
  rmSync(directory, {recursive: true, force: true})
})
