import {isObject} from '../../utils/object.ts'
import type {Environment} from '../process/contract.ts'

// The operating system's own variables a launched process needs: executable
// search, the Windows system root, temporary directories and locale. A host
// hands on these and keeps every other variable of its own, its credentials
// and settings included; a launch that needs more names them.
export const systemVariables: readonly string[] = Object.freeze(['PATH', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE'])
// The profile an account's own processes find their home and settings in.
export const accountVariables: readonly string[] = Object.freeze(['HOME', 'USERPROFILE', 'USERNAME', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES'])
// The host's values of the system variables and of the named others it hands on.
export function systemEnvironment(source: Readonly<Record<string, string | undefined>> = process.env, named: readonly string[] = []): Record<string, string> {
  return Object.fromEntries([...systemVariables, ...named].flatMap(name => source[name] ? [[name, source[name]!]] : []))
}
// The locale of a process whose host sets UTF-8 rather than its own.
export const utf8Locale = process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'

export const environmentSchema = {type: 'array', maxItems: 128, description: 'Additional process environment entries. Each has name and exactly one of value or secret. Use secret:"NAME" for a stored credential authorized for process use. Only its reference is recorded. A credential-bearing process can use or disclose it; authorize only trusted programs.',
  items: {type: 'object', properties: {name: {type: 'string'}, value: {type: 'string'}, secret: {type: 'string'}}, required: ['name'], additionalProperties: false}} as const

export function validateEnvironment(entries: Environment): void {
  const names = new Set<string>()
  if (!Array.isArray(entries) || entries.length > 128) throw new Error('Environment requires at most 128 named entries')
  for (const entry of entries) {
    if (!isObject(entry) || Object.keys(entry).some(key => !['name', 'value', 'secret'].includes(key))
      || typeof entry.name !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(entry.name) || names.has(entry.name)
      || (entry.value === undefined) === (entry.secret === undefined)
      || entry.value !== undefined && (typeof entry.value !== 'string' || entry.value.includes('\0'))
      || entry.secret !== undefined && typeof entry.secret !== 'string') throw new Error('Each environment name must be unique and have exactly one string value or secret reference')
    names.add(entry.name)
  }
}

export type RuntimeEnvironment = (signal: AbortSignal) => Promise<Record<string, string>>

export async function resolveEnvironment<S>(resolver: {use(name: string, destination: string, source: S | null): Promise<{value: string}>} | undefined,
  added: Environment = [], destination = 'process', source?: S | null, inherited?: Readonly<Record<string, string>>) {
  validateEnvironment(added)
  const environment: Record<string, string> = Object.assign(Object.create(null), inherited), secrets = Object.values(environment)
  for (const {name, value: literal, secret} of added) {
    if (secret !== undefined && !resolver) throw new Error('Secret custody is unavailable')
    if (secret !== undefined && source === undefined) throw new Error('Secret use requires an explicit source')
    const value = secret === undefined ? literal! : (await resolver!.use(secret, destination, source!)).value
    if (value.includes('\0')) throw new Error('Environment values must not contain NUL')
    environment[name] = value
    if (secret !== undefined) secrets.push(value)
  }
  return {environment, values: secrets}
}

// Exact-value filtering occurs at the host IO boundary, before Tool/port
// recording. It spans chunks. It is not a defense against a program deliberately
// encoding or exfiltrating an authorized credential.
export class SecretGuard {
  readonly #values: readonly string[]
  constructor(values: readonly string[]) {this.#values = [...new Set(values)].filter(Boolean).sort((a, b) => b.length - a.length)}
  stream() {
    if (!this.#values.length) return {write: (text: string) => text, end: () => ''}
    let pending = ''
    const values = this.#values
    const flush = (final: boolean) => {
      let offset = 0, output = ''
      while (offset < pending.length) {
        // Hold only a possible credential prefix. Holding a fixed longest-value
        // window can deadlock a short JSONL protocol response awaiting input.
        const remaining = pending.slice(offset)
        if (!final && values.some(value => value.length > remaining.length && value.startsWith(remaining))) break
        const secret = values.find(value => pending.startsWith(value, offset))
        if (secret) {output += '[secret withheld]'; offset += secret.length}
        else output += pending[offset++]
      }
      pending = pending.slice(offset)
      return output
    }
    return {write(text: string) {pending += text; return flush(false)}, end() {return flush(true)}}
  }
  text(text: string): string {const stream = this.stream(); return stream.write(text) + stream.end()}
}
