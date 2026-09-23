import type { WebSocket } from "ws"
import type { LiveEvent } from "../model.ts"
import type { Recording, RecordingHost } from "../world/recording.ts"
import type { MediaPeers } from "../world/media.ts"
import { VOICE_DEVICES, type VoiceDevice } from "../world/audio.ts"
import type { Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { MediaSocket } from "./media-socket.ts"

type RecordingRequest = Readonly<{ maxDurationMs?: number; sessid?: string; echoCancelled?: true; device?: VoiceDevice }>

/** A recording's socket: it offers nothing to choose, a start names at most its own duration, and the owner is
 * the recording the machine transcribes what it hears into. */
export class RecordingSocket extends MediaSocket<Recording, RecordingRequest> {
  protected readonly kind = "recording" as const
  protected readonly failureCode = "recording_failed"
  readonly #host: RecordingHost

  constructor(wire: WebSocket, host: RecordingHost, media: MediaPeers, logger?: Logger) {
    super(wire, media, host.lifetime, logger)
    this.#host = host
    this.greet()
  }

  protected greeting(): Readonly<Record<string, unknown>> { return {} }

  protected request(message: Readonly<Record<string, Json>>): RecordingRequest {
    const duration = message["maxDurationMs"]
    if (Object.keys(message).some(key => !["type", "maxDurationMs", "sessid", "echo", "device"].includes(key)) || (message["echo"] !== undefined && message["echo"] !== "cancelled")
      || (message["device"] !== undefined && !VOICE_DEVICES.includes(message["device"] as VoiceDevice))
      || (duration !== undefined && (!Number.isSafeInteger(duration) || (duration as number) < 1000 || (duration as number) > 8 * 60 * 60_000))) throw new Error("invalid recording start")
    const sessid = message["sessid"]
    if (sessid !== undefined && (typeof sessid !== "string" || !/^sha256:[0-9a-f]{64}$/.test(sessid))) throw new Error("invalid media session")
    return { ...(duration === undefined ? {} : { maxDurationMs: duration as number }), ...(sessid === undefined ? {} : { sessid }), ...(message["echo"] === "cancelled" ? { echoCancelled: true as const } : {}),
      ...(message["device"] === undefined ? {} : { device: message["device"] as VoiceDevice }) }
  }

  protected begin(request: RecordingRequest, onEvent: (event: LiveEvent) => void): Recording | Promise<Recording> {
    return this.#host.startRecording({ ...request, onEvent })
  }

  protected identity(session: Recording): Readonly<Record<string, string>> { return { recording: session.id } }
}
