import {isObject} from '../../utils/object.ts'

const interrupted = new Set(['EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EPIPE',
  'TIMEOUT', 'ETIMEDOUT', 'ERR_HTTP2_STREAM_ERROR', 'ERR_STREAM_PREMATURE_CLOSE', 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH', 'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'])

// The transport can recover. Only the owner of an operation can decide whether it may be repeated.
export function isTransientTransport(error: unknown): boolean {
  return interrupted.has(transportCode(error) ?? '')
}

// A transport exception may contain credentials or request URLs. Only carry
// its bounded machine code across the diagnostic boundary.
export function transportCode(cause: unknown, depth = 0): string | undefined {
  if (!isObject(cause) || depth === 4) return undefined
  if (cause.name === 'TimeoutError') return 'TIMEOUT'
  const nested = transportCode(cause.cause, depth + 1)
  if (nested) return nested
  return typeof cause.code === 'string' && /^[A-Z][A-Z0-9_]{0,61}[A-Z0-9]$/.test(cause.code) ? cause.code : undefined
}
