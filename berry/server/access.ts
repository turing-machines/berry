import type { IncomingHttpHeaders } from "node:http"

/** Transport authority is supplied by the host, never inferred from graph addresses. */
export type AccessRequest = Readonly<{
  method: string
  url: string
  headers: IncomingHttpHeaders
  upgrade: boolean
}>

export type AccessDecision =
  // The transport releases an admitted grant when its response/socket closes.
  // Release must be idempotent, including a late admission after cancellation.
  | Readonly<{ allowed: true; lifetime?: AbortSignal; release?: () => void }>
  | Readonly<{ allowed: false; status: 401 | 403 }>

export interface AccessPolicy {
  authorize(request: AccessRequest, signal: AbortSignal): AccessDecision | Promise<AccessDecision>
}
