import assert from 'node:assert/strict'
import {hostedConnection} from '../../clients/shared/connection.ts'
import {scenario} from '../scenario.ts'

export default scenario({id: 'cloud-hosted-burst-live', version: '1', boundary: 'api', modelMode: 'none', timeoutMs: 60000,
  evidenceBytes: 1048576, description: 'One bounded burst of sixteen read-only requests on an owned retained test machine, without inference or command replay.',
  async run(context) {
    const {email, accountId, machineId} = context.input, origin = 'https://billing.stage.strawberry.ai'
    assert.ok(typeof email === 'string' && /^delivered\+berry-commercial-[a-f0-9-]+@resend\.dev$/.test(email))
    for (const id of [accountId, machineId]) assert.ok(typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
    const password = process.env.BERRY_CLOUD_ACCEPTANCE_PASSWORD; assert.ok(password)
    const login = await fetch(origin + '/api/auth/sign-in/email', {method: 'POST', redirect: 'error', signal: context.signal,
      headers: {origin, 'content-type': 'application/json'}, body: JSON.stringify({email, password})})
    assert.equal(login.status, 200)
    const token = login.headers.get('set-auth-token'); assert.ok(token); await login.body?.cancel()
    const request = async (path: string, body?: unknown) => {
      const response = await fetch(origin + '/api/' + path, {method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: context.signal,
        headers: {origin, authorization: 'Bearer ' + token, 'content-type': 'application/json'},
        ...(body === undefined ? {} : {body: JSON.stringify(body)})})
      assert.equal(response.status, 200); return response.json()
    }
    context.defer('observer-session', async () => {
      const response = await fetch(origin + '/api/auth/sign-out', {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: {origin, authorization: 'Bearer ' + token, 'content-type': 'application/json'}, body: '{}'})
      assert.equal(response.status, 200); await response.body?.cancel()
    })
    const before = await request('account'); assert.equal(before.account.id, accountId)
    const machine = await request('hosted-machines/' + machineId)
    assert.equal(machine.accountId, accountId); assert.equal(machine.desired, 'running')
    const connection = hostedConnection(await request('hosted-machines/' + machineId + '/access', {}),
      {origin, accountId: String(accountId), machineId: String(machineId)})
    const observations = await Promise.all(Array.from({length: 16}, async (_, index) => {
      const started = performance.now()
      try {
        const response = await fetch(connection.url + '/machine', {redirect: 'error', signal: context.signal,
          headers: {authorization: 'Bearer ' + connection.token}})
        const value = await response.json()
        return {index, status: response.status, durationMs: performance.now() - started,
          machineId: response.ok ? value.machineId : undefined,
          refusal: !response.ok && typeof value.error?.code === 'string' ? value.error.code : undefined}
      } catch {return {index, status: 0, durationMs: performance.now() - started}}
    }))
    assert.deepEqual((await request('account')).quotas, before.quotas)
    await context.evidence.json('result', {accountId, machineId, observations, requests: 16, retries: 0, inference: false, allowancesUnchanged: true})
    assert.ok(observations.every(value => value.status === 200), 'Retain the original burst; never replay refused requests')
    assert.equal(new Set(observations.map(value => 'machineId' in value ? value.machineId : undefined)).size, 1)
  },
  graders: [{id: 'original-burst', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{observations: {status: number}[]; allowancesUnchanged: boolean}>('result')
    return {status: result.observations.length === 16 && result.observations.every(value => value.status === 200) && result.allowancesUnchanged ? 'pass' : 'fail',
      explanation: 'One sixteen-read burst on the retained owned account; no inference, retries or allowance changes. Not a server capacity benchmark.', evidence: ['result']}
  }}],
})
