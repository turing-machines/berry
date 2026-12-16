import {Game} from './game.mjs'
import {classify} from './MAIN.mjs'

// Each case ends when the original apple is eaten. Stopping after a bounded
// number of turns also detects an opponent that survives by passing the apple.
export async function run(_input, ctx) {
  const results = []
  for (const [dx, dy, maxTurns] of [[0, -1, 1], [-1, 0, 1], [0, 1, 1], [-2, -2, 4], [1, 1, 2], [3, 0, 5]]) {
    const game = new Game(24, 12, () => 0.5)
    const head = game.enemy.body[0]
    game.food = {x: head.x + dx, y: head.y + dy}
    const apple = game.food
    const steps = []
    while (!game.over && !game.enemy.score && game.tick < maxTurns) {
      const player = game.player.dir
      const direction = await classify(game.observe(player), ctx)
      game.step(direction, player)
      steps.push({direction, head: game.enemy.body[0]})
    }
    if (game.enemy.score !== 1) throw new Error('Missed apple: ' + JSON.stringify({apple, steps}))
    results.push({apple, steps, score: game.enemy.score})
  }
  return results
}
