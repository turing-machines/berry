import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Match} from './ui/match.mjs'

function matchWithTransport(t, send = async () => {}) {
  const sent = []
  const match = new Match(24, 12, async message => {
    sent.push(message)
    await send(message)
  }, () => {})
  t.after(() => match.close(''))
  return {match, sent}
}

test('one matching classifier reply moves both snakes exactly once, even if it ignores the apple', t => {
  const {match, sent} = matchWithTransport(t)
  const {x, y} = match.game.enemy.body[0]
  match.game.food = {x, y: y - 1}
  match.request()
  match.request()
  assert.equal(sent.length, 1)
  assert.equal(match.game.tick, 0)
  assert.match(sent[0].state.choices.up, /eat the apple/i)
  const first = {id: sent[0].id, move: 'left'}
  match.receive({...first, id: 'unrelated'})
  assert.equal(match.game.tick, 0)
  match.input = 'down'
  match.receive(first)
  assert.equal(match.game.enemy.score, 0)
  assert.deepEqual(match.game.enemy.body[0], {x: x - 1, y})
  assert.equal(match.game.player.dir, 'right')
  match.receive(first)
  assert.equal(match.game.tick, 1)
  assert.equal(sent.length, 2)
  // A deliberate reversal hits its neck. Any steering veto would keep it alive.
  match.receive({id: sent[1].id, move: 'right'})
  assert.equal(match.game.player.dir, 'down')
  assert.equal(match.game.enemy.cause, 'self')
  assert.equal(match.game.enemy.dir, 'right')
  assert.equal(match.game.tick, 2)
  assert.equal(sent.length, 2)
})

test('pause holds the answer, and restart rejects outstanding and replayed answers', t => {
  const {match, sent} = matchWithTransport(t)
  match.request()
  match.togglePause()
  match.receive({id: sent[0].id, move: 'up'})
  match.receive({id: sent[0].id, move: 'down'})
  assert.equal(match.game.tick, 0)
  match.togglePause()
  assert.equal(match.game.tick, 1)
  assert.equal(match.game.enemy.dir, 'up')
  const previous = sent[1].id
  match.restart()
  match.receive({id: previous, move: 'left'})
  assert.equal(match.game.tick, 0)
  match.receive({id: sent[2].id, move: 'down'})
  assert.equal(match.game.tick, 1)
  assert.equal(match.game.enemy.dir, 'down')
})

test('a timeout, failed request or malformed answer leaves the same board available for retry', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  let refuse = true
  const {match, sent} = matchWithTransport(t, async () => {
    if (refuse) throw new Error('disconnected')
  })
  match.request()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(match.error, 'disconnected')
  refuse = false
  match.retry()
  t.mock.timers.tick(30000)
  assert.match(match.error, /timed out/)
  match.retry()
  assert.equal(sent[0].id, sent[1].id)
  assert.deepEqual(sent[0], sent[2])
  match.receive({id: sent[0].id, move: 'northwest'})
  assert.equal(match.game.tick, 0)
  assert.match(match.error, /direction/)
  match.retry()
  assert.notEqual(sent[3].id, sent[0].id)
  assert.deepEqual(sent[3].state, sent[0].state)
  t.mock.timers.tick(30000)
  match.receive({id: sent[3].id, move: 'up'})
  assert.equal(match.game.tick, 1)
  assert.equal(match.error, '')
  match.receive({id: sent[3].id, move: 'up'})
  assert.equal(match.game.tick, 1)
})
