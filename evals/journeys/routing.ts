import assert from 'node:assert/strict'
import {assertSemanticDelivery} from '../fixtures/semantic-delivery.ts'
import {setTimeout as delay} from 'node:timers/promises'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {buildComposition} from '../../native/build.ts'
import type {DesktopSession} from '../windows/session.ts'
import type {Execution} from '../../server/protocol.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const {signal} = session
  const initial = await session.api.info(signal)
  const assistant = initial.agents.find(agent => agent.name === 'assistant')!
  const builder = initial.agents.find(agent => agent.name === 'agent-builder')!
  assert.ok(assistant?.available && builder?.available)
  const open = async () => {
    await allAgents(session.page)
    await session.page.getByRole('button', {name: `Open ${assistant.title ?? assistant.name}`, exact: true}).click()
    await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  }
  await open()
  const instances = await session.wait(() => session.api.instances(signal), items => items.some(item => item.name === 'assistant'))
  const id = instances.find(item => item.name === 'assistant')!.executionId
  const page = async (execution: string, after = 0) => {
    let result = await session.api.read(execution, after, signal)
    const records = [...result.records]
    while (result.more) {result = await session.api.read(execution, result.cursor, signal); records.push(...result.records)}
    return {records, cursor: result.cursor}
  }
  const trace = async (execution: string): Promise<Execution['calls'][number][]> => {
    const pending = [execution], seen = new Set<string>(), calls: Execution['calls'][number][] = []
    while (pending.length) {
      const current = pending.shift()!
      if (seen.has(current)) continue
      assert.ok(seen.size < 256, 'Bounded observation cannot silently omit calls')
      seen.add(current)
      const view = await session.api.inspect(current, signal)
      calls.push(...view.calls)
      pending.push(...view.calls.flatMap(call => call.childId ? [call.childId] : []))
    }
    return calls
  }
  const cases = [], projects = new Map<string, string>()
  const requests = [
    {project: 'cedar', mode: 'start', text: 'Ask Agent Builder to discuss a new agent named Cedar that organizes notes by topic. Only propose three requirements and one question, in at most 80 words. Do not create files, build or install anything.'},
    {project: 'spruce', mode: 'start', text: 'Ask Agent Builder to start a separate discussion for a new agent named Spruce that reminds me about meetings. This is a separate project, not Cedar. Only propose three requirements in at most 80 words; no files, building or installation.'},
    {project: 'cedar', mode: 'continue', text: 'Return to Cedar and add manual correction of a note topic to its requirements. This concerns the notes agent, not meeting reminders. Only update our discussion in at most 80 words; no implementation.'},
  ]
  for (const [index, item] of requests.entries()) {
    if (index === 2) {
      await session.close(); await session.launch(); await session.attachLocal(); await open()
      assert.equal((await session.api.instances(signal)).find(item => item.name === 'assistant')!.executionId, id)
      assert.equal((await session.api.info(signal)).machineId, initial.machineId)
    }
    const before = new Set((await trace(id)).map(call => call.id)), cursor = (await page(id)).cursor
    const originalRecipient = projects.get(item.project)
    const recipientCursor = originalRecipient ? (await page(originalRecipient)).cursor : 0
    await session.evidence.json('admission/' + index, {execution: id, request: item.text, at: Date.now()})
    const composer = session.page.getByRole('textbox', {name: 'Message', exact: true})
    await composer.fill(item.text); await composer.press('Enter')
    let quiet = 0, last = ''
    const deadline = Math.min(session.deadline, Date.now() + 150000)
    for (;;) {
      signal.throwIfAborted()
      const view = await session.api.inspect(id, signal), output = await page(id, cursor)
      assert.equal(view.outcome, null, 'Original conversation terminated; never replay its turn')
      const roots = await session.api.instances(signal)
      const views = await Promise.all(roots.map(root => session.api.inspect(root.executionId, signal)))
      const state = JSON.stringify(views.map(view => [view.id, view.calls.length, view.steps, view.waitingInput, view.outcome]))
      if (state !== last) {last = state; quiet = Date.now()}
      // Routed independent work need not be an explicitly opened UI instance.
      // Observe its own accepted receipt instead of treating the UI list as all work.
      const submitted = (await trace(id)).filter(call => !before.has(call.id)
        && ["machine.execution.start", "machine.execution.send"].includes(call.target?.definition.name ?? '') && call.outcome?.status === 'completed')
      let replied = false, observed = false
      if (submitted.length) {
        const destination = (submitted.at(-1)!.outcome!.content as {executionId: string}).executionId
        const recipient = await session.api.inspect(destination, signal)
        const replies = await page(destination, destination === originalRecipient ? recipientCursor : 0)
        const response = replies.records.findLast(record => record.direction === 'output' && (record.content as any)?.type === 'response.completed')
        replied = (recipient.waitingInput || !!recipient.outcome) && !!response
        // A recipient's idle state can precede delivery of its settled notice.
        // Wait for that exact output before closing the paid Assistant lane.
        observed = !!response && output.records.some(record => {
          const content = record.content as any
          return content?.type === 'execution.output' && content.execution === destination && content.sequence >= response.sequence
        })
      }
      if (view.waitingInput && views.every(view => view.waitingInput || view.outcome)
        && replied && observed
        && output.records.some(record => record.direction === 'output' && (record.content as any)?.type === 'response.completed')
        && Date.now() - quiet > 750) break
      assert.ok(Date.now() < deadline, 'Original UI request exceeded its deadline; no repeat')
      await delay(200, undefined, {signal})
    }
    const calls = (await trace(id)).filter(call => !before.has(call.id))
    const deliveries = calls.filter(call => ["machine.execution.start", "machine.execution.send"].includes(call.target?.definition.name ?? '') && call.outcome?.status === 'completed')
    assert.equal(deliveries.length, 1)
    const delivery = deliveries[0]!, receipt = delivery.outcome!.content as {executionId: string}
    assert.equal(delivery.target!.definition.name, item.mode === 'start' ? "machine.execution.start" : "machine.execution.send")
    const args = await session.api.value(delivery.args!, signal) as {input?: string; content?: string}
    const route = calls.find(call => call.target?.definition.name === 'route_request' && call.outcome?.status === 'completed')!
    const handoff = await session.api.value(route.args!, signal) as {message: string}
    assertSemanticDelivery(args[item.mode === 'start' ? 'input' : 'content'], handoff.message, item.text)
    const recipient = await session.api.inspect(receipt.executionId, signal)
    assert.equal(recipient.target.id, builder.target)
    if (item.mode === 'continue') assert.equal(receipt.executionId, originalRecipient)
    else {assert.ok(![...projects.values()].includes(receipt.executionId)); projects.set(item.project, receipt.executionId)}
    const replies = (await page(receipt.executionId, recipientCursor)).records.filter(record => record.direction === 'output' && (record.content as any)?.type === 'response.completed')
    assert.ok(replies.length)
    const recipientCalls = await trace(receipt.executionId)
    assert.ok(!recipientCalls.some(call => ['develop', "machine.package.build", "machine.package.select", "computer.write_text", "computer.edit_text", "computer.exec"].includes(call.target?.definition.name ?? '')))
    const answers = (await page(id, cursor)).records.filter(record => record.direction === 'output' && (record.content as any)?.type === 'response.completed')
    const answer = (answers.at(-1)!.content as any).response.content
    assert.equal(typeof answer, 'string')
    const visibleText = answer.replace(/[*_`#]/g, '').split('\n').find((line: string) => line.trim())!
      .replace(/^\s*(?:[-+>]|\d+[.)])\s+/, '').trim()
    await session.page.getByTestId('conversation-message').last().scrollIntoViewIfNeeded()
    await session.expect(session.page.getByTestId('conversation-message').last()).toContainText(visibleText)
    await session.expect(session.page.getByTestId('conversation-message').filter({hasText: /"type":\s*"execution\.(output|completed)"/})).toHaveCount(0)
    cases.push({request: item.text, recipient: receipt.executionId, delivery, replies, answer})
    await session.evidence.json('cases/' + index, cases.at(-1))
  }
  await session.evidence.json('cases', cases)
  const held = (await session.api.preparations(signal)).find(item => item.root === assistant.selection?.preparation)!
  assert.ok(held?.available)
  const permissions = held.installation.permissions
  const source = "---\nname: observe\ndescription: Read current machine work through its two public readers.\nlanguage: javascript\ntools: [machine.catalog.read, machine.execution.list]\n---\nexport default async (_, tools) => ({machine:await tools[\"machine.catalog.read\"]({select:[\"$.machine.summary\",\"$.machine.agents\",\"$.machine.work\"]}),communication:await tools[\"machine.execution.list\"]({limit:32})})"
  const content = await session.api.admit(buildComposition([{path: 'observe.md', content: source}], 'observe', [], permissions), signal)
  const prepared = await session.api.prepare(content, permissions, signal)
  const observed = await session.api.invoke(prepared.root, 'observe', 'reader-agreement', signal, {})
  const observation = await session.wait(() => session.api.inspect(observed, signal), view => view.outcome !== null)
  assert.equal(observation.outcome!.status, 'completed')
  const values = observation.outcome!.content as any
  await session.evidence.json('readers', values)
  const builderPreparation = (await session.api.preparations(signal)).find(item => item.root === builder.selection?.preparation)!
  const readable = builderPreparation.installation.permissions.every(permission => observation.permissions.includes(permission))
  await session.evidence.json('reader-scopes', {reader: observation.permissions, delegatedPreparation: permissions,
    recipient: builderPreparation.installation.permissions, directReaderPermitsRecipient: readable})
  assert.equal(values.machine.values['$.machine.summary'].contract, 'machine-description-v4')
  assert.ok(Buffer.byteLength(JSON.stringify(values.machine.values['$.machine.summary'])) <= 4096)
  for (const execution of projects.values()) {
    const work = values.machine.values['$.machine.work'].items.find((item: any) => item.executionId === execution)
    const delegated = values.communication.items.find((item: any) => item.executionId === execution)
    assert.ok(delegated?.request && delegated.recent.some((item: any) => item.direction === 'output'))
    // Native retains only this routine's dependencies. Communication retains
    // its separately captured delegation ceiling; metadata cannot borrow it.
    if (readable) assert.deepEqual(work, delegated)
    else assert.equal(work, undefined, 'The direct reader must not borrow the Communication ceiling')
  }
  await session.evidence.save('routing.png', await session.page.screenshot({fullPage: true}), 'image/png')
  await session.evidence.json('result', {cases: cases.length, readerAgreement: true, restarted: true, rendered: true, notificationEnvelopesHidden: true})
}
