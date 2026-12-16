import {createServer, type ServerResponse} from 'node:http'
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto'

export async function loopbackLogin<T>(protocol: {
  path: string
  authorize(request: {state: string; challenge: string; redirect: string}): string
  accepts(params: URLSearchParams): boolean
  exchange(request: {params: URLSearchParams; verifier: string; redirect: string; signal: AbortSignal}): Promise<T>
}, timeoutMs = 300_000) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 20 || timeoutMs > 600_000) throw new Error('Native login deadline must be 20–600000 milliseconds')
  const state = randomBytes(32).toString('base64url'), verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const controller = new AbortController()
  let callback: ServerResponse | undefined, redirect: string, finished = false
  const {promise: authenticated, resolve, reject} = Promise.withResolvers<T>()
  void authenticated.catch(() => {})
  let timer: NodeJS.Timeout | undefined
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 4096 }, (request, response) => {
    response.setHeader('cache-control', 'no-store'); response.setHeader('referrer-policy', 'no-referrer')
    response.setHeader('content-security-policy', "default-src 'none'; frame-ancestors 'none'")
    response.setHeader('content-type', 'text/plain; charset=utf-8')
    const address = server.address()
    let target
    try { target = new URL(request.url ?? '/', 'http://127.0.0.1') } catch { /* Refuse malformed targets without consuming the attempt. */ }
    const supplied = target?.searchParams.get('state') ?? '', refused = target?.searchParams.has('error')
    if (finished || callback || !target || !address || typeof address === 'string' || request.method !== 'GET'
      || request.headers.host !== `127.0.0.1:${address.port}` || !request.url?.startsWith(protocol.path + '?')
      || target.pathname !== protocol.path || !protocol.accepts(target.searchParams)
      || request.headers.origin || request.headers['sec-fetch-mode'] && request.headers['sec-fetch-mode'] !== 'navigate'
      || !/^[A-Za-z0-9_-]{43}$/.test(supplied)
      || !timingSafeEqual(Buffer.from(state), Buffer.from(supplied))) {
      response.writeHead(400); response.end('This callback does not match a pending Berry sign-in.'); return
    }
    callback = response
    server.close(); server.closeIdleConnections()
    if (refused) finish(new Error('Sign-in was not completed in the browser.'))
    else void exchange(target.searchParams)
  })
  server.maxConnections = 8; server.keepAliveTimeout = 1000
  const finish = (error?: Error, session?: T) => {
    if (finished) return
    finished = true; clearTimeout(timer); controller.abort()
    server.close()
    if (callback && !callback.destroyed) {
      callback.once('close', () => server.closeAllConnections())
      if (session) callback.writeHead(200).end('Signed in. Return to Berry.')
      else callback.writeHead(409).end(error?.message)
    } else server.closeAllConnections()
    if (session) resolve(session)
    else reject(error ?? new Error('Native sign-in did not complete; start a new browser attempt'))
  }
  const exchange = async (params: URLSearchParams) => {
    try {
      const session = await protocol.exchange({params, verifier, redirect, signal: controller.signal})
      if (!session) throw new Error('Exchange result unavailable')
      finish(undefined, session)
    } catch { finish(new Error('Native sign-in could not be confirmed. Start a new browser attempt; the previous code must not be retried.')) }
  }
  server.on('error', error => finish(error))
  try {
    await new Promise<void>((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', () => { server.off('error', no); yes() }) })
  } catch { finish(new Error('Native sign-in could not open its local callback')); throw new Error('Native sign-in could not open its local callback') }
  timer = setTimeout(() => finish(new Error('Native sign-in timed out. Start a new browser attempt.')), timeoutMs)
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Native login listener did not bind')
  redirect = 'http://127.0.0.1:' + address.port + protocol.path
  let url
  try {url = protocol.authorize({state, challenge, redirect})}
  catch (error) {finish(new Error('Could not start sign-in')); throw error}
  return {url, authenticated, close: () => finish(new Error('Native sign-in cancelled. No authorization code will be retried.'))}
}
