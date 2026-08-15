import type { Redactor } from "../ports/log.ts"
import { CREDENTIAL_KEY } from "../ports/log.ts"
import { utf8, utf8Strict } from "../core/codec.ts"

/**
 * The composition redactor (§18.2, §11.16): built once from the secrets
 * the composition holds — every credential-shaped environment value —
 * and passed to every door a live value could otherwise cross: external
 * ingress before minting, rendered log lines, process frames entering
 * the record, and the composed ModelContext leaving for a provider. A live machine printed
 * `env` while debugging a search tool and its key became an immutable
 * block; this is where that class dies.
 */

/** Below this length a "secret" is noise that would shred ordinary text. */
const VALUE_FLOOR = 8


type Entry = Readonly<{ value: string; mark: string }>

/**
 * High-confidence public credential formats. Exact composition-held
 * values remain the authority; these shapes are the last quarantine for
 * credentials pasted after boot or discovered by a child process. Keep
 * this list deliberately narrow: redaction is irreversible once a frame
 * crosses into the append-only record.
 */
const SHAPES: readonly Readonly<{ name: string; pattern: RegExp }>[] = [
  { name: "GITHUB_TOKEN", pattern: /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[opusr]_[A-Za-z0-9]{30,})\b/g },
  { name: "COMPOSIO_KEY", pattern: /\bck_[A-Za-z0-9_-]{20,}\b/g },
  { name: "ANTHROPIC_KEY", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: "OPENAI_KEY", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: "GOOGLE_API_KEY", pattern: /\bAIza[A-Za-z0-9_-]{30,}\b/g },
  { name: "SLACK_TOKEN", pattern: /\bxox(?:b|p|a|r|s)-[A-Za-z0-9-]{20,}\b/g },
  { name: "PRIVATE_KEY", pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  // A LABELLED secret: a high-entropy value standing right after its
  // own label (`password: b92c…` in a printed config, `TOKEN=…` in an
  // echoed env). The lookbehind keeps the label out of the mark, the
  // lookaheads demand a digit AND a letter so ports, prose and hex-free
  // words never match, and block digests never match because `sha256:`
  // is not a label. A live line cat'ed a service's config.yaml and its
  // generated password became six immutable blocks while the auditor
  // counted zero signals.
  {
    name: "LABELLED_SECRET",
    pattern: /(?<=\b(?:password|passwd|secret|token|api[_-]?key)\b["']?\s*[:=]\s*["']?)(?=[A-Za-z0-9+/_.-]*\d)(?=[A-Za-z0-9+/_.-]*[A-Za-z])[A-Za-z0-9+/_.-]{10,}/gi,
  },
]

/** Diagnostics may count quarantined formats but never receive the
 * matched credential values themselves. */
export const credentialShapeCounts = (value: string): Readonly<{ [name: string]: number }> => {
  const counts: { [name: string]: number } = {}
  for (const shape of SHAPES) {
    const count = value.match(shape.pattern)?.length ?? 0
    if (count > 0) counts[shape.name] = count
  }
  return counts
}

const redactShapes = (value: string): string => {
  let out = value
  for (const shape of SHAPES) {
    out = out.replace(shape.pattern, (found) => `[${shape.name}: ${found.length} chars redacted]`)
  }
  return out
}

/** The record-plane redactor with the LIVE seam: a capability minted
 * or admitted AFTER boot (a relay's view/feed/host/drive token) is
 * taught here the moment it exists, so a frame carrying it can never
 * become a block — a live model curl'd /processes from the bench and
 * a host wire's token landed on the append-only record. */
export type LearningRedactor = Redactor & Readonly<{ learn: (name: string, value: string) => void }>

export const buildRedactor = (env: Readonly<{ [name: string]: string | undefined }>): LearningRedactor => {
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
  let entries: readonly Entry[] = [...needles.entries()]
    .sort(([a], [b]) => b.length - a.length || (a < b ? -1 : 1))
    .map(([value, mark]) => ({ value, mark }))
  const learn = (name: string, value: string): void => {
    if (value.length < VALUE_FLOOR) return
    const mark = `[${name}: ${value.length} chars redacted]`
    const grown = new Map(entries.map((entry) => [entry.value, entry.mark] as const))
    grown.set(value, mark)
    const escaped = JSON.stringify(value).slice(1, -1)
    if (escaped !== value && !grown.has(escaped)) grown.set(escaped, mark)
    entries = [...grown.entries()]
      .sort(([a], [b]) => b.length - a.length || (a < b ? -1 : 1))
      .map(([held, heldMark]) => ({ value: held, mark: heldMark }))
  }
  return {
    learn,
    // Shape quarantine is active even when composition has no known
    // credential values, so doors must never skip the walk entirely.
    empty: false,
    text: (value) => {
      let out = value
      for (const entry of entries) {
        if (out.includes(entry.value)) out = out.split(entry.value).join(entry.mark)
      }
      return redactShapes(out)
    },
    bytes: (value) => {
      let out = value
      for (const entry of entries) {
        out = replaceBytes(out, utf8.encode(entry.value), utf8.encode(entry.mark))
      }
      // Process stdout/stderr is ordinarily UTF-8. Preserve arbitrary
      // binary byte-for-byte; only a valid text frame enters the shape
      // quarantine.
      try {
        const text = utf8Strict.decode(out)
        const scrubbed = redactShapes(text)
        if (scrubbed !== text) return utf8.encode(scrubbed)
      } catch {
        // Binary frame: exact composition-held needles above were still
        // scrubbed byte-for-byte; no lossy decode is allowed.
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
