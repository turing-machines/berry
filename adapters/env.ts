import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { redactionMark, secretReference } from '../core/protocol.ts'

/**
 * The machine's environment: the redaction the boundary applies, and the
 * environment file where runtime secrets live. Credentials come from two
 * sources — the host environment, recognized by name convention, and the
 * environment file beside the tape, where every entry is a secret by
 * declaration (the sys_set("secret/<NAME>") gesture put it there, or the
 * operator's editor did). Values from either source must never reach the
 * tape — not from user input, not from tool output.
 */

const CREDENTIAL = /(_API_KEY|_TOKEN|_SECRET|_KEY|_URL)$/

/**
 * The smallest projection worth stealing: any contiguous window of a secret
 * this long IS the secret leaking — `head -c 8` on a live key once laid
 * eight plain chars on the eternal tape, straight past a full-value match.
 * Shorter shreds carry too little entropy to redact without mangling
 * innocent text; a value shorter than the window is not redactable at all.
 */
const WINDOW = 8

/**
 * The environment file: `secrets.env` in the machine's home, dotenv
 * format — the one prior every operator and every model already holds.
 * It is peripheral state like the seed (editable firmware), never tape
 * content: the tape is append-only and eternal, and a secret's value is
 * exactly what must stay forgettable. The file is read fresh by mtime, so
 * an operator dropping a line in with an editor arms redaction and
 * delivery without a restart; the machine writes it through set/clear —
 * the sys_set("secret/<NAME>") gesture's store half.
 */
export class Secrets {
  private readonly file: string
  private map: Record<string, string> = {}
  private seen = -1

  constructor(home: string) {
    this.file = join(home, 'secrets.env')
    this.read()
  }

  private read(): void {
    let mtime = -1
    try {
      mtime = statSync(this.file).mtimeMs
    } catch {
      this.map = {}
      this.seen = -1
      return
    }
    if (mtime === this.seen) return
    this.seen = mtime
    this.map = {}
    let text = ''
    try {
      text = readFileSync(this.file, 'utf8')
    } catch {
      return
    }
    for (const line of text.split('\n')) {
      const t = line.trim()
      if (!t || t.startsWith('#')) continue
      const eq = t.indexOf('=')
      if (eq <= 0) continue
      const name = t.slice(0, eq).trim()
      let value = t.slice(eq + 1).trim()
      // The dotenv prior: an operator's editor may quote — strip one layer.
      if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0]!))
        value = value.slice(1, -1)
      if (name) this.map[name] = value
    }
  }

  /** Every declared secret, fresh from the file — redaction and delivery read this. */
  values(): Record<string, string> {
    this.read()
    return this.map
  }

  set(name: string, value: string): void {
    this.read()
    this.map[name] = value
    this.write()
  }

  clear(name: string): void {
    this.read()
    delete this.map[name]
    this.write()
  }

  private write(): void {
    const lines = Object.entries(this.map).map(([n, v]) => `${n}=${v}`)
    writeFileSync(this.file, lines.length ? `${lines.join('\n')}\n` : '', { mode: 0o600 })
    try {
      this.seen = statSync(this.file).mtimeMs
    } catch {
      this.seen = -1
    }
  }
}

/**
 * The host's credentials, by the SAME name convention the redactor reads
 * — the delivery half of the two-source law: what redacts as [$NAME: …]
 * must expand as $NAME in a run, or the mask is a dead address and an
 * honest model digs for the "real" value (the digging tape). One
 * predicate, two duties — recognition here never widens beyond what
 * redact() scrubs.
 */
export function hostCredentials(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (CREDENTIAL.test(name) && value) out[name] = value
  }
  return out
}

/**
 * Replace any known credential value — or any window of it — before text
 * reaches the tape. The tape is append-only and eternal; redaction must
 * happen at the boundary or not at all. The mark says what it is: a bare
 * `$NAME` reads as an unexpanded variable and sends an honest model digging
 * for the "real" value until a partial dig slips through — the mark must
 * read as redaction, and name the variable that still expands to the value.
 * Host credentials are recognized by name convention; `declared` entries
 * are secrets by declaration and redact whatever they are named.
 */
export function redact(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
  declared?: Record<string, string>,
): string {
  let out = text
  const entries: Array<[string, string]> = []
  // A reference is not a value: an entry holding "$NAME" (or a mark) has
  // no secret to protect, and scrubbing by its windows would eat the
  // NAME itself out of innocent prose — keys, acks, marks nesting inside
  // marks. The gesture refuses such values at the door; this guards the
  // second door, the operator's editor.
  const worth = (value: string | undefined): value is string =>
    !!value && value.length >= WINDOW && secretReference(value) === null
  for (const [name, value] of Object.entries(env)) {
    if (CREDENTIAL.test(name) && worth(value)) entries.push([name, value])
  }
  for (const [name, value] of Object.entries(declared ?? {})) {
    if (worth(value)) entries.push([name, value])
  }
  for (const [name, value] of entries) {
    if (value.includes('://')) {
      // A connection URL is structured prose: its scheme and host are
      // common words, and window-matching them would scrub "localhost"
      // out of innocent output everywhere. The whole value redacts as
      // one; the password inside it is the one opaque part, and that
      // part redacts by window like any secret.
      if (out.includes(value)) out = out.split(value).join(redactionMark(name, value.length))
      const pass = /:\/\/[^/@:]*:([^@]+)@/.exec(value)?.[1]
      if (pass && pass.length >= WINDOW) out = scrub(out, pass, name)
    } else {
      out = scrub(out, value, name)
    }
  }
  return out
}

/**
 * Replace every maximal run of `text` that is a contiguous substring of
 * `value` at least WINDOW long — the full value is just the longest window.
 * Each run's mark counts the chars it scrubbed: the mark is evidence.
 * One clause from the URL rule's family: a run that is ONLY digits is
 * common words — ids, timestamps, ports — and carries ~half the entropy
 * per char the window floor was set for (a Telegram token's pre-colon
 * half IS the public bot id, and scrubbing it mangled every getMe answer
 * on the fresh-boot tape). Digits redact only when the whole value is
 * digits; the moment a run touches the mixed part it redacts whole.
 */
function scrub(text: string, value: string, name: string): string {
  // Redaction now rides EVERY projection of the tape (the step's view, a
  // read page, the display feed), so the scan must be native-fast: one
  // indexOf sweep per window of the value, never a substring allocation
  // per position of the text.
  const starts = new Set<number>()
  for (let g = 0; g + WINDOW <= value.length; g++) {
    const gram = value.slice(g, g + WINDOW)
    for (let at = text.indexOf(gram); at !== -1; at = text.indexOf(gram, at + 1)) starts.add(at)
  }
  if (!starts.size) return text
  const numeric = /^\d+$/.test(value)
  let out = ''
  let cur = 0
  for (const s of [...starts].sort((a, b) => a - b)) {
    if (s < cur) continue
    let len = WINDOW
    while (s + len < text.length && value.includes(text.slice(s, s + len + 1))) len++
    if (!numeric && /^\d+$/.test(text.slice(s, s + len))) continue
    out += text.slice(cur, s) + redactionMark(name, len)
    cur = s + len
  }
  return out + text.slice(cur)
}
