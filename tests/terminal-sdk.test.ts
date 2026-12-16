import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {test} from 'node:test'
import {
  ANSI_RESET, LineEditor, MenuSelection, ScrollableTranscript, TerminalInput, TerminalScreen,
  colToIndex, displayWidth, renderMarkdown, sanitizeLine, sanitizeMultiline, sanitizeRow, wrapPlain,
  type TerminalInputEvent,
} from '../sdk/node/index.ts'

test('terminal text and markdown primitives enforce single-row containment and wide-char geometry', () => {
  assert.equal(sanitizeLine('cmd\nfn many()\r\n\t\x1b[2J\x1b[3B\x07ok'), 'cmd fn many()   ok')
  assert.equal(sanitizeMultiline('a\r\nb\tc\x1b[31m\x00d'), 'a\nb  cd')

  const row = sanitizeRow('\x1b[38;2;167;152;215mhi\nleak\t\x1b[2J\x1b]0;title\x07中文🚀end' + ANSI_RESET, 14)
  assert.ok(!/[\r\n\t\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(row.replace(/\x1b\[[0-9;]*m/g, '')))
  assert.ok(!row.includes('\x1b[2J') && !row.includes('\x1b]0;'))
  assert.ok(displayWidth(row.replace(/\x1b\[[0-9;]*m/g, '')) <= 14)
  assert.ok(row.endsWith(ANSI_RESET))

  for (const line of wrapPlain('中文运行测试 line', 6)) {
    assert.ok(displayWidth(line) <= 6)
  }
  assert.equal(colToIndex('中文ab', 0), 0)
  assert.equal(colToIndex('中文ab', 2), 1)
  assert.equal(colToIndex('中文ab', 4), 2)

  const md = renderMarkdown('| 列 | 值 |\n| --- | --- |\n| 运行 | ok |\n', 30)
  for (const r of md) {
    assert.ok(!/[\r\n\t]/.test(r.plain))
    assert.ok(displayWidth(r.plain) <= 30)
  }
  assert.equal(new Set(md.map(r => displayWidth(r.plain))).size, 1)

  const linked = renderMarkdown('| 列 | See |\n|---|---|\n| 中文 | [**Go**](a.md) |', 12)
  const target = linked.find(r => r.plain.includes('Go'))!
  assert.equal(target.links?.[0]?.start, displayWidth(target.plain.split('Go')[0]!))
  assert.ok(linked.some(r => !r.plain.includes('Go') && r.links?.some(link => link.href === 'a.md')))
  const quote = renderMarkdown('> [中](a)  `[code](b)`', 40)[0]!
  assert.deepEqual(quote.links, [{start: 2, end: 8, href: 'a'}])
  const headings = renderMarkdown('# [Read](a.md) `it`\n\n# Read it', 30)
  assert.deepEqual(headings.flatMap(r => r.anchor ? [r.anchor] : []), ['read-it', 'read-it-1'])
})

test('TerminalScreen diffs rows with leading EL2, strips control leaks, and emits OSC 52', () => {
  const writes: string[] = []
  const out = Object.assign(new EventEmitter(), {
    columns: 40,
    rows: 8,
    write(chunk: string) {writes.push(chunk)},
  })
  const screen = new TerminalScreen(out)
  screen.open()
  assert.match(writes[0]!, /\x1b\[\?1049h\x1b\[\?7l\x1b\[\?25l/)

  screen.draw(['row0', 'bad\nleak\x1b[2J', 'row2'], {row: 6, col: 3})
  const firstFrame = writes[1]!
  assert.ok(!firstFrame.includes('bad\nleak') && !firstFrame.includes('\x1b[2Jbad'))
  assert.ok(firstFrame.includes('bad leak'))

  screen.draw(['row0', 'updated', 'row2'], {row: 6, col: 3})
  const diffFrame = writes[2]!
  assert.ok(diffFrame.includes('\x1b[2;1H\x1b[0m\x1b[2Kupdated'))
  assert.ok(!diffFrame.includes('\x1b[1;1H'))

  assert.equal(screen.copy('hello'), true)
  assert.equal(writes[3], `\x1b]52;c;${Buffer.from('hello').toString('base64')}\x07`)

  screen.close()
  assert.match(writes[4]!, /\x1b\[\?7h\x1b\[\?25h\x1b\[\?1049l$/)
})

test('TerminalInput decodes UTF-8 codepoints, mouse, focus, navigation and bare Escape', async () => {
  const events: TerminalInputEvent[] = []
  const stream = Object.assign(new EventEmitter(), {isTTY: false})
  const input = new TerminalInput(ev => events.push(ev), stream as never)
  input.open()
  input.feed('\x04x')
  assert.deepEqual(events.splice(0), [{type: 'key', key: 'ctrl+d'}, {type: 'text', text: 'x'}])
  input.feed('\x1b[1;5')
  input.feed('P\x1b[12;5~\x10\x0f')
  assert.deepEqual(events.splice(0), ['ctrl+f1', 'ctrl+f2', 'ctrl+p', 'ctrl+o'].map(key => ({type: 'key', key})))
  input.feed('🚀\x1b[I\x1b[<64;10;5M\x1b[<0;4;2M\x1b[<32;8;2M\x1b[<0;8;2m\x1b[1;5F\x1b\r\r')
  assert.deepEqual(events, [
    {type: 'text', text: '🚀'},
    {type: 'focus', focused: true},
    {type: 'mouse', action: 'wheel-up', col: 10, row: 5},
    {type: 'mouse', action: 'down', col: 4, row: 2},
    {type: 'mouse', action: 'drag', col: 8, row: 2},
    {type: 'mouse', action: 'up', col: 8, row: 2},
    {type: 'key', key: 'ctrl+end'},
    {type: 'key', key: 'newline'},
    {type: 'key', key: 'enter'},
  ])
  events.length = 0
  input.feed('\x1b[200~first\r\n界\x04\x1b[20')
  assert.deepEqual(events, [])
  input.feed('1~\r')
  assert.deepEqual(events, [{type: 'text', text: 'first\n界'}, {type: 'key', key: 'enter'}])
  events.length = 0
  input.feed('\x1b')
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.deepEqual(events, [{type: 'key', key: 'escape'}])
  events.length = 0
  input.feed('\x1bp\x1bP\x1b[112;3u\x1b[27;3;116~\x1bt\x1bw\x1bz\x1bq\x1b[113;3u')
  assert.deepEqual(events, [
    {type: 'key', key: 'alt+p'}, {type: 'key', key: 'alt+p'}, {type: 'key', key: 'alt+p'},
    {type: 'key', key: 'alt+t'}, {type: 'key', key: 'alt+t'}, {type: 'key', key: 'alt+w'}, {type: 'key', key: 'alt+z'},
    {type: 'key', key: 'alt+q'}, {type: 'key', key: 'alt+q'},
  ])
  input.close()
})

test('menu selection matches name prefixes and keeps the chosen result in the visible window', () => {
  const items = [
    {label: 'restart'}, {label: 'app start'}, {label: 'starting'},
    {label: 'boot', detail: 'start', id: 'start'}, {label: 'start'}, {label: 'startup'},
  ]
  const menu = new MenuSelection(items, 'START')
  assert.deepEqual(menu.visible(10), [items[2], items[4], items[5]])
  assert.equal(menu.selected, items[4])
  assert.equal(menu.uniqueMatch, items[4])
  menu.move('down')
  assert.equal(menu.selected, items[5])
  assert.deepEqual(menu.visible(2), [items[4], items[5]])
  menu.filter('srtp')
  assert.equal(menu.selected, undefined)
  menu.filter('startu')
  assert.equal(menu.selected, items[5])
  menu.filter('startu界')
  assert.equal(menu.selected, undefined)
  menu.backspace()
  assert.equal(menu.selected, items[5])
  menu.filter('')
  menu.scroll('wheel-down', 2)
  assert.deepEqual(menu.visible(2), items.slice(3, 5))
  assert.equal(menu.selected, items[0])
  const restored = new MenuSelection(items, '', menu.selected, items[menu.top])
  restored.scroll('wheel-down', 2)
  assert.deepEqual(restored.visible(2), items.slice(-2))
  restored.move('down')
  assert.equal(restored.selected, items[1])
  assert.deepEqual(restored.visible(2), items.slice(1, 3))
  const duplicates = new MenuSelection([{label: 'a', id: 'x/a'}, {label: 'a', id: 'y/a'}], 'a')
  assert.equal(duplicates.uniqueMatch, undefined)
  duplicates.filter('y/a')
  assert.equal(duplicates.selected, undefined)
})

test('LineEditor and ScrollableTranscript maintain cursor, history, scroll pin and selection invariants', () => {
  const editor = new LineEditor(10)
  editor.insert('hello world')
  editor.killWord()
  assert.equal(editor.draft, 'hello ')
  editor.insert('中文')
  assert.equal(editor.layout(10, 3).visible.length, 2)
  assert.equal(editor.submit(), 'hello 中文')
  assert.equal(editor.historyPrev(), true)
  assert.equal(editor.draft, 'hello 中文')
  editor.clickCol(8) // 'hello '(6) + '中'(2) -> index 7
  assert.equal(editor.cursor, 7)

  const transcript = new ScrollableTranscript<string>()
  const rows = Array.from({length: 10}, (_, i) => ({styled: `line-${i}`, plain: `line-${i}`, ...(i === 8 ? {toggle: 'item-8'} : {})}))
  transcript.slice(rows, 5, (p, c0, c1) => p.slice(0, c0) + '[' + p.slice(c0, c1) + ']' + p.slice(c1))
  transcript.scrollBy(3)
  assert.equal(transcript.offset, 3)
  // Appending 2 lines while scrolled up preserves viewport position and increments unread.
  const grown = [...rows, {styled: 'line-10', plain: 'line-10'}, {styled: 'line-11', plain: 'line-11'}]
  transcript.slice(grown, 5, p => p)
  assert.equal(transcript.offset, 5)
  assert.equal(transcript.unread, 2)

  // Prepending older history rows via notePrepended keeps offset pinned to the exact same line with zero false unread.
  transcript.scrollToBottom()
  transcript.slice(grown, 5, p => p)
  transcript.scrollBy(4)
  const beforePrepend = transcript.slice(grown, 5, p => p)
  const withOlder = [{styled: 'older-0', plain: 'older-0'}, {styled: 'older-1', plain: 'older-1'}, {styled: 'older-2', plain: 'older-2'}, ...grown]
  transcript.notePrepended(3)
  const afterPrepend = transcript.slice(withOlder, 5, p => p)
  assert.deepEqual(afterPrepend, beforePrepend, 'Prepending older history must keep viewport pinned to the exact same lines')
  assert.equal(transcript.offset, 4)
  assert.equal(transcript.unread, 0)

  transcript.scrollToBottom()
  transcript.slice(grown, 5, (p, c0, c1) => p.slice(0, c0) + '[' + p.slice(c0, c1) + ']' + p.slice(c1))
  // Drag across row 1 ("line-7"), cols 1..5 -> "line"
  transcript.handleMouse('down', 1, 1)
  transcript.handleMouse('drag', 5, 1)
  const up = transcript.handleMouse('up', 5, 1)
  assert.equal(up.copied, 'line')
  // Single click on row 2 ("line-8" with toggle) toggles it without copying.
  transcript.clearSelection()
  transcript.handleMouse('down', 1, 2)
  const toggled = transcript.handleMouse('up', 1, 2)
  assert.equal(toggled.toggled, 'item-8')
  transcript.handleMouse('down', 20, 2)
  transcript.handleMouse('drag', 30, 2)
  assert.deepEqual(transcript.handleMouse('up', 30, 2), {})
})
