import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import type {DesktopSession} from '../windows/session.ts'
import type {Execution} from '../../server/protocol.ts'
import type {Json} from '../../machine/memory/value.ts'
import {buildFile} from '../../composition/build.ts'
import {isObject} from '../../utils/object.ts'
import {current, receiving, watch} from './consumer.ts'

// The owner's routing journey (2026-10-16): a person asks the home Assistant
// something only another installed agent knows. The question becomes a thread
// with that agent, the agent answers, and the answer comes back to the home
// conversation; a follow-up continues the same thread. Neither question names
// the agent, and no setup, access card or nudge is part of the job.
const agent = 'warehouse-inventory'
const fixture = fileURLToPath(new URL('../fixtures/warehouse-inventory/package.yaml', import.meta.url))
const nudge = 'Please check with whoever keeps our warehouse stock and tell me the exact number.'

type Records = Awaited<ReturnType<DesktopSession['historyRecords']>>
type Calls = Awaited<ReturnType<DesktopSession['api']['calls']>>['calls']
type Mark = Readonly<{sequence: number}>
// Each count exists only in the fixture agent's instructions; the marker finds the question.
type Turn = {readonly name: string; readonly text: string; readonly marker: string; readonly count: string
  mark: Mark; sentAt: number; followUps: number; watchedMs: number | null; visible: boolean}
const turn = (name: string, text: string, marker: string, count: string): Turn =>
  ({name, text, marker, count, mark: {sequence: 0}, sentAt: 0, followUps: 0, watchedMs: null, visible: false})

const fact = (item: Turn) => new RegExp(`\\b${item.count}\\b`)
// What a person reads in a message: a completed response's text, otherwise the content.
const said = (content: Json): string => isObject(content) && content.type === 'response.completed' && isObject(content.response)
  ? JSON.stringify(content.response.content ?? null) : JSON.stringify(content)
const text = (value: unknown) => typeof value === 'string' ? value : null
// What the home conversation held before a question: its last record.
const marked = (view: Execution): Mark => ({sequence: Math.max(0, ...(view.ports[view.id]?.records ?? []).map(record => record.sequence))})

// A question is answered when the home conversation is idle with an output
// after it. A thread delivery stays open until the thread answers, so an idle
// conversation owes nothing.
const answered = (mark: Mark) => (view: Execution) => view.status === 'idle' && view.calls.every(call => call.outcome !== null)
  && (view.ports[view.id]?.records ?? []).some(record => record.sequence > mark.sequence && record.direction === 'output' && record.kind === 'message')

// The person's question in the home conversation and the first reply after it,
// before the next question, that states the count.
function reply(records: Records, item: Turn, next?: Turn) {
  const question = (asked: Turn) => records.find(record => record.direction === 'input' && said(record.content).includes(asked.marker))
  const asked = question(item), until = next && question(next)?.position
  const shown = asked && records.find(record => record.position > asked.position && (until === undefined || record.position < until)
    && record.direction === 'output' && record.kind === 'message' && fact(item).test(said(record.content)))
  return {asked, shown}
}

// The "Add agent" dialog's sequence (clients/app/src/bundle-installer.ts): admit
// the chosen file, inspect it, prepare it with every capability it requires,
// then review and apply its installation. Needing setup fails the journey.
async function install(session: DesktopSession) {
  const {api, signal} = session
  const root = await api.admit(await buildFile(fixture), signal)
  const inspection = await api.inspectBundle(root, signal)
  const required = inspection.permissions.filter(item => !item.optional)
  assert.deepEqual([...inspection.problems, ...required.filter(item => !item.available).map(item => `${item.id}: ${item.reason ?? 'unavailable'}`)], [],
    'The inventory agent cannot be added without setup')
  const permissions = required.map(item => item.id)
  const prepared = await api.prepare(root, permissions, signal)
  const id = randomUUID()
  const review = await api.reviewInstallation(id, 0, prepared.root, signal)
  await api.applyInstallation(id, 0, prepared.root, review.review, signal, review.selection.permissions, review.selection.connections)
  return {id, root, preparation: prepared.root, permissions}
}

