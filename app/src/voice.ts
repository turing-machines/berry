import { useCallback, useEffect, useRef, useState } from 'react'

import { endpoint } from './net'

/**
 * The call engine — the display's half of the voice wire (docs/voice.md).
 * One WebSocket carries everything: binary PCM16 mic frames up, binary
 * speech frames down ([1 byte item length][item utf8][PCM16]), small JSON
 * around them. Web-only by capability: where getUserMedia or AudioContext
 * is missing, the call button simply is not offered.
 *
 * The rate seam is the platform's: the capture context opens at the wire's
 * own hear rate (the audio engine resamples the device clock with a real
 * anti-alias filter), and speech buffers carry their own rate for the graph
 * to resample on the way out. No sample-rate math lives here.
 */

export type VoiceView = {
  readonly status: 'connecting' | 'live' | 'closed'
  readonly muted: boolean
  /** The machine's speech is sounding right now. */
  readonly speaking: boolean
  /** When the line went live (epoch ms) — null before the media path carries. */
  readonly since: number | null
  /** How the call ended — null while it lives; 'hung' is the clean end. */
  readonly cause: string | null
  /** The refusal or wire fault, in the machine's words. */
  readonly fault: string | null
}

export type VoiceHandle = {
  view(): VoiceView
  /** Flip the mic. The track keeps flowing silence, so server VAD never reads mute as a dead line. */
  mute(next?: boolean): void
  hang(): void
}

/**
 * The ringtone: a soft two-tone chime, synthesized — no asset, no network.
 * Starts at once (the browser permitting) and repeats until stopped; the
 * returned function stops it. Autoplay policy may keep it silent until the
 * page has been touched — the overlay still shows the ring.
 */
export function ringtone(): () => void {
  if (typeof AudioContext === 'undefined') return () => {}
  const ctx = new AudioContext()
  void ctx.resume().catch(() => {})
  let stopped = false
  const chime = () => {
    if (stopped || ctx.state !== 'running') return
    const t0 = ctx.currentTime
    for (const [freq, at, dur] of [
      [659.25, 0, 0.5],
      [880, 0.4, 0.75],
    ] as const) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0, t0 + at)
      gain.gain.linearRampToValueAtTime(0.16, t0 + at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(t0 + at)
      osc.stop(t0 + at + dur + 0.05)
    }
  }
  chime()
  const timer = setInterval(chime, 2000)
  return () => {
    stopped = true
    clearInterval(timer)
    void ctx.close().catch(() => {})
  }
}

export const voiceSupported = (): boolean =>
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices?.getUserMedia &&
  typeof AudioContext !== 'undefined' &&
  typeof WebSocket !== 'undefined'

function pcm16Of(samples: Float32Array): ArrayBuffer {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!))
    out[i] = Math.round(s * 0x7fff)
  }
  return out.buffer
}

function floatOf(pcm: Uint8Array): Float32Array {
  // A frame's samples sit right after the 1-byte header and the item name,
  // which is an odd offset as often as not — and an Int16 view demands even
  // alignment. Realign by copy; the frame is small.
  const aligned = pcm.byteOffset % 2 === 0 ? pcm : pcm.slice()
  const ints = new Int16Array(aligned.buffer, aligned.byteOffset, Math.floor(aligned.byteLength / 2))
  const out = new Float32Array(ints.length)
  for (let i = 0; i < ints.length; i++) out[i] = ints[i]! / 0x8000
  return out
}

