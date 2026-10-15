import {Agent, setGlobalDispatcher} from 'undici'

let shared = false

/** The process-wide connection pool behind every outbound fetch: model
 * providers and Cloud. Node's default dispatcher closes idle connections after
 * 4 s, so the first request of each user turn after a pause paid a new TCP and
 * TLS handshake (about 0.65 s to OpenRouter from a laptop, measured
 * 2026-10-15). A server may still close earlier; undici honours its hints. */
export function shareEgress(): void {
  if (shared) return
  shared = true
  setGlobalDispatcher(new Agent({keepAliveTimeout: 60_000, keepAliveMaxTimeout: 600_000}))
}
