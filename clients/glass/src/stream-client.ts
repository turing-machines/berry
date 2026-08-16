/**
 * The stream door's CLIENT ENGINE (docs/LIVE.md) — the mechanism's
 * other half, harvested from the previous rendering's proven wire.
 * One WebSocket carries everything: binary PCM16 input-stream bytes
 * up, binary output chunks down ([1 byte item length][item utf8]
 * [PCM16]), little JSON around them (`ready` with the physics,
 * `cut`, `end`). Web-only by capability: where getUserMedia or
 * AudioContext is missing, no attach is offered.
 *
 * No application verb lives here: attach opens the media path,
 * detach closes the socket — nothing else rides the wire. What the
 * shell builds on top (a call strip, a listener tile) is the
 * application's own vocabulary, in its own module.
 *
 * The rate seam is the platform's: the capture context opens at the
 * wire's own input rate (the audio engine resamples the device clock
 * with a real anti-alias filter), and output buffers carry their own
 * rate for the graph to resample on the way out. No sample-rate math
 * lives here (scar).
 */

export type StreamClientView = Readonly<{
  status: "connecting" | "live" | "closed"
  muted: boolean
  /** The capture path carries — false when the microphone was denied
   * or absent. NO CAPTURE IS A FACT, NOT AN ENDING: the wire still
   * plays the head's output, and the shell states the dead mic. */
  mic: boolean
  /** The head's output is sounding right now. */
  sounding: boolean
  /** When the media path started carrying (epoch ms) — null before. */
  since: number | null
  /** How the wire ended — null while it lives. */
  cause: string | null
}>

export type StreamClientHandle = Readonly<{
  view(): StreamClientView
  /** Flip the input track. The track keeps flowing silence, so a
   * server-side activity detector never reads mute as a dead line (scar). */
  mute(next?: boolean): void
  /** Close the wire. Departure is a fact, never an ending: the head
   * streams on and a fresh attach resumes. */
  detach(): void
}>

export const streamSupported = (): boolean =>
  typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof AudioContext !== "undefined" && typeof WebSocket !== "undefined"

const pcm16Of = (samples: Float32Array): ArrayBuffer => {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]!))
    out[i] = Math.round(sample * 0x7fff)
  }
  return out.buffer
}

const floatOf = (pcm: Uint8Array): Float32Array => {
  // A chunk's samples sit right after the 1-byte header and the item
  // name, which is an odd offset as often as not — and an Int16 view
  // demands even alignment. Realign by copy; the chunk is small.
  const aligned = pcm.byteOffset % 2 === 0 ? pcm : pcm.slice()
  const ints = new Int16Array(aligned.buffer, aligned.byteOffset, Math.floor(aligned.byteLength / 2))
  const out = new Float32Array(ints.length)
  for (let i = 0; i < ints.length; i++) out[i] = ints[i]! / 0x8000
  return out
}

/** Attach the media path to a head's stream door. `url` is the door's
 * absolutized http address — upgraded to ws here. */
