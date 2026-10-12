import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Compiler, readCompiledSource, type Source } from '../native/compile.ts'
import { Memory, reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { parseRoutine, parseSource } from '../native/parse.ts'
import { isRoutine } from '../native/definition.ts'
import { buildComposition, type CompositionDefinition } from '../native/build.ts'
import { link } from '../machine/memory/link.ts'

function source(name: string, instructions: string, fields = 'model: {select: {operation: generation}}\n'): Source {
  return { path: `${name}.md`, content: `---\nname: ${name}\ndescription: Description of ${name}\n${fields}---\n${instructions}` }
}
function build(sources: readonly Source[], entry: string, exports: readonly string[] = [], external: readonly string[] = []) {
  const bytes = buildComposition(sources, entry, exports, external)
  const { memory, root } = importBundle(bytes)
  const built = memory.get(root) as CompositionDefinition
  const definitions = built.routines.map(ref => readCompiledSource(memory.get(ref.$ref)).source)
  return { memory, built, root, definitions, bytes: exportBundle(memory, root) }
}

test('native routines admit model and code implementations while reusable instructions remain content', () => {
  const inputs = [source('answer', 'Answer the supplied question.'),
    source('identity', 'export default input => input', 'language: javascript\n')]
  for (const input of inputs) {
    const routine = parseRoutine(input.content)
    assert.equal(isRoutine(routine), true)
    assert.deepEqual(readCompiledSource({ source: routine, references: [] }).source, routine)
    assert.deepEqual(build([input], routine.definition.name).definitions, [routine])
  }
  const guide = source('guide', 'Explain clearly.', '')
  assert.equal(isRoutine(parseSource(guide.content)), false)
  assert.throws(() => parseRoutine(guide.content), /reusable instructions are not callable/)
  const { memory, built, definitions } = build([...inputs, guide], 'answer', ['identity', 'guide'])
  assert.equal(definitions.length, 2)
  assert.equal(built.exports.filter(ref => isRoutine(readCompiledSource(memory.get(ref.$ref)).source)).length, 1)
  // A mixed implementation must fail admission, not choose one interpretation.
  assert.throws(() => parseSource(inputs[1]!.content.replace('language: javascript', 'language: javascript\nmodel: {select: {operation: generation}}')))
})

test('missing callable dependencies explain the build catalog without inferring external authority', () => {
  for (const fields of ['language: javascript\n', 'model: {select: {operation: generation}}\n']) {
    const sources = [source('diary_ops', fields.startsWith('language') ? 'export default function() {}' : 'Read state.', fields + "tools: [machine.state.read]\n")]
    assert.throws(() => build(sources, 'diary_ops'), /Unresolved source reference: machine\.state\.read in diary_ops.md.*tools\[0\].*build catalog.*never grants permissions/)
    const result = build(sources, 'diary_ops', [], ["machine.state.read"])
    assert.deepEqual(result.built.requirements, ["machine.state.read"])
    assert.deepEqual(result.definitions[0]!.tools, ["machine.state.read"])
  }
})

test('source selection follows scoped calls and exports without retaining unrelated definitions or physical paths', () => {
  const selected = [source('quality.task', 'Complete the task.', 'model: {select: {operation: generation}}\ntools: [check]\n'),
    source('quality.check', 'Check the result.'), source('shared.guide', 'Reusable guidance.', '')]
  const first = build(selected, 'task', ['guide'])
  assert.equal(first.built.entry, 'quality.task')
  assert.deepEqual(first.definitions.map(item => item.definition.name), ['quality.check', 'quality.task'])
  assert.deepEqual('tools' in first.definitions[1]! && first.definitions[1].tools, ['quality.check'])
  const relocated = selected.map(item => ({ ...item, path: `/elsewhere/${item.path}` }))
  const withUnused = build([...relocated.reverse(), source('nutrition.check', 'Different behavior.'),
    source('unused', '[[missing]]')], 'task', ['shared.guide'])
  assert.deepEqual(withUnused.bytes, first.bytes)
  assert.notEqual(build([source('quality.check', 'A revised check.'), ...selected.filter(item => item.path !== 'quality.check.md')],
    'task', ['guide']).root, first.root)
})

test('inclusion copies only instructions and resolves included metadata in the included source scope', () => {
  const result = build([
    source('quality.task', '{{shared.guide}}'),
    source('shared.guide', 'Read [[check]].', 'model: {select: {operation: generation}}\ntools: [unavailable]\n'),
    source('shared.check', 'Check the supplied result.', ''),
    source('quality.check', 'Wrong scope.', ''),
  ], 'quality.task')
  assert.equal(result.definitions.length, 1)
  const routine = result.definitions[0]!
  assert.ok('instructions' in routine)
  assert.deepEqual('tools' in routine && routine.tools, [])
  const compiled = readCompiledSource(result.memory.get(result.built.routines[0]!.$ref))
  assert.equal(compiled.references.length, 1)
  const target = compiled.references[0]!.$ref
  assert.equal(routine.instructions, `Read shared.check — Description of shared.check (reference: ${target}).`)
  assert.equal(readCompiledSource(result.memory.get(target)).source.definition.name, 'shared.check')
  const imported = importBundle(result.bytes)
  assert.equal(imported.memory.has(target), true)
  assert.equal(imported.memory.size, 3, 'root, consumer and referenced instructions; inline-only source is not retained')
})

test('fenced examples, same-line code spans and escaped reference markers remain literal', () => {
  const body = ['```text', '{{missing}}', '[[missing]]', '```', '~~~', '[[missing]]', '~~~',
    '`[[missing]]` and ``a ` [[missing]]``', '\\[[missing]]', '\\{{missing}}'].join('\n')
  const definition = build([source('task', body)], 'task').definitions[0]!
  assert.ok('instructions' in definition)
  assert.equal(definition.instructions, body)
})

test('source diagnostics reject ambiguity, collisions, non-callable entries and duplicate exports', () => {
  assert.throws(() => build([source('a.check', 'A'), source('b.check', 'B')], 'check'), /Composition entry: Ambiguous/)
  assert.throws(() => build([source('task', '[[check]]'), source('a.check', 'A'), source('b.check', 'B')], 'task'), /Ambiguous.*task.md/)
  assert.throws(() => build([source('task', '[[missing]]')], 'task'), /Unresolved.*task.md/)
  assert.throws(() => build([source('task', '[[task')], 'task'), /Unclosed.*task.md/)
  assert.throws(() => build([source('task', 'A'), source('task', 'B')], 'task'), /Duplicate.*task.md/)
  assert.deepEqual(build([source('task', 'A')], 'task', [], ['task']), build([source('task', 'A')], 'task'))
  assert.throws(() => build([source('guide', 'A', '')], 'guide'), /requires a callable/)
  assert.throws(() => build([source('task', 'A'), source('a.guide', 'B', '')], 'task', ['guide', 'a.guide']), /Duplicate source exports/)
  assert.throws(() => build([source('task', 'A', 'model: {select: {operation: generation}}\ntools: [guide]\n'),
    source('guide', 'B', '')], 'task'), /not callable/)
  assert.throws(() => parseRoutine(source('guide', 'B', '').content), /not callable/)
})

test('runtime call cycles remain logical names while inclusion and rendered-address cycles fail atomically', () => {
  const recursive = build([source('a', 'A', 'model: {select: {operation: generation}}\ntools: [b]\n'),
    source('b', 'B', 'model: {select: {operation: generation}}\ntools: [a]\n')], 'a')
  assert.equal(recursive.definitions.length, 2)
  assert.deepEqual(recursive.built.routines.map(ref => readCompiledSource(recursive.memory.get(ref.$ref)).references), [[], []])
  for (const [a, b, pattern] of [['{{b}}', '{{a}}', /Instruction inclusion cycle/],
    ['[[b]]', '[[a]]', /Content dependency cycle/]] as const) {
    const memory = new Memory(), previous = memory.put('existing data')
    assert.throws(() => {
      const compiled = new Compiler([source('a', a), source('b', b)]).compile('a', [], [])
      link(memory, compiled.values, compiled.routines)
    }, pattern)
    assert.equal(memory.size, 1)
    assert.equal(memory.get(previous), 'existing data')
  }
  const deep = Array.from({ length: 129 }, (_, i) => source(`n${i}`, i === 128 ? 'End.' : `{{n${i + 1}}}`))
  assert.throws(() => build(deep, 'n0'), /depth exceeds/)
})

test('compiled source admission validates instructions and explicit reference structure', () => {
  const valid = { source: { definition: { name: 'guide', description: 'Reusable instructions' }, instructions: 'Read this.' }, references: [] }
  assert.deepEqual(readCompiledSource(valid), valid)
  assert.throws(() => readCompiledSource({ ...valid, source: { ...valid.source, instructions: '' } }), /Invalid reusable instructions/)
  assert.throws(() => readCompiledSource({ ...valid, references: ['sha256:' + 'a'.repeat(64)] }), /Invalid compiled source/)
  const ref = reference('sha256:' + 'a'.repeat(64))
  assert.throws(() => readCompiledSource({ ...valid, references: [ref, ref] }), /Invalid compiled source/)
})
