import {immutable} from '../../server/protocol.ts'

// Optional client fields are absent in a captured value. Only the existing JSON
// codec's validated descendants can be shared; caller-frozen objects are copied.
export function snapshot<T extends object>(value: T): T {
  return immutable(Object.fromEntries(Object.entries(value).filter(([, value]) => value !== undefined))) as T
}
