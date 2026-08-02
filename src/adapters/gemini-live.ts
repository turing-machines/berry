import { GoogleGenAI, Modality } from '@google/genai'
import type { LiveConnectConfig, LiveServerMessage } from '@google/genai'

import type { Voice, VoiceEvent, VoiceInput, VoiceOpts, VoiceSession, VoiceWires } from '../voice.ts'

/**
 * The realtime speech driver: below the waist, beside the port. Gemini Live
 * carries the call — hearing, answering and speaking in one vendor session —
 * behind the neutral Voice port of src/voice.ts; swap this module and the
 * voice rides a different wire. The official SDK owns the socket, auth,
 * framing and keepalive; `connect` is injected so the mapping proves offline
 * against a scripted session.
 *
 * The dialect's gaps, degraded honestly at this seam:
 * - No item ids on the wire: a model turn is the unit of speech, so the
 *   adapter mints one item per turn (t1, t2, …) — every audio frame and the
 *   turn's spoken record wear it.
 * - No truncate API: a cut stops the item here (its remaining frames drop),
 *   but the vendor keeps its own belief — the model may think it said the
 *   tail it never played.
 * - Transcription arrives incrementally, both directions: the adapter
 *   accumulates and emits one `heard` when the utterance settles and one
 *   `spoke` per item at the turn boundary — utterances, never keystrokes.
 * - The vendor session is mortal (a hard duration ceiling): resumption
 *   handles flow from the first dial, and a goAway rotates the wire — a
 *   fresh session resumed from the handle, swapped in place; the call above
 *   never learns the seam.
 */

/** The minimal live-session surface the adapter drives (the SDK satisfies it). */
export type GeminiSession = {
  sendClientContent(params: { turns?: unknown; turnComplete?: boolean }): void
  sendRealtimeInput(params: {
    audio?: { data: string; mimeType: string }
    text?: string
    audioStreamEnd?: boolean
  }): void
  sendToolResponse?(params: {
    functionResponses: readonly { id?: string; name?: string; response: Record<string, unknown> }[]
  }): void
  close(): void
}

/** Opens a live session — the real SDK by default, a script under test. */
export type GeminiConnect = (params: {
  apiKey: string
  model: string
  config: LiveConnectConfig
  callbacks: {
    onopen?: () => void
    onmessage: (m: LiveServerMessage) => void
    onerror?: (e: unknown) => void
    onclose?: (e: unknown) => void
  }
}) => Promise<GeminiSession>

const MODEL_DEFAULT = 'gemini-3.1-flash-live-preview'
// The dialect's PCM16 physics: 16 kHz in, 24 kHz out.
const HEAR = 16000
const SPEAK = 24000
// Input transcription increments that arrive while a model turn is open
// would otherwise wait for its close — a short quiet after the last
// increment flushes the utterance whole.
const HEARD_QUIET_MS = 400
// The mic coalescer: one JSON+base64 message per capture chunk is pure
// overhead; frames gather to ~60 ms per message.
const MIC_BATCH_BYTES = Math.round((HEAR * 60) / 1000) * 2

const b64 = (data: Uint8Array) =>
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64')
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'))

const sdkConnect: GeminiConnect = async ({ apiKey, model, config, callbacks }) =>
  (await new GoogleGenAI({ apiKey }).live.connect({
    model,
    config,
    callbacks,
  })) as unknown as GeminiSession

/**
 * The Voice port over Gemini Live. Configured from the environment like the
 * text driver: GEMINI_API_KEY enables it, BERRY_VOICE_MODEL and BERRY_VOICE
 * tune it. Returns undefined when no key is present — a machine without a
 * voice, not a broken one.
 */
