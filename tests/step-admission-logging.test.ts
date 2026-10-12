import assert from 'node:assert/strict'
import {test} from 'node:test'
import {reference} from '../machine/memory/memory.ts'
import {address} from '../machine/memory/value.ts'
import {Logger, type LogRecord} from '../utils/log.ts'
import {limits, setup} from './helpers.ts'

test('an admission refusal identifies the missing value and execution at info level without payloads', async () => {
  const records: LogRecord[] = [], missing = address('private-missing-document')
  const log = new Logger({sink: {write: record => records.push(record)}, level: 'info',
    timestamp: () => new Date(0).toISOString(), monotonic: () => performance.now()})
  const binding = {id: 'reader', version: '1', definition: {name: 'reader', description: 'Missing document witness'},
    step: () => ({state: {document: reference(missing), secret: 'private-state-content'}, calls: [], consume: [],
      result: {status: 'completed' as const, content: null}})}
  const {control} = await setup([binding], undefined, undefined, undefined, log)
  try {
    const id = await control.start(binding.id, undefined, [], limits)
    assert.deepEqual(await control.run(id), {status: 'failed', content: 'Program output could not be admitted'})
    const refused = records.find(record => record.name === 'step.admission')!
    assert.ok(refused)
    assert.equal(refused.severityText, 'warn')
    assert.equal(refused.attributes.phase, 'output')
    assert.equal(refused.attributes.reason, 'unresolved-content-reference')
    assert.equal(refused.attributes.valueId, missing)
    assert.equal(refused.attributes.executionId, id)
    assert.equal(refused.attributes.rootId, id)
    assert.equal(typeof refused.attributes.revision, 'number')
    assert.equal(JSON.stringify(records).includes('private-'), false)
    assert.ok(records.some(record => record.name === 'execution.completed' && record.attributes.executionId === id
      && record.attributes.outcome === 'failed'))
  } finally {await control.close()}
})