export default async function run(session: DesktopSession) {
  const {page, expect, signal} = session
  await session.connectLocal()
  // The agents are known once the machine finished initializing, not when its transport answers.
  assert.ok(!(await session.ready()).agents.some(item => item.name === agent), 'The inventory agent is already installed')
  const installation = await install(session)
  const listed = (await session.wait(() => session.api.info(signal), info => info.agents.some(item => item.selection?.id === installation.id && !item.preparing)))
    .agents.find(item => item.selection?.id === installation.id)!
  assert.ok(listed.name === agent && listed.available && !listed.reason, `The inventory agent is not ready: ${listed.reason ?? listed.name}`)
  await session.evidence.json('setup', {...installation, agent: listed})
  const title = listed.title ?? listed.name
  const main = page.locator('#workspace-main:visible').first(), dock = page.locator('#workspace-dock:visible').first()
  const composer = main.getByRole('textbox', {name: 'Message', exact: true}), feed = main.getByTestId('conversation-history')
  // Every section starts on the home screen, the Assistant's conversation.
  const section = session.sections(async () => {
    await page.setViewportSize({width: 1280, height: 860})
    await page.reload()
    await page.getByRole('button', {name: 'Home', exact: true}).click({timeout: 30000})
    await expect(composer).toBeEditable()
  })
  await page.setViewportSize({width: 1280, height: 860})
  const turns = [turn('request', 'How many boxes of copper elbow fittings are left on shelf B7 in our warehouse?', 'shelf B7', '347'),
    turn('follow-up', 'And how many rolls of packing tape are on shelf C2?', 'shelf C2', '586')] as const
  let home: string | undefined
  const started = Date.now()
  const ask = async (item: Turn, names: Readonly<{type: string; send: string}>) => {
    await session.step(names.type, async () => {
      await composer.fill(item.text)
      await expect(composer).toHaveValue(item.text)
    })
    await session.evidence.json(`requests/${item.name}`, {content: item.text})
    // The answer is what follows the conversation's last record before the question.
    const marks = new Map<string, Mark>()
    for (const instance of (await session.api.instances(signal)).filter(instance => instance.name === 'assistant'))
      marks.set(instance.id, marked(await session.api.inspect(instance.executionId, signal)))
    await session.step(names.send, async () => {
      await main.getByRole('button', {name: 'Send', exact: true}).click()
      item.sentAt = Date.now()
      home = await receiving(session, 'assistant', item.marker)
    })
    item.mark = marks.get(home!) ?? item.mark
  }
  const answer = async (item: Turn, names: Readonly<{working: string; early: string; later: string; ready: string; nudge: string; nudged: string; read: string}>) => {
    // While the thread works, the home conversation shows it under the question and stays free.
    await session.step(names.working, async () => {
      const view = await session.wait(() => current(session, home!), view => answered(item.mark)(view)
        || view.calls.some(call => call.outcome === null && call.target?.definition.name === 'thread'))
      if (!answered(item.mark)(view)) {
        // Each delivery shows its own card; this question's is the latest.
        await expect(feed.frameLocator(`iframe[title="${title}"]`).last().getByTestId('catalog-reference')).toBeVisible({timeout: 30000})
        // Home is free while only the thread works: it offers no Stop for that work.
        await expect(composer).toBeEditable()
        await expect(main.getByRole('button', {name: 'Stop response', exact: true})).toHaveCount(0, {timeout: 5000})
      }
    })
    await watch(session, home!, answered(item.mark), names)
    item.watchedMs = Date.now() - item.sentAt
    if (!reply(await session.historyRecords(home!), item).shown) {
      item.followUps++
      const mark = marked(await current(session, home!))
      await session.evidence.json(`requests/${item.name}-nudge`, {content: nudge})
      await session.step(names.nudge, async () => {
        await composer.fill(nudge)
        await main.getByRole('button', {name: 'Send', exact: true}).click()
      })
      await session.step(names.nudged, () => session.wait(() => current(session, home!), answered(mark)))
    }
    await session.step(names.read, async () => {
      await expect(feed.getByText(fact(item)).last()).toBeInViewport({timeout: 30000})
      item.visible = true
    })
  }
  const requested = await section('Request', async () => {
    await session.step('Open the home screen', async () => {
      await page.getByRole('button', {name: 'Home', exact: true}).click()
      await expect(composer).toBeEditable()
    })
    await ask(turns[0], {type: 'Type the question', send: 'Send the question'})
  })
  let opened = false
  const routed = requested && await section('Routed work', async () => {
    await answer(turns[0], {working: 'See the work going on', early: 'Watch the home conversation for 30 seconds', later: 'Watch the home conversation for 2 minutes',
      ready: 'Wait until the answer is back', nudge: 'Ask the Assistant again', nudged: 'Wait for the answer after asking again', read: 'Read the answer'})
    // A person opens the thread from its card in the conversation: until then
    // it adds nothing to the taskbar, and the panel names its agent.
    await session.step('Open the thread', async () => {
      await expect(page.getByRole('button', {name: `Switch to ${title}`})).toHaveCount(0)
      // The card says what the thread is doing now; it has answered by this point.
      const card = feed.frameLocator(`iframe[title="${title}"]`).first()
      await expect(card.getByTestId('catalog-reference-status').first()).toHaveText('Ready', {timeout: 30000})
      await card.getByTestId('catalog-reference').first().click()
      await expect(dock.getByRole('heading', {name: title, exact: true})).toBeVisible({timeout: 30000})
      await expect(dock.getByText(fact(turns[0])).last()).toBeVisible({timeout: 30000})
      opened = true
    })
    await session.step('Return to the home conversation', async () => {
      await dock.getByRole('button', {name: 'Close side panel', exact: true}).click()
      await expect(dock).toHaveCount(0)
      await expect(composer).toBeEditable()
    })
  })
  const followed = requested && await section('Follow-up', async () => {
    // A reopened conversation shows its latest exchange at once, not after a scroll.
    await session.step('See the earlier answer', () => expect(feed.getByText(fact(turns[0])).last()).toBeInViewport())
    await ask(turns[1], {type: 'Type the follow-up question', send: 'Send the follow-up question'})
    await answer(turns[1], {working: 'See the follow-up work going on', early: 'Watch the follow-up for 30 seconds', later: 'Watch the follow-up for 2 minutes', ready: 'Wait until the follow-up answer is back',
      nudge: 'Ask about the follow-up again', nudged: 'Wait for the follow-up answer after asking again', read: 'Read the follow-up answer'})
    // A thread stays behind its card: nothing opens beside Home by itself, and
    // a workspace nobody wrote to offers no files.
    await session.step('See that nothing opened beside Home', async () => {
      await expect(dock).toHaveCount(0)
      await expect(page.getByRole('button', {name: 'Code', exact: true})).toHaveCount(0)
    })
  })
  // The evidence comes from the machine's own records: the home conversation,
  // its thread deliveries and every conversation of the inventory agent.
  const records = home ? await session.historyRecords(home) : []
  const calls: Calls = home ? (await session.api.calls(home, signal, 'instances')).calls : []
  const instances = (await session.api.instances(signal)).filter(item => item.name === agent)
  const work = await Promise.all(instances.map(async item => ({id: item.id, records: await session.historyRecords(item.id),
    calls: (await session.api.calls(item.id, signal, 'instances')).calls})))
  const owner = instances.length === 1 ? instances[0]!.id : null
  // The first delivery to a thread starts it; a later one to the same thread continues it.
  const routes = calls.filter(call => call.name === 'thread').map((call, index, all) => {
    const thread = isObject(call.args) ? text(call.args.thread) : null
    return {callId: call.id, status: call.status, thread, title: isObject(call.args) ? text(call.args.title) : null,
      decision: all.findIndex(other => isObject(other.args) && other.args.thread === thread) === index ? 'start' : 'continue',
      message: isObject(call.args) ? JSON.stringify(call.args.message ?? null).slice(0, 2000) : null}
  })
  const answers = turns.map((item, index) => {
    const {asked, shown} = reply(records, item, turns[index + 1])
    // The first output of the inventory agent that states this count after the question.
    const produced = asked ? work.flatMap(conversation => conversation.records
      .filter(record => record.direction === 'output' && record.kind === 'message' && record.at >= asked.at && fact(item).test(said(record.content)))
      .map(record => ({instance: conversation.id, position: record.position, at: record.at, text: said(record.content).slice(0, 2000)})))
      .sort((a, b) => a.at - b.at)[0] ?? null : null
    return {question: item.text, count: item.count, askedAt: asked?.at ?? null, followUps: item.followUps, visible: item.visible, produced,
      shown: shown ? {position: shown.position, at: shown.at, text: said(shown.content).slice(0, 2000)} : null,
      returned: !!produced && !!shown && shown.at >= produced.at,
      timings: {watchedMs: item.watchedMs, workMs: asked && produced ? produced.at - asked.at : null,
        answerMs: asked && shown ? shown.at - asked.at : null, relayMs: produced && shown ? shown.at - produced.at : null}}
  })
  const all = [...calls, ...work.flatMap(conversation => conversation.calls)]
  const result = {
    agent: {name: listed.name, title, installation: installation.id, preparation: installation.preparation, permissions: installation.permissions},
    sections: {requested, routed: !!routed, followed: !!followed, opened}, answers, routes,
    instances: instances.map(item => item.id),
    work: work.map(conversation => ({instance: conversation.id, inputs: conversation.records.filter(record => record.direction === 'input').length,
      outputs: conversation.records.filter(record => record.direction === 'output' && record.kind === 'message').length,
      modelCalls: conversation.calls.filter(call => call.name === 'generate').length})),
    modelCalls: calls.filter(call => call.name === 'generate').length, classifications: calls.filter(call => call.name === 'route_choice').length,
    toolCalls: calls.filter(call => call.name !== 'generate').length,
    followUps: turns.reduce((sum, item) => sum + item.followUps, 0),
    accessCards: all.filter(call => /AgentPermissions/.test(JSON.stringify([call.args ?? null, call.outcome?.content ?? null]))).length,
    questionCards: all.filter(call => call.name === 'machine.user.request').length,
    totalMs: Date.now() - started,
  }
  await session.evidence.json('result', result)
  // Each check is one consumer expectation; the grader names those that fail.
  const checks = {
    // Both questions went to threads and every delivery completed: the question
    // started one inventory thread and the follow-up continued it.
    routed: !!owner && routes.length > 0 && routes.every(route => route.status === 'completed')
      && routes.filter(route => route.decision === 'start').length === 1 && routes.some(route => route.decision === 'start' && route.thread === owner)
      && routes.some(route => route.decision === 'continue') && routes.every(route => route.thread === owner),
    produced: !!owner && answers.every(item => item.produced?.instance === owner),
    returned: answers.every(item => item.returned && item.visible),
    unprompted: result.followUps === 0,
    noCards: result.accessCards === 0 && result.questionCards === 0,
  }
  await session.evidence.json('acceptance', {passed: Object.values(checks).every(Boolean), checks, ...result})
}
