import {randomUUID} from 'node:crypto'
import {Berry, completedValue} from '../../sdk/node/index.ts'

// The caller sets in-flight work to fit its host and provider.
export async function runSessions(count, concurrency, job, consume) {
  if (![count, concurrency].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('Expected positive integer counts.')
  const client = new Berry({url: process.env.BERRY_RUNTIME_URL, token: process.env.BERRY_SERVER_TOKEN})
  const run = randomUUID()
  let next = 0
  async function worker() {
    while (next < count) {
      const index = next++, requestId = run + '-' + index
      const {binding, input, files, respond, persist = false} = job(index)
      const deadline = Date.now() + 300000
      const signal = AbortSignal.timeout(deadline - Date.now())
      const started = performance.now()
      let session, value, error, terminal = false, replies = 0
      try {
        for await (const event of client.startSession({binding, input, files, persist, deadline, requestId}, signal, {stream: true})) {
          if (event.type === 'admitted') session = event.value.sessionId
          if (event.type === 'output' && respond) {
            const reply = respond(event.value)
            await client.writeSessionInput(session, {value: reply, requestId: 'reply-' + ++replies}, signal)
          }
          if (event.type === 'outcome') {
            terminal = true
            value = completedValue(event.value)
          }
        }
        if (value === undefined) throw new Error('Session ended without an outcome.')
      } catch (cause) {
        error = String(cause.message ?? cause)
        if (session && !terminal) {
          try {await client.stopSession(session, AbortSignal.timeout(5000))}
          catch (stop) {error += ' / stop: ' + stop.message}
        }
      }
      await consume(index, {requestId, session, elapsedMs: Math.round(performance.now() - started), value, error}, client)
    }
  }
  try {await Promise.all(Array.from({length: Math.min(concurrency, count)}, worker))}
  finally {client.dispose()}
}
