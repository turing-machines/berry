import type { WebSocket } from 'ws'

import type { Block, Hash } from './core/block.ts'
import type { Machine } from './core/machine.ts'
import type { Args, Redactor } from './core/ports.ts'
import { Line } from './core/tape.ts'
import { messages, spoken, stringify } from './core/aci/window.ts'
import { BUDGETS } from './core/budgets.ts'

/**
 * The voice: a live speech device on the port plane (§7 of the concept —
 * a device is description plus a driver). A realtime speech-to-speech model
 * carries the call itself — it hears, answers and speaks — and Berry treats
 * the session exactly as §4 prescribes: an external source with internal
 * state that periodically commits blocks to the tape. Utterances become
 * blocks; audio frames never do. Nothing here touches the waist: no new
 * block type, no new systool, no core change.
 *
 * A CALL IS A LINE — the §6 calling convention, applied by the port. And
 * DIALING IS A TOOL: `voice_call` in the genesis inventory, a code body whose
 * interpreter is the "voice" device on the peripheral bus (`#!voice`) and
 * whose text is the voice's standing instruction — the persona lives on
 * the tape, machine-revisable, and the realtime model's image assembles
 * from the tape exactly as any model's does. The button, the agent's own
 * decision and a typed "call me" are one path: invoking the tool. Dialing
 * opens the line at once — the ring IS the tape state — and the vendor leg
 * dials lazily when a display attaches its microphone; an unanswered ring
 * folds back as a missed result. The live session is the line's stepper;
 * the machine works on main, undisturbed. The two lines talk only by
 * merge-messages:
 *
 * - dial            → the `call` tool runs on the voice device: a `call`
 *                     block on main, a seeded, named line — the ring
 * - the caller      → `user` blocks by "user" on the call line (ASR is the
 *                     keyboard; the witness may drift, the line absorbs it)
 * - the voice       → `assistant` blocks by "voice" on the call line — mouth
 *                     attribution is structural: assistant-on-main is the
 *                     machine, assistant-on-the-call-line is the voice
 * - work handed     → a `user` block "[voice → line] …" by "voice" merged
 *                     onto main at the act — an externally initiated step
 *                     (axiom 2); the arrow names the call line, so the
 *                     machine dispatches work with deliver aimed back at it
 * - words back      → `user` blocks landing on the call line from beyond the
 *                     call — the port's "[report] …" by "berry", a process's
 *                     delivery by its name — spoken by the organ, which
 *                     observes its own line (§7: output is reading)
 * - hang            → a `result` on main, second parent the call line's tip —
 *                     the screen completes; the line lives on by name
 * - which model     → a `config/voice` cell on the call line, change-gated
 *                     like the core's own `config/model` — provenance
 *                     scoped to the line it describes
 */

// ── the live port: what the organ speaks with any realtime dialect ──────────
// Port-plane contract, deliberately not in core/ports.ts: the core never
// streams, so the waist never learns these shapes.

export type VoiceEvent =
  | { kind: 'audio'; item: string; data: Uint8Array }
  | { kind: 'heard'; text: string }
  | { kind: 'spoke'; item: string; text: string }
  | { kind: 'ask'; id: string; name: string; input: Record<string, unknown> }
  | { kind: 'turn'; open: boolean }
  | { kind: 'cut'; item: string }
  | { kind: 'fault'; message: string }

export type VoiceInput =
  | { kind: 'audio'; data: Uint8Array }
  | { kind: 'text'; text: string }
  /** Context without generation: the session reads it on its next turn. */
  | { kind: 'note'; text: string }
  | { kind: 'answer'; id: string; name?: string; text: string }
  | { kind: 'cut'; item: string }

export type VoiceWires = {
  event(e: VoiceEvent): void
  /** Fires exactly once, however the session ends. */
  close(end: { cause: string | null; message?: string }): void
}

export type VoiceTool = {
  name: string
  description: string
  /** A JSON-schema object the dialect renders into its declaration format. */
  params: Record<string, unknown>
}

