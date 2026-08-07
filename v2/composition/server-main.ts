import { startServer } from './server.ts'

const apiKey = required('OPENROUTER_API_KEY')
const model = required('BERRY_MODEL')
const host = process.env.BERRY_HOST ?? '127.0.0.1'
const port = number(process.env.BERRY_PORT, 8787)
const running = await startServer({
  data: process.env.BERRY_DATA ?? '.berry',
  ...(process.env.BERRY_SEED === undefined ? {} : { seed: process.env.BERRY_SEED }),
  ...(process.env.BERRY_WORKSPACE === undefined ? {} : { workspace: process.env.BERRY_WORKSPACE }),
  apiKey,
  model,
  host,
  port,
  computer: enabled(process.env.BERRY_COMPUTER, true),
  ...(process.env.BERRY_TOKEN === undefined ? {} : { token: process.env.BERRY_TOKEN }),
  ...(process.env.BERRY_CORS_ORIGIN === undefined ? {} : { corsOrigin: process.env.BERRY_CORS_ORIGIN }),
})

process.stdout.write(`Berry server listening at http://${running.address.host}:${running.address.port}; root=${running.root}\n`)

const close = async (): Promise<void> => {
  await running.http.close()
  process.exitCode = 0
}
process.once('SIGINT', () => void close())
process.once('SIGTERM', () => void close())

function required(name: string): string {
  const value = process.env[name]
  if (value === undefined || value.length === 0) throw new Error(`Missing ${name}`)
  return value
}

function number(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 65_535) throw new Error('Invalid BERRY_PORT')
  return parsed
}

function enabled(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (value === '1') return true
  if (value === '0') return false
  throw new Error('Invalid BERRY_COMPUTER; expected 0 or 1')
}
