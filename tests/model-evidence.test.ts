import {test} from 'node:test'
import assert from 'node:assert/strict'
import {textEvidence, describeEvidenceText} from '../machine/context/evidence.ts'
import {address} from '../machine/memory/value.ts'

test('retained encoded process output becomes an explicit description, never fake image evidence', () => {
  const encoded = '/9j/Ab01+'.repeat(8192)
  const outcome = {exitCode: 0, signal: null, stderr: '', truncated: true, stdout: 'prefix "raw":"' + encoded + '" suffix'}
  const projected = textEvidence(outcome) as typeof outcome
  assert.equal(outcome.stdout, 'prefix "raw":"' + encoded + '" suffix')
  assert.equal(projected.truncated, true)
  assert.equal(projected.exitCode, 0)
  assert.ok(projected.stdout.includes(address(encoded)))
  assert.match(projected.stdout, /Exact text remains in this call's History record; not interpreted or verified as media/)
  assert.ok(projected.stdout.startsWith('prefix "raw":"'))
  assert.ok(projected.stdout.endsWith('" suffix'))
  assert.ok(projected.stdout.length < 500)
  assert.equal(describeEvidenceText('a'.repeat(10000)), 'a'.repeat(10000))
  assert.equal(describeEvidenceText('ordinary language '.repeat(1000)), 'ordinary language '.repeat(1000))
})

test('text observations retain scalar types and describe media without claiming recognition', () => {
  assert.deepEqual(textEvidence({record: {parts: ['engine', 'wheel'], available: false}}),
    {record: {parts: ['engine', 'wheel'], available: false}})
  const value = {status: 'failed', code: 400, detail: ['wrong input', false, null], parts: [{text: 'An observation'},
    {mediaType: 'image/png', raw: 'AA=='}]}
  // Nested media is projected, while ordinary structured results stay structured.
  const projected = textEvidence({outcome: value.parts, failure: {code: 400, detail: value.detail}})
  assert.deepEqual((projected as any).failure, {code: 400, detail: value.detail})
  const media = textEvidence({parts: value.parts}) as any
  assert.equal(media.parts[0].text, 'An observation')
  assert.match(media.parts[1].text, /not a recognition result/)
  assert.match(media.parts[1].text, /"bytes":1/)
  assert.equal(JSON.stringify(media).includes('AA=='), false)
})
