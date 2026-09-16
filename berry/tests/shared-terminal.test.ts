import assert from "node:assert/strict"
import test from "node:test"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import { WebSocket } from "ws"
import { TerminalProjection } from "../seed/terminal/projection.ts"
import { openTerminal } from "../seed/terminal/main.ts"

test("terminal observes the VT screen, cursor, highlighting and application keys, including reconnect state", async () => {
  const projection = new TerminalProjection()
  const restored = new TerminalProjection()
  try {
    await projection.write("old\rnew\b!\r\n中文 🚀")
    assert.equal(projection.snapshot().lines[0], "ne!")
    assert.equal(projection.snapshot().lines[1], "中文 🚀")
    await projection.write("\x1b[?1049h\x1b[2J\x1b[HMenu\x1b[2;1H\x1b[7mSelected\x1b[0m\x1b[24;1H-- INSERT --\x1b[?1h\x1b[?25")
    await projection.write("l")
    const screen = projection.snapshot()
    assert.equal(screen.alternate, true)
    assert.equal(screen.cursor, null)
    assert.equal(screen.lines[1], "⟦Selected⟧")
    assert.equal(screen.lines[23], "-- INSERT --")
    assert.equal(projection.keys(["Escape", "Up", "F3", "Ctrl+C"]), "\x1b\x1bOA\x1bOR\x03")
    assert.throws(() => projection.keys(["Enter", "not-a-key"]), /Unknown key/)
    await restored.write(projection.replay())
    assert.deepEqual(restored.snapshot().lines, screen.lines)
    await projection.write("\x1b[?1049l\x1b[?25h\x1b[?1l")
    assert.equal(projection.snapshot().alternate, false)
    assert.equal(projection.keys(["Up"]), "\x1b[A")
    assert.equal(projection.snapshot().lines[0], "ne!")
  } finally { projection.dispose(); restored.dispose() }
})

test("resize is ordered after already received output, before future output", async () => {
  const projection = new TerminalProjection()
  try {
    await projection.resize(10, 4)
    const before = projection.write("0123456789X")
    const resized = projection.resize(5, 4)
    const after = projection.write("Y")
    await Promise.all([before, resized, after])
    assert.deepEqual(projection.snapshot().lines, ["01234", "XY", "", ""])
    assert.deepEqual(projection.snapshot().cursor, { row: 2, column: 3 })
  } finally { projection.dispose() }
})

test("shared terminal has a real PTY, one keyboard, bounded observations and capability-scoped viewer", { timeout: 20_000 }, async t => {
  // A raw-mode application exercises the real OS PTY without depending on the user's interactive shell profile.
  const terminal = await openTerminal({ title: "Witness", shell: process.execPath, args: ["-e", `
    if (!process.stdin.isTTY || !process.stdout.isTTY) process.exit(2)
    process.stdin.setRawMode(true)
    process.stdout.write('PTY_READY\\r\\n')
    process.stdin.on('data', data => {
      if(data.toString()==='quit')process.exit(0)
      process.stdout.write('input='+data.toString('hex')+'\\r\\n')
    })
    process.stdout.on('resize',()=>process.stdout.write('size='+process.stdout.columns+'x'+process.stdout.rows+'\\r\\n'))
  `] })
  t.after(() => terminal.close())
  const read = (value = {}) => terminal.request(JSON.stringify(value))
  const screen = await read({ waitMs: 1000 })
  assert.match(screen.lines.join("\n"), /PTY_READY/)
  const origin = new URL(terminal.url).origin
  assert.equal((await fetch(origin)).status, 404)
  assert.equal((await fetch(terminal.url)).status, 200)
  assert.equal((await fetch(`${terminal.url}xterm.js`)).status, 200)
  const viewer = new WebSocket(terminal.url.replace(/^http/, "ws") + "ws", { origin })
  t.after(() => viewer.terminate())
  const messages: Record<string, unknown>[] = []
  viewer.on("message", bytes => messages.push(JSON.parse(bytes.toString())))
  await once(viewer, "open")
  for (let i = 0; !messages.length && i < 100; i++) await delay(10)
  assert.equal(messages[0]?.type, "init")
  viewer.send(JSON.stringify({ text: "human" }))
  viewer.send(JSON.stringify({ cols: 100, rows: 30 }))
  await delay(100)
  const shared = await read({ text: "<Esc>", keys: ["Escape", "Ctrl+C"] })
  assert.match(shared.lines.join("\n"), /input=68756d616e/)
  assert.match(shared.lines.join("\n"), /input=3c4573633e1b03/)
  assert.equal(shared.cols, 100)
  assert.equal(shared.rows, 30)
  assert.deepEqual(shared.delivered, { textBytes: 5, keys: ["Escape", "Ctrl+C"] })
  await assert.rejects(read({ text: "MUST_NOT_WRITE", keys: ["bad"] }), /Unknown key/)
  // The agent's text is one line of the shell's; a program is written with write_file, never typed into the terminal.
  await assert.rejects(read({ text: "MUST_NOT_WRITE\nsecond line" }), /one line/)
  await assert.rejects(read({ text: "MUST_NOT_WRITE " + "x".repeat(1024) }), /at most 1024 bytes/)
  await assert.rejects(read({ waitMs: 5001 }), /waitMs/)
  await assert.rejects(read({ history: 101 }), /history/)
  viewer.close()
  await once(viewer, "close")
  const again = new WebSocket(terminal.url.replace(/^http/, "ws") + "ws", { origin })
  t.after(() => again.terminate())
  const [replayed] = await once(again, "message")
  assert.match(JSON.parse(replayed.toString()).data, /input=68756d616e/)
  const clean = await read()
  assert.doesNotMatch(clean.lines.join("\n"), /4d5553545f4e4f545f5752495445/)
  const refused = new WebSocket(terminal.url.replace(/^http/, "ws") + "ws", { origin: "https://foreign.example" })
  await once(refused, "error")
  await terminal.close()
  await assert.rejects(fetch(terminal.url))
  await assert.rejects(read(), /ended/)
})

test("a shell exit during an agent observation returns its final screen and closes its viewer", { timeout: 10_000 }, async t => {
  const terminal = await openTerminal({ shell: process.execPath, args: ["-e", "process.stdin.setRawMode(true);process.stdout.write('ready');process.stdin.once('data',()=>{process.stdout.write('goodbye');process.exit(0)})"] })
  t.after(() => terminal.close())
  await terminal.request("{}")
  const result = await terminal.request('{"text":"q"}')
  assert.equal(result.exitCode, 0)
  assert.match(result.lines.join("\n"), /goodbye/)
  await terminal.ended
  await assert.rejects(fetch(terminal.url))
})
