import type {Value} from '../memory/value.ts'

// A suspended caller can lend its input to one child and receive that child's
// output. The accepted Call edge owns this connection, not a native pump.
export type Connection = Readonly<{input?: 'parent'; output?: 'parent'}>

export const readInputId = 'io_read'
export const writeOutputId = 'io_write'
export function borrowsInput(binding: string, connected: boolean): boolean {
  return connected || binding === readInputId
}

export function readConnection(value: Value): Connection {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !Object.keys(value).length
    || Object.entries(value).some(([key, endpoint]) => !['input', 'output'].includes(key) || endpoint !== 'parent')) {
    throw new Error('Invalid call I/O connection')
  }
  return value as Connection
}
