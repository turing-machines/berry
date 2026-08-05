import type { Args } from '../ports.ts'
import { stringify } from './window.ts'

/**
 * The model's language, read charitably — the comprehension plane of the
 * ACI (docs/aci.md). This module hides ONE decision: how the shapes a
 * language processor actually emits become the machine's shapes.
 * Invariant: every reader is TOTAL over the model's priors — a bare
 * string IS the ask, a JSON array inside a husk IS the list, "" and a
 * provider-forced {} ARE absence — and refusal is reserved for the
 * boundary where a wrong write is forever. Each reader was bought with a
 * tape and names the class it kills; a second parse site for the same
 * dialect is how workaround generators are born, so model-emitted text
 * enters the machine through THIS module or not at all.
 */

export const tryParse = (s: string): unknown => {
  try {
    return JSON.parse(s)
  } catch {
    return s
  }
}

/**
 * What something spawns or runs with — the caller's args read charitably,
 * total over every shape a model says: an object is named args, a bare
 * string (JSON or not) is the words themselves, an array is positional,
 * a scalar speaks as text. The caller's words never silently vanish into
 * an empty opening — the shape every drop-to-{} bug grew from.
 */
export const argsOf = (v: unknown): Args => {
  const raw = typeof v === 'string' ? tryParse(v) : v
  if (raw == null) return {}
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'object') return raw as Record<string, unknown>
  return String(raw)
}

/**
 * The words an args value actually SPEAKS as an opening — undefined when
 * it says nothing: a provider-forced "{}" is a model that meant no args,
 * and landing it as a message is a lie the reader answers ("it looks
 * like you've sent an empty message", three times on the bridge tape).
 * The one predicate for every opening — a call's seed, a spawn's first
 * input, a resumed run's replay (three inline tests once stood).
 */
export const opens = (args: Args): string | undefined => {
  const s = stringify(args)
  return s && s !== '{}' ? s : undefined
}

/**
 * THE grant-list reader — the names a spawn's "tools" hands over —
 * charitable like argsOf. A JSON-encoded array is the shape models reach
 * for first — tools: "[\"bash\", …]" (the tg-bridge tape: split on
 * commas it refused "[\"bash\"" while LISTING bash as callable, a fault
 * contradicting its own table, and the first agent spawn of the session
 * died on it). A complete array inside a husk IS the list: providers
 * glue artifacts to the field's tail — a literal "\n", a "</tools>" tag
 * — and glued junk defeated the whole parse, then rode the comma split
 * into a "name" (the ghost tape: eight identical faults, `no tool named
 * "dispatcher"]</tools>"`, each contradicting its own Callable list —
 * and the workaround that followed un-granted bash). A comma list stays
 * spoken, and quote/bracket husks never become a name. A DRESSED list —
 * the names wrapped in a schema-shaped object, tools: {"item":
 * "sys_kill"} (the dispatcher tape: the grant silently dropped to "no
 * tools" and the born router could not route) — reads its string VALUES,
 * one wrapping deep: the keys are the dressing.
 */
export const grants = (asked: unknown): string[] => {
  let said = typeof asked === 'string' ? tryParse(asked) : asked
  if (typeof said === 'string') {
    const a = said.indexOf('[')
    const z = said.lastIndexOf(']')
    const inner = a !== -1 && z > a ? tryParse(said.slice(a, z + 1)) : undefined
    if (Array.isArray(inner)) said = inner
  }
  return typeof said === 'string'
    ? said
        .split(',')
        .map((s) => s.trim().replace(/^["'[\]]+|["'[\]]+$/g, ''))
        .filter(Boolean)
    : Array.isArray(said)
      ? said.map((x) => String(x).trim()).filter(Boolean)
      : said && typeof said === 'object'
        ? Object.values(said)
            .flat()
            .filter((x): x is string => typeof x === 'string')
            .map((s) => s.trim())
            .filter(Boolean)
        : []
}

/**
 * The environment variable a secret/ key names, read charitably: models
 * write secret/TELEGRAM_BOT_TOKEN and secret/telegram-bot-token alike,
 * and a refusal whose recovery is mechanical (fix the case, swap a dash)
 * is a refusal the machine absorbs — every spelling lands on the one
 * canonical $NAME. Empty after cleaning means no name at all.
 */
export const envName = (s: string): string =>
  s
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase()

/**
 * The secret gesture's ONE value reader — dispatch (masking the call
 * block before it lands) and the gesture (moving the value into the
 * environment) must read the same shape, or the mask and the store
 * diverge. null, "" and a provider-forced {} are the clearing — the
 * shapes a provider forces when the model means nothing; any other
 * value is the literal secret — never parsed, a token that happens to
 * look like JSON is still a token.
 */
export const secretValue = (v: unknown): string | null =>
  v == null ||
  v === '' ||
  (typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0)
    ? null
    : typeof v === 'string'
      ? v
      : JSON.stringify(v)
