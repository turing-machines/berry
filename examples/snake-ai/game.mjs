const directions = {
  up: {x: 0, y: -1}, down: {x: 0, y: 1},
  left: {x: -1, y: 0}, right: {x: 1, y: 0},
}

function next(head, direction) {
  if (!Object.hasOwn(directions, direction)) throw new Error('Expected a classifier direction: ' + direction)
  const delta = directions[direction]
  return {x: head.x + delta.x, y: head.y + delta.y}
}

const same = (a, b) => a.x === b.x && a.y === b.y
const key = ({x, y}) => x + ',' + y

function snake(x, y, dir) {
  const dx = directions[dir].x
  return {body: [{x, y}, {x: x - dx, y}, {x: x - 2 * dx, y}], dir, score: 0, alive: true, cause: null}
}

export class Game {
  constructor(width, height, random = Math.random) {
    this.width = width
    this.height = height
    this.random = random
    this.player = snake(Math.max(2, Math.floor(width / 4)), Math.floor(height / 4), 'right')
    this.enemy = snake(Math.min(width - 3, Math.floor(width * 3 / 4)), Math.floor(height * 3 / 4), 'left')
    this.tick = 0
    this.over = false
    this.result = null
    this.spawnFood()
  }

  inBounds({x, y}) {
    return x >= 0 && x < this.width && y >= 0 && y < this.height
  }

  spawnFood() {
    const occupied = new Set([...this.player.body, ...this.enemy.body].map(key))
    const free = []
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (!occupied.has(key({x, y}))) free.push({x, y})
      }
    }
    this.food = free[Math.floor(this.random() * free.length)] ?? null
    if (!this.food) {
      this.result = 'draw'
      this.over = true
    }
  }

  playerDirection(input) {
    return Object.hasOwn(directions, input) && !same(next(this.player.body[0], input), this.player.body[1])
      ? input : this.player.dir
  }

  // Both snakes move simultaneously. An eating snake keeps its tail this turn.
  project(enemyDirection, playerDirection) {
    const player = {head: next(this.player.body[0], playerDirection), cause: null}
    const enemy = {head: next(this.enemy.body[0], enemyDirection), cause: null}
    const actors = [[player, this.player], [enemy, this.enemy]]
    for (const [move, actor] of actors) {
      if (!this.inBounds(move.head)) move.cause = 'wall'
      for (const [otherMove, other] of actors) {
        const end = other.body.length - (same(otherMove.head, this.food) ? 0 : 1)
        if (other.body.some((cell, i) => i < end && same(move.head, cell))) {
          move.cause = actor === other ? 'self' : 'rival'
        }
      }
    }
    if (same(player.head, enemy.head)) {
      if (this.player.body.length <= this.enemy.body.length) player.cause = 'head-on'
      if (this.enemy.body.length <= this.player.body.length) enemy.cause = 'head-on'
    }
    return {player, enemy}
  }

  // All four moves use one distance map of the current board. Future snake
  // positions are unknown; only the immediate collision prediction is exact.
  observe(playerDirection) {
    const choices = {}
    const targets = new Map()
    for (const direction of Object.keys(directions)) {
      const {enemy} = this.project(direction, playerDirection)
      if (enemy.cause) choices[direction] = 'Fatal collision: ' + enemy.cause
      else {
        choices[direction] = 'Survive. No open route to the apple on this board.'
        targets.set(key(enemy.head), direction)
      }
    }
    const visited = new Set([this.player, this.enemy].flatMap(actor => actor.body.slice(0, -1).map(key)))
    const queue = [{cell: this.food, distance: 0}]
    visited.add(key(this.food))
    for (let i = 0; targets.size && i < queue.length; i++) {
      const {cell, distance} = queue[i]
      const id = key(cell)
      if (targets.has(id)) {
        choices[targets.get(id)] = distance === 0 ? 'Eat the apple on this step and score.'
          : 'Survive. The apple is ' + distance + ' more steps away by an open route.'
        targets.delete(id)
        if (!targets.size) break
      }
      for (const delta of Object.values(directions)) {
        const adjacent = {x: cell.x + delta.x, y: cell.y + delta.y}
        const nextId = key(adjacent)
        if (!this.inBounds(adjacent) || visited.has(nextId)) continue
        visited.add(nextId)
        queue.push({cell: adjacent, distance: distance + 1})
      }
    }
    return {head: this.enemy.body[0], apple: this.food, choices}
  }

  step(enemyDirection, playerDirection) {
    if (this.over) throw new Error('The match has ended')
    const moves = this.project(enemyDirection, playerDirection)
    let eaten = false
    for (const [actor, move, direction] of [
      [this.player, moves.player, playerDirection], [this.enemy, moves.enemy, enemyDirection],
    ]) {
      actor.dir = direction
      if (move.cause) {
        actor.alive = false
        actor.cause = move.cause
      } else {
        actor.body.unshift(move.head)
        if (same(move.head, this.food)) {
          actor.score++
          eaten = true
        } else actor.body.pop()
      }
    }
    this.tick++
    if (!this.player.alive || !this.enemy.alive) {
      this.result = this.enemy.alive ? 'lose' : this.player.alive ? 'win' : 'draw'
      this.over = true
    }
    if (eaten) {
      if (this.over) this.food = null
      else this.spawnFood()
    }
  }
}
