import type { Json } from '../../machine/memory/value.ts'

// JSON.parse keeps the last of several members with one name. A model that drops
// the separator between two array objects then loses every earlier object without
// an error: a live observation of eighteen rows arrived as one. Model-authored JSON
// is refused instead, with the place of the repeated name, so that the ordinary
// correction feedback asks for the document again. Nothing is repaired or guessed.
export function modelJson(text: string): Json {
  const value = JSON.parse(text) as Json
  // The text is valid JSON from here on; only strings, brackets and commas matter.
  const frames: {names?: Set<string>; path: string; last: string; index: number}[] = []
  let name = false
  const open = (object: boolean) => {
    const parent = frames.at(-1)
    frames.push({...(object ? {names: new Set<string>()} : {}), index: 0, last: '',
      path: !parent ? '$' : parent.names ? `${parent.path}.${parent.last}` : `${parent.path}[${parent.index}]`})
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
        if (frame.names.has(member)) throw new Error(`Object at ${frame.path} repeats the member ${JSON.stringify(member)}. A JSON object holds each name once; when these were meant as separate array elements, close each object with } and open the next with {`)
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
