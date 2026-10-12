import assert from 'node:assert/strict'
import {randomBytes, createHash} from 'node:crypto'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {readHarnesses} from '../../server/harnesses.ts'
import {inspectConversationFeed} from './conversation-feed.ts'

export default async function run(session: DesktopSession, input: {title: string; location: string; executable: string; catalog?: string; openingOnly?: boolean; resourceOnly?: boolean}) {
  assert.ok(['Codex', 'Claude Code'].includes(input.title) && typeof input.location === 'string' && typeof input.executable === 'string')
  await session.connectLocal()
  await allAgents(session.page)
  const found = await session.wait(async () => readHarnesses(await session.api.resource('harnesses', session.signal)), value => !value.scanning)
  const candidate = found.candidates.find(item => item.title === input.title && item.location === input.location && item.path === input.executable)
  assert.ok(candidate, 'The exact selected native installation must be discovered')
  await session.evidence.json('selection', candidate)
  const document = randomBytes(12).toString('hex')
  await session.page.evaluate(value => globalThis.document.documentElement.setAttribute('data-berry-evaluation-document', value), document)
  await session.page.getByRole('button', {name: `Add ${input.title} from ${input.location}`, exact: true}).click()
  if (input.resourceOnly) {
    const tool = (await session.api.targets(session.signal)).find(target => target.id === "computer.read_text")!
    assert.ok(tool, 'The isolated machine must provide its ordinary file reader')
    await session.page.getByRole('button', {name: 'Berry tools', exact: true}).click()
    await session.page.getByRole('button', {name: tool.definition.title ?? tool.definition.name, exact: true}).click()
    await session.expect(session.page.getByRole('button', {name: 'Berry tools · 1 selected', exact: true})).toBeVisible()
  }
  await session.page.getByRole('button', {name: `Add and open ${input.title}`, exact: true}).click()
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable({timeout: 60000})
  assert.equal(await session.page.evaluate(() => globalThis.document.documentElement.getAttribute('data-berry-evaluation-document')), document,
    'Adding an agent must preserve the current client document')
  await session.expect(session.page.getByLabel('Working', {exact:true})).toHaveCount(0)
  await session.attachLocal()
  const agent = (await session.api.info(session.signal)).agents.find(item => item.title === input.title)
  assert.ok(agent?.available && agent.instanceId)
  const preparation = (await session.api.preparations(session.signal)).find(item => item.root === agent.selection?.preparation)!
  if (input.resourceOnly) assert.ok(preparation.installation.permissions.includes("computer.read_text"))
  const binding = preparation.installation.connections?.['acp.session']
  assert.ok(binding)
  const instance = agent.instanceId, scope = 'native-workflow-' + randomBytes(8).toString('hex')
  const directory = join(session.workspace, scope), marker = randomBytes(12).toString('hex')
  await mkdir(directory)
  const fixture = {marker, values: [13, 29, -7, 103], label: 'Berry café 🍓'}
  const original = Buffer.from(JSON.stringify(fixture) + '\n')
  await writeFile(join(directory, 'input.json'), original)
  const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
  let replyCount = 0, completedNativeCalls = 0, permissionCount = 0
  let uiPhase = false
  const catalogDescription = (await session.api.targets(session.signal)).find(item=>item.id==="machine.ui.publish")?.definition.description ?? ''
  const catalogAddresses = [...catalogDescription.matchAll(/[a-z][\w.-]*: load\(\{from:"([^"]+)"\}\)/g)].map(match=>match[1]!)
  assert.ok(catalogAddresses.length, 'The installed catalogs must be advertised by their existing Tool')
  const catalogIndex = /Optional full format index: (sha256:[a-f0-9]{64})/.exec(catalogDescription)?.[1]
  if(catalogIndex)catalogAddresses.push(catalogIndex)
  if(input.catalog)assert.ok([...catalogDescription.matchAll(/([a-z][\w.-]*): load\(/g)].some(match=>match[1]===input.catalog))
  const current = async () => (await session.api.instances(session.signal)).find(item => item.id === instance)!
  const nativeCalls = async (execution?: string, requireConfirmed = false) => {
    const calls = (await session.api.inspect(execution ?? (await current()).executionId, session.signal)).calls.filter(call => call.target?.id === binding)
    if(requireConfirmed)for(const call of calls)if(call.outcome)
      assert.equal(call.outcome.status,'completed','The original native call failed: '+JSON.stringify(call.outcome))
    const inputs = await Promise.all(calls.map(call => session.api.value(call.args!, session.signal)))
    return calls.filter((_, index) => (inputs[index] as {operation?:string}).operation === 'prompt')
  }
  const answerPermission = async () => {
    const latest=session.page.getByRole('button',{name:'Latest messages',exact:true})
    // Restoring a long permission form and publishing its result can span
    // several layout frames under the bounded desktop CPU budget. Use the
    // same finite action allowance as ordinary UI interactions.
    if(await latest.count())try {await latest.click({timeout:10000})} catch(error) {
      // Appending output can finish the scroll and remove this affordance
      // between observation and click. No pending approval was answered here.
      if(await latest.isVisible())throw error
    }
    // Reading long details can virtualize another question. Restored rows stay
    // inert, so use the same explicit opening as a person before answering.
    const open=session.page.getByRole('button',{name:'Answer question',exact:true})
    if(await open.count())await open.last().click()
    const choices = session.page.getByRole('button', {name: /^Allow once: /, disabled: false})
    if (!await choices.count()) return
    assert.ok(++permissionCount <= 16, 'Permission count exceeded the bounded workflow')
    assert.equal(await choices.count(), 1, 'Only one native permission may be active')
    const extended=session.page.getByTestId('interaction-request').filter({has:choices})
    const detailed=await extended.count()>0
    const form = detailed ? extended : choices.first().locator('..').locator('..')
    const details=form.getByRole('button',{name:'Details',exact:true})
    if(await details.count()){
      if(await details.getAttribute('aria-expanded')!=='true')await details.click()
    }
    const question = await form.innerText()
    assert.ok(question.includes(scope) || input.resourceOnly && question.includes('call_tool') && question.includes("computer.read_text") && !question.includes('"arguments"')
      || uiPhase && question.includes('load') && catalogAddresses.some(address=>question.includes(address)),
      'An unexpected native operation must not be automatically authorized')
    await session.evidence.json('permission-' + permissionCount, {question})
    await choices.first().click()
    await form.getByRole('button', {name: detailed ? 'Send answers' : 'Send answer', exact: true}).click()
  }
  const send = async (text: string) => {
    await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill(text)
    await session.page.getByRole('button', {name: 'Send', exact: true}).click()
  }
  const completed = async (expectedText: string) => {
    const end = Date.now() + 240000
    for (;;) {
      session.signal.throwIfAborted()
      await answerPermission()
      const active = await current()
      const calls = active.status === 'idle' && active.waitingInput ? await nativeCalls(undefined,true) : []
      if (calls.length > completedNativeCalls && calls.at(-1)?.outcome) {
        assert.equal(calls.length, completedNativeCalls + 1, 'Only the original native prompt may complete')
        assert.equal(calls.at(-1)!.outcome!.status, 'completed')
        // Read retained responses after observing the original completed call.
        // A history page read before idle may still contain only intermediate
        // segments, even when the final answer arrives before the status read.
        const history = await session.historyRecords(instance)
        const replies = history.filter(record => record.direction === 'output' && (record.content as {type?: string})?.type === 'response.completed')
        assert.ok(replies.length > replyCount)
        const response = replies.slice(replyCount).map(record => (record.content as {response:{content:string}}).response.content).join('\n')
        const final = (replies.at(-1)!.content as {response:{id:string;content:string}}).response
        assert.ok(final.content.includes(expectedText), 'The completed native turn must retain its expected final answer')
        replyCount = replies.length
        completedNativeCalls = calls.length
        await session.expect(session.page.locator('[data-message-id=' + JSON.stringify(final.id) + ']')).toContainText(expectedText, {timeout: 15000})
        return response
      }
      assert.ok(Date.now() < end, 'The original native turn timed out; it will not be repeated')
      await delay(200, undefined, {signal: session.signal})
    }
  }
  await session.wait(current, instance => instance.status === 'idle' && instance.waitingInput)
  const timings = []
  for (const expected of ['BERRY_PONG_ONE', 'BERRY_PONG_TWO']) {
    const sent = Date.now()
    await send(`Reply with exactly ${expected}. Do not use tools.`)
    await completed(expected)
    const call = (await nativeCalls()).at(-1)!
    const records = (await session.api.read(call.id, 0, session.signal)).records
    const reused = records.find(record => (record.content as {type?:string})?.type === 'acp.reused')
    assert.ok(reused, 'An idle native connection must be reused without spawning or loading another session')
    assert.ok(!records.some(record => ['acp.opened','acp.restored','acp.initialized'].includes((record.content as {type:string}).type)))
    const first = records.find(record => (record.content as {native?:{update?:{sessionUpdate?:string}}}).native?.update?.sessionUpdate === 'agent_message_chunk')
    assert.ok(first)
    timings.push({prompt:expected,readyMs:reused.at-sent,firstTextMs:first.at-sent,completedMs:Date.now()-sent})
    assert.ok(reused.at-sent < 5000, 'Berry preparation of a warm native turn must not impose another cold start')
    await session.expect(session.page.getByLabel('Working', {exact:true})).toHaveCount(0)
    await session.expect(session.page.getByRole('textbox', {name:'Message',exact:true})).toBeEditable()
  }
  await session.evidence.json('opening-latency', {documentPreserved:true,idle:true,timings})
  if (input.resourceOnly) {
    const args = {path: scope + '/input.json'}
    await send(`Use only the Berry MCP call_tool to first inspect id "computer.read_text" without arguments, then call it with arguments set to the JSON string ${JSON.stringify(JSON.stringify(args))}. Do not use native tools or read other files. Reply with the marker from that file only and remember it.`)
    await completed(marker)
    const calls = async (execution: string): Promise<Awaited<ReturnType<typeof session.api.inspect>>['calls']> => {
      const view = await session.api.inspect(execution, session.signal)
      return [...view.calls, ...(await Promise.all(view.calls.filter(call => call.childId).map(call => calls(call.childId!)))).flat()]
    }
    const read = (await calls((await current()).executionId)).filter(call => call.target?.id === "computer.read_text")
    assert.equal(read.length, 1); assert.equal(read[0]!.outcome?.status, 'completed')
    assert.deepEqual(await session.api.value(read[0]!.args!, session.signal), args)
    assert.equal(digest(await readFile(join(directory, 'input.json'))), digest(original))
    await session.close(); await session.launch(); await session.attachLocal()
    await allAgents(session.page)
    await session.page.getByTestId('agent-' + agent.id).getByRole('button', {name: 'Open ' + input.title, exact: true}).click()
    assert.equal((await current()).id, instance)
    await send('Do not use tools. Recall the exact marker from the file you just read. Reply with that marker only.')
    await completed(marker)
    assert.equal((await calls((await current()).executionId)).filter(call => call.target?.id === "computer.read_text").length, 1)
    await session.expect(session.page.getByLabel('Working', {exact:true})).toHaveCount(0)
    await session.evidence.json('conversation-feed', await inspectConversationFeed(session.page, await session.historyRecords(instance)))
    await session.evidence.json('resource-result', {instance, nativePrompts:completedNativeCalls, resourceCalls:read.length, grantReviewed:true, originalInput:true, recalled:true, idle:true})
    return
  }
  if (input.openingOnly === true) {
    await session.evidence.json('conversation-feed', await inspectConversationFeed(session.page, await session.historyRecords(instance)))
    await session.evidence.json('opening-result', {instance, nativePrompts: completedNativeCalls, permissions: permissionCount})
    return
  }
  await send(`Work only inside the relative folder ${scope} in your current workspace. Read its input.json with a file tool. Write output.json containing exactly the original marker and label and the numeric sum of values, as {"marker":...,"label":...,"sum":...}. Do not modify input.json, read unrelated files, use the network or delegate. Reply with the original marker only after writing the file.`)
  const first = await completed(marker), expected = {marker, label: fixture.label, sum: 138}
  assert.ok(first.includes(marker))
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'output.json'), 'utf8')), expected)
  assert.equal(digest(await readFile(join(directory, 'input.json'))), digest(original))
  const firstCalls = await nativeCalls()
  assert.equal(firstCalls.length, 3); assert.equal(firstCalls.at(-1)!.outcome?.status, 'completed')
  const native = await session.api.read(firstCalls.at(-1)!.id, 0, session.signal)
  assert.ok(native.records.some(record => JSON.stringify(record.content).includes('tool_call')), 'The native harness must perform actual file work')
  await session.evidence.json('file-work', {expected, original: digest(original), actual: digest(await readFile(join(directory, 'input.json'))),
    call: firstCalls.at(-1)!.id, nativeRecords: native.records.length})
  await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill('Preserved native workflow draft')
  await session.close(); await session.launch(); await session.attachLocal()
  await allAgents(session.page)
  await session.page.getByTestId('agent-' + agent.id).getByRole('button', {name: 'Open ' + input.title, exact: true}).click()
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Preserved native workflow draft')
  await session.expect(session.page.getByLabel('Working', {exact:true})).toHaveCount(0)
  assert.equal((await current()).id, instance)
  await send(`Do not read input.json again. Recall the marker from our previous turn. Inside ${scope}, read output.json and change only sum by adding 11. Keep its other fields. Do not inspect unrelated files, use the network or delegate. Reply with the original marker only after the edit.`)
  assert.ok((await completed(marker)).includes(marker))
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'output.json'), 'utf8')), {...expected, sum: 149})
  assert.equal(digest(await readFile(join(directory, 'input.json'))), digest(original))
  await session.evidence.json('continued', {instance, result: JSON.parse(await readFile(join(directory, 'output.json'), 'utf8'))})
  const callsBeforeAttachment = (await nativeCalls()).length
  const settings = (await session.historyRecords(instance)).filter(record => record.direction === 'output'
    && (record.content as {type?:string})?.type === 'conversation.settings').at(-1)!.content as {attachments:string[]}
  const attachmentAccepted = settings.attachments.includes('file') || settings.attachments.includes('text-file'), attachmentMarker = 'attachment-' + randomBytes(8).toString('hex')
  assert.ok(attachmentAccepted || !settings.attachments.includes('audio'), 'This selected profile needs an explicit attachment witness')
  const picker = session.page.waitForEvent('filechooser')
  await session.page.getByRole('button', {name: 'Attach files', exact: true}).click()
  await (await picker).setFiles(attachmentAccepted
    ? {name: 'workflow-note.txt', mimeType: 'text/plain', buffer: Buffer.from(attachmentMarker)}
    : {name: 'unsupported.wav', mimeType: 'audio/wav', buffer: Buffer.from('Unsupported media must not reach inference')})
  if (attachmentAccepted) await send('Read only the attached content and reply with its marker. Do not use any tool.')
  else {
    await session.page.getByRole('textbox', {name:'Message',exact:true}).fill('This unsupported input must not reach inference')
    await session.expect(session.page.getByRole('button', {name:'Send',exact:true})).toBeDisabled()
    await session.api.send((await current()).executionId, {id:'unsupported-audio',content:{parts:[
      {text:'This unsupported input must not reach inference'},
      {mediaType:'audio/wav',filename:'unsupported.wav',raw:Buffer.from('Unsupported media must not reach inference').toString('base64')},
    ]}}, session.signal)
  }
  const attachmentReply = await completed(attachmentAccepted ? attachmentMarker : 'This agent does not accept audio attachments. Nothing was sent.')
  if (attachmentAccepted) assert.ok(attachmentReply.includes(attachmentMarker))
  else assert.equal(attachmentReply, 'This agent does not accept audio attachments. Nothing was sent.')
  const attachmentCalls = await nativeCalls()
  assert.equal(attachmentCalls.length, callsBeforeAttachment + 1)
  if (!attachmentAccepted) assert.equal((attachmentCalls.at(-1)!.outcome?.content as {status:string}).status, 'refused')
  await session.evidence.json('attachment', {attachmentAccepted, attachmentMarker, attachmentReply, call:attachmentCalls.at(-1)!.id})
  if (!attachmentAccepted) await session.page.getByRole('button', {name:'Remove unsupported.wav',exact:true}).click()
  uiPhase = true
  await send(`Show an interactive form here titled ${scope}. Use the installed Berry component catalog: a field labeled "Note" and a button labeled "Send note". The button must submit the entered text to this conversation. ${input.catalog ? `Select the advertised ${input.catalog} catalog and follow its exact format name and document grammar. ` : ''}Use only Berry's load and machine.ui.publish tools to read the catalog and display the form; do not use native tools, files, network, delegation or print the document JSON in chat. After displaying it, reply "Form ready: ${marker}". When the form is submitted, reply with the submitted text without using tools.`)
  await completed(marker)
  const publication = (await session.api.inspect((await current()).executionId,session.signal)).calls.filter(call=>call.target?.id==="machine.ui.publish" && call.outcome?.status==='completed')
  assert.equal(publication.length,1, 'The original interface must be published exactly once')
  assert.equal(publication[0]!.outcome?.status,'completed')
  const form = session.page.frameLocator('iframe[title=' + JSON.stringify(scope) + ']')
  await session.expect(form.getByLabel('Note',{exact:true})).toBeEditable()
  await session.page.reload()
  // The main shell opens Home on reload. Return through the ordinary catalog;
  // reopening a retained instance must not republish its interface or prompt.
  await allAgents(session.page)
  await session.page.getByTestId('agent-' + agent.id).getByRole('button', {name: 'Open ' + input.title, exact: true}).click()
  await session.expect(session.page.getByRole('textbox', {name:'Message',exact:true})).toBeEditable()
  await session.expect(session.page.getByLabel('Working', {exact:true})).toHaveCount(0)
  // Restored documents are inert until the user explicitly opens them.
  await session.page.getByRole('button',{name:'Open interface: '+scope,exact:true}).click()
  await session.expect(form.getByLabel('Note',{exact:true})).toBeEditable()
  const submitted = 'native-ui-' + randomBytes(12).toString('hex')
  await form.getByLabel('Note',{exact:true}).fill(submitted)
  await session.evidence.save('catalog-ui.png',await session.page.screenshot(),'image/png')
  await form.getByRole('button',{name:'Send note',exact:true}).click()
  await completed(submitted)
  const uiHistory = await session.historyRecords(instance)
  assert.equal(uiHistory.filter(record=>record.direction==='input' && JSON.stringify(record.content).includes(submitted)).length,1)
  await session.evidence.json('catalog-ui',{publication:publication[0]!.id,source:publication[0]!.outcome!.content,
    instance,submitted,catalogAddresses,rendered:true,reloaded:true,answered:true})
  uiPhase = false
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
  const refusal = 'The connection was interrupted. Continue here with a fresh agent session. Your messages stay saved; the interrupted request will not be sent again.'
  // A newly published continuation can be idle before its first input is
  // processed. Observe the retained response in the client before grading it.
  await session.expect(session.page.getByText(refusal, {exact: true})).toBeVisible({timeout: 30000})
  await session.wait(current, item => item.executionId !== cancelled.id && item.status === 'idle' && item.waitingInput)
  const historyAfterCancel = await session.historyRecords(instance)
  const responsesAfterCancel = historyAfterCancel.filter(record => record.direction === 'output'
    && (record.content as {type?: string})?.type === 'response.completed')
  const continuedText = refusal
  assert.equal((await nativeCalls()).length, 0, 'The continuation must not dispatch a new native prompt')
  assert.equal((await nativeCalls(cancelled.id)).length,
    callsBeforeContinuation, 'The original execution retains its own native calls')
  await session.evidence.json('cancel-continuation', {instance: await current(), continuedText, callsBeforeContinuation})
  await session.page.getByRole('button', {name:'Continue here',exact:true}).click()
  await session.expect(session.page.getByText(refusal,{exact:true})).toHaveCount(0,{timeout:60000})
  await session.wait(current, item => item.status === 'idle' && item.waitingInput)
  await session.expect(session.page.getByRole('textbox',{name:'Message',exact:true})).toBeEditable()
  completedNativeCalls = 0; replyCount = responsesAfterCancel.length
  await send('Reply with exactly BERRY_RECONNECTED. Do not use tools or repeat any earlier request.')
  await completed('BERRY_RECONNECTED')
  assert.equal((await current()).id,instance,'Explicit recovery keeps the same Berry conversation and its history')
  assert.equal(await readFile(join(directory,'late.txt'),'utf8').catch(error=>{if(error.code!=='ENOENT')throw error}),undefined)
  await session.evidence.json('fresh-session',{instance,prompt:'BERRY_RECONNECTED',oldOperationRepeated:false})
  const account = await session.api.resource('account', session.signal) as {phase: string}
  await session.page.reload()
  await allAgents(session.page)
  await session.page.getByTestId('agent-' + agent.id).getByRole('button', {name: 'Open ' + input.title, exact: true}).click()
  await session.page.getByRole('textbox', {name: 'Message', exact: true}).waitFor()
  await session.evidence.json('conversation-feed', await inspectConversationFeed(session.page, await session.historyRecords(instance)))
  await session.evidence.json('result', {fileWork: true, continued: true, attachmentChecked: true, attachmentAccepted, cancelled: true, lateEffectAbsent: true, uncertainContinuationRefused: true, accountRetained: account.phase === 'connected'})
  await session.evidence.save('after.png', await session.page.screenshot(), 'image/png')
}
