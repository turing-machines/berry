import {test} from 'node:test'
import assert from 'node:assert/strict'
import {GatewayClient, type ChatSubmission, readModelProfile} from '@berry/cloud-client/gateway'
import {CloudClassification} from '../components/openrouter/cloud-classification.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {ClassificationResult} from '../machine/models/classification.ts'
import {classificationRequests} from '../machine/context/classification.ts'
import {ModelConstraintError} from '../machine/models/constraints.ts'
import {classificationProfile, classificationDescriptor, classificationInput, classificationAnswer} from './fixtures/cloud-classification.ts'
import {enrollmentId, receipt} from './fixtures/cloud-model.ts'

function fixture() {
  const methods: string[] = []
  let accepted: ChatSubmission, body: unknown = classificationAnswer, state: 'complete' | 'incomplete' | 'pending' = 'complete', missing = false
  const client = new GatewayClient('https://cloud.example', enrollmentId, async () => 'x'.repeat(43), async (_url, init) => {
    methods.push(init!.method!)
    if (init!.method === 'POST') {accepted = JSON.parse(String(init!.body)); throw new Error('Lost acknowledgement')}
    if (missing) return new Response(null, {status: 404})
    return Response.json(receipt(accepted, body, state))
  })
  const model = (identity = 'original-account') => new CloudClassification(classificationDescriptor, classificationProfile, client, new SystemClock(), {identity})
  const call = {id: 'classification/machine/call/1', signal: AbortSignal.timeout(10000)}
  return {model, call, methods, get accepted() {return accepted}, set body(value: unknown) {body = value}, set state(value: typeof state) {state = value}, set missing(value: boolean) {missing = value}}
}

test('Cloud classification retains exact questions, distributions, native usage and evidence after lost acknowledgement', async () => {
  const f = fixture(), model = f.model(), prepared = model.prepare(classificationInput, {})
  const result = await model.execute(prepared, f.call), content = result.content as ClassificationResult
  assert.equal(result.isError, false); assert.deepEqual(content.answers, classificationAnswer.answers); assert.deepEqual(content.usage, classificationAnswer.usage)
  assert.deepEqual(JSON.parse(f.accepted.input), classificationInput)
  assert.equal(f.accepted.serviceRevision, classificationProfile.revision)
  assert.ok(JSON.stringify(content.metadata).includes('bodyBase64'))
  assert.deepEqual(await f.model('rotated-key').recover(prepared, f.call), result)
  assert.equal(f.methods.filter(method => method === 'POST').length, 1)
})

test('invalid distributions, mismatched operations, missing usage and partial results never become classification answers', async () => {
  const f = fixture(), model = f.model(), prepared = model.prepare(classificationInput, {})
  await model.execute(prepared, f.call)
  for (const body of [
    {...classificationAnswer, id: 'another-operation'},
    {...classificationAnswer, usage: {output_tokens: 3}},
    {...classificationAnswer, answers: {...classificationAnswer.answers, route: {...classificationAnswer.answers.route, probabilities: {self: 0.9, task: 0.9}}}},
    {...classificationAnswer, answers: {...classificationAnswer.answers, urgency: {...classificationAnswer.answers.urgency, legend: {'0': 'Invented', '1': 'High'}}}},
    {...classificationAnswer, answers: {accept: classificationAnswer.answers.accept}},
  ]) {f.body = body; assert.equal(await model.recover(prepared, f.call), undefined)}
  f.body = classificationAnswer; f.state = 'incomplete'
  assert.equal(await model.recover(prepared, f.call), undefined)
  f.missing = true; assert.equal(await model.recover(prepared, f.call), undefined)
  assert.equal(f.methods.filter(method => method === 'POST').length, 1)
})

test('classification respects total and per-question capacities and preserves shared state when partitioning questions', () => {
  const f = fixture(), model = f.model()
  const state = 's'.repeat(1000), instructions = 'i'.repeat(60000)
  const requests = classificationRequests(model, {state, questions: Object.fromEntries(['a', 'b', 'c'].map(name => [name, {type: 'noul', instructions}]))}, {})
  assert.ok(requests.length > 1)
  for (const request of requests) assert.equal(JSON.parse((request.args as {input: string}).input).state, state)
  assert.throws(() => model.prepare({...classificationInput, state: 'x'.repeat(65000)}, {}), ModelConstraintError)
  assert.throws(() => model.prepare(classificationInput, {max_output_tokens: 3}))
  assert.throws(() => readModelProfile({...classificationProfile, inputTokens: 1}))
  assert.throws(() => model.prepare({...classificationInput, questions: {score: {type: 'score', instructions: 'Rate.', criteria: Array(11).fill('Level')}}}, {}))
})

test('a classification Cloud refused and never admitted ends as that refusal', async () => {
  const message = 'Not enough credits for this use; buy credits or wait for the plan to renew. Nothing was reserved', methods: string[] = []
  const client = new GatewayClient('https://cloud.example', enrollmentId, async () => 'x'.repeat(43), async (_url, init) => {
    methods.push(init!.method!)
    return init!.method === 'POST' ? Response.json({error: {code: 'capacity', message}}, {status: 429}) : new Response(null, {status: 404})
  })
  const model = new CloudClassification(classificationDescriptor, classificationProfile, client, new SystemClock(), {identity: 'original-account'})
  const result = await model.execute(model.prepare(classificationInput, {}), {id: 'classification/machine/call/2', signal: AbortSignal.timeout(10000)})
  assert.deepEqual(result, {isError: true, content: {error: {type: 'cloud_refusal', code: 'capacity', message}}})
  assert.deepEqual(methods, ['POST', 'GET'])
})
