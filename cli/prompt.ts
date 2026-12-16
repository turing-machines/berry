import {createInterface} from 'node:readline/promises'
import {Writable} from 'node:stream'

export function interactive(options: ReadonlyMap<string, string>) {
  return !!process.stdin.isTTY && !!process.stderr.isTTY && !options.has('--json') && !options.has('--stdio')
}

export async function prompt(label: string, signal: AbortSignal, secret = false): Promise<string> {
  signal.throwIfAborted()
  const silent = secret ? new Writable({write(_chunk, _encoding, done) {done()}}) : undefined
  const input = createInterface({input: process.stdin, output: silent ?? process.stderr, terminal: true, historySize: 0})
  const cancelled = new AbortController()
  input.once('SIGINT', () => cancelled.abort(new DOMException('Input cancelled', 'AbortError')))
  input.once('close', () => cancelled.abort(new Error('Input closed')))
  const waiting = AbortSignal.any([signal, cancelled.signal])
  const question = label + ': '
  let length = 0
  const render = (value: string, reveal: boolean) => {
    const tail = reveal && value.length >= 12 && /^[!-~]{4}$/.test(value.slice(-4)) ? value.slice(-4) : ''
    const mask = '*'.repeat(Math.min(8, value.length - tail.length))
    process.stderr.write('\r' + question + mask + tail + '\x1b[K')
    length = value.length
  }
  // Readline owns editing and never echoes the draft. Render once per input
  // chunk so typing cannot disclose the whole secret as a moving suffix.
  const edited = () => render(input.line, input.line.length - length >= 8)
  try {
    if (secret) {
      process.stderr.write(question)
      process.stdin.on('data', edited)
    }
    const value = await input.question(secret ? '' : question, {signal: waiting})
    if (secret) render(value, true)
    return value
  } catch (error) {
    waiting.throwIfAborted()
    throw error
  } finally {
    process.stdin.off('data', edited)
    input.close()
    silent?.end()
    if (secret) process.stderr.write('\n')
  }
}
