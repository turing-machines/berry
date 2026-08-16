import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { JsonValue } from "../../core/json.ts"
import { headNameFrom } from "../../core/names.ts"
import { STREAM_ENDED, STREAM_REPLACED, StreamRegister } from "../../machine/display/stream.ts"
import type { StreamClientSink } from "../../machine/display/stream.ts"
import { handleStreamUpgrade } from "../../server/display/stream-door.ts"

/**
 * The stream relay (docs/LIVE.md): the display's sibling — bytes
 * cross and die, no chunk is ever a block; the client token is minted
 * and concealed; one client wire latest-wins; attach and depart are
 * ACTS the owner learns and nothing more — no application verb rides
 * this wire. Witnessed at the register and through the real door on a
 * real socket.
 */

const main = headNameFrom("main")

type ClientTape = { chunks: Uint8Array[]; controls: [string, JsonValue][]; closes: [number, string][] }
const clientSink = (): ClientTape & StreamClientSink => {
  const tape: ClientTape = { chunks: [], controls: [], closes: [] }
  return Object.assign(tape, {
    chunk: (bytes: Uint8Array) => tape.chunks.push(bytes),
    control: (event: string, data: JsonValue) => tape.controls.push([event, data]),
    close: (code: number, reason: string) => tape.closes.push([code, reason]),
  })
}

type OwnerTape = { attached: number; input: Uint8Array[]; departed: number }

const until = async (condition: () => boolean, ms = 5000): Promise<void> => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (condition()) return
    await new Promise((tick) => setTimeout(tick, 10))
  }
  assert.fail("condition never held")
}

test("the register: mint and conceal, facts, attach as an act, latest wins, stated physics, framed chunks, death withdraws", () => {
  const concealed: [string, string][] = []
  const changes: string[] = []
  let minted = 0
  const streams = new StreamRegister({
    mint: () => `tok${(minted += 1)}-0123456789abcdef`,
    conceal: (name, token) => concealed.push([name, token]),
    changed: (head) => changes.push(String(head)),
  })

  const { path, session } = streams.provision(main, "main")
  assert.equal(path, "/stream/tok1-0123456789abcdef", "the path carries the minted capability")
  assert.deepEqual(concealed, [["stream client token", "tok1-0123456789abcdef"]], "the token is concealed the moment it exists")
  assert.deepEqual(session.facts(), { connected: false, label: "main" }, "provisioned-but-unattached is a stated fact")

  const owner: OwnerTape = { attached: 0, input: [], departed: 0 }
  session.bind({
    attached: () => (owner.attached += 1),
    input: (bytes) => owner.input.push(bytes),
    departed: () => (owner.departed += 1),
  })

  // Physics stated before any client: a later client learns at attach.
  session.ready({ rate: { input: 16000, output: 24000 } })
  const first = clientSink()
  const detachFirst = session.attachClient(first)
  assert.ok(detachFirst !== undefined)
  assert.equal(owner.attached, 1, "attach is an act the owner learns")
  assert.deepEqual(first.controls[0], ["ready", { rate: { input: 16000, output: 24000 } }], "the wire's physics are stated at attach")
  assert.equal(session.facts().connected, true)
  assert.ok(changes.length >= 1, "lifecycle is evidence the glass may watch")

  // Input bytes cross verbatim and die at the owner.
  session.fromClient(new Uint8Array([1, 2, 3]))
  assert.deepEqual([...owner.input[0]!], [1, 2, 3])

  // Latest wins: a second client replaces the first, stating it.
  const second = clientSink()
  session.attachClient(second)
  assert.deepEqual(first.closes[0], [STREAM_REPLACED, "stream client replaced"])
  assert.equal(owner.attached, 2)

  // One output chunk: [1 byte item length][item utf8][bytes].
  session.chunk("t1", new Uint8Array([9, 9]))
  const framed = second.chunks[0]!
  assert.equal(framed[0], 2, "the item length leads")
  assert.equal(Buffer.from(framed.subarray(1, 3)).toString("utf8"), "t1")
  assert.deepEqual([...framed.subarray(3)], [9, 9])

  // Death withdraws: the wire learns the end and closes stating it.
  streams.close(main)
  assert.deepEqual(second.controls.at(-1), ["end", {}])
  assert.deepEqual(second.closes[0], [STREAM_ENDED, "stream ended"])
  assert.equal(streams.sessionOf(main), undefined)

  // A client arriving after death is refused whole.
  const late = clientSink()
  assert.equal(session.attachClient(late), undefined)
  assert.deepEqual(late.closes[0], [STREAM_ENDED, "stream ended"])
})

