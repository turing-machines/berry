import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {promisify} from 'node:util'
import pg from 'pg'

const exec = promisify(execFile)
const image = 'postgres@sha256:dc17045ccfd343b49600570ea734b9c4991cf1c3f3302e67df51e3b402dd55c4'

// An isolated History database.
// Docker can assign a new published port after abrupt primary loss.
export async function postgresServer(signal: AbortSignal) {
  const container = 'berry-store-test-' + randomUUID(), password = randomUUID()
  const docker = (args: string[], lifetime = signal) => exec('docker', args, {
    signal: lifetime, env: {...process.env, POSTGRES_PASSWORD: password},
  })
  const close = async () => {await docker(['rm', '--force', '--volumes', container], AbortSignal.timeout(30000))}
  const ready = async () => {
    const port = Number((await docker(['port', container, '5432/tcp'])).stdout.trim().split(':').at(-1))
    const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`
    const probe = new pg.Pool({connectionString: url, connectionTimeoutMillis: 1000})
    try {
      const deadline = Date.now() + 20000
      for (;;) {
        try {await probe.query('SELECT 1'); return url}
        catch (error) {if (Date.now() >= deadline) throw error; await delay(100, undefined, {signal})}
      }
    } finally {await probe.end()}
  }
  try {
    // Docker may create the container before startup fails or the caller cancels.
    await docker(['run', '--detach', '--name', container, '--publish', '127.0.0.1::5432', '--env', 'POSTGRES_PASSWORD', image])
    let url = await ready()
    return {get url() {return url}, close, async restart() {
      await docker(['kill', '--signal=KILL', container])
      await docker(['start', container])
      url = await ready()
    }}
  } catch (error) {
    try {await close()} catch (cleanup) {throw new AggregateError([error, cleanup], 'PostgreSQL fixture startup and cleanup failed')}
    throw error
  }
}
