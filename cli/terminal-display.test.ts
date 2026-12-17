import assert from 'node:assert/strict'
import {test} from 'node:test'
import headless from '@xterm/headless'
import {TerminalDisplay} from './terminal-display.ts'

function fakeStream() {
  const writes: string[] = []
  return {
    writes,
    stream: {write(chunk: string) {writes.push(chunk); return true}} as unknown as NodeJS.WriteStream,
  }
}

test('TerminalDisplay hides cursor after entering alternate screen, diffs rows and forwards OSC 52 once per sequence', () => {
  const {writes, stream} = fakeStream()
  const display = new TerminalDisplay(stream, true)

  display.draw({cols: 40, rows: 3, x: 2, y: 2, lines: [],
    ansi: '\x1b[?1049h\x1b[HRow 0\r\nRow 1\r\nRow 2\x1b[3;3H\x1b[?1004h\x1b[?1002h\x1b[?1006h\x1b[?25l'})
  assert.equal(writes.length, 1, 'Each frame must be emitted in one atomic write')
  assert.ok(writes[0]!.startsWith('\x1b[?2026h'))
  const enterIdx = writes[0]!.indexOf('\x1b[?1049h')
  const hideIdx = writes[0]!.indexOf('\x1b[?25l')
  assert.ok(enterIdx >= 0 && hideIdx > enterIdx, '?25l must be emitted after entering the alternate screen')
  assert.ok(!writes[0]!.includes('\x1b[?25h'), 'Hidden cursor mode must never emit ?25h')
  assert.ok(writes[0]!.endsWith('\x1b[?25l\x1b[?2026l'))

  // Duplicate snapshot emits nothing.
  display.draw({cols: 40, rows: 3, x: 2, y: 2, lines: [],
    ansi: '\x1b[?1049h\x1b[HRow 0\r\nRow 1\r\nRow 2\x1b[3;3H\x1b[?1004h\x1b[?1002h\x1b[?1006h\x1b[?25l'})
  assert.equal(writes.length, 1)

  // Updating only Row 1 writes ONLY Row 1 (no \x1b[2J, no Row 0/Row 2, no mode flap) and forwards OSC 52 once.
  const b64 = Buffer.from('selected text').toString('base64')
  display.draw({cols: 40, rows: 3, x: 2, y: 2, lines: [],
    ansi: '\x1b[?1049h\x1b[HRow 0\r\nRow 1 changed\r\nRow 2\x1b[3;3H\x1b[?1004h\x1b[?1002h\x1b[?1006h\x1b[?25l',
    clipboard: {seq: 1, data: b64}})
  assert.equal(writes.length, 2)
  assert.ok(!writes[1]!.includes('\x1b[2J'), 'Steady-size update must not clear the screen')
  assert.ok(!writes[1]!.includes('Row 0') && !writes[1]!.includes('Row 2'), 'Unchanged rows must not be rewritten')
  assert.ok(writes[1]!.includes('\x1b[2;1H\x1b[0m\x1b[2KRow 1 changed\x1b[0m'))
  assert.ok(!writes[1]!.includes('\x1b[K'), 'Trailing EL (?7l) erases the rightmost column of full-width rows; use leading EL2')
  assert.ok(!writes[1]!.includes('\x1b[?1002l') && !writes[1]!.includes('\x1b[?1002h'), 'Unchanged mouse mode must not flap')
  assert.ok(!writes[1]!.includes('\x1b[?25h'), 'Hidden cursor must stay hidden')
  assert.ok(writes[1]!.includes(`\x1b]52;c;${b64}\x07`), 'New OSC 52 clipboard payload must be forwarded')

  // Next frame with the same clipboard seq must NOT re-emit OSC 52.
  display.draw({cols: 40, rows: 3, x: 2, y: 2, lines: [],
    ansi: '\x1b[?1049h\x1b[HRow 0\r\nRow 1 again\r\nRow 2\x1b[3;3H\x1b[?1004h\x1b[?1002h\x1b[?1006h\x1b[?25l',
    clipboard: {seq: 1, data: b64}})
  assert.equal(writes.length, 3)
  assert.ok(!writes[2]!.includes('\x1b]52;'), 'Already-delivered clipboard seq must not replay')

  // Close disables all active modes, re-enables autowrap, leaves alternate screen and restores cursor.
  display.close()
  assert.equal(writes.length, 4)
  assert.ok(writes[3]!.includes('\x1b[?1004l') && writes[3]!.includes('\x1b[?1002l') && writes[3]!.includes('\x1b[?1006l'))
  assert.ok(writes[3]!.includes('\x1b[?7h\x1b[?1049l') && writes[3]!.endsWith('\x1b[0m\x1b[?25h'))
})

test('fullscreen colors belong to each viewer and the background can change without repainting a cell', () => {
  const {writes, stream} = fakeStream()
  const display = new TerminalDisplay(stream, true)
  const frame = {cols: 24, rows: 1, x: 0, y: 0, lines: ['Text'], ansi: '\x1b[?1049h\x1b[H\x1b[0;7;38;2;1;2;3;48;5;6mText\x1b[0m\x1b[1;1H'}
  const themed = {...frame, background: '#e8e3d7'}
  const plain = fakeStream()
  new TerminalDisplay(plain.stream, false).draw(themed)
  assert.match(plain.writes[0]!, /\x1b\[\?1049h.*\x1b\[0;7mText\x1b\[0m\x1b\[1;1H/)
  assert.doesNotMatch(plain.writes[0]!, /\x1b\]11;|[34]8;[25];/)
  display.draw(frame)
  assert.match(writes[0]!, /38;2;1;2;3;48;5;6mText/)
  display.draw(themed)
  assert.equal(writes[1], '\x1b]11;#e8e3d7\x07')
  display.draw(themed)
  assert.equal(writes.length, 2)
  display.draw(frame)
  assert.equal(writes[2], '\x1b]111\x07')
})

test('leaving a themed fullscreen view preserves the shell line and its empty cells', async () => {
  for (const detach of [false, true]) {
    const {writes, stream} = fakeStream()
    const display = new TerminalDisplay(stream, true)
    const terminal = new headless.Terminal({cols: 40, rows: 3, allowProposedApi: true})
    const write = (text: string) => new Promise<void>(resolve => terminal.write(text, resolve))
    try {
      await write('previous output\r\nshell$ open')
      const frame = {cols: 40, rows: 3, x: 0, y: 0, lines: []}
      for (const color of ['48;2;48;38;34', '48;2;34;37;42']) {
        const style = '\x1b[' + color + 'm'
        // The VT serializer includes the live cursor style after the primary
        // cells even while the application is painting the alternate screen.
        display.draw({...frame, ansi: style + '\x1b[?1049h\x1b[H' + style + 'Clodex\x1b[0m\r\n\r\n\x1b[1;1H'})
      }
      if (!detach) display.draw({...frame, ansi: ''})
      display.close()
      await write(writes.join(''))
      const buffer = terminal.buffer.active
      assert.equal(buffer.type, 'normal')
      assert.equal(buffer.getLine(0)!.translateToString(true), 'previous output')
      const line = buffer.getLine(1)!
      assert.equal(line.translateToString(true), 'shell$ open')
      for (let x = 0; x < terminal.cols; x++) assert.ok(line.getCell(x)!.isBgDefault(), 'Shell column ' + x)
      assert.equal(buffer.cursorY, 1)
      assert.equal(buffer.cursorX, 'shell$ open'.length)
    } finally {terminal.dispose()}
  }
})
