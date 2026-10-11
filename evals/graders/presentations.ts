import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {History} from '../../machine/history/history.ts'
import {BundleStore} from '../../adapters/stores/bundle.ts'
import {readEvent, type Event} from '../../machine/control/events.ts'
import {isObject} from '../../utils/object.ts'
import {developmentOutcome, type Work} from '../scenarios/agent-builder/deliver.ts'
import type {Grader} from '../scenario.ts'
import type {SlideEvidence} from '../journeys/presentation-document.ts'

export type PresentationReport = {
  status: 'passed' | 'failed'; stage: string; error?: string; service?: {id: string; driver: string};
  actions: {name: string; started: number; ended: number; inference: boolean}[];
  documents: Record<string, readonly SlideEvidence[]>
}

// The machine starts with these two launcher entries; the goal asks for one more.
const preinstalled = ['assistant', 'agent-builder']
export const manualPresentationNotes = 'Manual speaker note: keep this wording when only the title changes.'

export const presentationDevelopmentGrader: Grader = {
  id: 'presentation-development', version: '4', required: true,
  async assess(evidence) {
    const name = 'desktop/presentation/developer', machineName = 'desktop/machine'
    const {work, calls} = await evidence.json<{work?: {outcome?: {status: string; content?: unknown}}; calls?: {calls: Work[]}}>(name)
    // Development that delivered ends with the installation receipt of its accepted
    // candidate; long work reaches it through checkpoints and continuations, so the
    // recorded conversation calls decide, not the first develop call alone.
    const outcome = calls ? developmentOutcome(calls.calls) ?? work?.outcome : work?.outcome
    const receipt = outcome?.status === 'completed' ? outcome.content as {agents?: unknown; preparation?: unknown} : undefined
    if (!Array.isArray(receipt?.agents) || !receipt.agents.length || !receipt.agents.every(agent => typeof agent === 'string')
      || typeof receipt.preparation !== 'string') return {status: 'fail', evidence: [name],
      explanation: 'The development composition did not deliver an accepted installation. A runnable candidate does not waive independent review.'}
    // "Install the finished agent" is observed on the machine itself, after the external restart:
    // a selection that pins a preparation is the only kind Agents lists. A reported receipt is a claim.
    const machine = await evidence.json<{agents?: {name: string; selection?: {id: string; preparation?: string}}[]}>(machineName)
    const declared = receipt.agents as string[]
    const installed = (machine.agents ?? []).filter(agent => !preinstalled.includes(agent.name) && declared.includes(agent.name)
      && agent.selection?.preparation === receipt.preparation)
    return {status: installed.length ? 'pass' : 'fail', evidence: [name, machineName], metrics: {installedAgents: installed.length},
      explanation: installed.length
        ? 'The shipped development composition delivered an accepted installation and the machine lists that agent.'
        : 'The development composition reported an installation receipt, but the machine does not list that preparation as an installed agent.'}
  },
}

export function validatePresentationDocuments(documents: PresentationReport['documents']) {
  const get = (name: string) => {
    const slides = documents[name]
    assert.ok(slides, 'Missing document witness: ' + name)
    assert.equal(slides.length, 8, name + ': expected eight slides')
    assert.ok(slides.every(slide => slide.shapes > 0 && slide.texts.join('').length > 15 && slide.notes.length > 20),
      name + ': each slide needs editable text and presenter notes')
    return slides.map(slide => ({texts: slide.texts, notes: slide.notes}))
  }
  const initial = get('created'), manual = get('manual'), edited = get('edited')
  const titleOnly = (before: typeof initial[number], after: typeof initial[number], title: string) => {
    assert.equal(after.notes, before.notes, 'Title edit changed presenter notes')
    assert.equal(after.texts.length, before.texts.length, 'Title edit changed the text structure')
    const changed = after.texts.filter((text, index) => text !== before.texts[index])
    assert.deepEqual(changed, [title], 'Title edit changed unrelated text on the selected slide')
  }
  titleOnly(initial[0]!, manual[0]!, 'Human title retained')
  assert.equal(manual[2]!.notes, manualPresentationNotes, 'Manual speaker notes were not saved on the selected slide')
  const expectedManual = initial.map((slide, index) => index === 2 ? {...slide, notes: manualPresentationNotes} : slide)
  assert.deepEqual(manual.slice(1), expectedManual.slice(1), 'Manual edit changed unrelated fields or slides')
  titleOnly(manual[2]!, edited[2]!, 'A better launch plan')
  assert.deepEqual(edited.filter((_, index) => index !== 2), manual.filter((_, index) => index !== 2),
    'AI edit changed unrelated slides or lost the human edit')
  assert.deepEqual(get('undo'), manual, 'Undo did not restore the document')
  assert.deepEqual(get('redo'), edited, 'Redo did not restore the accepted edit')
  assert.deepEqual(get('reload'), edited, 'Reload lost saved changes')
  assert.deepEqual(get('restart'), edited, 'Machine restart lost saved changes')
  const resumed = get('resumed')
  titleOnly(edited[3]!, resumed[3]!, 'Ready after restart')
  assert.deepEqual(resumed.filter((_, index) => index !== 3), edited.filter((_, index) => index !== 3),
    'Post-restart edit changed unrelated slides')
}

