import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {ACPDeadline} from '../components/acp/deadline.ts'

test('ACP work is bounded by inactivity: native progress renews it and a question pauses it', async () => {
  const deadline = new ACPDeadline({setup: 5, work: 0.08, human: 0.08}, () => performance.now())
  try {
    deadline.enter('work')
    for (let index = 0; index < 5; index++) {await delay(40); deadline.progress()}
    assert.equal(deadline.signal.aborted, false, 'A turn that keeps progressing outlives its inactivity window')
    const question = deadline.question()
    await delay(160)
    assert.equal(deadline.signal.aborted, false, 'Waiting for a person is not agent inactivity')
    assert.equal(question.aborted, true)
    assert.match(question.reason.message, /question allowance expired/)
    deadline.enter('work')
    await delay(160)
    assert.equal(deadline.signal.aborted, true)
    assert.match(deadline.signal.reason.message, /no progress/)
  } finally {deadline.close()}
})

test('each question has its own allowance and expiry closes only that question', async () => {
  const deadline = new ACPDeadline({setup: 5, work: 5, human: 0.05}, () => performance.now())
  try {
    deadline.enter('work')
    const first = deadline.question()
    await delay(90)
    assert.equal(first.aborted, true)
    deadline.enter('work')
    const second = deadline.question()
    assert.equal(second.aborted, false, 'A later question receives its own allowance')
    deadline.enter('work')
    assert.equal(deadline.signal.aborted, false)
  } finally {deadline.close()}
})

test('setup is cumulative across questions and expiry actually ends the use', async () => {
  let now = 0
  const counted = new ACPDeadline({setup: 5, work: 5, human: 15}, () => now)
  try {
    now = 4000; counted.question()
    now = 9000; counted.enter('setup')
    now = 9500; counted.question()
    now = 10000; counted.enter('setup')
    assert.equal(counted.signal.aborted, false, 'Question time is not charged to setup')
    now = 11500; counted.enter('setup')
    assert.equal(counted.signal.aborted, true)
    assert.match(counted.signal.reason.message, /setup allowance expired/)
  } finally {counted.close()}
  const deadline = new ACPDeadline({setup: 0.02, work: 1, human: 1}, () => performance.now())
  await delay(60)
  assert.equal(deadline.signal.aborted, true)
  deadline.close()
  const closed = new ACPDeadline({setup: 0.02, work: 1, human: 1}, () => performance.now())
  closed.close(); closed.enter('work')
  await delay(60)
  assert.equal(closed.signal.aborted, false)
})
