import type { InputContent } from "../processor/processor.ts"
import { credentialName, SHAPES } from "../utils/redact.ts"
import { SECRET_MIN, SECRET_NAME, type SecretEntry, type Secrets, type SecretUse } from "./secrets.ts"

/** The secret intake at the person's input door: a key the person pastes into the chat is stored before their words
 * are recorded, and the words carry `[secret:NAME stored]` where it stood. The record is append-only, so a value that
 * reached it could never leave it; the redactor alone would mark the value and lose it for the person, who pasted it
 * to be used. Stan staging trace 2026-09-23: asked where an API key goes, the chat told the person to paste it into
 * the chat or `store` it in the record. The intake is deterministic and asks no model; it is closed on failure: a key
 * that cannot be stored refuses the whole message, and nothing of it is recorded. */

/** The mark the intake leaves: one canonical spelling the model reads, beside the redactor's `[secret:NAME]` for an
 * echo of a known value. */
export const storedMark = (name: string): string => `[secret:${name} stored]`

/** A credential caught by its shape is stored under the name that shape's service documents, and may be used at that
 * service alone; a shape that names no one service is stored with no use, and the person allows one in Settings.
 * Ordered most specific first: an OpenRouter or Anthropic key is also shaped like an OpenAI key. */
const SHAPED: readonly Readonly<{ shape: string; name: string; use?: SecretUse }>[] = [
  { shape: "anthropic-key", name: "ANTHROPIC_API_KEY", use: "https://api.anthropic.com" },
  { shape: "openrouter-key", name: "OPENROUTER_API_KEY", use: "https://openrouter.ai" },
  { shape: "openai-key", name: "OPENAI_API_KEY", use: "https://api.openai.com" },
  { shape: "github-token", name: "GITHUB_TOKEN", use: "https://api.github.com" },
  { shape: "google-key", name: "GOOGLE_API_KEY", use: "https://generativelanguage.googleapis.com" },
  { shape: "slack-token", name: "SLACK_TOKEN", use: "https://slack.com" },
  { shape: "aws-key", name: "AWS_ACCESS_KEY_ID" },
  { shape: "private-key", name: "PRIVATE_KEY" },
  { shape: "jwt", name: "JWT" },
]
const PATTERN = new Map(SHAPES.map(held => [held.name, held.pattern]))
const shapePattern = (name: string): RegExp => new RegExp(PATTERN.get(name)!.source, PATTERN.get(name)!.flags)
/** A labelled value (`password: …`, `token=…`) names no service and no name of its own. */
const PASTED = "PASTED_SECRET"

/** A line that is nothing but `NAME=value` or `NAME: value` (a line of an env file, `export` before it or quotes around
 * the value alike). A name that does not say it holds a credential stands for a secret only when its value looks like
 * one, a digit and a letter in one word, so `NODE_ENV=production` or `NOTE: …` stay words. */