export const presentationGrader: Grader = {
  id: 'presentation-product', version: '2', required: true,
  async assess(evidence, signal) {
    const reportName = 'desktop/presentation/report', historyName = 'desktop/history.bundle'
    const report = await evidence.json<PresentationReport>(reportName)
    if (report.status !== 'passed') return {status: 'fail', explanation: `User journey failed at ${report.stage}: ${report.error ?? 'see desktop diagnostics'}`,
      evidence: [reportName]}
    const names = Object.keys(report.documents).map(name => 'desktop/presentation/' + name + '.pptx')
    // EvidenceReader verifies content hashes. Missing export bytes cannot pass.
    for (const name of names) assert.ok((await evidence.bytes(name)).length > 1000, 'Empty presentation export')
    validatePresentationDocuments(report.documents)
    assert.equal(report.service?.driver, 'process')
    const entry = evidence.index.entries.find(entry => entry.name === historyName)
    assert.ok(entry, 'History evidence is missing')
    const store = await BundleStore.open(evidence.stream(historyName, signal), {bytes: entry.bytes, values: 200000}, signal)
    const history = await History.open(store, () => {throw new Error('Missing machine identity')})
    try {
      const events: Event[] = []
      for (const commit of history.commits) for (const raw of commit.events) {
        signal.throwIfAborted()
        if (isObject(raw) && typeof raw.type === 'string' && /^(execution|call|port)\./.test(raw.type)) events.push(await readEvent(raw, ref => history.value(ref)))
      }
      const prefix = 'input:' + createHash('sha256').update(JSON.stringify(report.service!.id)).digest('hex').slice(0, 32) + ':'
      const starts = events.filter(event => event.type === 'execution.started')
      const completed = new Map(events.filter(event => event.type === 'call.completed').map(event => [event.callId, event.outcome]))
      const calls = events.filter(event => event.type === 'execution.stepped').flatMap(event => event.calls.map(call => ({...call, at: event.at, owner: event.executionId})))
      assert.deepEqual(report.actions.map(action => action.name), ['create', 'manual', 'edit', 'undo-redo', 'reload', 'restart', 'resume'])
      for (const action of report.actions) {
        const interval = calls.filter(call => call.at >= action.started && call.at <= action.ended && ['generate', 'classify'].includes(call.target?.definition.name ?? ''))
        if (!action.inference) {assert.equal(interval.length, 0, action.name + ': ordinary editing triggered inference'); continue}
        const roots = starts.filter(event => event.requestId?.startsWith(prefix) && event.at >= action.started && event.at <= action.ended)
        const owners = new Set(starts.filter(event => roots.some(root => event.rootId === root.executionId)).map(event => event.executionId))
        assert.ok(interval.some(call => {
          const outcome = completed.get(call.id)
          return owners.has(call.owner) && outcome?.status === 'completed' && isObject(outcome.content)
            && isObject(outcome.content.metadata) && typeof outcome.content.metadata.model === 'string'
        }), action.name + ': no completed model call through the authored service and native agent')
      }
      return {status: 'pass', explanation: 'Real UI creation and revisions crossed the authored process and native model. Downloaded slide text, notes, undo/redo and restart retention passed. Visual quality and Office rendering fidelity require separate review.',
        evidence: [reportName, historyName, ...names], metrics: {slides: 8, exports: names.length, inferenceActions: 3}}
    } finally {await history.close()}
  },
}
