import {history} from '../../tests/fixtures/client-navigation.ts'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {buildComposition} from '../../native/build.ts'
import type {Json} from '../../machine/memory/value.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const tools = ["machine.notification.publish", "machine.service.start", "machine.service.connect", "machine.service.write", "machine.service.stop"]
  const source = `---
name: witness
description: Exercise literal host contracts without inference.
language: javascript
port: {input: true, output: true, limits: {messages: 128, bytes: 1048576, pending: 32}}
tools: [machine.notification.publish, machine.service.start, machine.service.connect, machine.service.write, machine.service.stop]
---
export default async function(input, tools) {
  if(input.action === 'notice') return tools["machine.notification.publish"]({title:'Exact reminder',text:'Review the retained report.'})
  if(input.action === 'start') return tools["machine.service.start"](input.configuration)
  if(input.action === 'write') {
    const connection = await tools["machine.service.connect"]({id:input.id})
    return tools["machine.service.write"]({connection:connection.connection,chars:input.chars})
  }
  return tools["machine.service.stop"]({id:input.id})
}`
  const content = await session.api.admit(buildComposition([{path: 'witness.md', content: source}], 'witness', [], tools), session.signal)
  const preparation = await session.api.prepare(content, tools, session.signal)
  let sequence = 0
  const invoke = async (input: Json) => {
    const {executionId: execution} = await session.api.invoke(preparation.root, 'witness', 'host-witness-' + ++sequence, session.signal, input)
    const result = await session.wait(() => session.api.inspect(execution, session.signal), value => value.outcome !== null)
    assert.equal(result.outcome!.status, 'completed', JSON.stringify(result.outcome))
    return result.outcome!.content as any
  }
  const receipt = await invoke({action: 'notice'})
  await session.page.getByRole('button', {name: 'Notifications', exact: true}).click()
  await session.expect(session.page.getByText('Review the retained report.', {exact: true})).toBeVisible()
  const notice = await session.wait(() => session.api.resource('notifications', session.signal) as Promise<any>, feed => feed.items[0]?.presentation === 'claimed')
  await session.evidence.json('notice', notice)
  await session.page.getByRole('button', {name: 'Close notifications', exact: true}).click()
  const script = `require('fs').appendFileSync('launches.txt','once\\n'); if(!process.stdin.isTTY) throw Error('ConPTY required'); process.stdin.setRawMode(true); process.stdout.write('\\x1b[2J\\x1b[3;5HREADY '); process.stdin.on('data',bytes=>process.stdout.write(bytes)); setInterval(()=>{},1000)`
  const service = await invoke({action: 'start', configuration: {name: 'Witness terminal', command: process.execPath, args: ['-e', script], terminal: {cols: 100, rows: 30}}})
  const services = () => session.api.resource('services', session.signal) as Promise<any>
  const contains = (items: any, text: string) => items.items.find((item: any) => item.id === service.id)?.observation?.screen?.lines.join('\n').includes(text)
  await session.wait(services, items => contains(items, 'READY'))
  await invoke({action: 'write', id: service.id, chars: 'AGENT_MARK '})
  await history(session.page)
  await session.page.getByRole('button', {name: 'Tools', exact: true}).click()
  await session.page.getByRole('button', {name: 'Open Witness terminal', exact: true}).click()
  const frame = session.page.frameLocator('iframe[title="Witness terminal"]')
  await session.expect(frame.getByText('Shared terminal', {exact: true})).toBeVisible()
  await frame.getByRole('button', {name: 'Take control', exact: true}).click()
  await session.expect(frame.getByRole('button', {name: 'Release control', exact: true})).toBeEnabled()
  await frame.locator('.xterm-helper-textarea').pressSequentially('HUMAN_MARK ', {delay: 20})
  const terminal = await session.wait(services, items => contains(items, 'AGENT_MARK HUMAN_MARK'))
  await session.evidence.json('terminal', terminal)
  const terminalURL = terminal.items.find((item: any) => item.id === service.id).observation.url
  const command = (input: unknown) => fetch(terminalURL + 'api/resource', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(input)})
  assert.equal((await command({operation: 'claim', client: 'second-observer'})).status, 409)
  await frame.getByRole('button', {name: 'Release control', exact: true}).click()
  const held = await session.wait(async () => {
    const response = await command({operation: 'claim', client: 'second-observer'})
    return response.ok ? await response.json() : null
  }, Boolean)
  assert.ok(held && typeof held === 'object' && 'token' in held && typeof held.token === 'string')
  const input = {operation: 'write', token: held.token, sequence: 1, chars: 'ONCE_MARK '}
  assert.equal((await command(input)).status, 200)
  assert.equal((await command(input)).status, 409)
  assert.equal((await command({operation: 'resize', token: held.token, sequence: 2, cols: 120, rows: 40})).status, 200)
  assert.equal((await command({operation: 'release', token: held.token})).status, 200)
  assert.equal((await command({...input, sequence: 3})).status, 409)
  await session.page.getByRole('button', {name: 'Close view', exact: true}).click()
  await invoke({action: 'write', id: service.id, chars: 'AFTER_VIEW_CLOSE '})
  const detached = await session.wait(services, items => contains(items, 'AFTER_VIEW_CLOSE'))
  const screen = detached.items.find((item: any) => item.id === service.id).observation.screen
  assert.equal(screen.cols, 120); assert.equal(screen.rows, 40)
  assert.equal(screen.lines.join('\n').match(/ONCE_MARK/g)?.length, 1)
  await session.evidence.json('detached', detached)
  const endpoint = JSON.parse(await readFile(join(session.profile, 'machine/connection.json'), 'utf8'))
  process.kill(endpoint.pid, 'SIGKILL')
  await session.wait(async () => {try {process.kill(endpoint.pid, 0); return false} catch {return true}}, Boolean)
  await session.page.evaluate('window.berry.connection()')
  await session.attachLocal()
  const recovered = await session.wait(services, items => items.items.find((item: any) => item.id === service.id)?.status === 'running' && contains(items, 'AGENT_MARK HUMAN_MARK'))
  await invoke({action: 'write', id: service.id, chars: 'AFTER_RESTART'})
  await session.wait(services, items => contains(items, 'AFTER_RESTART'))
  const retained = await session.api.resource('notifications', session.signal) as any
  assert.equal(retained.items[0].id, receipt.id)
  assert.equal(retained.items[0].presentation, 'claimed')
  const launches = await readFile(join(session.workspace, 'launches.txt'), 'utf8')
  await invoke({action: 'stop', id: service.id})
  let assistantCalls = 0
  for (const opened of await session.api.sessions(session.signal)) if (opened.name === 'assistant')
    assistantCalls += (await session.api.inspect(opened.executionId, session.signal)).calls.length
  await session.evidence.json('recovered', recovered)
  await session.evidence.json('result', {noticeRetained: true, sharedScreen: true, recovered: true, launches, assistantCalls,
    exclusiveInput: true, noReplay: true, detachedAlive: true})
}
