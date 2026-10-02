import parse from 'jsonpath-rfc9535/parser'

// RFC 9535 name/index paths: syntactically at most one node, independently of
// the input data. Parsing never evaluates JavaScript or exposes host objects.
export class SingularPath {
  readonly #keys: readonly (string | number)[]

  get keys(): readonly (string | number)[] { return this.#keys }

  constructor(expression: unknown) {
    if (typeof expression !== 'string' || !expression.startsWith('$')) {
      throw new Error('Expected an absolute JSONPath beginning with $, for example $.output.decision')
    }
    if (expression.length > 8192) throw new Error('JSONPath exceeds 8192 characters')
    let query: ReturnType<typeof parse>
    try { query = parse(expression) }
    catch (error) { throw new Error(`Invalid JSONPath: ${error instanceof Error ? error.message : 'invalid syntax'}`, {cause: error}) }
    if (query.segments.length > 256) throw new Error('JSONPath exceeds 256 segments')
    this.#keys = Object.freeze(query.segments.map(segment => {
      const fail = (): never => { throw new Error('JSONPath must be singular: use child names and array indices, without wildcards, filters, unions, slices or descendants') }
      if (segment.type !== 'ChildSegment') return fail()
      const node = segment.node.type === 'BracketedSelection'
        ? segment.node.selectors.length === 1 ? segment.node.selectors[0]! : undefined
        : segment.node
      if (node?.type === 'NameSelector' || node?.type === 'MemberNameShorthand') return node.value
      if (node?.type !== 'IndexSelector') return fail()
      if (!Number.isSafeInteger(node.value)) throw new Error('JSONPath index exceeds the RFC 9535 exact integer range')
      return node.value
    }))
  }

  // Absence is undefined; an existing null value is returned unchanged.
  select(value: unknown, offset = 0): unknown {
    for (const key of this.#keys.slice(offset)) {
      if (typeof key === 'number') {
        if (!Array.isArray(value)) return undefined
        const index = key < 0 ? value.length + key : key
        if (index < 0 || index >= value.length) return undefined
        value = value[index]
      } else {
        if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key)) return undefined
        value = (value as Record<string, unknown>)[key]
      }
    }
    return value
  }
}
