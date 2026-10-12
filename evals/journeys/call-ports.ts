import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {buildComposition} from '../../native/build.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const permissions = ["machine.call.read", "machine.call.send"]
  const source = `---
name: interact
description: Verify owned child Port IO in the isolated packaged machine.
language: javascript
tools:
  - producer:
      async: true
  - machine.call.read
  - machine.call.send
---
export default async function(input, tools, context) {
  const work = tools.producer({});
  const receipt = await context.receipt(work);
  const first = await tools["machine.call.read"]({call:receipt.callId,wait:1000});
  const sent = await tools["machine.call.send"]({call:receipt.callId,content:{finish:true}});
  const result = await work;
  const last = await tools["machine.call.read"]({call:receipt.callId,after:first.cursor});
  return {receipt,first,sent,result,last};
}`
  const producer = `---
name: producer
description: An independent interactive program; no microphone or model is used.
language: javascript
port:
  input: true
  output: true
  limits: {messages: 8, bytes: 4096, pending: 1}
---
export default async function(input, tools, context) {
  context.emit({original:'retained-before-completion'});
  const message = await context.receive();
  if (message.content.finish !== true) throw new Error('Unexpected input');
  return {observed:message.content};
}`
  const content = buildComposition([{path: 'interact.md', content: source}, {path: 'producer.md', content: producer}], 'interact', [], permissions)
  const root = await session.api.admit(content, session.signal)
  const prepared = await session.api.prepare(root, permissions, session.signal)
  const execution = await session.api.invoke(prepared.root, 'interact', 'owned-call-witness', session.signal, {})
  const completed = await session.wait(() => session.api.inspect(execution, session.signal), view => view.outcome !== null)
  assert.equal(completed.outcome!.status, 'completed', JSON.stringify(completed.outcome))
  const value = completed.outcome!.content as any
  assert.deepEqual(value.first.records[0].content, {original: 'retained-before-completion'})
  assert.equal(value.first.outcome, null); assert.equal(value.sent.accepted, true)
  assert.deepEqual(value.result, {observed: {finish: true}})
  assert.equal(value.last.outcome.status, 'completed')
  const port = await session.api.read(value.receipt.executionId, 0, session.signal)
  assert.equal(port.records.filter(record => record.direction === 'input').length, 1)
  await session.evidence.json('completed', completed)
  await session.evidence.json('port', port)
  await session.close(); await session.launch(); await session.attachLocal()
  await session.evidence.json('restored', await session.api.inspect(execution, session.signal))
  await session.evidence.json('restored-port', await session.api.read(value.receipt.executionId, 0, session.signal))
}
