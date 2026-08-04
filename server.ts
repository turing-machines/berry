import { createServer } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'

import { resetTape } from './adapters/reset.ts'
import { geminiVoice } from './adapters/gemini-live.ts'
import { fromBase64, utf8Decode } from './core/bytes.ts'
import { code, foldImage } from './core/image.ts'
import { voiceDoor } from './voice.ts'
import { createBerry } from './wiring.ts'

/**
 * The port: the machine's ref opened to the outside.
 * Clients do not "call" the machine — they watch the tape and append to it.
 */

const PORT = Number(process.env.BERRY_PORT ?? 7777)

// The port outlives bad weather: a floating promise that still manages to
// reject is logged loudly and the process stands — one peripheral's bad
// hour must never take the tape's door down with it.
process.on('unhandledRejection', (e) => {
  console.error('unhandled rejection (the port stays up):', e)
})

let { machine, tape, model, seeded, devices, file, redact } = createBerry()
// The voice: a live speech device beside the port (docs/voice.md). Absent
// without a key — a machine without a voice, not a broken one.
const voice = geminiVoice()

if (seeded) console.log(`genesis: ${seeded} entries written`)

const clients = new Set<WebSocket>()
const send = (ws: WebSocket, msg: unknown) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
}
const broadcast = (msg: unknown) => clients.forEach((ws) => send(ws, msg))

/**
 * The admission duty, mirrored for BLOCKS the way /blob mirrors it for
 * bytes: a secret's value always lands before its declaration (the
 * BotFather paste on the tg-bridge tape carried the live token into a
 * user block sys_set only learned about a moment later), so every block
 * leaving through this door re-reads its text through the redactor — a
 * later declaration scrubs every future serving of the earlier paste.
 * Hashes stay intact; only spoken text wears the mark.
 */
const scrubValue = (v: unknown): unknown =>
  typeof v === 'string'
    ? redact(v)
    : Array.isArray(v)
      ? v.map(scrubValue)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubValue(x)]))
        : v
const scrubBlock = <T extends { payload: unknown }>(b: T): T => ({ ...b, payload: scrubValue(b.payload) })



const state = () => {
  const img = foldImage(tape, machine.root.tip)
  return {
    type: 'state' as const,
    model,
    voice: voice?.id ?? null,
    // The wire's ephemera: whether a call rings or stands. Words and
    // lifecycle live on the tape; this is device state, like busy/idle.
    calling: organ?.status() ?? null,
    blocks: tape.blocks.length,
    tools: Object.entries(img.tools).map(([name, e]) => ({
      name,
      description: String((e.value as { description?: unknown } | null)?.description ?? ''),
      kind: !e.at
        ? ('systool' as const)
        : code(machine.load(e.at).text)
          ? ('code' as const)
          : ('prompt' as const),
    })),
    names: Object.fromEntries(tape.names),
    heads: Object.fromEntries(tape.heads),
  }
}

/**
 * Displays exist on the tape (§7: a device is description blocks plus a
 * driver): a display announces its own catalog when it attaches — kind,
 * vocabulary, viewport — and the port publishes the announcement, redacted
 * and size-capped, as the `system/displays` cell. The
 * vocabulary's single source is the renderer that implements it; the port
 * asserts nothing on a display's behalf, so a terminal teaches nothing.
 */
let announced: string | undefined

/**
 * Geometry is volatile; capability is what the tape remembers. Window sizes
 * wobble across page loads, scrollbars and reconnects — comparing them
 * verbatim would mint a permanent cell per wiggle.
 */
const sansViewport = (t: string) => t.replace(/viewport ≈\d+×\d+/g, 'viewport ≈?×?')

function attachDisplay() {
  if (!announced) return
  const img = foldImage(tape, machine.root.tip)
  const current = img.system.get('system/displays')
  if (current !== undefined && sansViewport(current) === sansViewport(announced)) return
  machine.root.append('set', { key: 'system/displays', value: announced }, 'port')
}

/**
 * The port's law, in two halves. ACTS LAND AT THE ACT: words, bytes and
 * screen events reach the tape the moment they arrive — an act held in
 * process memory is an act a crash loses silently. TURNS ARE THE MACHINE'S:
 * the port only wakes it (machine.wake), and the reactive law inside the
 * core decides whether unseen input earned a step. There is no inbox and no
 * busy door here — backpressure is unrepresentable, because a hundred acts
 * on the tape are covered by however few turns catch up with them.
 */
