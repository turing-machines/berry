import { createServer } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'

import { redact } from './adapters/env.ts'
import { resetTape } from './adapters/reset.ts'
import { geminiVoice } from './adapters/gemini-live.ts'
import { code, foldImage } from './core/image.ts'
import { voiceDoor } from './voice.ts'
import { createBerry } from './wiring.ts'

/**
 * The port: the machine's ref opened to the outside.
 * Clients do not "call" the machine — they watch the tape and append to it.
 */

const PORT = Number(process.env.BERRY_PORT ?? 7777)
let { machine, tape, model, seeded, devices, file } = createBerry()
// The voice: a live speech device beside the port (docs/voice.md). Absent
// without a key — a machine without a voice, not a broken one.
const voice = geminiVoice()

if (seeded) console.log(`genesis: ${seeded} entries written`)

const clients = new Set<WebSocket>()
const send = (ws: WebSocket, msg: unknown) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
}
const broadcast = (msg: unknown) => clients.forEach((ws) => send(ws, msg))



const state = () => {
  const img = foldImage(tape, machine.main.tip)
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
    names: Object.fromEntries(tape.refs),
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
  if (!announced || busy) return // the end of the running turn will catch up
  const img = foldImage(tape, machine.main.tip)
  const current = img.system.get('system/displays')
  if (current !== undefined && sansViewport(current) === sansViewport(announced)) return
  machine.main.append('set', { key: 'system/displays', value: announced }, 'port')
}

/**
 * Single task, shared memory: one turn runs at a time — but words spoken
 * while the machine works wait in a bounded inbox instead of bouncing off.
 * Busy is a state the port reports, not a door it slams. A job carries who
 * speaks (typed words by "user", a voice-handed task by "voice") and, when
 * someone waits to relay the reply, where it goes.
 */
let busy = false
type Job = { text: string; by: string }
const inbox: Job[] = []

/** The one admission path into the mailbox; false when the inbox is full. */
const enqueue = (job: Job): boolean => {
  if (inbox.length >= 8) return false
  inbox.push(job)
  void work()
  return true
}

/**
 * The reactive law: a turn catches the machine up with its line, so a turn
 * is earned by unseen input — anything user-typed on main past what the
 * machine's latest turn had in view (machine.saw). A wake over a line
 * already seen is a no-op by construction: this is what makes "a second
 * turn re-describing finished work" unrepresentable, not a thing deduped.
 */
const pending = (): boolean => {
  const sawAt = machine.saw ? (tape.indexOf(machine.saw) ?? -1) : -1
  for (const b of tape.chain(machine.main.tip)) {
    if ((tape.indexOf(b.hash) ?? 0) <= sawAt) break
    if (b.type === 'user') return true
  }
  return false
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

async function work() {
  if (busy) return
  busy = true
  broadcast({ type: 'busy' })
  while (inbox.length) {
    const job = inbox.shift()!
    // The port's admission duty: a pasted credential must not reach the tape.
    const text = redact(job.text)
    // An empty say is a wake without words: attachments alone start a turn,
    // and the voice's asks land on the tape at the act (src/voice.ts) — the
    // wake only schedules catching up. Wakes carry no identity: consecutive
    // ones collapse, and a wake over a line already seen does nothing but
    // let the organ settle its coverage.
    if (!text.trim()) {
      while (inbox.length && !inbox[0]!.text.trim()) inbox.shift()
      if (!pending()) {
        organ?.turned()
        continue
      }
    } else {
      machine.main.append('user', text, job.by)
    }
    try {
      const call = job.by === 'user' ? surfaceCall(text) : null
      if (call) {
        // A surface call runs without a model step — unless it faults: a
        // broken button is the machine's problem, so the fault wakes it to
        // repair the surface (set the tool, send an update).
        const out = await machine.invoke(call.name, call.args)
        if (out.startsWith('fault:')) await machine.turn()
      } else {
        await machine.turn()
      }
    } catch (e: any) {
      broadcast({ type: 'error', message: String(e?.message ?? e) })
    }
    // The turn moved the line: the organ settles which asks it covered and
    // reports once — the report's words are the tape's own newest reply.
    organ?.turned()
    broadcast(state())
  }
  busy = false
  attachDisplay()
  broadcast({ type: 'idle' })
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
  // fresh snapshot. Taken only at quiescence: a running turn, live jobs
  // or a live call refuse the rewind instead of racing it.
  if (req.method === 'POST' && req.url === '/reset') {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      const why = busy
        ? 'a turn is running'
        : inbox.length
          ? 'the inbox is not empty'
          : machine.jobs.length
            ? `jobs running: ${machine.jobs.join(', ')}`
            : organ?.status().live || organ?.status().ringing
              ? 'a call is live'
              : null
      if (why) {
        res.statusCode = 409
        res.end(JSON.stringify({ error: `reset refused — ${why}` }))
        return
      }
      try {
        const at = String(JSON.parse(Buffer.concat(chunks).toString() || '{}').at ?? '')
        const stats = resetTape(file, at)
        ;({ machine, tape, seeded, devices } = createBerry())
        organ = wire()
        clients.forEach((ws) => hello(ws))
        console.log(
          `reset → ${at.slice(0, 12)}: ${stats.dropped} blocks dropped, ${stats.swept} blobs swept`,
        )
        res.end(JSON.stringify({ ok: true, ...stats }))
      } catch (e: any) {
        res.statusCode = 400
        res.end(JSON.stringify({ error: String(e?.message ?? e) }))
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
    res.end(JSON.stringify({ blocks: tape.blocks.slice(start, i), start, done: start === 0 }))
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
      if (size > 64 << 20) {
        res.statusCode = 413
        res.end('{"error":"over the 64 MiB upload limit"}')
        return
      }
      const { blob, size: n } = machine.blobs.save(Buffer.concat(chunks).toString('base64'))
      const payload: Record<string, unknown> = { blob, size: n }
      const media = q.get('media')
      const name = q.get('name')
      if (media) payload.media = media
      if (name) payload.name = name
      const b = machine.main.append('data', payload, 'user')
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
    res.setHeader('Content-Type', String(b!.payload?.media ?? 'application/octet-stream'))
    res.end(Buffer.from(data, 'base64'))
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
    res.end(JSON.stringify({ block: tape.blocks[i], i }))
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
    broadcast({ type: 'block', block, i: tape.blocks.length - 1 })
    // The voice observes the tape like any display (§7: output is reading):
    // what lands on a live call line gets spoken.
    organ?.onBlock(block)
  }
  const o = voice
    ? voiceDoor({ machine, voice, redact, enqueue, changed: () => broadcast(state()) })
    : undefined
  // The voice attaches to the device bus: voice_call's #!voice text runs here.
  if (o) devices.set('voice', o.dial)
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
  const history = tape.blocks.slice(-300)
  send(ws, { ...state(), history, historyStart: tape.blocks.length - history.length })
  send(ws, { type: busy ? 'busy' : 'idle' })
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
    if (!enqueue({ text: msg.text.trim(), by: 'user' }))
      send(ws, { type: 'error', message: 'the inbox is full — the machine is far behind' })
  })

  ws.on('close', () => clients.delete(ws))
  ws.on('error', () => clients.delete(ws))
})

http.listen(PORT, () => {
  const s = state()
  console.log(
    `berry listening on :${PORT}  [${s.model}]  ${s.blocks} blocks, ${s.tools.length} tools in the table`,
  )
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
