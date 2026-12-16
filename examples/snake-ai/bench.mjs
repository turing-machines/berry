import {Game} from './game.mjs'
import {classify} from './MAIN.mjs'

// Headless score for the `move` routine: the classifier drives the green snake
// while a deterministic local policy drives the red snake, so the only variable
// between runs is the instructions in move.md.
const SEEDS = [0x1a2b, 0x3c4d, 0x5e6f]
const MAX_TURNS = 36
const directions = ['up', 'down', 'left', 'right']

function seededRandom(seed) {
  let a = seed
  return function () {
    a |= 0
    a = a + 0x6D2B79F5 | 0
    let t = Math.imul(a ^ a >>> 15, 1 | a)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

// Keep the current direction when it survives; otherwise take the first safe
// turn. The rival's move is unknown, so its current direction is assumed.
function redDirection(game) {
  const order = [game.player.dir, ...directions.filter(d => d !== game.player.dir)]
  for (const direction of order) {
    if (!game.project(game.enemy.dir, direction).player.cause) return direction
  }
  return game.player.dir
}

export async function run(_input, ctx) {
  const games = []
  for (const seed of SEEDS) {
    const game = new Game(24, 12, seededRandom(seed))
    while (!game.over && game.tick < MAX_TURNS) {
      const direction = await classify(game.observe(game.player.dir), ctx)
      game.step(direction, redDirection(game))
    }
    games.push({
      seed,
      apples: game.enemy.score,
      turns: game.tick,
      alive: game.enemy.alive,
      cause: game.enemy.cause,
      redAlive: game.player.alive,
    })
  }
  return {
    apples: games.reduce((sum, game) => sum + game.apples, 0),
    games: games.length,
    turns: games.reduce((sum, game) => sum + game.turns, 0),
    deaths: games.filter(game => !game.alive).length,
    detail: games,
  }
}