let outstanding = 0
/** True while the port is mid-rewind: the one moment acts are refused. */
let resetting = false

const begin = () => {
  if (++outstanding === 1) broadcast({ type: 'busy' })
}
const done = () => {
  if (--outstanding === 0) {
    attachDisplay()
    broadcast({ type: 'idle' })
  }
}
/** Wake the machine and, once it settles, let the organ and displays catch up. */
const awaken = (): Promise<void> => {
  begin()
  return machine
    .wake()
    .then(
      () => {
        organ?.turned()
        broadcast(state())
      },
      (e: any) => broadcast({ type: 'error', message: String(e?.message ?? e) }),
    )
    .finally(done)
}

/**
 * A screen event whose action names a tool runs on the port's thread — no
 * model step (screen.md §3). Its args: the event's user data, overridden by
 * the action's explicit "args".
 */
function surfaceCall(text: string): { name: string; args: Record<string, unknown> } | null {
  try {
    const j = JSON.parse(text)
    const a = j?.action
    if (!a || typeof a.call !== 'string') return null
    const data = j.data && typeof j.data === 'object' ? j.data : {}
    const args = a.args && typeof a.args === 'object' ? a.args : {}
    return { name: a.call, args: { ...data, ...args } }
  } catch {
    return null
  }
}

