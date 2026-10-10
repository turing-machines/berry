import assert from 'node:assert/strict'
import {createHash, randomBytes} from 'node:crypto'
import {readFile, readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {readHarnesses} from '../../server/harnesses.ts'
import {inspectConversationFeed} from './conversation-feed.ts'
import {pdfFixture} from '../fixtures/pdf.ts'

export default async function run(session: DesktopSession, input: {title: string; location: string; executable: string}) {
  assert.ok(['Codex', 'Claude Code'].includes(input.title))
  await session.connectLocal(); await allAgents(session.page)
  const observed = await session.wait(async () => readHarnesses(await session.api.resource('harnesses', session.signal)), value => !value.scanning)
  const found = observed.candidates.find(item => item.title === input.title && item.location === input.location && item.path === input.executable)
  assert.ok(found, 'Select the exact installed harness')
  await session.page.getByRole('button', {name: `Add ${input.title} from ${input.location}`, exact: true}).click()
  await session.page.getByRole('button', {name: `Add and open ${input.title}`, exact: true}).click()
  const message = session.page.getByRole('textbox', {name: 'Message', exact: true})
  await session.expect(message).toBeEditable({timeout: 60000})
  await session.attachLocal()
  const agent = (await session.api.info(session.signal)).agents.find(item => item.title === input.title)
  assert.ok(agent?.available && agent.instanceId)
  const instance = agent.instanceId
  const prepared = (await session.api.preparations(session.signal)).find(item => item.root === agent.selection?.preparation)!
  const binding = prepared.installation.connections?.['acp.session']
  assert.ok(binding?.endsWith('.converse'))
  const markers = ['small-' + randomBytes(8).toString('hex'), 'large-' + randomBytes(8).toString('hex')]
  const files = [{name: 'small.pdf', mimeType: 'application/pdf', buffer: pdfFixture(markers[0]!)},
    {name: 'large.pdf', mimeType: 'application/pdf', buffer: pdfFixture(markers[1]!, 4 * 1048576)},
    {name: 'sample.bin', mimeType: 'application/octet-stream', buffer: randomBytes(4096)}]
  const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex')
  const picker = session.page.waitForEvent('filechooser')
  await session.page.getByRole('button', {name: 'Attach files', exact: true}).click()
  await (await picker).setFiles(files)
  for (const file of files) await session.page.getByText(file.name, {exact: true}).waitFor()
  await message.fill('Read the two attached PDF documents with your native file tools. Return the exact visible marker from each. Also compute the SHA-256 of the attached sample.bin. Only read these three attachments; do not modify files or inspect other directories. Reply with the two markers and the binary SHA-256, nothing else.')
  await session.page.getByRole('button', {name: 'Send', exact: true}).click()
  let answered = 0, answer = ''
  const current = async () => (await session.api.instances(session.signal)).find(item => item.id === instance)!
  const end = Date.now() + 180000
  while (Date.now() < end) {
    session.signal.throwIfAborted()
    const open = session.page.getByRole('button', {name: 'Answer question', exact: true})
    if (await open.count()) await open.last().click()
    const choices = session.page.getByRole('button', {name: /^Allow once: /, disabled: false})
    if (await choices.count()) {
      assert.ok(++answered <= 8); assert.equal(await choices.count(), 1)
      const extended = session.page.getByTestId('interaction-request').filter({has: choices}), detailed = await extended.count() > 0
      const form = detailed ? extended : choices.first().locator('..').locator('..')
      const details = form.getByRole('button', {name: 'Details', exact: true})
      if (await details.count() && await details.getAttribute('aria-expanded') !== 'true') await details.click()
      const question = await form.innerText()
      assert.ok(question.includes('.berry-attachments') && files.some(file => question.includes(file.name)), 'Only fixture attachment operations may be approved')
      await session.evidence.json('permission-' + answered, {question})
      await choices.first().click()
      await form.getByRole('button', {name: detailed ? 'Send answers' : 'Send answer', exact: true}).click()
    }
    const state = await current(), inspection = await session.api.inspect(state.executionId, session.signal)
    assert.ok(!inspection.calls.some(call => call.target?.id === binding && call.outcome?.status === 'failed'),
      'The original native operation failed; inspect its retained events rather than resubmitting it')
    const records = await session.historyRecords(instance)
    answer = records.filter(record => record.direction === 'output' && (record.content as {type?: string})?.type === 'response.completed')
      .map(record => (record.content as {response: {content: string}}).response.content).join('\n')
    assert.equal(inspection.outcome, null, 'The conversation must not terminate')
    if (inspection.waitingInput && answer) break
    await delay(150, undefined, {signal: session.signal})
  }
  await session.evidence.json('answer', {answer, expected: markers, binary: hash(files[2]!.buffer)})
  assert.ok(markers.every(marker => answer.includes(marker)), 'The native answer must contain both unseen PDF markers')
  assert.ok(answer.includes(hash(files[2]!.buffer)), 'The native binary digest must match independent bytes')
  const exported = join(session.workspace, '.berry-attachments'), digests: string[] = []
  for (const directory of await readdir(exported)) for (const file of await readdir(join(exported, directory)))
    digests.push(hash(await readFile(join(exported, directory, file))))
  assert.deepEqual(digests.sort(), files.map(file => hash(file.buffer)).sort())
  const prompts = async () => {
    const calls = (await session.api.inspect((await current()).executionId, session.signal)).calls.filter(call => call.target?.id === binding)
    let count = 0
    for (const call of calls) if ((await session.api.value(call.args!, session.signal) as {operation?: string}).operation === 'prompt') {
      assert.equal(call.outcome?.status, 'completed'); count++
    }
    return count
  }
  assert.equal(await prompts(), 1)
  await session.close(); await session.launch(); await session.attachLocal()
  await allAgents(session.page)
  await session.page.getByTestId('agent-' + agent.id).getByRole('button', {name: 'Open ' + input.title, exact: true}).click()
  await session.page.getByRole('textbox', {name: 'Message', exact: true}).waitFor()
  assert.equal(await prompts(), 1)
  await session.evidence.json('conversation-feed', await inspectConversationFeed(session.page, await session.historyRecords(instance)))
  await session.evidence.json('result', {pdf: true, streamedPDF: true, binary: true, reopened: true, prompts: 1})
}
