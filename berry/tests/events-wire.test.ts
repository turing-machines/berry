import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { setTimeout as delay } from "node:timers/promises"
import { WebSocketServer } from "ws"
import { eventsWire, type WirePlatform, type WireState } from "../clients/app/src/events-wire.ts"
import { MACHINE_READY_CLOSE } from "../server/wire.ts"

const platform: WirePlatform = { socket: async url => new WebSocket(url), random: Math.random, attentive: () => true, subscribeAttention: () => () => undefined }
const until = async (condition: () => boolean, ms = 5000): Promise<void> => {
  for (const began = Date.now(); !condition(); await delay(10)) if (Date.now() - began > ms) throw new Error("condition did not hold in time")
}
const serve = async (connected: (socket: import("ws").WebSocket, index: number) => void, refuse = false) => {
  const server = createServer()
  const sockets = new WebSocketServer({ noServer: true })
  let upgrades = 0
  server.on("upgrade", (request, socket, head) => {
    const index = upgrades++
    if (refuse) { socket.end("HTTP/1.1 503 Access refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); return }
    sockets.handleUpgrade(request, socket, head, ws => connected(ws, index))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  return {
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/events`,
    upgrades: () => upgrades,
    close: () => { for (const client of sockets.clients) client.terminate(); server.closeAllConnections(); server.close() },
  }
}

test("a starting machine is said, not reconnected: the edge's word, its ready close, then the machine at once", async t => {
  let readyAt = 0
  const server = await serve((socket, index) => {
    if (index === 0) {
      socket.send(JSON.stringify({ kind: "machine", phase: "starting" }))
      socket.send(JSON.stringify({ kind: "machine", phase: "queued" }))
      setTimeout(() => { readyAt = Date.now(); socket.close(MACHINE_READY_CLOSE, "ready") }, 50)
      return
    }
    socket.send(JSON.stringify({ head: "h1", busy: false, status: "ready", model: null, models: [] }))
  })
  t.after(server.close)
  const states: WireState[] = []
  const words: string[] = []
  let offline = 0
  const release = eventsWire(server.url, platform).subscribe({ state: state => states.push(state), word: data => words.push(data), offline: () => { offline++ } })
  t.after(release)
  await until(() => states.at(-1)?.live === true)
  // Staging, 2026-09-23: every cold wake and a 19-minute queue showed "reconnecting…".
  assert.deepEqual(states.map(state => state.live ? "live" : state.phase ?? "offline"), ["offline", "starting", "queued", "starting", "live"])
  assert.equal(server.upgrades(), 2)
  assert.equal(offline, 0, "the edge said why: nothing to ask over HTTP")
  assert.ok(Date.now() - readyAt < 1000, "the ready close reconnects at once")
  assert.equal(words.length, 1, "the machine's own words reach the views; the edge's do not")
})

test("every view of one machine shares one socket", async t => {
  const server = await serve(socket => socket.send(JSON.stringify({ head: "h1", busy: false, status: "ready", model: null, models: [] })))
  t.after(server.close)
  const heard: string[] = []
  const first = eventsWire(server.url, platform).subscribe({ state: () => undefined, word: () => heard.push("chat"), offline: () => undefined })
  const second = eventsWire(server.url, platform).subscribe({ state: () => undefined, word: () => heard.push("pane"), offline: () => undefined })
  await until(() => heard.length === 2)
  assert.equal(server.upgrades(), 1)
  assert.deepEqual(heard.sort(), ["chat", "pane"])
  first(); second()
})

test("a refused wire is asked again with growing jittered pauses, and each wordless refusal asks HTTP why", async t => {
  const server = await serve(() => undefined, true)
  t.after(server.close)
  let offline = 0
  const draws: number[] = []
  // The highest draw pauses the whole ceiling. Real randomness made this witness count attempts by chance: six fell
  // into three seconds once (CI, 2026-09-24).
  const fixed: WirePlatform = { ...platform, random: () => { draws.push(1); return 1 } }
  const release = eventsWire(server.url, fixed).subscribe({ state: () => undefined, word: () => undefined, offline: () => { offline++ } })
  t.after(release)
  await delay(2500)
  // Pauses of 0.5 and 1 s put attempts at 0, 0.5 and 1.5 s; the fourth waits until 3.5 s.
  assert.equal(server.upgrades(), 3)
  assert.equal(draws.length, 3, "every pause is drawn from the platform's randomness")
  assert.equal(offline, server.upgrades(), "each refusal without a word asks HTTP why")
})
