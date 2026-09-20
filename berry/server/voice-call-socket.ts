import type { WebSocket } from "ws"
import { languageCodes, type LiveEvent } from "../model.ts"
import type { VoiceCall, VoiceCallHost } from "../world/voice-call.ts"
import type { MediaPeers } from "../world/media.ts"
import type { Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { MediaSocket } from "./media-socket.ts"

type VoiceCallRequest = Readonly<{ model: string; voice?: string; languages?: readonly string[]; sessid?: string }>

/** A call's socket: it offers the live models, a start names one of them, and the owner is the call's session. */
export class VoiceCallSocket extends MediaSocket<VoiceCall, VoiceCallRequest> {
  protected readonly kind = "call" as const
  protected readonly failureCode = "call_model_failed"
  readonly #host: VoiceCallHost

  constructor(wire: WebSocket, host: VoiceCallHost, media: MediaPeers, logger?: Logger) {
    super(wire, media, host.lifetime, logger)
    this.#host = host
    this.greet()
  }

  protected greeting(): Readonly<Record<string, unknown>> { return { models: this.#host.liveModelNames } }

  protected request(message: Readonly<Record<string, Json>>): VoiceCallRequest {
    const model = message["model"], voice = message["voice"]
    if (typeof model !== "string" || !this.#host.liveModelNames.includes(model)
      || (voice !== undefined && (typeof voice !== "string" || voice.length < 1 || voice.length > 128))) throw new Error("invalid call start")
    // The client's languages are a hint, never a condition: what is no well-formed code is left out, not refused.
    const languages = languageCodes(message["languages"])
    const sessid = message["sessid"]
    if (sessid !== undefined && (typeof sessid !== "string" || !/^sha256:[0-9a-f]{64}$/.test(sessid))) throw new Error("invalid media session")
    return { model, ...(voice === undefined ? {} : { voice }), ...(languages === undefined ? {} : { languages }), ...(sessid === undefined ? {} : { sessid }) }
  }

  protected begin(request: VoiceCallRequest, onEvent: (event: LiveEvent) => void): VoiceCall | Promise<VoiceCall> {
    return this.#host.startCall({ ...request, onEvent })
  }

  protected identity(session: VoiceCall): Readonly<Record<string, string>> { return { sessid: session.sessid } }
}
