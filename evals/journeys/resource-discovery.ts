import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import authorization from './resource-authorization.ts'

// An ordinary conversation knows only machine.catalog.read. Provider login, discovery
// and invocation are not delegated to it. The existing OAuth journey owns login.
export default async function run(session: DesktopSession) {
  let original: string | undefined
  const phases: {phase: string; execution: string; status: string; permission: string}[] = []
  await authorization(session, {observe: async phase => {
    if (phase === 'before') {
      const source = "---\nname: resource_reader\ndescription: Read current machine resources\nlanguage: javascript\nconversation: true\ntools: [machine.catalog.read]\nport:\n  input: true\n  output: true\n  limits: {messages: 64, bytes: 1048576, pending: 4}\n---\n"
        + 'export default async function (_, tools, context) { for (;;) { const message = await context.receive(); '
        + "const components = await tools[\"machine.catalog.read\"]({query:{path:\"$.machine.software.components\",id:\"mcp\",details:true}}); "
        + "const toolsView = await tools[\"machine.catalog.read\"]({query:{path:\"$.machine.tools\",id:\"mcp.gateway\"}}); "
        + 'context.emit({type:"response.completed",response:{id:message.id,content:"Observed resources: " + JSON.stringify({components,tools:toolsView})}}); }}'
      const content = await session.api.admit(packageBundle(buildComposition([{path: 'reader.md', content: source}], 'resource_reader', [], ["machine.catalog.read"]),
        {name: 'fixture/resource-reader', version: '1'}, {resource_reader: {title: 'Resource Reader', description: 'Read current machine resources', entry: 'resource_reader'}}), session.signal)
      const prepared = await session.api.prepare(content, ["machine.catalog.read"], session.signal)
      await session.api.selectInstallation('resource-reader', 0, prepared.root, session.signal)
    }
    await allAgents(session.page)
    await session.page.getByRole('button', {name: 'Open Resource Reader', exact: true}).click()
    const message = session.page.getByRole('textbox', {name: 'Message', exact: true})
    await session.expect(message).toBeEditable()
    const agent = (await session.api.info(session.signal)).agents.find(item => item.name === 'resource_reader')!
    assert.ok(agent.instanceId)
    const instance = (await session.api.instances(session.signal)).find(item => item.id === agent.instanceId)!
    const id = instance.executionId
    if (phase === 'before') original = id
    if (phase === 'connected' || phase === 'restarted') assert.equal(id, original, 'The original conversation must read fresh authorization')
    if (phase === 'reset') assert.notEqual(id, original, 'Reset clears work and retains the configured agent')
    const count = (await session.historyRecords(instance.id)).filter(row => row.direction === 'output').length
    await message.fill('Read current resource status: ' + phase)
    await session.page.getByRole('button', {name: 'Send', exact: true}).click()
    const records = await session.wait(() => session.historyRecords(instance.id), rows => rows.filter(row => row.direction === 'output').length > count)
    const outputs = records.filter(row => row.direction === 'output').map(row => row.content as {type?: string; response?: {content: string}})
    const text = outputs.findLast(row => row.type === 'response.completed')?.response?.content
    assert.ok(text && text.startsWith('Observed resources: '))
    const result = JSON.parse(text.slice('Observed resources: '.length))
    const row = result.components.values['$.machine.software.components'].items[0]
    const connection = row.details[0].value.connections.find((item: {id: string}) => item.id === 'resource')
    const expected = ['before', 'disconnected'].includes(phase) ? 'disconnected' : 'ready'
    assert.equal(connection.authorization.status, expected)
    assert.equal(connection.state, expected === 'ready' ? 'ready' : 'unavailable', 'Component activation owns connection state; metadata reads do not dispatch provider work')
    const permission = result.tools.values['$.machine.tools'].items[0].permission
    assert.equal(permission, 'not-granted')
    const execution = await session.api.inspect(id, session.signal)
    assert.ok(execution.calls.every(call => call.target?.id === "machine.catalog.read"))
    assert.equal(execution.outcome, null)
    await session.expect(session.page.getByText(text, {exact: true})).toBeVisible()
    // Original Tool outcomes remain in history.bundle. The explicit public
    // projection avoids treating the OAuth observation's "authorization" field
    // as a credential header in the evaluator's general JSON redactor.
    await session.evidence.json('resource-discovery/' + phase, {execution: id, component: row.id,
      connection: {id: connection.id, state: connection.state, transport: connection.transport},
      grant: connection.authorization, permission, calls: execution.calls.map(call => ({id: call.id, target: call.target}))})
    await session.evidence.save('resource-discovery/' + phase + '.png', await session.page.screenshot(), 'image/png')
    phases.push({phase, execution: id, status: connection.authorization.status, permission})
  }})
  await session.evidence.json('resource-discovery/result', {phases, paidCalls: 0, providerDispatches: 0})
}
