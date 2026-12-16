import {logError, type Logger} from '../../utils/log.ts'

/** Diagnostics and public failures retain the same admitted response reference. */
export function responseReference(response: Response): string | undefined {
  const value = response.headers.get('x-berry-request-id')
  return value && /^[a-f0-9-]{36}$/.test(value) ? value : undefined
}

// Transport diagnostics have one projection on the runtime and in the browser.
// The caller supplies public route identities; URLs, credentials and bodies
// never enter the log, and observation cannot change dispatch or retry policy.
export function loggedRequest(request: typeof fetch, log: Logger,
  route: (method: string, pathname: string) => string): typeof fetch {
  return async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input))
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    const operation = log.start('request.headers', {method, route: route(method, target.pathname)})
    return operation.run(async () => {
      try {
        const response = await request(input, init)
        operation.end(!response.ok ? 'warn' : operation.durationMs >= 1000 ? 'info' : 'debug',
          {statusCode: response.status, requestId: responseReference(response),
            outcome: response.ok ? 'completed' : response.status >= 500 ? 'failed' : 'refused'})
        return response
      } catch (error) {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
        const cause = signal?.aborted ? signal.reason : error, timeout = cause instanceof Error && cause.name === 'TimeoutError'
        operation.end(signal?.aborted && !timeout ? 'debug' : 'warn', {...logError(cause),
          outcome: timeout ? 'deadline' : signal?.aborted ? 'cancelled' : 'failed'})
        throw error
      }
    })
  }
}
