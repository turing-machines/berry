import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {scenario} from '../scenario.ts'
import {PublicHttp} from '../../adapters/http/client.ts'
import {ResendMailbox} from '../../adapters/mail/resend.ts'
import {isObject} from '../../utils/object.ts'

export default scenario({id: 'resend-receiving', version: '1', boundary: 'api', modelMode: 'none', timeoutMs: 60000,
  description: 'Read one explicitly selected synthetic letter through a real Resend webhook event, then reopen and verify its coverage boundary. Sends no mail and changes no provider settings.',
  evidenceBytes: 4194304,
  async run(context) {
    const {address, webhook, event, email, textSha256} = context.input
    for (const value of [address, webhook, event, email, textSha256]) assert.equal(typeof value, 'string')
    const key = process.env.RESEND_API_KEY
    if (!key) throw new Error('RESEND_API_KEY is required for this explicitly selected read-only provider witness')
    const http = new PublicHttp()
    const secrets = {revision: 'selected-mail-key', async read(signal: AbortSignal) {signal.throwIfAborted(); return key}}
    const requests: {path: string; status: number}[] = []
    const access = {async read(...args: Parameters<PublicHttp['read']>) {
      assert.equal(args[3]?.method ?? 'GET', 'GET', 'The witness never sends or changes provider state')
      const response = await http.read(...args)
      requests.push({path: new URL(args[0]).pathname, status: response.status})
      return response
    }}
    context.collect('requests', () => context.evidence.json('requests', requests))
    const configuration = {id: 'witness', address: address as string, secret: 'MAIL', webhook: webhook as string}
    const original = new ResendMailbox(configuration, secrets, access)
    const first = await original.scan(undefined, context.signal)
    assert.ok(first.ids.includes(event as string))
    const content = await original.read(event as string, context.signal)
    assert.ok(isObject(content) && typeof content.text === 'string')
    await context.evidence.json('letter', content)
    assert.equal(content.id, email)
    assert.equal(content.receivedFor, address)
    assert.equal(createHash('sha256').update(content.text.trimEnd()).digest('hex'), textSha256)
    const reopened = new ResendMailbox(configuration, secrets, access)
    assert.equal(reopened.id, original.id)
    const next = await reopened.scan(first.cursor ?? undefined, context.signal)
    assert.ok(!next.ids.includes(event as string), 'Reopening does not rediscover the covered letter')
    const before = requests.length
    const foreign = new ResendMailbox({...configuration, address: 'not-the-recipient@example.invalid'}, secrets, access)
    assert.equal(await foreign.read(event as string, context.signal), null)
    assert.ok(requests.slice(before).every(item => !item.path.startsWith('/emails/')), 'A different recipient cannot fetch message content')
    await context.evidence.json('result', {first, next, email, address, textSha256, sameScope: true, foreignRefused: true})
  },
  graders: [{id: 'receiving-and-coverage', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result'), content = await evidence.json<any>('letter')
    const requests = await evidence.json<{path: string; status: number}[]>('requests')
    const valid = content.id === result.email && content.receivedFor === result.address
      && createHash('sha256').update(content.text.trimEnd()).digest('hex') === result.textSha256
      && result.sameScope && result.foreignRefused && !result.next.ids.includes(content.event)
      && requests.every(item => item.status === 200)
    return {status: valid ? 'pass' : 'fail', explanation: 'The selected original letter matches independent content evidence, survives resource reopening and is unavailable to another recipient. This read-only witness does not prove sending, every Resend account or long-term upstream retention.', evidence: ['result', 'letter', 'requests']}
  }}],
})
