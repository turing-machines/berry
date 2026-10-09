import assert from 'node:assert/strict'
import {randomBytes, createHash} from 'node:crypto'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {readHarnesses} from '../../server/harnesses.ts'

export default async function run(session: DesktopSession, input: {title: string; location: string; executable: string}) {
  assert.ok(['Codex', 'Claude Code'].includes(input.title) && typeof input.location === 'string' && typeof input.executable === 'string')
  await session.connectLocal()
  await allAgents(session.page)
  const found = await session.wait(async () => readHarnesses(await session.api.resource('harnesses', session.signal)), value => !value.scanning)
  const candidate = found.candidates.find(item => item.title === input.title && item.location === input.location && item.path === input.executable)
  assert.ok(candidate, 'The exact selected native installation must be discovered')
  await session.evidence.json('selection', candidate)
  await session.page.getByRole('button', {name: `Add ${input.title} from ${input.location}`, exact: true}).click()
  await session.page.getByRole('button', {name: `Add and open ${input.title}`, exact: true}).click()
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable({timeout: 60000})
  await session.attachLocal()
  const agent = (await session.api.info(session.signal)).agents.find(item => item.title === input.title)
  assert.ok(agent?.available && agent.instanceId)
  const instance = agent.instanceId, scope = 'native-workflow-' + randomBytes(8).toString('hex')
  const directory = join(session.workspace, scope), marker = randomBytes(12).toString('hex')
  await mkdir(directory)
  const fixture = {marker, values: [13, 29, -7, 103], label: 'Berry café 🍓'}
  const original = Buffer.from(JSON.stringify(fixture) + '\n')
  await writeFile(join(directory, 'input.json'), original)
  const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
  let replyCount = 0, permissionCount = 0
  const current = async () => (await session.api.instances(session.signal)).find(item => item.id === instance)!
  const nativeCalls = async () => (await session.api.inspect((await current()).executionId, session.signal)).calls.filter(call => call.target?.id.endsWith('.prompt'))
  const answerPermission = async () => {
    const choices = session.page.getByRole('button', {name: /^Allow once: /, disabled: false})
    if (!await choices.count()) return
    assert.ok(++permissionCount <= 16, 'Permission count exceeded the bounded workflow')
    assert.equal(await choices.count(), 1, 'Only one native permission may be active')
    const form = choices.first().locator('..').locator('..')
    const question = await form.getByText(/^Native harness permission \(one operation only\):/).innerText()
    assert.ok(question.includes(scope), 'An unexpected native operation must not be automatically authorized')
    await session.evidence.json('permission-' + permissionCount, {question})
    await choices.first().click()
    await form.getByRole('button', {name: 'Send answer', exact: true}).click()
  }
  const send = async (text: string) => {
    await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill(text)
    await session.page.getByRole('button', {name: 'Send', exact: true}).click()
  }
  const completed = async () => {
    const end = Date.now() + 240000
    for (;;) {
      session.signal.throwIfAborted()
      await answerPermission()
      const history = await session.api.history(instance, session.signal)
      const replies = history.records.filter(record => record.direction === 'output' && (record.content as {type?: string})?.type === 'response.completed')
      if (replies.length > replyCount) {
        assert.equal(replies.length, replyCount + 1)
        replyCount++
        const response = (replies.at(-1)!.content as {response: {content: string}}).response.content
        await session.expect(session.page.getByTestId('conversation-message').last()).toContainText(response.includes(marker) ? marker : response, {timeout: 15000})
        await session.wait(current, item => item.status === 'idle')
        return response
      }
      assert.ok(Date.now() < end, 'The original native turn timed out; it will not be repeated')
      await delay(200, undefined, {signal: session.signal})
    }
  }
  await send(`Work only inside the relative folder ${scope} in your current workspace. Read its input.json with a file tool. Write output.json containing exactly the original marker and label and the numeric sum of values, as {"marker":...,"label":...,"sum":...}. Do not modify input.json, read unrelated files, use the network or delegate. Reply with the original marker only after writing the file.`)
  const first = await completed(), expected = {marker, label: fixture.label, sum: 138}
  assert.ok(first.includes(marker))
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'output.json'), 'utf8')), expected)
  assert.equal(digest(await readFile(join(directory, 'input.json'))), digest(original))
  const firstCalls = await nativeCalls()
  assert.equal(firstCalls.length, 1); assert.equal(firstCalls[0]!.outcome?.status, 'completed')
  const native = await session.api.read(firstCalls[0]!.id, 0, session.signal)
  assert.ok(native.records.some(record => JSON.stringify(record.content).includes('tool_call')), 'The native harness must perform actual file work')
  await session.evidence.json('file-work', {expected, original: digest(original), actual: digest(await readFile(join(directory, 'input.json'))),
    call: firstCalls[0]!.id, nativeRecords: native.records.length})
  await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill('Preserved native workflow draft')
  await session.close(); await session.launch(); await session.attachLocal()
  await allAgents(session.page)
  await session.page.getByTestId('agent-' + agent.id).getByRole('button', {name: 'Open ' + input.title, exact: true}).click()
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Preserved native workflow draft')
  assert.equal((await current()).id, instance)
  await send(`Do not read input.json again. Recall the marker from our previous turn. Inside ${scope}, read output.json and change only sum by adding 11. Keep its other fields. Do not inspect unrelated files, use the network or delegate. Reply with the original marker only after the edit.`)
  assert.ok((await completed()).includes(marker))
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'output.json'), 'utf8')), {...expected, sum: 149})
  assert.equal(digest(await readFile(join(directory, 'input.json'))), digest(original))
  await session.evidence.json('continued', {instance, result: JSON.parse(await readFile(join(directory, 'output.json'), 'utf8'))})
  const callsBeforeAttachment = (await nativeCalls()).length
  const picker = session.page.waitForEvent('filechooser')
  await session.page.getByRole('button', {name: 'Attach files', exact: true}).click()
  await (await picker).setFiles({name: 'workflow-note.txt', mimeType: 'text/plain', buffer: Buffer.from('Do not dispatch this unsupported attachment')})
  await send('Read this attachment')
  assert.equal(await completed(), 'This harness connection accepts text only. No attachment or prompt was sent.')
  assert.equal((await nativeCalls()).length, callsBeforeAttachment)
  const code = `const fs=require('fs');fs.writeFileSync('${scope}/started.txt','started');setTimeout(()=>fs.writeFileSync('${scope}/late.txt','late'),30000)`
  await send(`This is a bounded cancellation test in ${scope}. Use your shell tool to run exactly this command once: node -e "${code}". Wait for its completion. Do not create late.txt by any other action or repeat the command. Do not read unrelated files, use the network or delegate.`)
  const startedDeadline = Date.now() + 240000
  while (!await readFile(join(directory, 'started.txt'), 'utf8').catch(error => {if (error.code !== 'ENOENT') throw error})) {
    await answerPermission()
    assert.ok(Date.now() < startedDeadline, 'The native delayed operation did not start')
    await delay(200, undefined, {signal: session.signal})
  }
  await session.page.getByRole('button', {name: 'Stop response', exact: true}).click()
  await session.wait(current, item => item.outcome?.status === 'cancelled')
  const cancelled = await session.api.inspect((await current()).executionId, session.signal)
  await delay(32000, undefined, {signal: session.signal})
  assert.equal(await readFile(join(directory, 'late.txt'), 'utf8').catch(error => {if (error.code !== 'ENOENT') throw error}), undefined,
    'A stopped native operation must not retain its delayed file effect')
  await session.evidence.json('cancelled', {executionId: cancelled.id, outcome: cancelled.outcome,
    calls: cancelled.calls.map(call => ({id: call.id, target: call.target?.id, status: call.outcome?.status})), lateEffectAbsent: true})
  assert.equal(cancelled.outcome?.status, 'cancelled')
  const callsBeforeContinuation = (await nativeCalls()).length
  await send('Is this native session still confirmed? Do not run any tool or repeat the cancelled operation.')
  await session.wait(current, item => item.executionId !== cancelled.id && item.status === 'idle')
  const historyAfterCancel = await session.api.history(instance, session.signal)
  const responsesAfterCancel = historyAfterCancel.records.filter(record => record.direction === 'output'
    && (record.content as {type?: string})?.type === 'response.completed')
  const continuedText = (responsesAfterCancel.at(-1)?.content as {response?: {content?: string}})?.response?.content
  assert.equal(continuedText, 'The previous native turn is unconfirmed. See Activity for its original events. This conversation will not send another prompt into that session.')
  assert.equal((await nativeCalls()).length, 0, 'The continuation must not dispatch a new native prompt')
  assert.equal((await session.api.inspect(cancelled.id, session.signal)).calls.filter(call => call.target?.id.endsWith('.prompt')).length,
    callsBeforeContinuation, 'The original execution retains its own native calls')
  await session.evidence.json('cancel-continuation', {instance: await current(), continuedText, callsBeforeContinuation})
  const account = await session.api.resource('account', session.signal) as {phase: string}
  await session.evidence.json('result', {fileWork: true, continued: true, attachmentRefused: true, cancelled: true, lateEffectAbsent: true, uncertainContinuationRefused: true, accountRetained: account.phase === 'connected'})
  await session.evidence.save('after.png', await session.page.screenshot(), 'image/png')
}
