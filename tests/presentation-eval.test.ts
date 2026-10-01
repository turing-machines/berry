import {test} from 'node:test'
import assert from 'node:assert/strict'
import {validatePresentationDocuments, presentationGrader, presentationDevelopmentGrader} from '../evals/graders/presentations.ts'
import {Evidence, EvidenceReader} from '../evals/evidence.ts'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

function documents() {
  const created = Array.from({length: 8}, (_, index) => ({part: `ppt/slides/slide${index + 1}.xml`,
    texts: [`Slide ${index + 1}: a sufficiently detailed title`], notes: 'Useful speaker notes for this specific slide.', shapes: 1}))
  const manual = structuredClone(created)
  manual[0]!.texts = ['Human title retained']
  const edited = structuredClone(manual)
  edited[2]!.texts = ['A better launch plan']
  const resumed = structuredClone(edited)
  resumed[3]!.texts = ['Ready after restart']
  return {created, manual, edited, undo: structuredClone(manual), redo: structuredClone(edited),
    reload: structuredClone(edited), restart: structuredClone(edited), resumed}
}

test('presentation evidence rejects scope loss, broken undo, missing persistence and image-only decks', () => {
  assert.doesNotThrow(() => validatePresentationDocuments(documents()))
  const lostEdit = documents()
  lostEdit.edited[0]!.texts = ['A silently regenerated title']
  assert.throws(() => validatePresentationDocuments(lostEdit), /lost the human edit/)
  const undo = documents()
  undo.undo = undo.edited
  assert.throws(() => validatePresentationDocuments(undo), /Undo/)
  const notes = documents()
  notes.edited[2]!.notes = 'Silently rewritten presenter notes on the selected slide.'
  assert.throws(() => validatePresentationDocuments(notes), /Title edit changed presenter notes/)
  const restart = documents()
  restart.restart = restart.created
  assert.throws(() => validatePresentationDocuments(restart), /restart lost/)
  const raster = documents()
  raster.created[0]!.shapes = 0
  assert.throws(() => validatePresentationDocuments(raster), /editable text/)
})

test('a failed builder is a product failure even without a delivered deck', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-presentation-grade-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const evidence = new Evidence(directory, 10000)
  await evidence.json('desktop/presentation/report', {status: 'failed', stage: 'developer', error: 'Review rejected', actions: [], documents: {}})
  await evidence.seal()
  const grade = await presentationGrader.assess(await EvidenceReader.open(directory), AbortSignal.timeout(1000))
  assert.equal(grade.status, 'fail')
  assert.match(grade.explanation, /Review rejected/)
})

test('runnable presentation candidates do not waive the independent development acceptance gate', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-presentation-acceptance-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  for (const [index, outcome] of [
    {status: 'completed', content: {done: true}},
    {status: 'completed', content: {done: false}},
    {status: 'failed', content: {done: true}},
    null,
  ].entries()) {
    const evidence = new Evidence(join(directory, String(index)), 10000)
    await evidence.json('desktop/presentation/developer', {work: {outcome}})
    await evidence.seal()
    const grade = await presentationDevelopmentGrader.assess(await EvidenceReader.open(evidence.directory), AbortSignal.timeout(1000))
    assert.equal(grade.status, index === 0 ? 'pass' : 'fail')
  }
})
