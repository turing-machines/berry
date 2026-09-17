import type { WebSocket } from "ws"
import type { LiveEvent } from "../model.ts"
import type { Call, CallHost } from "../world/call.ts"
import type { MediaPeers } from "../world/media.ts"
import type { Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { MediaSocket } from "./media-socket.ts"

type CallRequest = Readonly<{ model: string; voice?: string }>

/** A call's socket: it offers the live models, a start names one of them, and the owner is the call's session. */
export class CallSocket extends MediaSocket<Call, CallRequest> {
  protected readonly kind = "call" as const
  protected readonly failureCode = "call_model_failed"
  readonly #host: CallHost

  constructor(wire: WebSocket, host: CallHost, media: MediaPeers, logger?: Logger) {
    super(wire, media, host.lifetime, logger)
    this.#host = host
    this.greet()
  }

  protected greeting(): Readonly<Record<string, unknown>> { return { models: this.#host.liveModelNames } }

  protected request(message: Readonly<Record<string, Json>>): CallRequest {
    const model = message["model"], voice = message["voice"]
    if (typeof model !== "string" || !this.#host.liveModelNames.includes(model)
      || (voice !== undefined && (typeof voice !== "string" || voice.length < 1 || voice.length > 128))) throw new Error("invalid call start")
    return { model, ...(voice === undefined ? {} : { voice }) }
  }

  protected begin(request: CallRequest, onEvent: (event: LiveEvent) => void): Call | Promise<Call> {
    return this.#host.startCall({ ...request, onEvent })
  }

  protected identity(session: Call): Readonly<Record<string, string>> { return { sessid: session.sessid } }
}
