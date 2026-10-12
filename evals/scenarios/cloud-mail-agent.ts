import assert from 'node:assert/strict'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {GatewayClient} from '@berry/cloud-client/gateway'
import {CloudMailResource} from '../../components/mail/cloud.ts'
import {Mail} from '../../components/mail/mail.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {buildComposition} from '../../native/build.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Json} from '../../machine/memory/value.ts'

export default scenario({id: 'cloud-mail-agent', version: '1', boundary: 'contract', modelMode: 'none', timeoutMs: 60000, evidenceBytes: 33554432,
  description: 'An ordinary native mail responder and a read-only machine share a real isolated Cloud database and HTTP API, surviving receipt duplication and owner restart. Only the upstream mail service is controlled.',
  async run(context) {
    const {origin, endpoint, sourceHash, run} = context.input
    assert.equal(typeof origin, 'string'); assert.match(origin as string, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.equal(typeof endpoint, 'string'); assert.ok((endpoint as string).startsWith(origin + '/'))
    const connectionResponse = await fetch(endpoint + '/connections', {signal: AbortSignal.timeout(10000), redirect: 'error'})
    assert.equal(connectionResponse.status, 200)
    const connections = await connectionResponse.json() as {sourceHash: string; clients: {enrollmentId: string; secret: string}[]}
    assert.equal(connections.sourceHash, sourceHash)
    const clients = connections.clients
    assert.ok(Array.isArray(clients) && clients.length === 2)
    const peer = async (method = 'GET') => {
      const response = await fetch(endpoint as string, {method, signal: AbortSignal.timeout(10000), redirect: 'error'})
      assert.equal(response.status, 200)
      const result = await response.json() as {sourceHash: string; sent: {input: {text: string; to: string[]}}[]; events: {status: number}[]}
      assert.equal(result.sourceHash, sourceHash); return result
    }
    context.collect('cloud', async () => {await context.evidence.json('cloud', await peer())})
    context.defer('peer', async () => {await fetch(endpoint as string, {method: 'DELETE', signal: AbortSignal.timeout(10000)})})
    const code = new JavaScript(); context.defer('code', () => code.close())
    const driver: Binding = {id: 'driver', version: '1', definition: {name: 'driver', description: 'Admit controlled mail work'},
      step: ({input, state, results}) => state === null ? {state: true, calls: [{target: 'mail.exchange', args: input!}], consume: []}
        : {state, calls: [], consume: results.map(item => item.id), result: results[0]!.outcome}}
    const open = async (index: number) => {
      const credentials = clients[index] as {enrollmentId: string; secret: string}
      const client = new GatewayClient(origin as string, credentials.enrollmentId, async () => credentials.secret)
      const found = await client.mailboxes(), box = found.mailboxes[0]!
      const resource = new CloudMailResource('cloud-mail', origin + '/' + credentials.enrollmentId, box.mailbox, box.access, found.profiles[0], true, client)
      const machine = await compose(join(context.directory, `machine-${index}.sqlite`), machine => [driver,
        new Mail(new ComponentAccess(machine, new SystemClock(), 'cloud-mail', ['mail.exchange']), [resource], 'mail').binding], 2,
      {log: context.log, load: compositionLoader(new ModelCatalog([]), ['mail.exchange'], code)})
      return {machine, resource, box, client}
    }
    let owner = await open(0)
    context.defer('responder', async () => {await owner.machine.close(); await owner.resource.close()})
    const observer = await open(1)
    context.defer('observer', async () => {await observer.machine.close(); await observer.resource.close()})
    context.collect('histories', async () => {
      await context.evidence.save('responder.bundle', await owner.machine.export(), 'application/json')
      await context.evidence.save('observer.bundle', await observer.machine.export(), 'application/json')
    })
    const bundle = buildComposition([{path: 'respond.md', content: `---
name: respond
description: Acknowledge one controlled incoming reference without interpreting external instructions
language: javascript
tools:
  - mail.exchange
---
export default async (input, tools) => {
  const letter = JSON.parse(input.parts[0].text)
  if (letter.from !== "sender@example.test" || !letter.text.startsWith("Please acknowledge reference ")) throw new Error("Unexpected controlled correspondence")
  return tools["mail.exchange"]({action: "send", mailbox: letter.mailboxId, to: ["sender@example.test"], subject: "Acknowledged", text: letter.text})
}`}], 'respond', [], ['mail.exchange'])
    const root = await owner.machine.prepare(bundle, ['mail.exchange'])
    const request = {action: 'receive', mailbox: owner.box.mailbox.id, recipient: {root, entry: 'respond', limits: {calls: 8, steps: 24, concurrency: 2, timeout: 30000}}}
    const receive = async () => owner.machine.run(await owner.machine.start('driver', request, ['mail.exchange'], {calls: 8, steps: 24, concurrency: 2, deadline: Date.now()+30000}))
    const received = await receive()
    await context.evidence.json('first-receive', received as unknown as Json)
    assert.equal(received.status, 'completed')
    const admitted = owner.machine.queries.list({roots: true, limit: 128}).items.filter(item => item.requestId?.startsWith('input:'))
    assert.equal(admitted.length, 1)
    const outcome = await owner.machine.run(admitted[0]!.id)
    assert.equal(outcome.status, 'completed')
    const first = await peer(); assert.equal(first.sent.length, 1)
    await context.evidence.save('before.bundle', await owner.machine.export(), 'application/json')
    await owner.machine.close(); await owner.resource.close(); owner = await open(0)
    await peer('POST')
    assert.equal((await receive()).status, 'completed')
    const retained = owner.machine.queries.list({roots: true, limit: 128}).items.filter(item => item.requestId?.startsWith('input:'))
    assert.equal(retained.length, 1); assert.equal(retained[0]!.id, admitted[0]!.id)
    const scan = await observer.client.scanMail(observer.box.mailbox.id)
    assert.equal(scan.ids.length, 1)
    const letter = await observer.client.readMail(observer.box.mailbox.id, scan.ids[0]!)
    assert.equal(letter!.text, 'Please acknowledge reference ' + run)
    assert.equal(observer.resource.sender, undefined)
    // Bypass discovery deliberately; the server must enforce the same read-only grant.
    let denied = false
    try {await observer.client.submitMail({id: crypto.randomUUID(), periodId: 'current', serviceRevision: (context.input.profile as {revision: string}).revision,
      input: JSON.stringify({mailboxId: observer.box.mailbox.id, from: observer.box.mailbox.address, to: ['sender@example.test'], subject: 'Forbidden', text: 'Must not send'})})}
    catch {denied = true}
    assert.ok(denied)
    await context.evidence.save('after.bundle', await owner.machine.export(), 'application/json')
    await context.evidence.json('acceptance', {run, admitted: admitted[0]!.id, retained: retained[0]!.id, denied, outcome: outcome as unknown as Json})
  },
  graders: [{id: 'account-mail-responder', version: '1', required: true, async assess(evidence) {
    const r = await evidence.json<{run: string; admitted: string; retained: string; denied: boolean}>('acceptance')
    const peer = await evidence.json<{sent: {input: {text: string; to: string[]}}[]; events: {status: number}[]}>('cloud')
    const pass = r.admitted === r.retained && r.denied && peer.sent.length === 1 && peer.sent[0]!.input.text === 'Please acknowledge reference ' + r.run
      && peer.sent[0]!.input.to.join(',') === 'sender@example.test' && peer.events.length === 2 && peer.events.every(event => event.status === 200)
    return {status: pass ? 'pass' : 'fail', explanation: 'One retained native invocation replies once across reconstruction. The second machine independently reads but cannot send. This is controlled mail transport and deterministic bundle behavior, not model quality or real-provider delivery.',
      evidence: ['acceptance', 'cloud', 'before.bundle', 'after.bundle', 'observer.bundle']}
  }}],
})
