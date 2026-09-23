import { errorMessage } from "./errors.cjs"

/** Below this length a "secret" is noise that would shred ordinary text: a port, a word, a year. */
export const SECRET_FLOOR = 8

/** A name a credential stands under: the composition's own tokens and keys, and the shapes an operator's environment
 * gives them. Names are the labels the marks carry; the values are the needles. */
const CREDENTIAL_NAME = /(^|_)(KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIALS?|AUTH|COOKIE|PRIVATE|SESSION|SIGNING|DSN)(_|$)/i
export const credentialName = (name: string): boolean => CREDENTIAL_NAME.test(name)

/** High-confidence public credential formats: the last quarantine, for a credential minted after birth or read off a
 * program's output that no environment named. Kept narrow, since a redaction is irreversible once the bytes are
 * appended, and a false mark shreds ordinary text. */
export const SHAPES: readonly Readonly<{ name: string; pattern: RegExp }>[] = [
  { name: "anthropic-key", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: "openai-key", pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: "openrouter-key", pattern: /\bsk-or-v1-[0-9a-f]{40,}\b/g },
  { name: "github-token", pattern: /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[opusr]_[A-Za-z0-9]{30,})\b/g },
  { name: "google-key", pattern: /\bAIza[A-Za-z0-9_-]{30,}\b/g },
  { name: "slack-token", pattern: /\bxox(?:b|p|a|r|s)-[A-Za-z0-9-]{20,}\b/g },
  { name: "aws-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "private-key", pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/g },
  { name: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}\b/g },
  // A labelled secret: a high-entropy value right after its own label, as a printed config or an echoed env shows it.
  // The lookbehind keeps the label out of the mark; the lookaheads demand a digit and a letter, so a port, a word and
  // a bare hex digest never match, and `sha256:` is not a label. Nor is a mark's own `[secret:`: the name after it
  // (`[secret:PASTED_SECRET_1]`) was marked again on every door it crossed.
  { name: "labelled", pattern: /(?<=(?<!\[)\b(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)\b["']?\s*[:=]\s*["']?)(?=[A-Za-z0-9+/_.-]*\d)(?=[A-Za-z0-9+/_.-]*[A-Za-z])[A-Za-z0-9+/_.-]{12,}/gi },
]

type Needle = Readonly<{ value: string; mark: string }>
const mark = (name: string): string => `[secret:${name}]`
const utf8 = new TextEncoder()
const strict = new TextDecoder("utf-8", { fatal: true })

/** The redactor: one object built from every secret the composition holds, standing at every door a value could
 * cross into the record, the log or a provider: the person's input, a tool's result, a process's output, a model's
 * words and faults. A known value is replaced by `[secret:NAME]`, the name it stands under; a credential no name
 * holds is caught by its shape. The record then never holds a secret, only where one stood. */
export class Redactor {
  #needles: readonly Needle[] = []
  readonly #names = new Map<string, string>()

  /** Every credential-shaped value of the environment, at the floor or above. The machine's own secrets are taught by
   * their owner (world/secrets.ts): every stored value at birth, every new one before it is stored. */
  static fromEnvironment(environment: Readonly<Record<string, string | undefined>>): Redactor {
    const redactor = new Redactor()
    for (const [name, value] of Object.entries(environment)) if (credentialName(name)) redactor.learn(name, value)
    return redactor
  }

  /** The names the redactor knows a value under. */
  get names(): readonly string[] { return [...new Set(this.#names.values())].sort() }

  /** A secret learned after birth: a token minted for a viewer, a value the machine's secrets were given. One value under
   * several names carries the shortest, the canonical one. Two needles per value: the raw text and its JSON-escaped
   * form, since the doors carry JSON where a value holding a quote or a backslash appears only escaped. */
  learn(name: string, value: string | undefined): void {
    if (value === undefined || value.length < SECRET_FLOOR || !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name)) return
    const held = this.#names.get(value)
    if (held !== undefined && (held.length < name.length || (held.length === name.length && held <= name))) return
    this.#names.set(value, name)
    const needles = new Map<string, string>()
    for (const [needle, label] of this.#names) {
      needles.set(needle, mark(label))
      const escaped = JSON.stringify(needle).slice(1, -1)
      if (escaped !== needle && !needles.has(escaped)) needles.set(escaped, mark(label))
    }
    // Longer values first, so a value containing another is marked whole.
    this.#needles = [...needles].sort(([a], [b]) => b.length - a.length || (a < b ? -1 : 1)).map(([value, held]) => ({ value, mark: held }))
  }

  text(value: string): string {
    let out = value
    for (const needle of this.#needles) if (out.includes(needle.value)) out = out.split(needle.value).join(needle.mark)
    for (const shape of SHAPES) if (shape.pattern.test(out)) { shape.pattern.lastIndex = 0; out = out.replace(shape.pattern, mark(shape.name)) }
    return out
  }

  /** Bytes that are text are redacted as text and re-encoded; any other bytes stand as they are, byte for byte: a
   * picture, an archive, a stream cut inside a character are never decoded lossily. Untouched text keeps its bytes. */
  bytes(value: Uint8Array): Uint8Array {
    let text: string
    try { text = strict.decode(value) } catch { return value }
    const scrubbed = this.text(text)
    return scrubbed === text ? value : utf8.encode(scrubbed)
  }

  /** JSON scrubbed structurally: strings through the text door, a number whose decimal text carries a needle
   * replaced whole; an untouched value keeps its identity. */
  json<T>(value: T): T {
    if (typeof value === "string") return this.text(value) as T
    if (typeof value === "number") { const text = String(value); const scrubbed = this.text(text); return (scrubbed === text ? value : scrubbed) as T }
    if (Array.isArray(value)) {
      let out: unknown[] | undefined
      value.forEach((entry, index) => { const next = this.json(entry); if (next !== entry) (out ??= [...value])[index] = next })
      return (out ?? value) as T
    }
    if (typeof value === "object" && value !== null) {
      let out: Record<string, unknown> | undefined
      for (const [key, entry] of Object.entries(value)) { const next = this.json(entry); if (next !== entry) (out ??= { ...(value as Record<string, unknown>) })[key] = next }
      return (out ?? value) as T
    }
    return value
  }

  /** A fault's words redacted, its class and code kept: a provider that echoes the key it refused reaches the record
   * and the person with the mark alone. */
  error(fault: unknown): unknown {
    if (!(fault instanceof Error)) return typeof fault === "string" ? this.text(fault) : fault
    const message = this.text(fault.message)
    if (message === fault.message) return fault
    const scrubbed = Object.assign(new (fault.constructor as new (message: string) => Error)(message), fault, { message })
    if (typeof fault.name === "string") scrubbed.name = fault.name
    if (fault.cause !== undefined) scrubbed.cause = this.error(fault.cause)
    return scrubbed
  }

  /** A fault's words for a receipt or a log line, redacted. */
  errorMessage(fault: unknown): string { return this.text(errorMessage(fault)) }

  /** A log sink behind the guard: every rendered line passes the text door before the terminal or the file sees it. */
  sink<S extends Readonly<{ write(line: string): void }>>(inner: S): Readonly<{ write(line: string): void }> {
    return { write: line => inner.write(this.text(line)) }
  }
}