export type VoiceOpts = {
  system: string
  tools: VoiceTool[]
  /** BCP-47 transcription hint — the caller's own pick rides the dial. */
  language?: string
}

export type VoiceSession = {
  rate: { hear: number; speak: number }
  send(input: VoiceInput): void
  close(): void
}

export type Voice = {
  /** The realtime model id — stamped into config/voice as provenance. */
  id: string
  /** The vendor voice name, when configured — provenance beside the id. */
  voice?: string
  connect(opts: VoiceOpts, wires: VoiceWires): Promise<VoiceSession>
}

// ── the voice's one working hand ────────────────────────────────────────────
// A realtime model converses well and works badly (the proven scar), so the
// working tools never ride the line: the session holds exactly one hand, and
// it routes the ask to the machine — whose reply is dressed back to be
// spoken. The hand is the contract of being a voice and stays in the driver; the
// PERSONA is the call tool's text on the tape — never a constant here.

const BYE: VoiceTool = {
  name: 'bye',
  description:
    'End the call when the conversation is complete. Say your brief goodbye FIRST, in this same turn, then call bye — the line closes by itself after your last words finish sounding. Never call it with words still owed.',
  params: { type: 'object', properties: {} },
}

const TASK: VoiceTool = {
  name: 'task',
  description:
    'Hand real work to the machine beside you — a thing to make, find, fix or fetch: files, code, tools, anything beyond conversation. Call it first, in the same turn, before the spoken acknowledgement — a turn that ends with only speech has handed nothing. Conversation needs no hand: never invent a task for chat. When the work finishes you will see its report — tell the caller briefly, in their own language.',
  params: {
    type: 'object',
    properties: {
      text: {
        type: 'string',
        description:
          'the request alone, complete and self-contained — every detail that matters for this task',
      },
    },
    required: ['text'],
  },
}

/** How much of the conversation the voice joins with — spoken context is cheap to clip. */
const TAIL = { window: 6_000, block: 600 }
/** A report longer than this is clipped for the ear; the full text is on the tape. */
const REPORT = 4_000
/** The patience wall: a forgotten line does not run forever. */
const CALL_MS = 30 * 60_000
/** How long a ring stands before it folds back as missed. */
const RING_MS = 90_000

/** One speech frame on the wire: [1 byte item length][item utf8][PCM16 @ rate.speak]. */
const frame = (item: string, data: Uint8Array): Uint8Array => {
  const name = new TextEncoder().encode(item)
  const out = new Uint8Array(1 + name.length + data.length)
  out[0] = name.length
  out.set(name, 1)
  out.set(data, 1 + name.length)
  return out
}

export type VoiceDeps = {
  machine: Machine
  voice: Voice
  redact: Redactor
  /**
   * Wake the machine: the ask is already on the tape (acts land at the
   * act); waking only schedules the catching-up, and the machine's own
   * reactive law decides whether a turn is earned.
   */
  wake(): Promise<void>
  /** Device state moved (ringing, attached, ended) — the port tells displays. */
  changed(): void
}

export type VoiceOrgan = {
  /**
   * The "voice" device on the peripheral bus: voice_call's code body runs
   * here. Opens the call line at once — the ring is tape state — and
   * returns; the vendor leg waits for a display to attach its microphone.
   */
  dial(text: string, args: Args): Promise<string>
  /** The door: a display attaches the media path to the ringing line here. */
  connection(ws: WebSocket, url: URL): void
  /** The user refused the ring: it folds back as a declined result. */
  decline(): void
  /** Device state for the port's state broadcast — the wire's ephemera. */
  status(): { ringing: string | null; live: boolean }
  /**
   * The organ observes the tape (§7: output is reading) — the port feeds it
   * every appended block, and whatever lands on the live call line from
   * beyond the call — the port's report, a spawn's delivery — is spoken.
   */
  onBlock(block: Block): void
  /**
   * The line moved under a turn (or a wake settled): the organ reads which
   * asks the machine's view covered (machine.coverage against tape order) and
   * reports once per covering turn — the report's words are the tape's own
   * newest reply, never a value threaded through the port.
   */
  turned(): void
}