export const attachStream = (url: string, onChange: (view: StreamClientView) => void): StreamClientHandle => {
  let status: StreamClientView["status"] = "connecting"
  let muted = false
  let mic = false
  let sounding = false
  let since: number | null = null
  let cause: string | null = null
  const view = (): StreamClientView => ({ status, muted, mic, sounding, since, cause })
  const tell = (): void => onChange(view())

  let ws: WebSocket | null = null
  let media: MediaStream | null = null
  let inCtx: AudioContext | null = null
  let processor: ScriptProcessorNode | null = null
  let out: AudioContext | null = null
  let outputRate = 24000
  let cursor = 0
  const playing = new Map<string, AudioBufferSourceNode[]>()

  const teardown = (): void => {
    if (processor !== null) {
      processor.onaudioprocess = null
      try {
        processor.disconnect()
      } catch {}
      processor = null
    }
    if (media !== null) {
      for (const track of media.getTracks()) track.stop()
      media = null
    }
    void inCtx?.close().catch(() => {})
    void out?.close().catch(() => {})
    inCtx = null
    out = null
    playing.clear()
    sounding = false
  }
  const ended = (why: string | null): void => {
    if (status === "closed") return
    status = "closed"
    cause = why
    teardown()
    tell()
  }

  // The output pump: schedule each chunk after the last, per-item
  // sources so a cut can silence exactly the interrupted item (scar).
  const schedule = (item: string, pcm: Uint8Array, rate: number): void => {
    out ??= new AudioContext()
    const samples = floatOf(pcm)
    if (samples.length === 0) return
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
    source.onended = (): void => {
      const row = playing.get(item)
      if (row === undefined) return
      const left = row.filter((held) => held !== source)
      if (left.length > 0) playing.set(item, left)
      else {
        playing.delete(item)
        if (playing.size === 0 && sounding) {
          sounding = false
          tell()
        }
      }
    }
    if (!sounding) {
      sounding = true
      tell()
    }
  }
  const cutPlayback = (item: string): void => {
    const held = playing.get(item)
    if (held === undefined || out === null) return
    for (const source of held) {
      try {
        source.onended = null
        source.stop()
      } catch {}
    }
    playing.delete(item)
    cursor = out.currentTime // the queue collapses to now — the next chunks start fresh
    if (playing.size === 0) sounding = false
    tell()
  }

  // The capture opens with the attach: permission and device spin-up
  // ride the same seconds the vendor leg takes (scar).
  let mediaHeld: Promise<MediaStream | null> | null = null
  const openCapture = (): Promise<MediaStream | null> => {
    mediaHeld ??= navigator.mediaDevices
      .getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      .then((stream) => {
        if (status === "closed") {
          for (const track of stream.getTracks()) track.stop()
          return null
        }
        media = stream
        for (const track of stream.getAudioTracks()) track.enabled = !muted
        return stream
      })
    return mediaHeld
  }
  const pumpCapture = (inputRate: number): void => {
    if (media === null) return
    // The capture runs at the wire's own rate — the platform resamples
    // with a real filter before a sample ever reaches this code (scar).
    inCtx = new AudioContext({ sampleRate: inputRate })
    const source = inCtx.createMediaStreamSource(media)
    processor = inCtx.createScriptProcessor(4096, 1, 1)
    processor.onaudioprocess = (event): void => {
      if (ws === null || ws.readyState !== WebSocket.OPEN) return
      ws.send(pcm16Of(event.inputBuffer.getChannelData(0)))
    }
    source.connect(processor)
    processor.connect(inCtx.destination) // some engines need the sink for the processor to tick
  }

  const socket = new WebSocket(url.replace(/^http/, "ws"))
  socket.binaryType = "arraybuffer"
  ws = socket
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") {
      // One output chunk: [1 byte item length][item utf8][PCM16].
      const bytes = new Uint8Array(event.data as ArrayBuffer)
      const n = bytes[0] ?? 0
      const item = new TextDecoder().decode(bytes.subarray(1, 1 + n))
      schedule(item, bytes.subarray(1 + n), outputRate)
      return
    }
    let msg: { type?: string; rate?: { input?: number; output?: number }; item?: string }
    try {
      msg = JSON.parse(event.data)
    } catch {
      return
    }
    if (msg.type === "ready") {
      outputRate = Number(msg.rate?.output) || 24000
      const carrying = (): void => {
        if (status !== "connecting") return
        status = "live"
        since = Date.now()
        tell()
      }
      void openCapture()
        .then((stream) => {
          if (stream !== null) {
            pumpCapture(Number(msg.rate?.input) || 16000)
            mic = true
          }
          carrying()
        })
        .catch(() => {
          // A denied microphone ends NOTHING: the path still carries
          // the head's output; the mic fact stays false for the shell
          // to state (an ending here once made the line unhangable —
          // no joined state, no hang-up control, bytes to nobody).
          mic = false
          carrying()
        })
      return
    }
    // Words never ride this wire: transcripts are blocks, and the
    // shell reads them from the record like everything else.
    if (msg.type === "cut") {
      cutPlayback(String(msg.item ?? ""))
      return
    }
    if (msg.type === "end") ended("ended")
  })
  socket.addEventListener("close", () => ended(cause ?? "detached"))
  socket.addEventListener("error", () => ended(cause ?? "unreachable"))
  // The capture starts opening now, beside the socket and the vendor leg.
  void openCapture().catch(() => {})

  tell()
  return {
    view,
    mute(next?: boolean) {
      muted = next ?? !muted
      for (const track of media?.getAudioTracks() ?? []) track.enabled = !muted
      tell()
    },
    detach() {
      try {
        socket.close()
      } catch {}
      ended(cause ?? "detached")
    },
  }
}