const http = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', '*')
  // The preflight a browser sends before a cross-origin POST with a body.
  if (req.method === 'OPTIONS') {
    res.statusCode = 204
    res.end()
    return
  }
  if (req.url === '/state') {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(state()))
    return
  }
  // The operator's hard reset: rewind the world to a chosen block. The
  // tape file is the single source of truth — resetTape truncates it and
  // derives refs and blobs from what survives; then the whole in-memory
  // world is rebuilt from the files and every display restarts from a
  // fresh snapshot. Taken only at quiescence: a running turn, live processes
  // or a live call refuse the rewind instead of racing it.
  if (req.method === 'POST' && req.url === '/reset') {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      const why =
        outstanding > 0 || machine.busy
          ? 'the machine is working'
          : organ?.status().live || organ?.status().ringing
            ? 'a call is live'
            : resetting
              ? 'a rewind is already running'
              : null
      if (why) {
        res.statusCode = 409
        res.end(JSON.stringify({ error: `reset refused — ${why}` }))
        return
      }
      // The rewind: acts are refused while the files are being rewritten —
      // the one moment the port closes its door, so no append can land on
      // a tape that is mid-truncation.
      resetting = true
      try {
        const at = String(JSON.parse(Buffer.concat(chunks).toString() || '{}').at ?? '')
        const stats = resetTape(file, at, machine.root.name)
        ;({ machine, tape, seeded, devices, redact } = createBerry())
        organ = wire()
        clients.forEach((ws) => hello(ws))
        console.log(
          `reset → ${at.slice(0, 12)}: ${stats.dropped} blocks dropped, ${stats.swept} blobs swept`,
        )
        res.end(JSON.stringify({ ok: true, ...stats }))
      } catch (e: any) {
        res.statusCode = 400
        res.end(JSON.stringify({ error: String(e?.message ?? e) }))
      } finally {
        resetting = false
      }
    })
    return
  }
  // The user refuses a ring: device control, the wire's ephemera — the
  // refusal itself lands on the tape as the call's declined result.
  if (req.method === 'POST' && req.url === '/voice/decline') {
    organ?.decline()
    res.setHeader('Content-Type', 'application/json')
    res.end('{}')
    return
  }
  // The operator's hand: cancel the running step. The turn dies lawfully —
  // the trace lands on the tape for every display to see — and the busy
  // strip clears as the wake settles. A no-op while nothing steps.
  if (req.method === 'POST' && req.url === '/interrupt') {
    machine.interrupt()
    res.setHeader('Content-Type', 'application/json')
    res.end('{}')
    return
  }
  // Older history, paged: the tail replay covers the recent stretch, and a
  // display reaches further back page by page as the reader scrolls.
  const page = req.url?.match(/^\/blocks\?before=([0-9a-f]+)(?:&n=(\d+))?$/)
  if (page) {
    res.setHeader('Content-Type', 'application/json')
    const i = tape.indexOf(page[1]!) ?? -1
    if (i < 0) {
      res.statusCode = 404
      res.end('{"blocks":[],"done":true}')
      return
    }
    const n = Math.min(500, Number(page[2] ?? 200))
    const start = Math.max(0, i - n)
    res.end(
      JSON.stringify({ blocks: tape.blocks.slice(start, i).map(scrubBlock), start, done: start === 0 }),
    )
    return
  }

  // The tape's bytes, addressable from the display plane: a page a model
  // draws can reference a data block it put on the tape — assets outlive
  // the outside world.
  // Attachments: the outside puts bytes on the tape the same way the machine
  // does — a data block referencing the blob store; the model's sight and the
  // display tiles pick it up from there. One path, both directions.
  const up = req.url?.match(/^\/put\?(.*)$/)
  if (req.method === 'POST' && up) {
    const q = new URLSearchParams(up[1]!)
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size <= 64 << 20) chunks.push(c)
    })
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      if (resetting) {
        res.statusCode = 409
        res.end('{"error":"the tape is being rewound"}')
        return
      }
      if (size > 64 << 20) {
        res.statusCode = 413
        res.end('{"error":"over the 64 MiB upload limit"}')
        return
      }
      const { blob, size: n } = machine.blobs.save(Buffer.concat(chunks).toString('base64'))
      const payload: Record<string, unknown> = { blob, size: n }
      // The admission duty covers every text that becomes a block — the
      // metadata of an upload included; the bytes stay bit-exact as blobs.
      const media = q.get('media')
      const name = q.get('name')
      if (media) payload.media = redact(media)
      if (name) payload.name = redact(name)
      const b = machine.root.append('data', payload, 'user')
      res.end(JSON.stringify({ hash: b.hash }))
    })
    return
  }

  const blob = req.url?.match(/^\/blob\/([0-9a-f]+)$/)
  if (blob) {
    const b = tape.get(blob[1]!)
    const data = b?.type === 'data' ? machine.blobs.load(String(b.payload?.blob ?? '')) : undefined
    if (data === undefined) {
      res.statusCode = 404
      res.end()
      return
    }
    // The admission duty, mirrored: bytes LEAVING through the port pass the
    // redactor exactly as text entering does. Blobs stay bit-exact in the
    // store — the machine's own periphery reads them raw via sys_out —
    // but this door opens to any display, and a secret that redaction kept
    // off the tape's text must not walk out through its bytes.
    const text = utf8Decode(fromBase64(data))
    const media = String(b!.payload?.media ?? 'application/octet-stream')
    // UTF-8 is the tape's one text encoding — say so on the wire, or a
    // browser falls back to its legacy default and mojibakes the page.
    res.setHeader(
      'Content-Type',
      text !== null && !/charset=/i.test(media) ? `${media}; charset=utf-8` : media,
    )
    res.end(text !== null ? Buffer.from(redact(text), 'utf8') : Buffer.from(data, 'base64'))
    return
  }

  // Displays resolve blocks that fell outside the replayed tail — surface
  // refs, and the parents that stitch clipped branches back together.
  const block = req.url?.match(/^\/block\/([0-9a-f]+)$/)
  if (block) {
    const i = tape.indexOf(block[1]!) ?? -1
    res.setHeader('Content-Type', 'application/json')
    if (i < 0) {
      res.statusCode = 404
      res.end('{}')
      return
    }
    res.end(JSON.stringify({ block: scrubBlock(tape.blocks[i]!), i }))
    return
  }
  res.end('berry\n')
})

/**
 * Two doors on one socket server: displays watch the tape at the root, a
 * call carries speech at /voice. The voice door exists only when a voice
 * model is configured; without one the path refuses the upgrade.
 */
const wss = new WebSocketServer({ noServer: true })
const voiceWss = new WebSocketServer({ noServer: true })

/**
 * Wire the world above the tape: the observer feed and the voice organ.
 * Called at boot and again after a reset — everything here is DERIVED
 * from the current machine/tape, so a rebuilt world re-wires the same way.
 */