export function geminiVoice(connect: GeminiConnect = sdkConnect): Voice | undefined {
  const key = process.env.GEMINI_API_KEY
  if (!key) return undefined
  const model = process.env.BERRY_VOICE_MODEL || MODEL_DEFAULT
  const voiceName = process.env.BERRY_VOICE || undefined

  return {
    id: model,
    ...(voiceName ? { voice: voiceName } : {}),
    async connect(opts: VoiceOpts, wires: VoiceWires): Promise<VoiceSession> {
      const declarations = opts.tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.params,
      }))
      const config: LiveConnectConfig = {
        responseModalities: [Modality.AUDIO],
        // The caller's language rides as a hint, so one call's spoken record
        // never scatters across auto-detected languages — while a caller
        // who switches tongues mid-call is still heard.
        inputAudioTranscription: opts.language
          ? { languageHints: { languageCodes: [opts.language] } }
          : {},
        outputAudioTranscription: {},
        sessionResumption: {},
        systemInstruction: { parts: [{ text: opts.system }] },
        ...(voiceName
          ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } } }
          : {}),
        ...(declarations.length
          ? { tools: [{ functionDeclarations: declarations }] as unknown as NonNullable<LiveConnectConfig['tools']> }
          : {}),
      }

      let closed = false
      let told = false
      const tell = (cause: string | null, message?: string) => {
        if (told) return
        told = true
        closed = true
        wires.close({ cause, ...(message ? { message } : {}) })
      }
      const emit = (event: VoiceEvent) => {
        if (!closed) wires.event(event)
      }

      // Per-turn accounting: the minted item, the two speech-text
      // accumulators, and the flush that keeps world-before-agent order.
      let items = 0
      let item: string | null = null
      let heardBuf = ''
      let spokeBuf = ''
      // A generation ended inside the open turn — the next increment starts
      // a new utterance, never fuses onto the previous answer's last words.
      let spokeSeam = false
      const cut = new Set<string>()
      const cancelled = new Set<string>()
      // Each ask's vendor identity, kept for the answer: the name always,
      // the id only when the vendor minted one — an invented id is a
      // rejected response, and a rejected response hangs the session.
      const asked = new Map<string, { id?: string; name: string }>()
      let heardTimer: ReturnType<typeof setTimeout> | null = null
      const flushHeard = () => {
        if (heardTimer !== null) {
          clearTimeout(heardTimer)
          heardTimer = null
        }
        const said = heardBuf.trim()
        heardBuf = ''
        if (said) emit({ kind: 'heard', text: said })
      }
      const openTurn = () => {
        if (item !== null) return
        items += 1
        item = `t${items}`
        flushHeard() // the world spoke first — arrival order is meaning
        emit({ kind: 'turn', open: true })
      }
      const closeTurn = () => {
        flushHeard() // a pure-world turn still witnesses
        if (item === null) return
        const said = spokeBuf.trim()
        spokeBuf = ''
        spokeSeam = false
        if (said) emit({ kind: 'spoke', item, text: said })
        emit({ kind: 'turn', open: false })
        item = null
      }
      const spoke = (text: string) => {
        if (spokeSeam && spokeBuf && text.trim()) spokeBuf += '\n'
        spokeSeam = false
        spokeBuf += text
      }

      const onMessage = (m: LiveServerMessage) => {
        if (closed) return
        const resumption = (m as any).sessionResumptionUpdate
        if (resumption != null) {
          if (resumption.resumable === true && typeof resumption.newHandle === 'string' && resumption.newHandle)
            handle = resumption.newHandle
          return
        }
        if ((m as any).goAway != null) {
          void rotate()
          return
        }
        // A tool ask rides top-level, outside serverContent.
        const calls = (m as any).toolCall?.functionCalls
        if (Array.isArray(calls)) {
          openTurn()
          for (const call of calls) {
            const id = String(call.id ?? call.name ?? '')
            asked.set(id, {
              ...(call.id !== undefined ? { id: String(call.id) } : {}),
              name: String(call.name ?? ''),
            })
            emit({ kind: 'ask', id, name: String(call.name ?? ''), input: (call.args ?? {}) as Record<string, unknown> })
          }
          return
        }
        const revoked = (m as any).toolCallCancellation?.ids
        if (Array.isArray(revoked)) {
          for (const id of revoked) cancelled.add(String(id))
          return
        }
        const sc: any = (m as any).serverContent
        if (sc == null) return
        if (typeof sc.inputTranscription?.text === 'string') {
          heardBuf += sc.inputTranscription.text
          if (heardTimer !== null) clearTimeout(heardTimer)
          heardTimer = setTimeout(flushHeard, HEARD_QUIET_MS)
          ;(heardTimer as any).unref?.()
        }
        const parts: any[] = sc.modelTurn?.parts ?? []
        if (parts.length || typeof sc.outputTranscription?.text === 'string') openTurn()
        for (const part of parts) {
          if (typeof part.inlineData?.data === 'string' && item !== null && !cut.has(item))
            emit({ kind: 'audio', item, data: unb64(part.inlineData.data) })
          // A text part on an audio wire is a leak, not speech: observed as
          // stray JSON fragments after tool responses, and as duplicates of
          // the transcription. The spoken word has ONE witness below.
        }
        if (typeof sc.outputTranscription?.text === 'string') spoke(sc.outputTranscription.text)
        if (sc.generationComplete === true) spokeSeam = true
        if (sc.interrupted === true && item !== null && !cut.has(item)) {
          // The vendor's server VAD saw barge-in — the flowing item is cut.
          cut.add(item)
          emit({ kind: 'cut', item })
        }
        if (sc.turnComplete === true) closeTurn()
      }

      // The active wire — the one vendor session currently carrying the
      // call; rotation swaps it. Every callback is gated on being the active
      // wire's own, so a superseded wire's stragglers never speak.
      let active: GeminiSession | null = null
      let rotating = false
      let handle: string | null = null
      const dialWire = async (cfg: LiveConnectConfig): Promise<GeminiSession> => {
        let self: GeminiSession | null = null
        const mine = () => self !== null && (active === self || active === null)
        self = await connect({
          apiKey: key,
          model,
          config: cfg,
          callbacks: {
            onmessage: (m) => {
              if (mine()) onMessage(m)
            },
            onerror: (e) => {
              if (!closed && mine())
                wires.event({ kind: 'fault', message: e instanceof Error ? e.message : String(e) })
            },
            onclose: (e) => {
              if (mine()) tell(closed ? 'stopped' : 'wire', (e as { reason?: string })?.reason ?? undefined)
            },
          },
        })
        return self
      }
      const rotate = async () => {
        if (rotating || closed) return
        rotating = true
        try {
          const fresh = await dialWire({
            ...config,
            sessionResumption: { ...(handle !== null ? { handle } : {}) },
          })
          if (closed) {
            try {
              fresh.close()
            } catch {
              /* already down */
            }
            return
          }
          // The old wire's open turn folds first, so its spoken words land.
          closeTurn()
          const old = active
          active = fresh
          try {
            old?.close()
          } catch {
            /* the superseded wire's close is gated above */
          }
        } catch (e: any) {
          if (!closed)
            wires.event({ kind: 'fault', message: `the wire's rotation gave out: ${String(e?.message ?? e)}` })
        } finally {
          rotating = false
        }
      }

      const session = await dialWire(config)
      active = session

      // A rejected send is said, never swallowed: a silently dropped tool
      // response leaves the session waiting forever.
      const safely = (act: () => void) => {
        try {
          act()
        } catch (e: any) {
          if (!closed) wires.event({ kind: 'fault', message: String(e?.message ?? e) })
        }
      }

      let micHeld: Uint8Array[] = []
      let micBytes = 0
      const micFlush = () => {
        if (!micBytes) return
        const whole = new Uint8Array(micBytes)
        let off = 0
        for (const part of micHeld) {
          whole.set(part, off)
          off += part.byteLength
        }
        micHeld = []
        micBytes = 0
        safely(() => active?.sendRealtimeInput({ audio: { data: b64(whole), mimeType: `audio/pcm;rate=${HEAR}` } }))
      }

      return {
        rate: { hear: HEAR, speak: SPEAK },
        send(input: VoiceInput) {
          if (closed) return
          if (input.kind === 'audio') {
            micHeld.push(input.data)
            micBytes += input.data.byteLength
            if (micBytes >= MIC_BATCH_BYTES) micFlush()
            return
          }
          if (input.kind === 'text')
            return safely(() =>
              active?.sendClientContent({ turns: [{ role: 'user', parts: [{ text: input.text }] }], turnComplete: true }),
            )
          // A note is context alone: turnComplete false adds it without
          // triggering a generation — the next turn reads it.
          if (input.kind === 'note')
            return safely(() =>
              active?.sendClientContent({ turns: [{ role: 'user', parts: [{ text: input.text }] }], turnComplete: false }),
            )
          if (input.kind === 'answer') {
            if (cancelled.has(input.id)) return // revoked by barge-in — never answered
            const held = asked.get(input.id) ?? { name: input.name ?? input.id }
            asked.delete(input.id)
            return safely(() =>
              active?.sendToolResponse?.({
                functionResponses: [
                  { ...(held.id !== undefined ? { id: held.id } : {}), name: held.name, response: { output: input.text } },
                ],
              }),
            )
          }
          if (input.kind === 'cut') cut.add(input.item)
        },
        close() {
          if (closed) return
          closed = true
          safely(() => active?.close())
          tell('stopped')
        },
      }
    },
  }
}
