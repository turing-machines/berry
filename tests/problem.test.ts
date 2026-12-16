import {test} from 'node:test'
import assert from 'node:assert/strict'
import {unavailableMessage} from '../adapters/http/problem-body.ts'
import {HTTPError, refusal} from '../server/request.ts'
import {CapacityExhausted} from '../runtime/history/store.ts'
import {CommitRefused} from '../runtime/history/store.ts'
import {ObservationRefused} from '../runtime/control/observation-refused.ts'
import {RetainedBindingUnavailable} from '../runtime/linking/retained-binding-unavailable.ts'
import {SessionRefused} from '../runtime/control/session-refused.ts'
import {PermissionDenied} from '../runtime/permissions/permissions.ts'
import {ApiError, noticeText, presentProblem, reconnect, responseFailure, retryable, transportFailure} from '../adapters/http/problem.ts'

const requestId = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const answer = (failure: ReturnType<typeof refusal>, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(failure.body), {status: failure.status, headers: {'content-type': 'application/json', 'x-berry-request-id': requestId, ...headers}})

test('the runtime refusal a client reads is the one the runtime wrote, and nothing unexpected escapes it', async () => {
  const known = await responseFailure('runtime', answer(refusal(new HTTPError(409, 'Schedule changed; inspect its current version before updating'))))
  assert.deepEqual(known.problem, {domain: 'runtime', code: 'conflict', reason: 'CONFLICT', status: 409, requestId,
    message: 'Schedule changed; inspect its current version before updating'})
  const unexpected = await responseFailure('runtime', answer(refusal(new Error('private transport diagnostic at /srv/secret'))))
  assert.equal(unexpected.problem.reason, 'REJECTED')
  assert.equal(unexpected.problem.status, 409)
  assert.equal(presentProblem(unexpected.problem).reference, requestId)
  assert.doesNotMatch(noticeText(unexpected), /private|secret/)
  const bug = await responseFailure('runtime', answer(refusal(new Error('private runtime diagnostic'), 500)))
  assert.equal(bug.problem.code, 'internal')
  assert.equal(retryable(bug.problem), false)
  assert.match(noticeText(bug), /Check session history before retrying.*runtime log/)
  const restore = await responseFailure('runtime', answer(refusal(new RetainedBindingUnavailable('files.read', 'missing'), 500)))
  assert.equal(restore.problem.status, 409)
  assert.equal(restore.problem.reason, 'BINDING_UNAVAILABLE')
  assert.equal(retryable(restore.problem, {unclassified: true}), false)
  assert.match(noticeText(restore), /Cannot resume.*files\.read.*missing.*start a new session/)
  assert.equal(presentProblem(restore.problem).reference, requestId)
  const model = await responseFailure('runtime', answer(refusal(new RetainedBindingUnavailable('generate', 'model',
    {cause: new Error('private provider diagnostic')}), 500)))
  assert.match(noticeText(model), /generate.*provider connection/)
  assert.doesNotMatch(noticeText(model), /private/)
  assert.equal(presentProblem(bug.problem).reference, requestId)
  assert.doesNotMatch(JSON.stringify(bug.problem), /private|unavailable/)
  const stopped = await responseFailure('runtime', answer(refusal(new HTTPError(503, 'Runtime stopped after an uncertain operation'))))
  assert.equal(noticeText(stopped), `${unavailableMessage} Reference: ${requestId}`)
  const busy = await responseFailure('runtime', answer(refusal(new CapacityExhausted('Internal writer details'))))
  assert.equal(busy.problem.status, 503)
  assert.equal(busy.problem.message, unavailableMessage)
  assert.equal(retryable(busy.problem), true)
  const active = await responseFailure('runtime', answer(refusal(new SessionRefused('Session still has active obligations', 'SESSION_ACTIVE'))))
  assert.deepEqual(active.problem, {domain: 'runtime', code: 'conflict', reason: 'SESSION_ACTIVE', status: 409, requestId,
    message: 'Session still has active obligations'})
  const rawCommit = await responseFailure('runtime', answer(refusal(new CommitRefused('SQLite constraint detail'))))
  assert.equal(rawCommit.problem.reason, 'REJECTED')
  assert.equal(rawCommit.problem.status, 409)
  assert.doesNotMatch(rawCommit.problem.message ?? '', /SQLite/)
  const missing = await responseFailure('runtime', answer(refusal(new ObservationRefused('Session "abc]" was not found on this runtime.', 'SESSION_NOT_FOUND'))))
  assert.deepEqual(missing.problem, {domain: 'runtime', code: 'absent', reason: 'SESSION_NOT_FOUND', status: 404, requestId,
    message: 'Session "abc]" was not found on this runtime.'})
  const denied = await responseFailure('runtime', answer(refusal(new PermissionDenied('This thread has no published input'))))
  assert.deepEqual(denied.problem, {domain: 'runtime', code: 'authority', reason: 'AUTHORITY', status: 403, requestId,
    message: 'This thread has no published input'})
})

