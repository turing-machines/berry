import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, readdirSync} from 'node:fs'
import {basename, join} from 'node:path'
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

test('Agent Builder is a generator, observer and classifier loop without JavaScript routines or a coordinating model', async () => {
  const files = readdirSync('bundles/agent-builder')
  // Five routines and one shared instructions source.
  assert.deepEqual(files.filter(file => file.endsWith('.md')).sort(), ['agent_builder.md', 'boundaries.md', 'conclude.md', 'develop.md', 'evaluate.md', 'verify.md'])
  for (const file of files) {
    assert.ok(!file.endsWith('.js'), 'Builder has no executable JavaScript helper: ' + file)
    if (file.endsWith('.md') && file !== 'boundaries.md') assert.ok(!('language' in source(basename(file, '.md'))), file)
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
  for (const name of ['agent_builder', 'develop', 'verify', 'evaluate', 'conclude']) assert.ok(!tools(name).includes('install_agent'), name)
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
  const catalog = parse(readFileSync('assemblies/agent-builder.yaml', 'utf8')).components as string[]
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
