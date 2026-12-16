import {randomUUID} from 'node:crypto'
import {Game} from '../game.mjs'

// A pending request owns the board and both inputs for one simultaneous turn.
// The player's next key is buffered while the classifier decides this turn.
export class Match {
  constructor(width, height, send, draw) {
    this.game = new Game(width, height)
    this.send = send
    this.draw = draw
    this.paused = false
    this.error = ''
    this.closed = false
    this.turn = null
  }

  request() {
    if (this.closed || this.paused || this.game.over || this.error || this.turn?.cancelDelivery || this.turn?.move !== undefined) return
    if (!this.turn) {
      const player = this.game.playerDirection(this.input)
      this.input = undefined
      this.turn = {player, message: {id: randomUUID(), state: this.game.observe(player)}}
    }
    const turn = this.turn
    const delivery = new AbortController()
    const cancelDelivery = () => {
      clearTimeout(timeout)
      delivery.abort()
      turn.cancelDelivery = null
    }
    const uncertain = reason => {
      if (turn.cancelDelivery !== cancelDelivery) return
      cancelDelivery()
      this.error = reason
      this.draw()
    }
    const timeout = setTimeout(() => uncertain('Classifier timed out'), 30000)
    turn.cancelDelivery = cancelDelivery
    this.send(turn.message, delivery.signal).catch(error => uncertain(error.message))
    this.draw()
  }

  fail(id, reason) {
    if (id !== this.turn?.message.id) return
    this.input ??= this.turn.player
    this.clearTurn()
    this.error = reason
    this.draw()
  }

  receive(reply) {
    if (!this.turn || reply?.id !== this.turn.message.id || this.turn.move !== undefined) return
    if (reply.error) return this.fail(reply.id, String(reply.error))
    if (typeof reply.move !== 'string') return this.fail(reply.id, 'Missing classifier direction')
    this.turn.cancelDelivery?.()
    this.error = ''
    this.turn.move = reply.move
    this.advance()
  }

  advance() {
    if (this.paused || !this.turn || this.turn.move === undefined) return
    try {
      this.game.step(this.turn.move, this.turn.player)
    } catch (error) {
      return this.fail(this.turn.message.id, error.message)
    }
    this.clearTurn()
    if (this.game.over) this.draw()
    else this.request()
  }

  togglePause() {
    this.paused = !this.paused
    if (!this.paused && this.turn?.move !== undefined) this.advance()
    else if (!this.paused && !this.turn?.cancelDelivery && !this.error) this.request()
    else this.draw()
  }

  retry() {
    if (!this.error || this.closed) return
    this.error = ''
    if (this.paused) this.draw()
    else this.request()
  }

  restart() {
    this.clearTurn()
    this.game = new Game(this.game.width, this.game.height)
    this.input = undefined
    this.error = ''
    this.paused = false
    this.request()
  }

  clearTurn() {
    this.turn?.cancelDelivery?.()
    this.turn = null
  }

  close(reason) {
    this.closed = true
    this.clearTurn()
    this.error = reason
    this.draw()
  }
}