export function placeCall({ onChange }: { onChange: (view: VoiceView) => void }): VoiceHandle {
  let status: VoiceView['status'] = 'connecting'
  let muted = false
  let speaking = false
  let since: number | null = null
  let cause: string | null = null
  let fault: string | null = null
  const view = (): VoiceView => ({ status, muted, speaking, since, cause, fault })
  const tell = () => onChange(view())

  let ws: WebSocket | null = null
  let mic: MediaStream | null = null
  let inCtx: AudioContext | null = null
  let processor: ScriptProcessorNode | null = null
  let out: AudioContext | null = null
  let speakRate = 24000
  let cursor = 0
  // The machine said goodbye: hang when the last scheduled words fall
  // silent — this end owns the playback clock, so this end knows when.
  let parting = false
  const playing = new Map<string, AudioBufferSourceNode[]>()

  const hangUp = () => {
    try {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'hang' }))
    } catch {
      /* already down */
    }
    if (!ws || ws.readyState !== WebSocket.OPEN) ended('hung')
    try {
      ws?.close()
    } catch {
      /* already down */
    }
  }

  const teardown = () => {
    if (processor) {
      processor.onaudioprocess = null
      try {
        processor.disconnect()
      } catch {
        /* already gone */
      }
      processor = null
    }
    if (mic) {
      for (const track of mic.getTracks()) track.stop()
      mic = null
    }
    void inCtx?.close().catch(() => {})
    void out?.close().catch(() => {})
    inCtx = null
    out = null
    playing.clear()
    speaking = false
  }
  const ended = (why: string | null, said?: string) => {
    if (status === 'closed') return
    status = 'closed'
    cause = why
    if (said) fault = said
    teardown()
    tell()
  }

  // The speaker pump: schedule each frame after the last, per-item sources
  // so a barge-in cut can silence exactly the interrupted utterance.
  const schedule = (item: string, pcm: Uint8Array, rate: number) => {
    if (!out) out = new AudioContext()
    const samples = floatOf(pcm)
    if (!samples.length) return
    const buffer = out.createBuffer(1, samples.length, rate)
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0)
    const source = out.createBufferSource()
    source.buffer = buffer
    source.connect(out.destination)
    const at = Math.max(out.currentTime, cursor)
    const held = playing.get(item) ?? []
    held.push(source)
    playing.set(item, held)
    source.start(at)
    cursor = at + buffer.duration
    source.onended = () => {
      const row = playing.get(item)
      if (!row) return
      const left = row.filter((s) => s !== source)
      if (left.length) playing.set(item, left)
      else {
        playing.delete(item)
        if (!playing.size && speaking) {
          speaking = false
          tell()
        }
        if (!playing.size && parting) hangUp()
      }
    }
    if (!speaking) {
      speaking = true
      tell()
    }
  }
  const cutPlayback = (item: string) => {
    const held = playing.get(item)
    if (!held || !out) return
    for (const source of held) {
      try {
        source.onended = null
        source.stop()
      } catch {
        /* already ended */
      }
    }
    playing.delete(item)
    cursor = out.currentTime // the queue collapses to now — the next words start fresh
    if (!playing.size) speaking = false
    if (!playing.size && parting) hangUp()
    tell()
  }

  // The mic opens with the dial: permission and device spin-up ride the same
  // seconds the vendor leg takes, so the caller's first words are not lost
  // to a path still being negotiated.
  let micHeld: Promise<MediaStream | null> | null = null
  const openMic = (): Promise<MediaStream | null> => {
    micHeld ??= navigator.mediaDevices
      .getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      .then((stream) => {
        if (status === 'closed') {
          for (const track of stream.getTracks()) track.stop()
          return null
        }
        mic = stream
        for (const track of stream.getAudioTracks()) track.enabled = !muted
        return stream
      })
    return micHeld
  }
  const pumpMic = (hearRate: number) => {
    if (!mic) return
    // The capture runs at the wire's own rate — the platform resamples with
    // a real filter before a sample ever reaches this code.
    inCtx = new AudioContext({ sampleRate: hearRate })
    const source = inCtx.createMediaStreamSource(mic)
    processor = inCtx.createScriptProcessor(4096, 1, 1)
    processor.onaudioprocess = (event) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return
      ws.send(pcm16Of(event.inputBuffer.getChannelData(0)))
    }
    source.connect(processor)
    processor.connect(inCtx.destination) // some engines need the sink for the processor to tick
  }

  const lang = typeof navigator !== 'undefined' && navigator.language ? navigator.language : ''
  const socket = new WebSocket(
    `${endpoint()}/voice${lang ? `?lang=${encodeURIComponent(lang)}` : ''}`,
  )
  socket.binaryType = 'arraybuffer'
  ws = socket
  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') {
      // One speech frame: [1 byte item length][item utf8][PCM16 @ rate.speak].
      const bytes = new Uint8Array(event.data as ArrayBuffer)
      const n = bytes[0] ?? 0
      const item = new TextDecoder().decode(bytes.subarray(1, 1 + n))
      schedule(item, bytes.subarray(1 + n), speakRate)
      return
    }
    let msg: any
    try {
      msg = JSON.parse(event.data)
    } catch {
      return
    }
    if (msg.type === 'ready') {
      speakRate = Number(msg.rate?.speak) || 24000
      void openMic()
        .then((stream) => {
          if (!stream) return
          pumpMic(Number(msg.rate?.hear) || 16000)
          if (status === 'connecting') {
            // Live only when the media path carries — the pump feeds the
            // socket from this breath on.
            status = 'live'
            since = Date.now()
            tell()
          }
        })
        .catch((e: any) => {
          try {
            socket.send(JSON.stringify({ type: 'hang' }))
          } catch {
            /* already down */
          }
          ended('no-mic', String(e?.message ?? e))
        })
      return
    }
    // Words never ride this wire: utterances are blocks, and the display
    // reads them from the tape like everything else. Sound and time only.
    if (msg.type === 'parting') {
      parting = true
      if (!playing.size) hangUp()
      return
    }
    if (msg.type === 'cut') return cutPlayback(String(msg.item ?? ''))
    if (msg.type === 'fault') {
      fault = String(msg.message ?? 'wire fault')
      return tell()
    }
    if (msg.type === 'refused') return ended('refused', String(msg.message ?? ''))
    if (msg.type === 'closed')
      return ended(String(msg.cause ?? 'closed'), typeof msg.message === 'string' ? msg.message : undefined)
  })
  socket.addEventListener('close', () => ended(cause ?? 'dropped'))
  socket.addEventListener('error', () => ended(cause ?? 'unreachable', 'the voice wire did not answer'))
  // The mic starts opening now, beside the socket and the vendor leg.
  void openMic().catch(() => {})

  tell()
  return {
    view,
    mute(next?: boolean) {
      muted = next ?? !muted
      for (const track of mic?.getAudioTracks() ?? []) track.enabled = !muted
      tell()
    },
    hang: hangUp,
  }
}

/** The React mirror: one call at a time; the view is render state. */
export function useVoice() {
  const [view, setView] = useState<VoiceView | null>(null)
  const held = useRef<VoiceHandle | null>(null)

  // Answering attaches the media path to a line that is already ringing on
  // the tape — dialing itself is the voice_call tool's act, not the wire's.
  const answer = useCallback(() => {
    if (held.current && held.current.view().status !== 'closed') return
    held.current = placeCall({ onChange: setView })
  }, [])
  const hang = useCallback(() => held.current?.hang(), [])
  const mute = useCallback(() => held.current?.mute(), [])

  // A dead call's strip lingers long enough to read its cause, then clears.
  useEffect(() => {
    if (view?.status !== 'closed') return
    const t = setTimeout(() => setView(null), 4000)
    return () => clearTimeout(t)
  }, [view])
  useEffect(() => () => held.current?.hang(), [])

  return { view, answer, hang, mute }
}
