import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {parseRoutine} from '../native/parse.ts'
import {buildComposition, readComposition} from '../native/build.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {ClassificationOutput} from '../machine/models/classification-output.ts'
import {composeRoutines} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {setup, limits} from './helpers.ts'

const text = readFileSync('bundles/authoring/guides/native_examples.md', 'utf8')
const examples = [...text.matchAll(/```markdown\n([\s\S]*?)\n```/g)].map(match => ({
  path: /^name: (.+)$/m.exec(match[1]!)![1] + '.md', content: match[1]!,
}))

test('complete authoring examples compile together and every classifier schema maps without inference', () => {
  const {memory, root} = importBundle(buildComposition(examples, 'note_assistant', examples.map(item => item.path.slice(0, -3))))
  const composition = readComposition(ref => memory.get(ref), root)
  for (const routine of composition.routines) if ('model' in routine && routine.model.select?.operation === 'classification') {
    new ClassificationOutput(routine.definition.output!)
  }
  assert.ok(composition.routines.some(routine => routine.definition.name === 'choose_guidance' && routine.next === 'load'))
})

test('documented normalization and parallel calls execute with actual JSON and preserve both results', async t => {
  const code = new JavaScript(); t.after(() => code.close())
  const inputs: unknown[] = []
  const external = {id: 'compose_note', version: '1', tool: {definition: {name: 'compose_note', description: 'Controlled note'},
    async execute(input: any) {inputs.push(input); return {isError: false, content: {text: input.request}}}}}
  const definitions = examples.filter(item => ['prepare_note.md', 'compare_notes.md'].includes(item.path)).map(item => parseRoutine(item.content))
  const grants = [...definitions.map(item => item.definition.name), external.id]
  const {bindings} = composeRoutines(definitions, new ModelCatalog([]), [external], grants, new Map(), false, new Map(), code)
  const {control} = await setup([external, ...bindings]); t.after(() => control.close())
  const invoke = async (name: string, input: any) => control.run(await control.start(name, input, [...new Set([...grants, ...bindings.map(item => item.id)])], limits))
  assert.deepEqual((await invoke('prepare_note', {})).content, {text: 'Write a welcome note.'})
  assert.equal((await invoke('prepare_note', {request: ' '})).status, 'failed')
  assert.deepEqual((await invoke('compare_notes', {first: 'one', second: 'two'})).content, [{text: 'one'}, {text: 'two'}])
  assert.deepEqual(inputs, [{request: 'Write a welcome note.'}, {request: 'one'}, {request: 'two'}])
})

// The exact-value example is the code an application copies so that a value the
// user marks as exact never passes through a model. A delivered slide agent once
// copied a sentence's period into an exact title.
test('the exact-value example keeps quoted and marked values without the sentence punctuation around them', async () => {
  const example = examples.find(item => item.path === 'exact_values.md')!
  const body = example.content.slice(example.content.indexOf('\n---\n', 4) + 5)
  const {default: extract} = await import('data:text/javascript,' + encodeURIComponent(body)) as {default: (input: {text: string}) => {quoted: string[]; exactly: string | null}}
  assert.deepEqual(extract({text: 'Change only the selected slide title to exactly: Ready after restart. Keep every other field unchanged.'}), {quoted: [], exactly: 'Ready after restart'})
  assert.deepEqual(extract({text: 'Set the title to exactly: A better launch plan.'}), {quoted: [], exactly: 'A better launch plan'})
  assert.deepEqual(extract({text: 'Rename it to "Night Hours Open The Doors" and keep the notes.'}), {quoted: ['Night Hours Open The Doors'], exactly: null})
  assert.deepEqual(extract({text: 'Use exactly: Version 2.0 of the plan! Then stop.'}), {quoted: [], exactly: 'Version 2.0 of the plan'})
  assert.deepEqual(extract({text: 'Use exactly: "  Keep this!  ". Leave the rest.'}), {quoted: ['  Keep this!  '], exactly: '  Keep this!  '})
  assert.deepEqual(extract({text: 'Use exactly: "". Leave the rest.'}), {quoted: [''], exactly: ''})
  assert.deepEqual(extract({text: 'Use exactly: “One. Two.” Then stop.'}), {quoted: ['One. Two.'], exactly: 'One. Two.'})
  assert.deepEqual(extract({text: 'Make it shorter.'}), {quoted: [], exactly: null})
})

test('scoped edits preserve unrelated data and reject expanded scope and stale results before publication', async t => {
  const code = new JavaScript(); t.after(() => code.close())
  const definition = parseRoutine(examples.find(item => item.path === 'scoped_edit.md')!.content)
  const {bindings} = composeRoutines([definition], new ModelCatalog([]), [], ['scoped_edit'], new Map(), false, new Map(), code)
  const {control} = await setup(bindings); t.after(() => control.close())
  const record = {id: 'one', revision: 7, fields: {title: 'Old title', notes: '  Manual notes.\n', empty: '', bullets: ['Keep', 'these']}}
  const original = structuredClone(record)
  const edit = {id: record.id, revision: record.revision, fields: ['title']}
  const apply = async (input: unknown) => control.run(await control.start('scoped_edit', input as never, bindings.map(item => item.id), limits))
  const result = await apply({record, edit, patch: {title: '  Exact title!  '}})
  assert.equal(result.status, 'completed')
  assert.deepEqual(result.content, {...record, revision: 8, fields: {...record.fields, title: '  Exact title!  '}})
  assert.deepEqual(record, original)
  for (const input of [
    {record, edit, patch: {title: 'New', notes: 'Rewritten without permission'}},
    {record, edit: {...edit, id: 'two'}, patch: {title: 'Wrong record'}},
    {record: {...record, revision: 8}, edit, patch: {title: 'Late model result'}},
    {record, edit: {...edit, fields: ['unknown']}, patch: {unknown: 'New field'}},
  ]) {
    const rejected = await apply(input)
    assert.equal(rejected.status, 'failed')
    assert.match(JSON.stringify(rejected.content), /scope|stale|another record/)
  }
  assert.deepEqual((await apply({record, edit, patch: {}})).content, record)
  assert.deepEqual(record, original)
})
