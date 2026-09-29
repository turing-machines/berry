const codes: Readonly<Record<string, string>> = Object.freeze({
  UND_ERR_BODY_TIMEOUT: 'Timed out waiting for response body data',
  UND_ERR_HEADERS_TIMEOUT: 'Timed out waiting for response headers',
  UND_ERR_CONNECT_TIMEOUT: 'Connection timed out',
  UND_ERR_SOCKET: 'Connection socket closed unexpectedly',
  ECONNRESET: 'Connection reset',
  ETIMEDOUT: 'Connection timed out',
  EPIPE: 'Connection pipe closed',
  ECONNREFUSED: 'Connection refused',
  EAI_AGAIN: 'Temporary name resolution failure',
})

// SDK messages/bodies may echo credentials, inputs or private model output.
// Retain only recognized transport codes and bounded structural cause evidence.
export function transportError(error: unknown): Error {
  const seen = new Set<unknown>()
  const read = (value: unknown, depth: number): Error => {
    if (depth === 4 || seen.has(value)) return new Error('Further transport causes omitted')
    seen.add(value)
    if (!(value instanceof Error)) return new Error('External transport threw a non-Error value')
    const code = 'code' in value && typeof value.code === 'string' && Object.hasOwn(codes, value.code) ? value.code : undefined
    const name = ['Error', 'TypeError', 'SyntaxError', 'APIError', 'APIConnectionError', 'APIConnectionTimeoutError',
      'AbortError', 'BodyTimeoutError', 'HeadersTimeoutError', 'ConnectTimeoutError', 'SocketError'].includes(value.name) ? value.name : 'Error'
    const safe = new Error(code ? codes[code] : `External transport ${name}; raw message withheld`,
      value.cause === undefined ? undefined : { cause: read(value.cause, depth + 1) })
    safe.name = name
    return code ? Object.assign(safe, { code }) : safe
  }
  return read(error, 0)
}

export function isTransientTransport(error: Error): boolean {
  return 'code' in error && typeof error.code === 'string' && Object.hasOwn(codes, error.code)
    || error.cause instanceof Error && isTransientTransport(error.cause)
}
