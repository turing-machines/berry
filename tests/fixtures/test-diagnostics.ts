import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setup, program, tool, limits} from '../helpers.ts'

test('retained diagnostic witness', async t => {
  const fixture = await setup([program(({state, results}) => state === null
    ? {state: 'waiting', consume: [], calls: [{target: 'echo', args: 'private-test-payload'}]}
    : {state: 'done', consume: results.map(result => result.id), calls: [], result: {status: 'completed', content: []}}),
  tool(async () => ({isError: false, content: 'private-test-payload'}))])
  t.after(() => fixture.control.close())
  const id = await fixture.control.start('main', undefined, ['echo'], limits)
  await fixture.control.run(id)
  if (process.env.BERRY_DIAGNOSTIC_WITNESS === 'fail') assert.fail('Deliberate assertion failure for diagnostic retention')
})
