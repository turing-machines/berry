import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents, history} from '../../tests/fixtures/client-navigation.ts'
import {readHarnesses} from '../../server/harnesses.ts'
import type {CallDetails as Call} from '../../machine/control/call.ts'

export default async function run(session: DesktopSession, input: {candidates: {title: string; location: string; executable: string}[]}) {
  assert.ok(Array.isArray(input.candidates) && input.candidates.length > 0 && input.candidates.length <= 8)
  await session.connectLocal()
  const results = []
  for (const [index, selected] of input.candidates.entries()) {
    const found = async () => {
      const snapshot = await session.wait(async () => readHarnesses(await session.api.resource('harnesses', session.signal)), value => !value.scanning)
      const candidate = snapshot.candidates.find(item => item.title === selected.title && item.location === selected.location && item.path === selected.executable)
      assert.ok(candidate, 'The exact selected native installation must remain discoverable')
      return candidate
    }
    const add = async () => {
      await allAgents(session.page)
      await found()
      await session.page.getByRole('button', {name: `Add ${selected.title} from ${selected.location}`, exact: true}).click()
      await session.page.getByRole('button', {name: `Add and open ${selected.title}`, exact: true}).click()
      await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable({timeout: 60000})
      await session.attachLocal()
      const candidate = await found()
      assert.ok(candidate.installed)
      const agent = (await session.api.info(session.signal)).agents.find(agent => agent.id === candidate.installed)
      assert.ok(agent?.available && agent.instanceId)
      return agent
    }
    const agent = await add(), first = agent.instanceId!
    const preparation = (await session.api.preparations(session.signal)).find(item => item.root === agent.selection?.preparation)!
    const binding = preparation.installation.connections?.['acp.session']
    assert.ok(binding)
    await session.wait(async () => (await session.api.history(first, session.signal)).records.filter(record => record.direction === 'output'
      && (record.content as {type?:string})?.type === 'conversation.settings').at(-1)?.content as {revision?:string; attachments?:string[]} | undefined,
    settings => {
      assert.ok(!(settings as {notice?:string} | undefined)?.notice,'Native metadata inspection failed; inspect its original call before another trial')
      if(settings?.revision)assert.ok(!settings.attachments?.includes('audio'),'Select a profile with a negotiated unsupported media type')
      return !!settings?.revision
    })
    const picker = session.page.waitForEvent('filechooser')
    await session.page.getByRole('button', {name: 'Attach files', exact: true}).click()
    const attachment = Buffer.from('Retain this unsupported attachment through removal')
    await (await picker).setFiles({name: 'retained-note.wav', mimeType: 'audio/wav', buffer: attachment})
    await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill('Retain this original message without native dispatch')
    await session.expect(session.page.getByRole('button', {name:'Send', exact:true})).toBeDisabled()
    // A stale/other client can still submit through the public input route.
    // The same original content must be refused by ACP before inference.
    const active = (await session.api.instances(session.signal)).find(item => item.id === first)!
    await session.api.send(active.executionId, {id:'unsupported-audio-' + index,content:{parts:[
      {text:'Retain this original message without native dispatch'},
      {mediaType:'audio/wav',filename:'retained-note.wav',raw:attachment.toString('base64')},
    ]}}, session.signal)
    await session.expect(session.page.getByText('This agent does not accept audio attachments. Nothing was sent.', {exact: true})).toBeVisible({timeout: 30000})
    const original = (await session.api.history(first, session.signal)).records
    assert.ok(original.length >= 2)
    await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill('Original retained draft ' + index)
    await allAgents(session.page)
    await session.page.getByTestId('agent-' + agent.id).getByRole('button', {name: 'Manage ' + selected.title, exact: true}).click()
    await session.page.getByRole('button', {name: 'New conversation with ' + selected.title, exact: true}).click()
    await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('')
    const instances = await session.wait(() => session.api.instances(session.signal), items => items.filter(item => item.agentId === agent.id).length === 2)
    const second = instances.find(item => item.agentId === agent.id && item.id !== first)!
    await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill('Separate retained draft ' + index)
    await allAgents(session.page)
    await session.page.getByTestId('agent-' + agent.id).getByRole('button', {name: 'Manage ' + selected.title, exact: true}).click()
    await session.page.getByRole('button', {name: 'Remove ' + selected.title, exact: true}).click()
    await session.page.getByRole('button', {name: 'Confirm removal', exact: true}).click()
    await session.wait(() => session.api.info(session.signal), info => !info.agents.some(item => item.id === agent.id))
    assert.equal((await found()).installed, undefined)
    assert.deepEqual((await session.api.history(first, session.signal)).records, original)
    const restored = await add()
    assert.equal(restored.id, agent.id)
    assert.ok([first, second.id].includes(restored.instanceId!))
    const expectedDraft = restored.instanceId === first ? 'Original retained draft ' + index : 'Separate retained draft ' + index
    await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue(expectedDraft)
    const retained = (await session.api.instances(session.signal)).filter(item => item.agentId === agent.id)
    assert.deepEqual(retained.map(item => item.id).sort(), [first, second.id].sort())
    assert.deepEqual((await session.api.history(first, session.signal)).records, original)
    for (const instance of retained) {
      await history(session.page)
      await session.page.getByTestId('instance-' + instance.id).getByRole('button', {name: 'Open instance of ' + selected.title, exact: true}).click()
      await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true}))
        .toHaveValue((instance.id === first ? 'Original retained draft ' : 'Separate retained draft ') + index)
      await session.expect(session.page.getByRole('button', {name:'Remove retained-note.wav',exact:true})).toHaveCount(instance.id === first ? 1 : 0)
      const execution = await session.api.inspect(instance.executionId, session.signal)
      const calls: readonly Call[] = execution.calls.filter(item => item.target?.id === binding)
      for (const nativeCall of calls) {
        const request = await session.api.value(nativeCall.args!, session.signal) as {operation?:string}
        if (request.operation === 'prompt') assert.equal((nativeCall.outcome?.content as {status?:string})?.status, 'refused')
      }
    }
    results.push({candidate: selected, first, second: second.id, restored: restored.instanceId,
      historyRetained: true, draftsRetained: true, nativeDispatches: 0})
    await session.evidence.json('lifecycle-' + index, results.at(-1))
  }
  await session.evidence.json('result', {results, accountRetained: (await session.api.resource('account', session.signal) as {phase: string}).phase === 'connected'})
  await session.evidence.save('after.png', await session.page.screenshot(), 'image/png')
}
