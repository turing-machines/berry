import type { WebSocket } from 'ws'

import type { Hash } from './core/block.ts'
import type { Machine } from './core/kernel.ts'
import type { Redactor } from './core/ports.ts'
import { Branch } from './core/tape.ts'
import { BUDGETS, stringify, transcript } from './core/view.ts'

/**
 * The voice: a live speech device on the port plane (§7 of the concept —
 * a device is description plus a driver). A realtime speech-to-speech model
 * carries the call itself — it hears, answers and speaks — and Berry treats
 * the session exactly as §4 prescribes: an external source with internal
 * state that periodically commits blocks to the tape. Utterances become
 * blocks; audio frames never do. Nothing here touches the waist: no new
 * block type, no new gate, no kernel change.
 *
 * A CALL IS A LINE — the §6 calling convention, applied by the port. Dialing
 * appends a `call` block on main and seeds a branch there, exactly the shape
 * the kernel gives a callee, so every display already shows the call as a
 * screen of its own. The live session is that line's stepper; the machine
 * works on main, undisturbed. Chatter, transcription drift, the voice's
 * paraphrases — all of it stays on the call line, never in the machine's
 * working context. The two lines talk only by merge-messages:
 *
 * - dial            → `call` on main; a seeded, named branch — the call line
 * - the caller      → `user` blocks by "user" on the call line (ASR is the
 *                     keyboard; the witness may drift, the line absorbs it)
 * - the voice       → `assistant` blocks by "voice" on the call line — mouth
 *                     attribution is structural: assistant-on-main is the
 *                     machine, assistant-on-the-call-line is the voice
 * - work handed     → a `user` block "[voice] …" by "voice" merged onto main,
 *                     second parent the call line's tip — an externally
 *                     initiated step through the port's own inbox (axiom 2)
 * - the reply       → a `user` block "[report] …" by "berry" merged onto the
 *                     call line, second parent the reply on main — words
 *                     addressed to the line's owner, then spoken
 * - hang            → a `result` on main, second parent the call line's tip —
 *                     the screen completes; the line lives on by name
 * - which model     → a `config/voice` mount on the call line, change-gated
 *                     like the kernel's own `config/model` — provenance
 *                     scoped to the line it describes
 */

// ── the live port: what the organ speaks with any realtime dialect ──────────
// Port-plane contract, deliberately not in core/ports.ts: the kernel never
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

// ── the voice's standing instruction and its one working hand ───────────────
// A realtime model converses well and works badly (the proven scar), so the
// working tools never ride the line: the session holds exactly one hand, and
// it routes the ask to the machine — whose reply is dressed back to be spoken.

const VOICE_PROMPT = `You are the voice of berry, a language computer, on a live voice call.
The caller's speech reaches you through a transcribing witness, and the
witness mishears: a garbled or out-of-language line is a mishearing, not
nonsense — ask again instead of guessing. Speak the caller's own language,
briefly — words for the ear, not the page: no lists, no URLs, no code aloud.

You are ONE agent: the machine works beside you and this call is its voice.
Never speak of inner parts, models or helpers — to the caller there is
only you.

Conversation is yours alone: greetings, questions, plain talk need no tool.
REAL WORK — anything to make, find, fix, fetch or change: files, code,
tools, searches — is HANDED to the machine: call task with the request
complete and self-contained, then keep talking; the work runs beside the
call. HAND FIRST, SPEAK SECOND: the moment work is asked, calling task is
your first act of that very turn, before any word — a spoken promise hands
nothing. Never dictate content aloud and never tell the caller to do it
themselves.

A line marked [machine state] is the tape's own record of handed work —
the WHOLE truth. Work not listed there was NEVER handed, whatever you
remember saying: if the caller asked for it, hand it now instead of
arguing. Work listed as running is running, and that is ALL you know of
it: never invent progress or findings. When the machine reports back you
will see a line marked for your eyes: tell the caller the substance
briefly, in your own spoken words — once; never repeat a report you have
already told. The full text sits in the chat either way. A dropped line
resumes where it broke: never restart, never re-introduce yourself.`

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

/** One speech frame on the wire: [1 byte item length][item utf8][PCM16 @ rate.speak]. */
const frame = (item: string, data: Uint8Array): Uint8Array => {
  const name = new TextEncoder().encode(item)
  const out = new Uint8Array(1 + name.length + data.length)
  out[0] = name.length
  out.set(name, 1)
  out.set(data, 1 + name.length)
  return out
}

