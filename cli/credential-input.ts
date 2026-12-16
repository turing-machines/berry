import {decodeUtf8} from '../utils/utf8.ts'
import {prompt} from './prompt.ts'

// Keep a pasted credential out of argv, terminal echo, history and results.
export async function credentialInput(name: string, signal: AbortSignal) {
  const input = process.stdin
  signal.throwIfAborted()
  if (input.isTTY) {
    if (!process.stderr.isTTY) throw new Error('Enter the credential in an interactive terminal or pipe it through stdin')
    return prompt(name, signal, true)
  }
  const chunks: Buffer[] = []
  let size = 0
  const abort = () => input.destroy()
  signal.addEventListener('abort', abort, {once: true})
  try {
    for await (const chunk of input) {
      size += chunk.length
      if (size > 16386) throw new Error('Credential exceeds the byte limit')
      chunks.push(Buffer.from(chunk))
    }
    signal.throwIfAborted()
    return decodeUtf8(Buffer.concat(chunks)).replace(/\r?\n$/, '')
  } finally {signal.removeEventListener('abort', abort)}
}
