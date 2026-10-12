import assert from 'node:assert/strict'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {ResendMailResource} from '../../components/mail/resend.ts'
import {Mail} from '../../components/mail/mail.ts'
import {SecretVault} from '../../tests/fixtures/secrets.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {buildComposition} from '../../native/build.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Json} from '../../machine/memory/value.ts'

export default scenario({id: 'mail-admission', version: '2', boundary: 'contract', modelMode: 'controlled', timeoutMs: 60000, evidenceBytes: 33554432,
  description: 'Real mail adapter and native admission retain incoming correspondence through lost acknowledgement; uncertain outgoing submission is never retried. Provider HTTP is controlled and no real mail is sent.',
  async run(context) {
    const workspace = new Workspace(context.workspace), code = new JavaScript(), vault = new SecretVault(join(context.directory, 'vault'))
    context.defer('workspace', () => workspace.close()); context.defer('code', () => code.close())
    await vault.set('MAIL', 'controlled-mail-fixture', ['mail:https://api.resend.com'])
    let reads = 0, sends = 0, body = 'Original correspondence', uncertain = false
    const requests: unknown[] = []
    const provider = new ResendMailResource('mail', {id: 'personal', provider: 'resend', address: 'machine@example.invalid', secret: 'MAIL',
      webhook: '11111111-1111-4111-8111-111111111111'},
      await vault.use('MAIL', 'mail:https://api.resend.com'), vault, workspace, {read: async (url, _, __, options = {}) => {
      requests.push({url, body: options.body ?? null})
      if (url.endsWith('/emails')) {sends++; if (uncertain) throw new Error('Connection lost after submission'); return {url, status: 200, headers: {}, bytes: Buffer.from('{"id":"sent-1"}')}}
      const value = url.includes('?limit=') ? {data: [{id: 'event-1'}], has_more: false}
        : url.endsWith('/events/event-1') ? {id: 'event-1', type: 'email.received', payload: {type: 'email.received',
          data: {email_id: 'received-1', to: ['machine@example.invalid']}}}
        : (reads++, {id: 'received-1', to: ['header-only@example.invalid'], from: 'sender@example.invalid', subject: 'Retained evidence', text: body, attachments: []})
      return {url, status: 200, headers: {}, bytes: Buffer.from(JSON.stringify(value))}
    }})
    context.defer('mail resource', () => provider.close())
    const driver: Binding = {id: 'driver', version: '1', definition: {name: 'driver', description: 'Controlled mail admission'},
      step: ({input, state, results}) => state === null ? {state: true, calls: [{target: 'mail.exchange', args: input!}], consume: []}
        : {state, calls: [], consume: results.map(item => item.id), result: results[0]!.outcome}}
    const machine = await compose(join(context.directory, 'machine.sqlite'), machine => [driver,
      new Mail(new ComponentAccess(machine, new SystemClock(), 'mail', ['mail.exchange']), [provider]).binding], 1,
    {log: context.log, load: compositionLoader(new ModelCatalog([]), ['mail.exchange'], code)})
    context.defer('machine', () => machine.close())
    context.collect('history', async () => {
      await context.evidence.save('history.bundle', await machine.export(), 'application/json')
      await context.evidence.json('provider-requests', requests)
    })
    const root = await machine.prepare(buildComposition([{path: 'receiver.md', content: '---\nname: receiver\ndescription: Retain incoming correspondence\nlanguage: javascript\n---\nexport default input => input'}], 'receiver'), [])
    const request = {action: 'receive', mailbox: 'personal', recipient: {root, entry: 'receiver', limits: {calls: 0, steps: 8, concurrency: 1, timeout: 10000}}}
    const invoke = async (input: Json) => machine.run(await machine.start('driver', input, ['mail.exchange'], {calls: 8, steps: 24, concurrency: 1, deadline: Date.now() + 10000}))
    const original = machine.invoke.bind(machine)
    let admissions = 0, lose = true
    machine.invoke = async (...args) => {const id = await original(...args); admissions++; if (lose) {lose = false; throw new Error('Lost acknowledgement')} return id}
    assert.equal((await invoke(request)).status, 'unknown')
    body = 'Changed provider response must not replace the original'
    assert.equal((await invoke(request)).status, 'completed')
    assert.equal((await invoke(request)).status, 'completed')
    assert.equal(reads, 1); assert.equal(admissions, 2)
    const received = machine.queries.list({roots: true, limit: 128}).items.filter(item => item.requestId?.startsWith('input:'))
    assert.equal(received.length, 1)
    assert.match(JSON.stringify(await machine.value(received[0]!.input!)), /Original correspondence/)
    uncertain = true
    assert.equal((await invoke({action: 'send', mailbox: 'personal', to: ['recipient@example.invalid'], subject: 'Controlled uncertainty', text: 'Exact original'})).status, 'unknown')
    assert.equal(sends, 1)
    await vault.remove('MAIL')
    const refusal = await invoke({action: 'send', mailbox: 'personal', to: ['recipient@example.invalid'], subject: 'Removed credential', text: 'Refuse before dispatch'})
    assert.notEqual(refusal.status, 'completed'); assert.equal(sends, 1)
    await context.evidence.json('acceptance', {passed: true, reads, sends, admissions, received, refusal})
  },
  graders: [{id: 'mail-identity-and-custody', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; reads: number; sends: number}>('acceptance')
    return {status: result.passed && result.reads === 1 && result.sends === 1 ? 'pass' : 'fail', explanation: 'Original input survives uncertain acknowledgement; one uncertain send and credential removal retain their true boundaries. Real delivery is outside this controlled transport witness.', evidence: ['acceptance', 'provider-requests', 'history.bundle']}
  }}],
})