test("departure is a fact, not an ending — the owner streams on and a returning client resumes", () => {
  const streams = new StreamRegister({ mint: () => "depart-token-0123456789abcdef" })
  const { session } = streams.provision(main, "main")
  const owner: OwnerTape = { attached: 0, input: [], departed: 0 }
  session.bind({
    attached: () => (owner.attached += 1),
    input: () => undefined,
    departed: () => (owner.departed += 1),
  })
  const sink = clientSink()
  const detach = session.attachClient(sink)!
  detach()
  assert.equal(owner.departed, 1, "the drop is stated")
  assert.equal(session.facts().connected, false)
  // Nothing ended: chunks to nobody drop silently; a fresh client resumes.
  session.chunk("t1", new Uint8Array([1]))
  const back = clientSink()
  session.attachClient(back)
  assert.equal(owner.attached, 2, "a returning client resumes the same session")
  session.chunk("t2", new Uint8Array([2]))
  assert.equal(back.chunks.length, 1, "the resumed wire carries chunks again")
})

test("the door: control alone rides the socket — lifecycle out (ready names the transport), stray binary is inert, an unknown token opens nothing, closing frees the peer", async () => {
  const streams = new StreamRegister({ mint: () => "door-token-0123456789abcdef" })
  const { path, session } = streams.provision(main, "main")
  const owner: OwnerTape = { attached: 0, input: [], departed: 0 }
  session.bind({
    attached: () => (owner.attached += 1),
    input: (bytes) => owner.input.push(bytes),
    departed: () => (owner.departed += 1),
  })

  const server = createServer((_, res) => {
    res.writeHead(404)
    res.end()
  })
  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url ?? "/", "http://t")
    if (url.pathname.startsWith("/stream/")) handleStreamUpgrade(streams, req, socket, url)
    else socket.destroy()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0

  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
    ws.binaryType = "arraybuffer"
    const chunks: Uint8Array[] = []
    const texts: string[] = []
    ws.addEventListener("message", (event) => {
      if (typeof event.data === "string") texts.push(event.data)
      else chunks.push(new Uint8Array(event.data as ArrayBuffer))
    })
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve())
      ws.addEventListener("error", () => reject(new Error("stream door refused a live token")))
    })
    await until(() => owner.attached === 1)

    session.ready({ rate: { input: 16000, output: 24000 } })
    await until(() => texts.some((text) => text.includes('"ready"') && text.includes('"webrtc"')), 3000)

    // MEDIA RIDES THE PEER: a stray binary frame is inert (no PCM lane
    // exists), and the door's chunks pace onto RTP — never this socket.
    ws.send(new Uint8Array([7, 7, 7]))
    ws.send(JSON.stringify({ type: "anything" })) // an unknown text frame is inert too
    session.chunk("t1", new Uint8Array([5, 5]))
    session.control("cut", { item: "t1" })
    await until(() => texts.some((text) => text.includes('"cut"')), 3000)
    assert.equal(owner.input.length, 0, "no byte lane stands on the control socket")
    assert.equal(chunks.length, 0, "output chunks pace onto the peer, never the socket")
    assert.equal(owner.departed, 0, "inert frames changed nothing")

    const closed = new Promise<number>((resolve) => ws.addEventListener("close", (event) => resolve(event.code)))
    streams.close(main)
    assert.equal(await closed, STREAM_ENDED)

    const stranger = new WebSocket(`ws://127.0.0.1:${port}/stream/unknown-token`)
    await new Promise<void>((resolve) => {
      stranger.addEventListener("error", () => resolve())
      stranger.addEventListener("close", () => resolve())
    })
    assert.notEqual(stranger.readyState, WebSocket.OPEN)
  } finally {
    server.close()
    server.closeAllConnections?.()
  }
})
