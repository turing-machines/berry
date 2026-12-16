import type {Value} from '../../runtime/memory/value.ts'

export function dataModel() {
  function pointer(path: string): readonly string[] {
    if (path === '/') return []
    if (!path.startsWith('/') || path.length > 512 || /~(?![01])/.test(path)) throw new Error('A2UI requires an absolute JSON Pointer')
    const keys = path.slice(1).split('/').map(key=>key.replaceAll('~1','/').replaceAll('~0','~'))
    if (keys.length > 32) throw new Error('A2UI pointer depth exceeds 32')
    return keys
  }

  function lookup(model: Value, path: string): Value | undefined {
    let value: Value | undefined = model
    for (const key of pointer(path)) {
      if (!value || typeof value !== 'object' || !Object.hasOwn(value,key)) return undefined
      if (Array.isArray(value) && !/^(0|[1-9][0-9]*)$/.test(key)) throw new Error('A2UI array path requires an index')
      value = (value as Record<string, Value>)[key]
    }
    return value
  }

  function update(model: Value, path: string, value?: Value): Value {
    const keys = pointer(path)
    if (!keys.length) {
      if (value === undefined) throw new Error('Root data deletion is unsupported by this JSON document profile')
      return structuredClone(value)
    }
    const copy = structuredClone(model)
    let current = copy
    for (const [index,key] of keys.entries()) {
      if (!current || typeof current !== 'object') throw new Error('A2UI data path crosses a scalar')
      if (Array.isArray(current) && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) > current.length)) throw new Error('A2UI sparse array updates are unsupported')
      if (index === keys.length-1) {
        if (value === undefined) {
          if (Array.isArray(current)) throw new Error('A2UI array deletion requires sparse state, unsupported by this JSON profile')
          delete (current as Record<string,Value>)[key]
        } else Object.defineProperty(current,key,{value:structuredClone(value),enumerable:true,writable:true,configurable:true})
      } else {
        if (!Object.hasOwn(current,key)) Object.defineProperty(current,key,{value:{},enumerable:true,writable:true,configurable:true})
        current = (current as Record<string,Value>)[key]!
      }
    }
    return copy
  }

  return {pointer, lookup, update}
}
export const {pointer, lookup, update} = dataModel()
