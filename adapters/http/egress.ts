import {Agent, setGlobalDispatcher} from 'undici'

let shared = false

/** The process-wide connection pool for outbound fetch requests. Node's default dispatcher closes idle connections after
 * 4 s, so the first request of each user turn after a pause paid a new TCP and
 * TLS handshake (about 0.65 s to OpenRouter from a laptop, measured
 * 2026-10-15). A server may still close earlier; undici honours its hints.
 * Keep HTTP/1.1 (`allowH2: false`): Node 26's bundled undici defaults to HTTP/2,
 * whose nghttp2 session hits an unbounded `NgHttp2StreamWrite` reallocation when
 * an interruptible request aborts while another request (such as background
 * compaction) shares the same connection. */
export function shareEgress(): void {
  if (shared) return
  shared = true
  setGlobalDispatcher(new Agent({keepAliveTimeout: 60_000, keepAliveMaxTimeout: 600_000, allowH2: false}))
}
