import type { Redactor } from "../ports/log.ts"
import { CREDENTIAL_KEY } from "../ports/log.ts"

/**
 * The composition redactor (§18.2, §11.16): built once from the secrets
 * the composition holds — every credential-shaped environment value —
 * and passed to the three doors a live value could otherwise cross:
 * rendered log lines, process frames entering the record, and the
 * composed ModelContext leaving for a provider. A live machine printed
 * `env` while debugging a search tool and its key became an immutable
 * block; this is where that class dies.
 */

/** Below this length a "secret" is noise that would shred ordinary text. */
const VALUE_FLOOR = 8

const utf8Encode = new TextEncoder()

type Entry = Readonly<{ value: string; mark: string }>

export const buildRedactor = (env: Readonly<{ [name: string]: string | undefined }>): Redactor => {
  // One value may stand under several names (an alias prefix beside the
  // plain name); the mark carries the shortest — the canonical one.
  const names = new Map<string, string>()
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || value.length < VALUE_FLOOR || !CREDENTIAL_KEY.test(name)) continue
    const held = names.get(value)
    if (held === undefined || name.length < held.length || (name.length === held.length && name < held)) {
      names.set(value, name)
    }
  }
  // Two needles per value: the raw bytes and the JSON-escaped form — the
  // doors this redactor stands at carry JSON text, where a value holding
  // a quote, backslash or control character appears only escaped and the
  // raw needle would walk past it.
  const needles = new Map<string, string>()
  for (const [value, name] of names) {
    const mark = `[${name}: ${value.length} chars redacted]`
    needles.set(value, mark)
    const escaped = JSON.stringify(value).slice(1, -1)
    if (escaped !== value && !needles.has(escaped)) needles.set(escaped, mark)
  }
  // Longer values first, so a value containing another is scrubbed whole.
  const entries: readonly Entry[] = [...needles.entries()]
    .sort(([a], [b]) => b.length - a.length || (a < b ? -1 : 1))
    .map(([value, mark]) => ({ value, mark }))
  return {
    empty: entries.length === 0,
    text: (value) => {
      let out = value
      for (const entry of entries) {
        if (out.includes(entry.value)) out = out.split(entry.value).join(entry.mark)
      }
      return out
    },
    bytes: (value) => {
      let out = value
      for (const entry of entries) {
        out = replaceBytes(out, utf8Encode.encode(entry.value), utf8Encode.encode(entry.mark))
      }
      return out
    },
  }
}

/** Byte-exact replacement — binary bytes never pass through a lossy
 * text decode. */
const replaceBytes = (haystack: Uint8Array, needle: Uint8Array, replacement: Uint8Array): Uint8Array => {
  const hits: number[] = []
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    hits.push(i)
    i += needle.length - 1
  }
  if (hits.length === 0) return haystack
  const out = new Uint8Array(haystack.length + hits.length * (replacement.length - needle.length))
  let from = 0
  let to = 0
  for (const hit of hits) {
    out.set(haystack.subarray(from, hit), to)
    to += hit - from
    out.set(replacement, to)
    to += replacement.length
    from = hit + needle.length
  }
  out.set(haystack.subarray(from), to)
  return out
}
