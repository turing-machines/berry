export type TemplatePart = string | Readonly<{ key: string; offset: number }>

// Namespace selection belongs to the caller. Unrelated braces remain text.
export function parseTemplate(text: string, namespace: string | readonly string[], maxBytes: number): readonly TemplatePart[] {
  checkLimit(maxBytes)
  const names = typeof namespace === 'string' ? [namespace] : namespace
  if (!names.length || names.some(name => name !== '$' && !/^[A-Za-z_][\w-]*$/.test(name))
    || new Set(names).size !== names.length) throw new Error('Invalid template namespace')
  if (bytes(text) > maxBytes) throw new Error('Template input byte limit exceeded')
  const parts: TemplatePart[] = []
  const marker = new RegExp(`\\{\\{\\s*(?:${names.map(name => name === '$' ? '\\$' : name + '\\.').join('|')})`, 'g')
  let start = 0
  for (let match; (match = marker.exec(text));) {
    const offset = match.index
    let slashes = 0
    for (let index = offset - 1; index >= 0 && text[index] === '\\'; index--) slashes++
    const path = text.slice(offset + 2, marker.lastIndex).trimStart().startsWith('$')
    let end = marker.lastIndex, quote = ''
    for (; end < text.length; end++) {
      const char = text[end]!
      if (quote) {
        if (char === '\\') end++
        else if (char === quote) quote = ''
      } else if (path && (char === '"' || char === "'")) quote = char
      else if (text.startsWith('}}', end)) break
    }
    if (end >= text.length) end = -1
    if (slashes % 2) {
      const through = end < 0 ? text.length : end + 2
      parts.push(text.slice(start, offset - 1), text.slice(offset, through))
      start = marker.lastIndex = through
      continue
    }
    const body = end < 0 ? '' : text.slice(offset + 2, end).trim()
    const selected = names.find(name => name === '$' ? body.startsWith('$') : body.startsWith(name + '.'))
    const key = selected === '$' ? body : body.slice((selected?.length ?? 0) + 1)
    if (end < 0 || !selected || selected !== '$' && !/^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/.test(key)) {
      throw new Error(`Invalid template reference at offset ${offset}`)
    }
    parts.push(text.slice(start, offset), Object.freeze({ key: typeof namespace === 'string' ? key : body, offset }))
    start = marker.lastIndex = end + 2
  }
  parts.push(text.slice(start))
  return Object.freeze(parts)
}

export function renderTemplate(parts: readonly TemplatePart[], values: ReadonlyMap<string, string>, maxBytes: number): string {
  checkLimit(maxBytes)
  const output: string[] = []
  let size = 0
  for (const part of parts) {
    const value = typeof part === 'string' ? part : values.get(part.key)
    if (typeof value !== 'string') {
      const ref = part as Exclude<TemplatePart, string>
      throw new Error(`Missing string template value: ${ref.key} at offset ${ref.offset}`)
    }
    size += bytes(value)
    if (size > maxBytes) throw new Error('Template output byte limit exceeded')
    output.push(value)
  }
  return output.join('')
}

function checkLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('Invalid template byte limit')
}

// Count before allocation; TextEncoder would allocate the full candidate value.
function bytes(text: string): number {
  let size = 0
  for (const character of text) {
    const point = character.codePointAt(0)!
    size += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4
  }
  return size
}
