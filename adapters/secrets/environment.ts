import {isObject} from '../../utils/object.ts'
import type {Schema} from '../../machine/control/tool-definition.ts'
import type {SecretResolver} from '../../machine/secrets.ts'

export type Environment = readonly Readonly<{name: string; value?: string; secret?: string}>[]
export const environmentSchema: Schema = {type: 'array', maxItems: 128, description: 'Additional process environment entries. Each has name and exactly one of value or secret. Use secret:"NAME" for a stored credential authorized for process use. Only its reference is recorded. A credential-bearing process can use or disclose it; authorize only trusted programs.',
  items: {type: 'object', properties: {name: {type: 'string'}, value: {type: 'string'}, secret: {type: 'string'}}, required: ['name'], additionalProperties: false}}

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

export async function resolveEnvironment(resolver: SecretResolver | undefined, base: Readonly<Record<string, string>>, added: Environment = [], destination = 'process') {
  validateEnvironment(added)
  const environment = {...base}, secrets: string[] = []
  for (const {name, value: literal, secret} of added) {
    if (secret !== undefined && !resolver) throw new Error('Secret custody is unavailable')
    const value = secret === undefined ? literal! : (await resolver!.use(secret, destination)).value
    if (value.includes('\0')) throw new Error('Environment values must not contain NUL')
    environment[name] = value
    if (secret !== undefined) secrets.push(value)
  }
  return {environment, values: secrets, guard: new SecretGuard(secrets)}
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