const ASSIGNMENT = /^[ \t]*(?:export[ \t]+)?([A-Z][A-Z0-9_]{1,63})[ \t]*[=:][ \t]*(["']?)(\S+?)\2[ \t]*$/gm

/** Refused: a key in the message could not be stored, so nothing of the message was recorded. Its words never hold a
 * value: the store's own words may, so they are not carried. */
export class IntakeRefused extends Error {
  readonly code = "secret_not_stored"
  constructor(name: string, reason: string) {
    super(`The key ${name} in this message could not be stored, so nothing of the message was recorded: ${reason}. Try again, or add the key in Settings → Keys.`)
    this.name = "IntakeRefused"
  }
}

type Owner = Pick<Secrets, "names" | "put">
type Known = Readonly<{ text(value: string): string }>

/** One intake over one message: the names standing before it and those it gives, so a second key of the same shape
 * is numbered and never overwrites another key silently, and a value given twice is stored once. */
class Intake {
  readonly #secrets: Owner
  readonly #known: Known
  readonly #standing: ReadonlySet<string>
  readonly #given = new Map<string, string>()

  constructor(secrets: Owner, known: Known, standing: readonly SecretEntry[]) {
    this.#secrets = secrets
    this.#known = known
    this.#standing = new Set(standing.map(entry => entry.name))
  }

  /** The name a value already stands under in the store, when the redactor knows it by a stored name. */
  #storedAs(value: string): string | undefined {
    const held = this.#given.get(value)
    if (held !== undefined) return held
    const mark = /^\[secret:([A-Z][A-Z0-9_]{1,63})\]$/.exec(this.#known.text(value))?.[1]
    return mark !== undefined && this.#standing.has(mark) ? mark : undefined
  }

  #free(base: string): string {
    const taken = (name: string): boolean => this.#standing.has(name) || [...this.#given.values()].includes(name)
    if (base !== PASTED && !taken(base)) return base
    for (let n = base === PASTED ? 1 : 2; ; n++) { const name = `${base}_${n}`.slice(0, 64); if (SECRET_NAME.test(name) && !taken(name)) return name }
  }

  async #store(name: string, value: string, uses: readonly SecretUse[]): Promise<string> {
    try { await this.#secrets.put(name, value, uses) } catch (error) { throw new IntakeRefused(name, error instanceof Error && error.name === "SecretRefused" ? error.message : "the key store did not answer") }
    this.#given.set(value, name)
    return storedMark(name)
  }

  /** A key named by the person is theirs to name: stored under that name, a rotation when it stands. */
  async #named(name: string, value: string): Promise<string> {
    if (this.#given.get(value) === name) return storedMark(name)
    const shaped = SHAPED.find(held => new RegExp(`^(?:${shapePattern(held.shape).source})$`, "u").test(value))
    return this.#store(name, value, shaped?.use === undefined ? [] : [shaped.use])
  }

  async #shaped(base: string, value: string, use: SecretUse | undefined): Promise<string> {
    const stored = this.#storedAs(value)
    if (stored !== undefined) return storedMark(stored)
    return this.#store(this.#free(base), value, use === undefined ? [] : [use])
  }

  async text(words: string): Promise<string> {
    let out = await outsideMarks(words, part => replaceAsync(part, new RegExp(ASSIGNMENT.source, ASSIGNMENT.flags), async (line, name: string, _quote: string, value: string) =>
      value.length >= SECRET_MIN && (credentialName(name) || (/\d/.test(value) && /[A-Za-z]/.test(value))) ? this.#named(name, value) : line))
    for (const held of SHAPED) out = await outsideMarks(out, part => replaceAsync(part, shapePattern(held.shape), value => this.#shaped(held.name, value, held.use)))
    return outsideMarks(out, part => replaceAsync(part, shapePattern("labelled"), value => this.#shaped(PASTED, value, undefined)))
  }
}

/** A mark the intake or the redactor left is the end of a reading, never words to read again: each step reads the
 * text between marks, so a stored key's name is never taken for a key. */
const MARK = /\[secret:[A-Za-z0-9_.-]+(?: stored)?\]/g
const outsideMarks = async (text: string, read: (part: string) => Promise<string>): Promise<string> => {
  let out = "", from = 0
  for (const mark of text.matchAll(MARK)) {
    out += await read(text.slice(from, mark.index)) + mark[0]
    from = mark.index + mark[0].length
  }
  return out + await read(text.slice(from))
}

/** Each match replaced by what an async function makes of it, in order: stores are written one at a time, so the
 * names a message gives are numbered in its reading order. */
const replaceAsync = async (text: string, pattern: RegExp, make: (match: string, ...groups: string[]) => Promise<string>): Promise<string> => {
  let out = "", from = 0
  for (const match of text.matchAll(pattern)) {
    out += text.slice(from, match.index) + await make(match[0], ...match.slice(1).map(group => group ?? ""))
    from = match.index + match[0].length
  }
  return out + text.slice(from)
}

const TEXTUAL = /^text\/|^application\/(json|x-ndjson|xml|yaml|x-yaml|toml)$/
const strict = new TextDecoder("utf-8", { fatal: true })

/** The intake the input door runs before a message of the person's is recorded: its words and text attachments, keys
 * stored and marked. A picture or a document of another kind stands as given; the redactor still guards it. */
export const secretIntake = (secrets: Owner, known: Known) => async (content: InputContent): Promise<InputContent> => {
  const intake = new Intake(secrets, known, await secrets.names())
  const out: InputContent[number][] = []
  for (const part of content) {
    if (part.kind === "text") { const text = await intake.text(part.text); out.push(text === part.text ? part : { ...part, text }); continue }
    if (part.kind === "data" && "data" in part && TEXTUAL.test(part.mediaType)) {
      let words: string | undefined
      try { words = strict.decode(part.data) } catch { words = undefined }
      const text = words === undefined ? undefined : await intake.text(words)
      out.push(text === undefined || text === words ? part : { ...part, data: new TextEncoder().encode(text) })
      continue
    }
    out.push(part)
  }
  return out
}