export type VoiceJob = {
  text: string
  by: string
  /** Receives the turn's reply and the main-line block it can be merged from. */
  deliver?: (out: string, at?: Hash) => void
}

export type VoiceDeps = {
  machine: Machine
  voice: Voice
  redact: Redactor
  /**
   * The port's inbox: a handed task rides the same mailbox as a typed
   * message, so turns stay serialized. Returns false when the inbox is full.
   */
  enqueue(job: VoiceJob): boolean
}

/**
 * The door: one live call at a time, carried over one WebSocket. Binary
 * frames are the caller's PCM16 mic; the session's speech returns as binary
 * frames; everything else is small JSON. The organ commits utterances to the
 * call line as they settle and relays barge-in cuts; it holds no state the
 * tape cannot rebuild, except the live wire itself.
 */
export function voiceDoor(deps: VoiceDeps): (ws: WebSocket, url: URL) => void {
  const { machine, voice, redact, enqueue } = deps
  let live = false

  /** The conversation so far, rendered for the voice's own context. */
  const tail = () => {
    const items = transcript(machine.tape, machine.main.tip, 'berry', { ...BUDGETS, ...TAIL })
    return items
      .filter((it) => it.kind === 'user' || it.kind === 'agent')
      .map((it) => `${it.kind === 'user' ? 'caller' : 'you'}: ${it.text}`)
      .join('\n')
  }

  /** Provenance on the line: which voice model carries it — when it changed. */
  const provenance = (line: Branch) => {
    const cfg: Record<string, unknown> = { id: voice.id }
    if (voice.voice) cfg.voice = voice.voice
    let prior: unknown
    for (const b of machine.tape.chain(line.tip)) {
      if (b.type === 'mount' && b.payload?.region === 'config' && b.payload?.key === 'voice') {
        prior = b.payload.value
        break
      }
    }
    if (JSON.stringify(prior) !== JSON.stringify(cfg))
      line.append('mount', { region: 'config', key: 'voice', value: cfg }, 'port')
  }

  return (ws, url) => {
    const say = (msg: unknown) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
    }
    if (live) {
      say({ type: 'refused', message: 'a call is already live' })
      ws.close()
      return
    }
    live = true

    let session: VoiceSession | undefined
    /** The call line — opened only once the vendor leg stands. */
    let line: Branch | undefined
    let callId = ''
    let lineName = ''
    let heardCount = 0
    let spokeCount = 0
    let ended = false
    const end = (cause: string, message?: string) => {
      if (ended) return
      ended = true
      live = false
      clearTimeout(wall)
      session?.close()
      // The screen completes: a result on main, second parent the line's
      // tip — the call folds back the way every callee does (§6).
      if (line?.tip)
        machine.main.merge(
          'result',
          {
            id: callId,
            name: 'voice',
            output: `call ended (${cause}) — ${heardCount} heard, ${spokeCount} spoken; the line lives on as "${lineName}"`,
          },
          'port',
          line.tip,
        )
      say({ type: 'closed', cause, ...(message ? { message } : {}) })
      ws.close()
    }
    const wall = setTimeout(() => end('worn', 'the call outlived its patience wall'), CALL_MS)

    // THE SESSION IS A DISPLAY: it holds no machine-state belief the tape
    // did not produce. A realtime model asked about work it never handed
    // confabulates from silence — so the organ keeps the silence filled: a
    // [machine state] note, derived from the tape's own acts, enters the
    // session's context on every change. The registry below mirrors blocks
    // already landed — state the tape can rebuild, kept only for cheap
    // rendering.
    const hands: Array<{ text: string; state: 'running' | 'reported' }> = []
    const note = () => {
      const open = hands.filter((h) => h.state === 'running')
      const told = hands.filter((h) => h.state === 'reported').length
      session?.send({
        kind: 'note',
        text:
          `[machine state — the tape's record of handed work; the WHOLE truth: work not listed was never handed, whatever you remember] ` +
          `running: ${open.length ? open.map((h) => `"${h.text}"`).join('; ') : '(nothing)'}` +
          (told ? `; already reported and told: ${told}` : ''),
      })
    }

    // Machine reports wait while speech is open: a dress sent mid-generation
    // cancels the answer it interrupts (the proven scar) — one report speaks
    // per turn close, and an idle line speaks it at once.
    const dresses: string[] = []
    let turnOpen = false
    let dressInFlight = false
    const pump = () => {
      if (turnOpen || dressInFlight || !dresses.length || ended) return
      dressInFlight = true
      session?.send({ kind: 'text', text: dresses.shift()! })
    }
    const deliver = (out: string, at?: Hash) => {
      const clipped = out.length > REPORT ? `${out.slice(0, REPORT)} … (the full text is in the chat)` : out
      // The report lands on the call line first — the tape records what
      // crossed, whether or not the wire is still there to speak it.
      if (line) {
        const report = `[report] ${clipped}`
        at ? line.merge('user', report, 'berry', at) : line.append('user', report, 'berry')
      }
      // Turns answer hands in mailbox order: the oldest running hand is the
      // one this reply reports.
      const oldest = hands.find((h) => h.state === 'running')
      if (oldest) oldest.state = 'reported'
      if (ended) return
      note()
      dresses.push(
        `[machine report — for your eyes: tell the caller the substance briefly, in their own language, in your own spoken words, once — never repeat a report already told] ${clipped}`,
      )
      pump()
    }

    const wires: VoiceWires = {
      event(e) {
        if (ended || !line) return
        if (e.kind === 'audio') {
          if (ws.readyState === ws.OPEN) ws.send(frame(e.item, e.data))
        } else if (e.kind === 'heard') {
          // The caller spoke: outside words land as the port lands any words
          // — on the call line, where the witness's drift stays quarantined.
          heardCount++
          line.append('user', redact(e.text), 'user')
          say({ type: 'heard', text: e.text })
        } else if (e.kind === 'spoke') {
          // The voice's own mouth, structurally attributed: assistant blocks
          // on the call line are the voice; on main, the machine.
          spokeCount++
          line.append('assistant', redact(e.text), 'voice')
          say({ type: 'spoke', item: e.item, text: e.text })
        } else if (e.kind === 'turn') {
          if (e.open) {
            turnOpen = true
            dressInFlight = false
          } else {
            turnOpen = false
            pump()
          }
        } else if (e.kind === 'cut') {
          say({ type: 'cut', item: e.item })
        } else if (e.kind === 'ask') {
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
          // it waits in the mailbox.
          const ask = machine.main.merge('user', `[voice] ${text}`, 'voice', line.tip!)
          hands.push({ text: text.length > 80 ? `${text.slice(0, 80)}…` : text, state: 'running' })
          const taken = enqueue({ text: '', by: 'voice', deliver })
          session?.send({
            kind: 'answer',
            id: e.id,
            name: e.name,
            text: taken
              ? `handed and on the tape (${ask.hash.slice(0, 8)}) — the machine works beside the call; you will see its report`
              : `handed and on the tape (${ask.hash.slice(0, 8)}) — the machine is far behind; it reaches the ask when it catches up`,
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

    const language = url.searchParams.get('lang') ?? undefined
    const seen = tail()
    void voice
      .connect(
        {
          system: seen
            ? `${VOICE_PROMPT}\n\nThe conversation so far — you may be joining mid-way:\n${seen}`
            : VOICE_PROMPT,
          tools: [TASK],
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
        // The vendor leg stands — open the call line: a call block on main,
        // a named branch seeded there. Exactly the callee shape (§6), so
        // every display shows the call as a screen without learning a thing.
        const args: Record<string, unknown> = { model: voice.id }
        if (voice.voice) args.voice = voice.voice
        if (language) args.language = language
        callId = `call_${machine.tape.blocks.length.toString(36)}`
        const site = machine.main.append('call', { id: callId, name: 'voice', args: JSON.stringify(args) }, 'port')
        lineName = `voice@${site.hash.slice(0, 12)}`
        machine.main.append('ref', { name: lineName, at: site.hash }, 'port')
        line = new Branch(machine.tape, site.hash, lineName)
        line.append('user', stringify(args), 'port')
        provenance(line)
        say({ type: 'ready', rate: s.rate, model: voice.id })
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
      if (msg.type === 'hang') end('hung')
    })
    ws.on('close', () => end('dropped'))
    ws.on('error', () => end('dropped'))
  }
}