function wire() {
  // Every block travels with its tape index, so a display can slot pages,
  // live appends, and single fetched blocks into one ordered projection.
  tape.onAppend = (block) => {
    broadcast({ type: 'block', block: scrubBlock(block), i: tape.blocks.length - 1 })
    // The voice observes the tape like any display (§7: output is reading):
    // what lands on a live call line gets spoken.
    organ?.onBlock(block)
  }
  const o = voice
    ? voiceDoor({ machine, voice, redact, wake: awaken, changed: () => broadcast(state()) })
    : undefined
  // The voice attaches to the device bus: voice_call's #!voice text opens
  // here — a pipe like every process: the dial's answer is its one chunk
  // (the ring is tape state, so the answer comes at once), the exit closes.
  if (o)
    devices.set('voice', (text, args, io) => {
      o.dial(text, args).then(
        (said) => {
          io.chunk(said)
          io.exit({ code: 0 })
        },
        (e) => io.exit({ code: null, cause: String(e?.message ?? e) }),
      )
      return { write: () => {}, kill: () => {} }
    })
  return o
}
let organ = wire()

http.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://berry')
  if (url.pathname === '/voice') {
    const o = organ
    if (!o) {
      socket.destroy()
      return
    }
    voiceWss.handleUpgrade(req, socket, head, (ws) => o.connection(ws, url))
    return
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
})

/** The full snapshot a display starts from — at connect, and after a reset. */
const hello = (ws: WebSocket) => {
  const history = tape.blocks.slice(-300).map(scrubBlock)
  send(ws, { ...state(), history, historyStart: tape.blocks.length - history.length })
  send(ws, { type: outstanding > 0 ? 'busy' : 'idle' })
}

wss.on('connection', (ws) => {
  clients.add(ws)
  // The client is a projection of the tape: it replays the recent tail, then
  // watches it grow. (The model's own window is a different, narrower view.)
  hello(ws)

  ws.on('message', async (raw) => {
    let msg: any
    try {
      msg = JSON.parse(String(raw))
    } catch {
      return
    }

    if (msg.type === 'display') {
      // The port's admission duty applies to announcements too: redact, cap.
      if (typeof msg.catalog === 'string' && msg.catalog.trim() && msg.catalog.length <= 4000)
        announced = redact(msg.catalog)
      attachDisplay()
      return
    }
    if (msg.type !== 'say' || typeof msg.text !== 'string') return
    if (resetting) {
      send(ws, { type: 'error', message: 'the tape is being rewound — say it again in a moment' })
      return
    }
    // The act lands NOW — the port's admission duty (redact) applied at the
    // door. Provenance is stamped, never claimed: `by` comes from the
    // session this port admitted, never from the wire — the reserved
    // actors (core, port) are unassignable to the outside (§7). An action
    // event runs its call instead of becoming a message: the call and
    // result blocks ARE the act's record, and the wake after lets the
    // machine repair a fault it can now see. An empty say is a wake
    // without words.
    const text = redact(msg.text.trim())
    const call = text ? surfaceCall(text) : null
    if (!call && text) machine.root.append('user', text, 'user')
    if (call) {
      begin()
      void machine
        .invoke(call.name, call.args)
        .catch((e: any) => broadcast({ type: 'error', message: String(e?.message ?? e) }))
        .finally(done)
        .then(() => awaken())
    } else {
      void awaken()
    }
  })

  ws.on('close', () => clients.delete(ws))
  ws.on('error', () => clients.delete(ws))
})

http.listen(PORT, () => {
  const s = state()
  console.log(
    `berry listening on :${PORT}  [${s.model}]  ${s.blocks} blocks, ${s.tools.length} tools in the table`,
  )
  // The catch-up at the door (§10): debts the last process left — a turn
  // a crash cut short, a dead hour whose re-wake timers died with it —
  // are unseen input on the tape, and the door pays them by knocking
  // once at start. A clean tape makes this a free no-op.
  void awaken()
})

const shutdown = () => {
  console.log('\nberry stopping')
  clients.forEach((ws) => ws.close())
  voiceWss.clients.forEach((ws) => ws.close())
  voiceWss.close()
  wss.close()
  http.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
