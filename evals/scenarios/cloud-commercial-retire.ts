import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'

export default scenario({id: 'cloud-commercial-retire', version: '1', boundary: 'api', modelMode: 'none', timeoutMs: 120000,
  evidenceBytes: 1048576,
  description: 'Stop only the named disposable acceptance account machine through its public owner; retain data, subscription and usage.',
  async run(context) {
    const {email, accountId, machineId} = context.input, origin = 'https://billing.stage.strawberry.ai'
    assert.ok(typeof email === 'string' && /^delivered\+berry-commercial-[a-f0-9-]+@resend\.dev$/.test(email))
    for (const id of [accountId, machineId]) assert.ok(typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
    const password = process.env.BERRY_CLOUD_ACCEPTANCE_PASSWORD; assert.ok(password)
    const login = await fetch(origin + '/api/auth/sign-in/email', {method: 'POST', redirect: 'error', signal: context.signal,
      headers: {origin, 'content-type': 'application/json'}, body: JSON.stringify({email, password})})
    assert.equal(login.status, 200)
    const token = login.headers.get('set-auth-token'); assert.ok(token); await login.body?.cancel()
    context.defer('original-test-session', async () => {
      const logout = await fetch(origin + '/api/auth/sign-out', {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: {origin, authorization: 'Bearer ' + token, 'content-type': 'application/json'}, body: '{}'})
      assert.equal(logout.status, 200); await logout.body?.cancel()
    })
    const request = async (path: string, body?: unknown) => {
      const response = await fetch(origin + path, {method: body === undefined ? 'GET' : 'PUT', redirect: 'error', signal: context.signal,
        headers: {origin, authorization: 'Bearer ' + token, ...(body === undefined ? {} : {'content-type': 'application/json'})},
        ...(body === undefined ? {} : {body: JSON.stringify(body)})})
      assert.equal(response.status, body === undefined ? 200 : 202, path); return response.json()
    }
    const before = await request('/api/account'); assert.equal(before.account.id, accountId)
    const path = '/api/hosted-machines/' + machineId, machine = await request(path)
    assert.equal(machine.accountId, accountId); assert.equal(machine.id, machineId); assert.equal(machine.kind, 'hosted')
    if (machine.desired !== 'stopped') await request(path + '/desired', {expectedRevision: machine.revision, desired: 'stopped'})
    let current
    do {current = await request(path); if (current.hosting.observed) await delay(1000, undefined, {signal: context.signal})}
    while (current.hosting.observed)
    assert.equal(current.desired, 'stopped')
    assert.deepEqual((await request('/api/account')).quotas, before.quotas)
    await context.evidence.json('result', {accountId, machineId, desired: current.desired, allocationReleased: true, allowancesUnchanged: true})
  },
  graders: [{id: 'released-without-deletion', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{allocationReleased: boolean; allowancesUnchanged: boolean}>('result')
    return {status: result.allocationReleased && result.allowancesUnchanged ? 'pass' : 'fail',
      explanation: 'The named test machine stopped through its original account; no data deletion or allowance change.', evidence: ['result']}
  }}],
})
