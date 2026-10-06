import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {scenario} from '../scenario.ts'
import {PublicHttp} from '../../adapters/http/client.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {ResendMailResource} from '../../components/mail/resend.ts'
import type {SecretResolver} from '../../machine/secrets.ts'

export default scenario({id: 'resend-receiving', version: '1', boundary: 'api', modelMode: 'none', timeoutMs: 60000,
  description: 'Read one explicitly selected synthetic letter through a real Resend webhook event, then reopen and verify its coverage boundary. Sends no mail and changes no provider settings.',
  evidenceBytes: 4194304,
  async run(context) {
    const {address, webhook, event, email, textSha256} = context.input
    for (const value of [address, webhook, event, email, textSha256]) assert.equal(typeof value, 'string')
    const key = process.env.RESEND_API_KEY
    if (!key) throw new Error('RESEND_API_KEY is required for this explicitly selected read-only provider witness')
    const workspace = new Workspace(context.workspace), http = new PublicHttp()
    context.defer('workspace', () => workspace.close())
    const secrets: SecretResolver = {version: 'isolated-mail-custody', async use(name, destination) {
      assert.equal(name, 'MAIL'); assert.equal(destination, 'mail:https://api.resend.com')
      return {value: key, version: 'selected-mail-key'}
    }}
    const requests: {path: string; status: number}[] = []
    const access = {async read(...args: Parameters<PublicHttp['read']>) {
      assert.equal(args[3]?.method ?? 'GET', 'GET', 'The witness never sends or changes provider state')
      const response = await http.read(...args)
      requests.push({path: new URL(args[0]).pathname, status: response.status})
      return response
    }}
    context.collect('requests', () => context.evidence.json('requests', requests))
    const configuration = {id: 'witness', provider: 'resend', address: address as string, secret: 'MAIL', webhook: webhook as string}
    const selected = await secrets.use('MAIL', 'mail:https://api.resend.com')
    const original = new ResendMailResource('mail', configuration, selected, secrets, workspace, access)
    context.defer('original resource', () => original.close())
    const first = await original.scan(undefined, context.signal)
    assert.ok(first.ids.includes(event as string))
    const content = await original.read(event as string, context.signal)
    assert.ok(content)
    await context.evidence.json('letter', content)
    const received = JSON.parse((content.parts[0] as {text: string}).text)
    assert.equal(received.mail.id, email)
    assert.equal(received.origin.envelopeRecipient, address)
    assert.equal(createHash('sha256').update(received.mail.text.trimEnd()).digest('hex'), textSha256)
    await original.close()
    const reopened = new ResendMailResource('mail', configuration, selected, secrets, workspace, access)
    context.defer('reopened resource', () => reopened.close())
    assert.equal(reopened.cursorScope, original.cursorScope)
    const next = await reopened.scan(first.cursor ?? undefined, context.signal)
    assert.ok(!next.ids.includes(event as string), 'Reopening does not rediscover the covered letter')
    const before = requests.length
    const foreign = new ResendMailResource('mail', {...configuration, address: 'not-the-recipient@example.invalid'}, selected, secrets, workspace, access)
    context.defer('unaddressed resource', () => foreign.close())
    assert.equal(await foreign.read(event as string, context.signal), undefined)
    assert.ok(requests.slice(before).every(item => !item.path.startsWith('/emails/')), 'A different recipient cannot fetch message content')
    await context.evidence.json('result', {first, next, email, address, textSha256, sameScope: true, foreignRefused: true})
  },
  graders: [{id: 'receiving-and-coverage', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result'), content = await evidence.json<any>('letter')
    const letter = JSON.parse(content.parts[0].text)
    const requests = await evidence.json<{path: string; status: number}[]>('requests')
    const valid = letter.mail.id === result.email && letter.origin.envelopeRecipient === result.address
      && createHash('sha256').update(letter.mail.text.trimEnd()).digest('hex') === result.textSha256
      && result.sameScope && result.foreignRefused && !result.next.ids.includes(letter.origin.event)
      && requests.every(item => item.status === 200)
    return {status: valid ? 'pass' : 'fail', explanation: 'The selected original letter matches independent content evidence, survives resource reopening and is unavailable to another recipient. This read-only witness does not prove sending, every Resend account or long-term upstream retention.', evidence: ['result', 'letter', 'requests']}
  }}],
})
