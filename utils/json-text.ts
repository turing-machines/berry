import {isObject} from './object.ts'
import type {Value} from '../runtime/memory/value.ts'

// JSON.parse keeps the last of several members with one name. A model that drops
// the separator between two array objects then loses every earlier object without
// an error: a live observation of eighteen rows arrived as one. Model-authored JSON
// is refused instead, with the place of the repeated name, so that the ordinary
// correction feedback asks for the document again. Nothing is repaired or guessed.
export function readJsonText(text: string): Value {
  // Only a whole, explicitly delimited document can supply a value.
  if (text.trimStart().startsWith('```')) {
    const fence = /^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(text)
    if (fence) text = fence[1]!
  }
  const value = JSON.parse(text, (_key, item: unknown, context?: {source?: string}) => {
    if (typeof item === 'number' && (!Number.isFinite(item) || !Number.isSafeInteger(item)
      && context?.source && /^-?\d+$/.test(context.source) && BigInt(context.source) !== BigInt(item))) {
      throw new Error('JSON number is outside the representable range')
    }
    return item
  }) as Value
  // The text is valid JSON from here on; only strings, brackets and commas matter.
  const frames: {names?: Set<string>; last: string; index: number}[] = []
  let name = false
  const open = (object: boolean) => {
    frames.push({...(object ? {names: new Set<string>()} : {}), index: 0, last: ''})
    name = object
  }
  for (let at = 0; at < text.length; at++) {
    const character = text[at]
    if (character === '"') {
      let end = at + 1
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1
      const frame = frames.at(-1)
      if (frame?.names && name) {
        const member = JSON.parse(text.slice(at, end + 1)) as string
        if (frame.names.has(member)) {
          const path = '$' + frames.slice(0, -1).map(parent => parent.names ? '.' + parent.last : `[${parent.index}]`).join('')
          throw new Error(`Object at ${path} repeats the member ${JSON.stringify(member)}. A JSON object holds each name once; when these were meant as separate array elements, close each object with } and open the next with {`)
        }
        frame.names.add(member); frame.last = member; name = false
      }
      at = end
    } else if (character === '{') open(true)
    else if (character === '[') open(false)
    else if (character === '}' || character === ']') { frames.pop(); name = false }
    else if (character === ',') { const frame = frames.at(-1)!; if (frame.names) name = true; else frame.index++ }
  }
  return value
}

// Providers may wrap an object in JSON text. Its fields stay as proposed until
// the receiving operation applies their own schema.
export function readObjectEnvelope(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try {value = readJsonText(value)} catch {return undefined}
  }
  return isObject(value) ? value : undefined
}
