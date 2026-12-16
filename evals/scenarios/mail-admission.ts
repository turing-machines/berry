import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {ResendMailbox} from '../../adapters/mail/resend.ts'
import {mailFacilities} from '../../adapters/mail/facilities.ts'
import {SecretVault} from '../../adapters/secrets/vault.ts'
import {SQLiteStore} from '../../adapters/storage/sqlite.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {History} from '../../runtime/history/history.ts'
import {State} from '../../runtime/history/state.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {Client} from '../../runtime/control/client.ts'
import type {InvocationContext} from '../../runtime/control/executor.ts'
import {Runtime} from '../../runtime/runtime.ts'

export default scenario({id: 'mail-admission', version: '1', boundary: 'contract', modelMode: 'controlled', timeoutMs: 60000, evidenceBytes: 33554432,
  description: 'Receive a Resend message into its granted durable session, recover a lost input acknowledgment and check revoked sending authority.',
  async run(context) {
    const vault = await SecretVault.load('mail', join(context.directory, 'vault'), {signal: context.signal})
    context.defer('credential custody', async () => vault.close())
    const destination = 'mail:https://api.resend.com'
    await vault.write((await vault.inspect()).revision, {action: 'create', name: 'MAIL',
      entry: {value: 'controlled-mail-fixture', uses: [destination], hint: ''}})
    const credential = await vault.read('MAIL')
    assert.ok(credential)
    let reads = 0, sends = 0, body = 'Original correspondence', uncertain = false
    const requests: unknown[] = []
    const provider = new ResendMailbox({id: 'personal', address: 'runtime@example.invalid', secret: 'MAIL',
      webhook: '11111111-1111-4111-8111-111111111111'},
      {revision: credential.version, async read(signal) {
        signal.throwIfAborted()
        const entry = await vault.read('MAIL')
        if (entry?.version !== credential.version || !entry.uses.includes(destination)) throw new Error('Original mail grant is unavailable')
        return entry.value
      }}, {read: async (url, _, __, options = {}) => {
      requests.push({url, body: options.body ?? null})
      if (url.endsWith('/emails')) {sends++; if (uncertain) throw new Error('Connection lost after submission'); return {url, status: 200, headers: {}, bytes: Buffer.from('{"id":"sent-1"}')}}
      const value = url.includes('?limit=') ? {data: [{id: 'event-1'}], has_more: false}
        : url.endsWith('/events/event-1') ? {id: 'event-1', type: 'email.received', payload: {type: 'email.received',
          data: {email_id: 'received-1', to: ['runtime@example.invalid']}}}
        : (reads++, {id: 'received-1', to: ['header-only@example.invalid'], from: 'sender@example.invalid', subject: 'Retained evidence', text: body, attachments: []})
      return {url, status: 200, headers: {}, bytes: Buffer.from(JSON.stringify(value))}
    }})
    const store = await SQLiteStore.open(join(context.directory, 'runtime.sqlite'), {entries: 128, valueBytes: 4 * 65536 + 8192, pending: 8, timeoutMs: 3000})
    const history = new History('mail', store, store.limits), state = new State(history, 'provider/mail')
    const mailbox = 'resend/' + provider.id
    let recipient = '', admissions = 0, client: Client
    const receipts: number[] = []
    const bindings = mailFacilities([{id: 'resend', selection: provider.identity, async list() {return [provider]}}], 65536,
      {async open(_call, selected) {
        assert.equal(selected, recipient)
        return {state, destination: {identity: recipient, async accept(message, request) {
          const receipt = await client.writeSessionInput(recipient, {value: message, requestId: request})
          receipts.push(receipt.revision)
          if (++admissions === 1) throw new Error('Input acknowledgment was lost')
          return receipt
        }}}
      }})
    const definitions = [...bindings.values(), {id: 'recipient', body: null, executor: {
      async execute(ctx: InvocationContext) {
        const item = await ctx.io.read()
        return {status: 'completed' as const, value: item.done ? null : item.value}
      }, async release() {}
    }}]
    const runtime = new Runtime({id: 'mail', identify: randomUUID, clock: new SystemClock(), history, bindings: definitions,
      limits: {sessions: 16, dispatches: 4, calls: 16, receipts: 64, cleanupMs: 1000, valueBytes: 65536, io: {messages: 8, bytes: 65536}}})
    const entries = definitions.map(def => def.id)
    client = runtime.connect({scope: 'account', entries, permissions: entries, deadline: context.deadline})
    context.defer('runtime', async () => {client.dispose(); await runtime.close(); await store.close()})
    const listening = await client.startSession({binding: 'recipient', input: null, requestId: 'inbox', persist: true}, undefined, {attach: true})
    recipient = listening.sessionId
    const invoke = async (kind: string, input: Value) => {
      const id = bindings.get(new Content({kind}, 1024).ref)!.id
      const started = await client.startSession({binding: id, input, requestId: randomUUID(), persist: true}, undefined, {attach: true})
      return (await started.attachment!.done).thread.call.outcome
    }
    const incoming = {mailbox, session: recipient}
    assert.notEqual((await invoke('mail.receive', incoming))?.status, 'completed')
    body = 'Changed provider response must not replace the original'
    assert.equal((await invoke('mail.receive', incoming))?.status, 'completed')
    assert.equal((await invoke('mail.receive', incoming))?.status, 'completed')
    assert.equal(reads, 1)
    assert.equal(admissions, 2)
    assert.equal(receipts[0], receipts[1])
    const received = (await listening.attachment!.done).thread.call.outcome
    assert.match(JSON.stringify(received?.value), /Original correspondence/)
    uncertain = true
    const outgoing = {mailbox, revision: provider.identity, to: ['recipient@example.invalid'], subject: 'Controlled uncertainty', text: 'Exact original'}
    assert.equal((await invoke('mail.send', outgoing))?.status, 'unknown')
    await vault.write((await vault.inspect()).revision, {action: 'remove', name: 'MAIL'})
    const refusal = await invoke('mail.send', outgoing)
    assert.equal(refusal?.status, 'failed')
    assert.equal(sends, 1)
    await context.evidence.json('provider-requests', requests)
    await context.evidence.json('acceptance', {passed: true, reads, sends, receipts, received, refusal})
  },
  graders: [{id: 'mail-identity-and-custody', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; reads: number; sends: number; receipts: number[]}>('acceptance')
    return {status: result.passed && result.reads === 1 && result.sends === 1 && result.receipts.length === 2 && result.receipts[0] === result.receipts[1] ? 'pass' : 'fail',
      explanation: 'Recovery observes the original durable input receipt. Removing its credential prevents a second provider submission.',
      evidence: ['acceptance', 'provider-requests']}
  }}],
})