test('a response without a problem body is classified by its status alone', async () => {
  const limited = await responseFailure('runtime', new Response('<html>busy</html>', {status: 429, headers: {'retry-after': '3'}}))
  assert.deepEqual({...limited.problem, retryAfterMs: undefined}, {domain: 'runtime', code: 'capacity', reason: 'RATE_LIMITED', status: 429, retryAfterMs: undefined})
  assert.ok(limited.problem.retryAfterMs! > 2000 && limited.problem.retryAfterMs! <= 3000)
  assert.equal(retryable(limited.problem), true)
  const proxy = await responseFailure('runtime', new Response('Bad gateway', {status: 502}))
  assert.deepEqual([proxy.problem.code, retryable(proxy.problem), presentProblem(proxy.problem).text], ['unavailable', true, unavailableMessage])
})

test('connection explanations use observed evidence without treating a network hint as proof of Internet access', () => {
  for (const [code, expected] of [
    ['ECONNREFUSED', /Your Berry runtime is not accepting connections/],
    ['ENOTFOUND', /address could not be found/],
    ['EAI_AGAIN', /address could not be found/],
    ['ETIMEDOUT', /did not respond in time/],
    ['UND_ERR_HEADERS_TIMEOUT', /did not respond in time/],
    ['CERT_HAS_EXPIRED', /secure connection.*could not be verified/],
    ['ECONNRESET', /Check the network connection/],
  ] as const) {
    const error = new TypeError('private URL and credential', {cause: Object.assign(new Error('private body'), {code})})
    const failure = transportFailure(error, 'runtime', true)
    assert.equal(failure.message, noticeText(failure), 'SDK callers, CLI and views receive the same actionable diagnostic')
    assert.match(noticeText(failure), expected)
    assert.doesNotMatch(noticeText(failure), /private|credential/)
  }
  assert.match(noticeText(transportFailure(new TypeError('fetch'), 'runtime', false)), /device appears to be offline/)
  assert.match(noticeText(transportFailure({code: 'ECONNREFUSED'}, 'runtime', false)), /not accepting connections/, 'Direct transport evidence outranks a network hint')
  assert.match(noticeText(transportFailure(new TypeError('fetch'), 'runtime', true)), /Check the network connection/)
  assert.match(noticeText(transportFailure(new DOMException('private', 'TimeoutError'), 'runtime')), /Your Berry runtime did not respond in time/)
  assert.match(noticeText(new ApiError({domain: 'runtime', code: 'unavailable', reason: 'INVALID_RESPONSE'})), /incomplete or unreadable response/)
})

test('prolonged reconnect exposes its cause and remains cancellable without replaying an action', async () => {
  const stop = new AbortController(), updates: unknown[] = []
  const failure = transportFailure(Object.assign(new Error('private'), {code: 'ECONNREFUSED'}), 'runtime', true)
  const pending = reconnect(failure, 5, stop.signal, update => updates.push(update))
  stop.abort()
  assert.equal(await pending, false)
  assert.deepEqual(updates, [{status: 'offline', error: noticeText(failure) + ' Berry will keep trying automatically.'}])
})

test('only an outage, a lost transport or the person\'s own rate retries unchanged', async () => {
  for (const [problem, expected] of [
    [{domain: 'transport', code: 'unavailable', reason: 'TIMEOUT'}, true],
    [{domain: 'runtime', code: 'unavailable', reason: 'UNAVAILABLE'}, true],
    [{domain: 'runtime', code: 'capacity', reason: 'RATE_LIMITED'}, true],
    [{domain: 'runtime', code: 'capacity', reason: 'CREDITS_EXHAUSTED'}, false],
    [{domain: 'runtime', code: 'invalid', reason: 'INVALID'}, false],
    [{domain: 'runtime', code: 'conflict', reason: 'REJECTED'}, false],
    [{domain: 'runtime', code: 'authority', reason: 'AUTHORITY', status: 401}, false],
  ] as const) assert.equal(retryable(problem), expected, problem.reason)
  assert.equal(retryable({domain: 'runtime', code: 'conflict', reason: 'REJECTED'}, {unclassified: true}), true)
  assert.equal(retryable({domain: 'runtime', code: 'conflict', reason: 'CONFLICT'}, {unclassified: true}), false)
  const published: unknown[] = []
  assert.equal(await reconnect(new ApiError({domain: 'runtime', code: 'invalid', reason: 'INVALID', message: 'Invalid cursor'}), 1,
    AbortSignal.timeout(1000), update => published.push(update)), false)
  assert.equal(await reconnect(new ApiError({domain: 'transport', code: 'unavailable', reason: 'NETWORK'}), 1,
    AbortSignal.timeout(5000), update => published.push(update)), true)
  assert.deepEqual(published, [{status: 'offline', error: 'Invalid cursor'}, {status: 'connecting', error: undefined}])
})