/**
 * The door: one live call at a time, carried over one WebSocket. Binary
 * frames are the caller's PCM16 mic; the session's speech returns as binary
 * frames; everything else is small JSON. The organ commits utterances to the
 * call line as they settle and relays barge-in cuts; it holds no state the
 * tape cannot rebuild, except the live wire itself.
 */
export function voiceDoor(deps: VoiceDeps): VoiceOrgan {
  const { machine, voice, redact, wake, changed } = deps
  let live = false
  let observer: ((block: Block) => void) | undefined
  let onTurned: (() => void) | undefined

  /** A ring: the line stands on the tape, the media path does not yet. */
  type Ring = {
    callId: string
    lineName: string
    line: Line
    /** The call tool's text past its shebang — the voice's instruction. */
    instruction: string
    language?: string
    timer: ReturnType<typeof setTimeout>
  }
  let ring: Ring | undefined

  /** The conversation so far, rendered for the voice's own context. */
  const tail = () => {
    const items = messages(machine.tape, machine.root.tip, { ...BUDGETS, ...TAIL })
    return items
      .filter((it) => it.role === 'user' || it.role === 'assistant')
      .map((it) => `${it.role === 'user' ? 'caller' : 'you'}: ${it.text}`)
      .join('\n')
  }

  /** Provenance on the line: which voice model carries it — when it changed. */
  const provenance = (line: Line) => {
    const cfg: Record<string, unknown> = { id: voice.id }
    if (voice.voice) cfg.voice = voice.voice
    let prior: unknown
    for (const b of machine.tape.trajectory(line.tip)) {
      if (b.type === 'set' && b.payload?.key === 'config/voice') {
        prior = b.payload.value
        break
      }
    }
    if (JSON.stringify(prior) !== JSON.stringify(cfg))
      line.append('set', { key: 'config/voice', value: cfg }, 'port')
  }

  /**
   * A call line that ended closes like a finished run: the name re-binds
   * to the line's tip — reading by name keeps working — and the head
   * retires, for a line that will never advance again holds no promise.
   * The closing ref is authored by the line's own name — the structural
   * signature every reader recognizes closure by, machine and port alike.
   */
  const closeLine = (lineName: string) => {
    const tip = machine.tape.heads.get(lineName)
    if (!tip) return
    new Line(machine.tape, tip, lineName).append('ref', { name: lineName, at: tip }, lineName)
    machine.tape.dropHead(lineName)
  }

  /** An unanswered or refused ring folds back the way every call does. */
  const unrung = (output: string) => {
    if (!ring) return
    clearTimeout(ring.timer)
    machine.root.merge(
      'result',
      { id: ring.callId, name: 'voice', output },
      'port',
      ring.line.tip!,
    )
    closeLine(ring.lineName)
    ring = undefined
    changed()
  }
  const missed = () => unrung('missed — nobody picked up')
  const decline = () => unrung('declined — the user refused the call')

  /**
   * voice_call's execution: open the line NOW — the ring is tape state,
   * visible to every display — and return. The instruction is the body
   * past its shebang: the voice's image assembles from the tape, the way
   * every model's does. The vendor leg waits for the pickup.
   */
  const dial = async (text: string, args: Args): Promise<string> => {
    if (live) return 'a call is already live — one line at a time'
    if (ring) return `the call is already ringing on "${ring.lineName}" — waiting for a pickup`
    const nl = text.indexOf('\n')
    const instruction = (nl < 0 ? '' : text.slice(nl + 1)).trim()
    if (!instruction)
      return 'fault: voice_call has no text past its shebang — the voice would join with no instruction'
    // The device's charitable dialect: named args carry "language";
    // positional words are not dropped — they ride into the call line's
    // opening, where the voice reads them like any first input.
    const named = (typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<
      string,
      unknown
    >
    const language =
      typeof named.language === 'string' && named.language ? String(named.language) : undefined
    const dialed: Record<string, unknown> = { model: voice.id }
    if (voice.voice) dialed.voice = voice.voice
    if (language) dialed.language = language
    if (typeof args === 'string' || Array.isArray(args)) dialed.args = args
    const callId = `call_${machine.tape.blocks.length.toString(36)}`
    const site = machine.root.append(
      'call',
      { id: callId, name: 'voice', args: JSON.stringify(dialed) },
      'port',
    )
    const lineName = `voice@${site.hash.slice(0, 12)}`
    machine.root.append('ref', { name: lineName, at: site.hash }, 'port')
    const line = new Line(machine.tape, site.hash, lineName)
    line.append('user', stringify(dialed), 'port')
    provenance(line)
    ring = { callId, lineName, line, instruction, language, timer: setTimeout(missed, RING_MS) }
    changed()
    return `ringing — the call line is "${lineName}"; every display shows the incoming call until someone picks up`
  }

  const connection = (ws: WebSocket, url: URL) => {
    const say = (msg: unknown) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
    }
    if (live) {
      say({ type: 'refused', message: 'a call is already live' })
      ws.close()
      return
    }
    if (!ring) {
      say({ type: 'refused', message: 'nothing is ringing — dialing is the voice_call tool\'s act' })
      ws.close()
      return
    }
    // The pickup: the ringing line becomes this connection's call.
    const { callId, lineName, line, instruction, language: dialedLanguage } = ring
    clearTimeout(ring.timer)
    ring = undefined
    live = true
    changed()

    let session: VoiceSession | undefined
    let heardCount = 0
    let spokeCount = 0
    let ended = false
    const end = (cause: string, message?: string) => {
      if (ended) return
      ended = true
      live = false
      observer = undefined
      onTurned = undefined
      clearTimeout(wall)
      session?.close()
      changed()
      // The screen completes: a result on main, second parent the line's
      // tip — the call folds back the way every callee does (§6) — and
      // the line closes: its words live on under the name, headless.
      if (line.tip) {
        machine.root.merge(
          'result',
          {
            id: callId,
            name: 'voice',
            output: `call ended (${cause}) — ${heardCount} heard, ${spokeCount} spoken; the line lives on as "${lineName}"`,
          },
          'port',
          line.tip,
        )
        closeLine(lineName)
      }
      say({ type: 'closed', cause, ...(message ? { message } : {}) })
      ws.close()
    }
    const wall = setTimeout(() => end('worn', 'the call outlived its patience wall'), CALL_MS)

    // THE SESSION IS A DISPLAY: it holds no machine-state belief the tape
    // did not produce. A realtime model asked about work it never handed
    // confabulates from silence — so the organ keeps the silence filled: a
    // [machine state] note, derived from the tape's own acts, enters the
    // session's context on every change. Asks and reports are listed as the
    // tape's facts, and RUNNING work is the machine's own leash register —
    // a voice that cannot see what runs invents work that ended (the
    // "research continues" confabulation). The note fires at the ask and
    // at every delivery; a finished run has already left the register by
    // the time its delivery is observed, so the note never lags.
    const hands: string[] = []
    let reports = 0
    const note = () => {
      session?.send({
        kind: 'note',
        text:
          `[machine state — the tape's record for this call; the WHOLE truth: an ask not listed was never handed, work not listed as running is NOT running, whatever you remember] ` +
          `handed: ${hands.length ? hands.map((t) => `"${t}"`).join('; ') : '(nothing)'}` +
          `; reports delivered: ${reports}` +
          `; running now: ${machine.procs.join(', ') || '(nothing)'}`,
      })
    }

    // Machine reports wait while speech is open: a dress sent mid-generation
    // cancels the answer it interrupts (the proven scar) — one report speaks
    // per turn close, and an idle line speaks it at once.
    const dresses: string[] = []
    let turnOpen = false
    let dressInFlight = false
    // The voice said goodbye: nothing new is spoken, and the client hangs
    // when the last words finish sounding — the speaker owns the playback
    // clock, so the knowledge lives where it already exists.
    let parting = false
    const pump = () => {
      if (turnOpen || dressInFlight || !dresses.length || ended || parting) return
      dressInFlight = true
      session?.send({ kind: 'text', text: dresses.shift()! })
    }
    // Asks awaiting their covering turn, in tape order. Coverage is the
    // machine's own statement (machine.coverage), read against the tape's arrow
    // of time — never a callback threaded through the port: one turn that
    // covered N asks yields exactly one report, by construction.
    const pendingAsks: Array<{ index: number }> = []
    const turned = () => {
      if (ended || !pendingAsks.length) return
      const coveredAt = machine.coverage ? (machine.tape.indexOf(machine.coverage) ?? -1) : -1
      const covered = pendingAsks.filter((a) => a.index <= coveredAt)
      if (!covered.length) return
      // The report's words are the tape's, not a return value: the newest
      // machine reply on main — right even when the covering turn was woken
      // from inside the core. No words newer than the asks yet? They stay
      // pending; a later turn settles them.
      let reply: Block | undefined
      for (const b of machine.tape.trajectory(machine.root.tip)) {
        if (b.type === 'assistant' && b.by === machine.root.name) {
          reply = b
          break
        }
      }
      const newest = Math.max(...covered.map((a) => a.index))
      if (!reply || (machine.tape.indexOf(reply.hash) ?? -1) <= newest) return
      for (const a of covered) pendingAsks.splice(pendingAsks.indexOf(a), 1)
      // A quoting message: the reply stays where the machine said it — the
      // merge's second parent names it, the observer below materializes it.
      line.merge('user', { head: '[report]' }, machine.root.name!, reply.hash)
    }

    /**
     * The line's observer (§7: output is reading — the session materializes
     * its line's content the way a display plays audio). Anything
     * user-typed landing on the call line from beyond the call — the port's
     * report, a spawn's delivery, whoever wrote it — is dressed and spoken.
     */
    const onLineBlock = (b: Block) => {
      if (ended) return
      if (b.type !== 'user') return
      if (b.by === 'user' || b.by === 'voice' || b.by === 'port') return
      // On the call line: its first parent is the line's head — the append
      // observes before the head advances, so the head still names the
      // parent, not the block itself.
      if (machine.tape.heads.get(lineName) !== b.parents[0]) return
      // A quoting message speaks its merged tip; literal words speak as is.
      // The envelope head rides INSIDE the protocol bracket, never beside
      // the substance: a marker left in the speakable part gets spoken (the
      // "[report]" said aloud) — the bracket law owns every marker.
      const head = (b.payload as { head?: unknown } | null)?.head
      const text =
        typeof head === 'string' && b.parents[1]
          ? (spoken(machine.tape, b.parents[1]) ?? '').trim()
          : String(b.payload)
      const clipped = text.length > REPORT ? `${text.slice(0, REPORT)} … (the full text is in the chat)` : text
      reports++
      note()
      dresses.push(
        `[machine report${typeof head === 'string' ? ` ${head}` : ''} — for your eyes: tell the caller the substance briefly, in their own language, in your own spoken words, once — never repeat a report already told; if this adds nothing new to what you already said, one short sentence is enough] ${clipped}`,
      )
      pump()
    }

    const wires: VoiceWires = {
      event(e) {
        if (ended) return
        if (e.kind === 'audio') {
          if (ws.readyState === ws.OPEN) ws.send(frame(e.item, e.data))
        } else if (e.kind === 'heard') {
          // The caller spoke: outside words land as the port lands any words
          // — on the call line, where the witness's drift stays quarantined.
          // Nothing rides the wire: a caption is a projection of the tape,
          // and every display already watches the tape.
          heardCount++
          line.append('user', redact(e.text), 'user')
        } else if (e.kind === 'spoke') {
          // The voice's own mouth, structurally attributed: assistant blocks
          // on the call line are the voice; on main, the machine.
          spokeCount++
          line.append('assistant', redact(e.text), 'voice')
        } else if (e.kind === 'turn') {
          if (e.open) {
            turnOpen = true
            dressInFlight = false
          } else {
            turnOpen = false
            // The goodbye's turn closed: its frames are all relayed — tell
            // the far end, whose playback clock knows when they fall silent.
            if (parting) say({ type: 'parting' })
            else pump()
          }
        } else if (e.kind === 'cut') {
          say({ type: 'cut', item: e.item })
        } else if (e.kind === 'ask') {
          if (e.name === BYE.name) {
            parting = true
            session?.send({
              kind: 'answer',
              id: e.id,
              name: e.name,
              text: 'the line closes after your goodbye finishes sounding',
            })
            if (!turnOpen) say({ type: 'parting' })
            return
          }
          if (e.name !== TASK.name) {
            session?.send({ kind: 'answer', id: e.id, name: e.name, text: `no hand named "${e.name}" — only task exists` })
            return
          }
          const text = String(e.input.text ?? '').trim()
          if (!text) {
            session?.send({ kind: 'answer', id: e.id, name: e.name, text: 'nothing handed — task needs "text"' })
            return
          }
          // THE ACT LANDS NOW (§7: input is an externally initiated step —
          // the append happens at initiation). An ask queued only in process
          // memory would be an act a crash loses silently, and one the tape
          // — the arbiter every watcher trusts — rightly denies ever
          // happened. The block is written here; only the turn that answers
          // it waits in the mailbox. The arrow names the call line, and the
          // head carries the dispatch protocol AT THE POINT OF USE — the law
          // alone, a window away, proved too far to hold a working model.
          const ask = machine.root.merge(
            'user',
            `[voice → ${lineName} — dispatch, not work: sys_spawn each task with deliver: "${lineName}"; answer in one short line, it is spoken] ${text}`,
            'voice',
            line.tip!,
          )
          hands.push(text.length > 80 ? `${text.slice(0, 80)}…` : text)
          pendingAsks.push({ index: machine.tape.indexOf(ask.hash)! })
          void wake()
          session?.send({
            kind: 'answer',
            id: e.id,
            name: e.name,
            text: `handed and on the tape (${ask.hash.slice(0, 8)}) — the machine works beside the call; you will see its report`,
          })
          note()
        } else if (e.kind === 'fault') {
          say({ type: 'fault', message: e.message })
        }
      },
      close(closeEnd) {
        end(closeEnd.cause ?? 'wire', closeEnd.message)
      },
    }

    // The voice's image, assembled from the tape: the call tool's text is
    // the instruction, the conversation tail is the context — nothing about
    // this call lives anywhere but the tape and the wire below it.
    const language = dialedLanguage ?? url.searchParams.get('lang') ?? undefined
    const seen = tail()
    void voice
      .connect(
        {
          system: seen
            ? `${instruction}\n\nThe conversation so far — you may be joining mid-way:\n${seen}`
            : instruction,
          tools: [TASK, BYE],
          ...(language ? { language } : {}),
        },
        wires,
      )
      .then((s) => {
        if (ended) {
          s.close()
          return
        }
        session = s
        observer = onLineBlock
        onTurned = turned
        // The wire carries only what the tape cannot: sound and time. The
        // rates are the device's physics; everything else about the call —
        // words, config, lifecycle — is already on the tape.
        say({ type: 'ready', rate: s.rate })
      })
      .catch((e: any) => {
        say({ type: 'refused', message: String(e?.message ?? e) })
        end('refused')
      })

    ws.on('message', (raw, isBinary) => {
      if (ended) return
      if (isBinary) {
        const buf = Array.isArray(raw) ? Buffer.concat(raw) : raw instanceof ArrayBuffer ? Buffer.from(raw) : raw
        session?.send({ kind: 'audio', data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) })
        return
      }
      let msg: any
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      if (msg.type === 'hang') end(parting ? 'parted' : 'hung')
    })
    ws.on('close', () => end('dropped'))
    ws.on('error', () => end('dropped'))
  }

  return {
    dial,
    connection,
    decline,
    onBlock: (b) => observer?.(b),
    turned: () => onTurned?.(),
    status: () => ({ ringing: ring?.lineName ?? null, live }),
  }
}
