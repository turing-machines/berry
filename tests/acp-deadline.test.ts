import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {ACPDeadline} from '../components/acp/deadline.ts'

test('ACP human waits preserve work time but repeated questions consume one cumulative allowance', () => {
  let now = 0
  const deadline = new ACPDeadline({setup: 5, work: 5, human: 15}, () => now)
  try {
    now = 1000; deadline.enter('work')
    now += 4000; deadline.enter('human')
    now += 10000; deadline.enter('work')
    assert.equal(deadline.signal.aborted, false, 'Human time cannot exhaust the remaining work budget')
    now += 500; deadline.enter('human')
    now += 5000; deadline.enter('work')
    assert.equal(deadline.signal.aborted, true, 'A second question cannot obtain another 15 seconds')
    assert.match(deadline.signal.reason.message, /human allowance expired/)
  } finally {deadline.close()}
})

test('setup and work are cumulative across their own phase transitions', () => {
  for (const phase of ['setup', 'work'] as const) {
    let now = 0
    const deadline = new ACPDeadline({setup: 5, work: 5, human: 15}, () => now)
    try {
      deadline.enter(phase)
      now = 4000; deadline.enter('human')
      now = 7000; deadline.enter(phase)
      now = 8000; deadline.enter('human')
      assert.equal(deadline.signal.aborted, true)
      assert.match(deadline.signal.reason.message, new RegExp(phase + ' allowance expired'))
    } finally {deadline.close()}
  }
})

test('ACP phase expiry actually cancels a waiting use and closed uses ignore late callbacks', async () => {
  const deadline = new ACPDeadline({setup: 0.02, work: 1, human: 1}, () => performance.now())
  await delay(60)
  assert.equal(deadline.signal.aborted, true)
  assert.match(deadline.signal.reason.message, /setup allowance expired/)
  deadline.close()
  const closed = new ACPDeadline({setup: 0.02, work: 1, human: 1}, () => performance.now())
  closed.close(); closed.enter('work')
  await delay(60)
  assert.equal(closed.signal.aborted, false)
})
