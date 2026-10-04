import {test} from 'node:test'
import assert from 'node:assert/strict'
import {manualPresentationNotes, validatePresentationDocuments, presentationGrader, presentationDevelopmentGrader} from '../evals/graders/presentations.ts'
import {Evidence, EvidenceReader} from '../evals/evidence.ts'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

function documents() {
  const created = Array.from({length: 8}, (_, index) => ({part: `ppt/slides/slide${index + 1}.xml`,
    texts: [`Slide ${index + 1}: a sufficiently detailed title`], notes: 'Useful speaker notes for this specific slide.', shapes: 1}))
  const manual = structuredClone(created)
  manual[0]!.texts = ['Human title retained']
  manual[2]!.notes = manualPresentationNotes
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
  const unsavedNotes = documents()
  unsavedNotes.manual[2]!.notes = unsavedNotes.created[2]!.notes
  assert.throws(() => validatePresentationDocuments(unsavedNotes), /Manual speaker notes were not saved/)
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
  const preinstalled = [{name: 'assistant', selection: {id: 'assistant', preparation: 'sha256:a'}},
    {name: 'agent_builder', selection: {id: 'agent-builder', preparation: 'sha256:b'}}]
  const installed = {name: 'presenter.agent', selection: {id: 'presenter', preparation: 'sha256:c', root: 'sha256:d'}}
  const receipt = {id: 'presenter', version: 9, root: 'sha256:d', preparation: 'sha256:c', agents: ['presenter.agent']}
  for (const [index, [outcome, agents, expected]] of ([
    [{status: 'completed', content: receipt}, [...preinstalled, installed], 'pass'],
    // A report that installs nothing is not a delivery, whatever it says.
    [{status: 'completed', content: {done: true, summary: 'Checked.', problems: []}}, [...preinstalled, installed], 'fail'],
    [{status: 'completed', content: {done: false, summary: 'Stopped.', problems: ['No browser.']}}, [...preinstalled, installed], 'fail'],
    [{status: 'failed', content: receipt}, [...preinstalled, installed], 'fail'],
    [null, [...preinstalled, installed], 'fail'],
    // A reported receipt is a claim: the machine must list the delivered launcher entry.
    [{status: 'completed', content: receipt}, preinstalled, 'fail'],
    [{status: 'completed', content: receipt}, [...preinstalled, {name: 'presenter.agent', selection: {id: 'presenter', preparation: 'sha256:other'}}], 'fail'],
    // Content selected without its preparation is not an installed agent and its receipt names no launcher.
    [{status: 'completed', content: {id: 'presenter', version: 9, root: 'sha256:d', agents: []}}, preinstalled, 'fail'],
    [{status: 'completed', content: {...receipt, agents: ['different.agent']}}, [...preinstalled, installed], 'fail'],
  ] as const).entries()) {
    const evidence = new Evidence(join(directory, String(index)), 10000)
    await evidence.json('desktop/presentation/developer', {work: {outcome}})
    await evidence.json('desktop/machine', {agents})
    await evidence.seal()
    const grade = await presentationDevelopmentGrader.assess(await EvidenceReader.open(evidence.directory), AbortSignal.timeout(1000))
    assert.equal(grade.status, expected, String(index))
  }
})
