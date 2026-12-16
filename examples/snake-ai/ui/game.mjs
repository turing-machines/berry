import {pathToFileURL} from 'node:url'
import {Match} from './match.mjs'
import {render} from './screen.mjs'

const {TerminalInput, TerminalScreen, terminalSession, wrapPlain} = await import(pathToFileURL(process.env.BERRY_SDK_MODULE).href)
const session = terminalSession()
const screen = new TerminalScreen(process.stdout, {mouse: false, focus: false})
const width = Math.max(20, Math.min(78, screen.columns - 2))
const height = Math.max(3, Math.min(34, screen.rows - 6))
let running = true
const match = new Match(width, height, (value, signal) =>
  session.api.writeSessionInput(session.id, {value, requestId: value.id}, signal), draw)

function draw() {
  if (!running) return
  const board = render(match.game, match.paused)
  if (match.error) {
    const actions = match.closed ? 'Q quit' : 'Enter retry · Q quit'
    screen.draw([board.at(-2), `Turn ${match.game.tick} · ${actions}`, ...wrapPlain(match.error, screen.columns)])
    return
  }
  const status = match.game.over ? 'Match finished' : match.paused ? 'Paused' : 'Classifier thinking…'
  screen.draw([...board, 'Turn ' + match.game.tick + ' · ' + status])
}

function quit() {
  if (!running) return
  running = false
  match.close('')
  session.dispose()
  input.close()
  screen.close()
  process.exit(0)
}

const directions = {w: 'up', a: 'left', s: 'down', d: 'right', up: 'up', down: 'down', left: 'left', right: 'right'}
const input = new TerminalInput(event => {
  if (event.type === 'eof') return quit()
  const key = event.type === 'text' ? event.text.toLowerCase() : event.key
  if (['q', 'escape', 'ctrl+c'].includes(key)) return quit()
  if (match.closed) return
  if (key === 'r') match.restart()
  else if (key === 'p' && !match.game.over) match.togglePause()
  else if (key === 'enter' || key === 'newline') match.retry()
  else if (Object.hasOwn(directions, key)) match.input = directions[key]
})
screen.onResize(draw)
process.on('SIGINT', quit)
process.on('SIGTERM', quit)
screen.open()
input.open()
match.request()

try {
  for await (const event of session.stream({includeInput: false})) {
    if (event.type === 'output') match.receive(event.value)
    if (event.type === 'outcome') break
  }
  match.close('Session closed')
} catch (error) {
  match.close(error.message)
}
