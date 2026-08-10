import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import type { FaultError } from "../core/fault.ts"
import { asFault, fault, isFault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import { readDigestText } from "../core/codec.ts"
import type { StoreKey, ToolName } from "../core/names.ts"
import { headNameFrom, isSystoolName, processIdFrom, storeKeyFrom } from "../core/names.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { StoreValue } from "../core/store.ts"
import { checkStoreShape, classifyKey, STORE_RECORD_INVALID, SYS_LOAD, SYS_STORE, TOOLS_NAMESPACE } from "../core/store.ts"
import type { ToolTargets } from "../core/message.ts"
import type { ModelConfig } from "../ports/model.ts"
import { readToolInputSchema, SCHEMA_MEND } from "./tool-schema.ts"
import { SYS_CLOSE, SYS_RUN, SYS_SEND, SYS_SPAWN, SYS_STDIN, SYS_STOP, SYSTOOL_CONTRACTS } from "./systool-table.ts"
import type { StepView } from "./step-view.ts"

/**
 * Systool admission (§14.6): every contract input resolves in the
 * StepView; `targets` carries the exact complete shape — empty only for a
 * contract pinning nothing; partial targets are forbidden. A decodable
 * but inadmissible call commits with `targets: null` and its exact
 * admission fault, so this function never throws — it answers.
 * §17 Priors 1 is satisfied by the ack echoing the canonical record.
 */
export type AdmittedCall =
  | Readonly<{
      targets: ToolTargets
      /** §14.7: the same-output barriers whose predictions this call's
       * resolution consumed, as emission indexes (§8.3: resolution
       * precedes minting, so no BlockId can exist yet) — a failed one
       * terminalizes this call without execution. */
      dependsOn?: readonly number[]
    }>
  | Readonly<{ targets: null; fault: Fault }>

/**
 * The enumerated key readings (§17 Priors 2): the taught shape is one
 * verbal key; a digest string is the charitable forensic reading (a
 * digest and a key cannot collide in shape); a `{ key }` husk unwraps;
 * a JSON-encoded string husk decodes to one of those. What no reading
 * disambiguates is refused with a mend computed from the observed
 * shape (§17 Priors 3).
 */
export const readKeyInput = (value: JsonValue, path: string, unwrapped = false): Readonly<{ block: BlockId }> | Readonly<{ key: StoreKey }> => {
  if (typeof value === "string") {
    const digest = readDigestText(value)
    if (digest !== undefined) return { block: digest.text as BlockId }
    try {
      return { key: storeKeyFrom(value) }
    } catch {
      const husk = decodeJsonHusk(value)
      if (husk !== undefined) {
        try {
          return readKeyInput(husk, path, unwrapped)
        } catch {
          // the decoded value names no key either — refuse the string
        }
      }
      throw fault("key_invalid", {
        path,
        observed: value.slice(0, 80),
        mend: 'a key is a path name like "notes/plan"',
      })
    }
  }
  if (isJsonObject(value) && !unwrapped) {
    const keys = Object.keys(value)
    if (keys.length === 1 && (keys[0] === "key" || keys[0] === "block" || keys[0] === "address") && value[keys[0] as string] !== undefined) {
      return readKeyInput(value[keys[0] as string] as JsonValue, `${path}.${keys[0]}`, true)
    }
  }
  throw fault("key_invalid", {
    path,
    expected: 'one key string, e.g. "notes/plan"',
    observed: typeof value,
  })
}

/** Only an object or a quoted string can husk a key — an array, number
 * or boolean never names one, so they fall to the refusal. */
const decodeJsonHusk = (text: string): JsonValue | undefined => {
  const lead = text.trimStart()
  if (!lead.startsWith("{") && !lead.startsWith('"')) return undefined
  try {
    return JSON.parse(text) as JsonValue
  } catch {
    return undefined
  }
}

/**
 * The one reading of a sys_store input (§8.3, §17 Priors 2) — shared by
 * admission and the handler, so the lift can never disagree with
 * itself. `block` carries a charitably read explicit pin (a model that
 * pastes an id from evidence); the taught shape carries none — the
 * block comes from the focus.
 */
export const readStoreInput = (
  raw: Readonly<{ [key: string]: JsonValue }>,
): Readonly<{ key: StoreKey; value?: StoreValue | null; block?: BlockId }> => {
  const key = storeKeyFrom(typeof raw["key"] === "string" ? raw["key"] : "")
  let value = raw["value"]
  // §17 Priors 2: a pasted identity is read, never taught — `block` or
  // `address` beside the key, as a digest string or one-field husk.
  let block: BlockId | undefined
  const pasted = raw["block"] ?? raw["address"]
  if (pasted !== undefined) {
    const read = readKeyInput(pasted, "$.block")
    if ("block" in read) block = read.block
    else throw fault("key_invalid", { path: "$.block", observed: String(pasted).slice(0, 80), mend: "a pasted pin is a digest; to store under a key, put the content in focus and name it with key alone" })
  }
  // §17 Priors 2 (a live tape): a JSON-encoded object inside a string
  // husk reads as the object it is — a constrained emitter stringified
  // the whole descriptor and the write refused three identical times.
  // Only keys whose contract demands an object reinterpret; a plain
  // string stays itself, and a free key never reinterprets (§8.5).
  if (typeof value === "string") {
    const kind = classifyKey(key).kind
    if (kind === "tool" || kind === "model-config") {
      try {
        const parsed = JSON.parse(value) as JsonValue
        if (isJsonObject(parsed)) value = parsed
      } catch {
        // not a husk — the string stays itself, refused by shape below
      }
    }
    // §17 Priors 2: a digest-valued `value` on a block-demanding key
    // lifts to the pin — the model meant the block, not its text.
    if (block === undefined && typeof value === "string") {
      const kindNow = classifyKey(key).kind
      const digest = readDigestText(value)
      if (digest !== undefined && (kindNow === "window-after" || kindNow === "tool")) {
        block = digest.text as BlockId
        value = undefined
      }
    }
  }
  // §17 Priors 2: a descriptor carrying its implementation INSIDE —
  // value: { description, input, block } — reads to the canonical
  // sibling shape; an outer copy wins.
  if (classifyKey(key).kind === "tool" && isJsonObject(value)) {
    const inner = value["block"] ?? value["address"]
    if (typeof inner === "string" && readDigestText(inner) !== undefined) {
      const { block: _b, address: _a, ...rest } = value
      if (block === undefined) block = readDigestText(inner)?.text as BlockId
      value = rest as JsonValue
    }
  }
  const out: { key: StoreKey; value?: StoreValue | null; block?: BlockId } = { key }
  if (value !== undefined) {
    // §17 Priors 1 at the ONE reading: a tools/* descriptor stores only
    // its canonical form — admission and the handler share this reader,
    // so the record can never keep a mangled schema the projection then
    // heals differently. A live handler stored `required: {"query":""}`
    // raw while dispatch validated against the healed [""] and the
    // model chased a phantom required field.
    const canonical = value !== null && classifyKey(key).kind === "tool" ? canonicalToolValue(key, value as StoreValue) : value
    out.value = canonical as StoreValue | null
  }
  if (block !== undefined) out.block = block
  return out
}

/**
 * §17 Priors 1-2 at the write: a `tools/*` descriptor's input schema
 * reads through the enumerated coercions and only the canonical form is
 * stored — the ack echoes it, so the canon is taught by success. What
 * no reading disambiguates refuses here, naming each path. Free keys
 * never reinterpret (§8.5).
 */
const canonicalToolValue = (key: StoreKey, value: StoreValue): StoreValue => {
  const keyClass = classifyKey(key)
  if (keyClass.kind !== "tool" || !isJsonObject(value)) return value
  // §17 Priors 2 at the write: a descriptor `name` equal to the derived
  // ToolName drops; a differing one refuses — the tools/<name> suffix is
  // the one ToolName (§14.1) and the record stores no second copy.
  let canonical: Readonly<{ [k: string]: JsonValue }> = value
  const declared = value["name"]
  if (declared !== undefined) {
    if (declared !== (keyClass.tool as string)) {
      throw fault("tool_name_conflict", {
        key,
        declared: typeof declared === "string" ? declared.slice(0, 80) : typeof declared,
        expected: "the tools/<name> suffix is the tool's one name; a descriptor carries no second copy",
        mend: typeof declared === "string" ? `drop name from the descriptor, or store under tools/${declared}` : "drop name from the descriptor",
      })
    }
    const { name: _dropped, ...rest } = value
    canonical = rest
  }
  if (canonical["input"] === undefined) return canonical as StoreValue
  const read = readToolInputSchema(canonical["input"] as JsonValue)
  if (read.defects.length > 0) {
    throw fault("tool_schema_invalid", { key, defects: read.defects as unknown as JsonValue, mend: SCHEMA_MEND })
  }
  return read.readings.length === 0 ? (canonical as StoreValue) : ({ ...canonical, input: read.schema } as StoreValue)
}

/** §9.1/§10.18: the one reader of a `model/config` store value — the
 * write door refuses what it cannot read, and composition's resolve
 * consumes the same reading, so the two can never disagree. Modalities
 * never ride here (§10.5). */
export const readModelConfigValue = (value: JsonValue | undefined): ModelConfig | undefined => {
  if (!isJsonObject(value)) return undefined
  const model = value["model"]
  if (!isJsonObject(model) || typeof model["provider"] !== "string" || typeof model["model"] !== "string") return undefined
  const ref = { provider: model["provider"], model: model["model"] }
  return value["params"] !== undefined ? { model: ref, params: value["params"] as JsonValue } : { model: ref }
}

/** §19.5: the one write reading — sys_store admission and the seed door
 * share it, so the two doors cannot drift: a defective seed descriptor
 * refuses at boot with the same pointed fault a live store would earn. */
export const readLawfulStore = (
  input: Readonly<{ [key: string]: JsonValue }>,
): ReturnType<typeof readStoreInput> => {
  const read = readStoreInput(input)
  const canonical = admitStoreShape(read.key, read.value, read.block !== undefined)
  return canonical === undefined ? read : { ...read, value: canonical }
}

/**
 * §14.5 enforced at the write, for every system key class (§8.5): an
 * entry that projection would forever omit — or brick — refuses now,
 * naming the mend. The rival — accept the write, fault at projection —
 * acked "ok" over a tool that runs nothing on one live tape, and over a
 * `prefix` that stalled every later pass on another. Free keys never
 * validate (§8.5). Returns the canonicalized value when a reading
 * rewrote it. `providers` carries the composition-admitted provider
 * names (§10.18); absent means unfenced.
 */
const admitStoreShape = (
  key: StoreKey,
  value: StoreValue | null | undefined,
  hasBlock: boolean,
  providers?: readonly string[],
): StoreValue | undefined => {
  const keyClass = classifyKey(key)
  if (keyClass.kind === "tool-malformed") {
    throw fault("tool_declaration_invalid", {
      key,
      expected: "tools/<name> where <name> is a lawful ToolName: lowercase [a-z0-9_-], starting with a letter",
    })
  }
  if (keyClass.kind === "tool") {
    if (value === null) return undefined // the clear (§14.5)
    if (typeof value === "boolean" && !hasBlock) return undefined // the systool dial (§14.3)
    // §14.1: the sys_* namespace is reserved — a user declaration wearing
    // a hardware name would change meaning the day the capability is
    // granted (§17.4: one ToolName, one stable contract).
    if (isSystoolName(keyClass.tool) && (value !== undefined || hasBlock)) {
      throw fault("tool_name_reserved", {
        key,
        expected: "the sys_* namespace names machine systools only; true|false dials a granted one, null clears",
        mend: 'declare the tool under another name: sys_store("tools/<name>", value: <descriptor>) with the implementation in focus',
      })
    }
    if (isJsonObject(value) && hasBlock) return canonicalToolValue(key, value) // a declaration: descriptor + implementation (§14.5)
    throw toolDeclarationFault(key, value, hasBlock)
  }
  if (keyClass.kind === "prefix") {
    // §9.2: prefix is standing content — a block, or a value projected
    // as text. A boolean is the tools/* dial vocabulary aimed at a
    // non-dial key: on a live tape `value: true` acked ok, projected as
    // the literal text "true" and silently replaced the machine's own
    // instruction file (§19.4).
    if (typeof value === "boolean") {
      throw fault("prefix_store_invalid", {
        key,
        observed: `value: ${String(value)}`,
        expected: "standing content — a block in focus, or string/object value projected as text; there is no prefix dial",
        mend: "to set content, write or load it and store the key alone, or store the text itself as value; value: null clears the key",
      })
    }
    return undefined
  }
  if (keyClass.kind === "window-after") {
    if (value === null || (value === undefined && hasBlock)) return undefined // the clear, or the focused boundary; ancestry refuses at the handler write (§9.4)
    throw fault("window_after_invalid", {
      key,
      received: ["key", "value"],
      expected: "a boundary only — the key carries no content (§9.1)",
      mend: 'write or load the block the window should start after, then sys_store("window/after") — it takes the focus; value: null clears the boundary',
    })
  }
  if (keyClass.kind === "model-config") {
    if (value === null) return undefined // the clear
    if (hasBlock) {
      throw fault("model_config_invalid", {
        key,
        expected: "one inline ModelConfig value, no block — model and parameters change atomically (§9.1)",
        mend: "send the config object as value",
      })
    }
    const read = readModelConfigValue(value ?? undefined)
    if (read === undefined) {
      throw fault("model_config_invalid", {
        key,
        observed: isJsonObject(value) ? Object.keys(value).sort() : typeof value,
        expected: '{ model: { provider: string, model: string }, params?: object }',
        mend: "re-send with model.provider and model.model as strings",
      })
    }
    if (providers !== undefined && !providers.includes(read.model.provider)) {
      throw fault("model_provider_unadmitted", {
        key,
        observed: read.model.provider,
        admitted: [...providers],
        mend: `composition wired ${providers.join(", ")} — select one of its models, or recompose the machine with the provider you need`,
      })
    }
    return undefined
  }
  return undefined // free keys store verbatim (§8.5)
}

/**
 * §17 Priors 3: the refusal is COMPUTED from the observed shape — it
 * confirms which fields arrived, names ONLY what is missing or wrong
 * and states that field's exact format. The rival — one unconditional
 * wall listing every lawful shape — fired fifteen times on a live tape.
 */
const toolDeclarationFault = (key: string, value: StoreValue | null | undefined, hasBlock: boolean): FaultError => {
  const received = ["key", ...(value !== undefined ? ["value"] : [])]
  if (value === undefined && !hasBlock) {
    return fault("tool_declaration_invalid", {
      key,
      received,
      missing: ["value"],
      value: VALUE_FORMAT,
      example: TOOL_STORE_EXAMPLE,
      mend: "write the implementation as your message (or load it), then send ONE sys_store carrying key and the descriptor value",
    })
  }
  if (value === undefined) {
    return fault("tool_declaration_invalid", {
      key,
      received: [...received, "focus"],
      missing: ["value"],
      value: VALUE_FORMAT,
      mend: "the implementation is in focus — re-send the SAME call with the descriptor value beside the key",
    })
  }
  if (typeof value === "boolean") {
    return fault("tool_declaration_invalid", {
      key,
      received,
      observed: `value: ${String(value)} WITH an implementation`,
      expected: "true|false alone dials a granted systool; a user tool takes a descriptor object as value",
      mend: "drop the implementation to dial a systool, or replace value with the descriptor object",
    })
  }
  // §17 Priors 2 (a live tape): a model swore seven passes in a row it
  // was sending the descriptor object while `value: ""` kept arriving —
  // its emitter could not carry an object. The refusal states what
  // actually arrived AND teaches the gesture that works under that very
  // constraint.
  if (value === "") {
    return fault("tool_declaration_invalid", {
      key,
      received,
      observed: 'value: "" — the empty string arrived; whatever your emitter held, none of it reached the machine',
      value: VALUE_FORMAT,
      example: TOOL_STORE_EXAMPLE,
      mend: 'send the descriptor as the JSON object — or, if your tool emitter can only carry strings, as ONE string holding the object\'s JSON text (double quotes): value: "{\\"description\\":...,\\"input\\":{...}}" reads as the object',
    })
  }
  if (typeof value === "string") {
    return fault("tool_declaration_invalid", {
      key,
      received,
      observed: `value: a string that is not valid JSON (${JSON.stringify(value).slice(0, 60)}…)`,
      value: VALUE_FORMAT,
      mend: "a string value is read as the descriptor's JSON text — make it strict JSON (double quotes, quoted keys), or send the object itself",
    })
  }
  return fault("tool_declaration_invalid", {
    key,
    received,
    observed: `value: ${JSON.stringify(value).slice(0, 60)}`,
    value: VALUE_FORMAT,
    example: TOOL_STORE_EXAMPLE,
    mend: "replace value with the descriptor object; null clears, true|false dials a systool",
  })
}

const VALUE_FORMAT =
  "the descriptor object the caller sees: { description: what it does and what the input means, input: a JSON-Schema object }"

/** Models copy shapes far better than they parse prose — a live machine
 * assembled this object over three faults and two user nudges; the
 * example is the teaching. */
const TOOL_STORE_EXAMPLE = {
  key: "tools/<name>",
  value: { description: "what it does and what the input means", input: { type: "object", properties: {} } },
}

/** The Machine facts admission consults beyond the StepView (§10.18):
 * the composition-admitted provider names; absent means unfenced. */
export type AdmissionFacts = Readonly<{
  providers?: readonly string[]
  /** §15.2: the focus standing for this call — the block last written
   * or loaded before it (in-batch `sys_load`s included, then the
   * trajectory's newest write-or-load), when this Step wrote none. */
  focus?: BlockId
  /** §14.5: did THIS pass author the focus as an implementation — an
   * in-batch `sys_load`, or a same-Step message carrying the one
   * program reader's verdict? A standing tools/* key re-stored with a
   * descriptor keeps its implementation otherwise: a live model fixing
   * a schema re-pointed its working tool at its own narration, and the
   * next call confabulated a search. */
  focusAuthored?: boolean
}>

type Admit = (
  view: StepView,
  input: Readonly<{ [key: string]: JsonValue }>,
  assistant: BlockId | undefined,
  facts: AdmissionFacts,
) => Readonly<{ targets: ToolTargets }>

/** §15.2: the FOCUS — the one deictic register every systool acts on
 * when no key names its operand: the message this pass wrote, else the
 * block this head last wrote or loaded. Addressing is `sys_load`'s
 * instrument alone; every other gesture operates on the focus or a
 * named key. */
const focusedBlock = (assistant: BlockId | undefined, focus: BlockId | undefined): BlockId => {
  // The Step supplies the fully-run register (batch loads included) as
  // `focus`; the bare same-Step assistant serves direct callers.
  const target = focus ?? assistant
  if (target === undefined) {
    throw fault("focus_empty", {
      mend: "a systool acts on the block you last wrote or loaded — write the content as your message, or sys_load the key you mean, then re-emit",
    })
  }
  return target
}

/** The content operand every acting systool shares (§15.2): a named
 * key's block, else the focus. A value-only key cannot act as content —
 * the refusal teaches the difference. */
const contentOperand = (
  view: StepView,
  input: Readonly<{ [key: string]: JsonValue }>,
  assistant: BlockId | undefined,
  facts: AdmissionFacts,
  role: string,
): BlockId => {
  const raw = input["key"] ?? input["address"] ?? input["block"]
  if (raw === undefined) return view.resolveBlock(focusedBlock(assistant, facts.focus))
  const target = readKeyInput(raw, "$.key")
  if ("block" in target) return view.resolveBlock(target.block)
  const entry = view.resolveKey(target.key)
  if (entry.block === undefined) {
    throw fault("key_not_content", {
      key: target.key,
      observed: "an inline value stands under this key, not a block",
      mend: `${role} needs a block — write the content as your message, or store the key with content in focus`,
    })
  }
  return entry.block
}

const ADMITTERS: Readonly<{ [tool: string]: Admit }> = {
  [SYS_LOAD]: (view, input) => {
    const raw = input["key"] ?? input["address"] ?? input["block"]
    if (raw === undefined) throw fault("key_missing", { path: "$.key", expected: "sys_load loads exactly one key" })
    const target = readKeyInput(raw, "$.key")
    if ("block" in target) return { targets: { block: view.resolveBlock(target.block) } } // §17 Priors 2: forensic digest, read not taught
    const entry = view.resolveKey(target.key)
    if (entry.block !== undefined) return { targets: { block: entry.block } }
    return { targets: {} } // a value-only entry: the handler answers the standing value (§14.11)
  },

  [SYS_STORE]: (view, input, assistant, facts) => {
    let read: ReturnType<typeof readStoreInput>
    try {
      read = readStoreInput(input)
    } catch (error) {
      // §14.5: a tools/* key earns the pointed tool fault even when the
      // generic shape check fires first — a bare fault taught nothing
      // on a live tape and the model went dark instead of re-storing.
      if (isFault(error) && error.fault.code === STORE_RECORD_INVALID && typeof input["key"] === "string" && input["key"].startsWith(TOOLS_NAMESPACE)) {
        throw toolDeclarationFault(input["key"], undefined, false)
      }
      throw error
    }
    const kind = classifyKey(read.key).kind
    // §8.3: the clear — no block beside null.
    if (read.value === null) {
      checkStoreShape(null, read.block !== undefined, Object.keys(input).sort())
      admitStoreShape(read.key, null, false, facts.providers)
      view.overlayKey(read.key, null) // §14.7: the overlay predicts the clear
      return { targets: {} }
    }
    // §15.2: the classes whose meaning takes a block act on the FOCUS
    // when neither a pasted pin nor an inline value supplies one — a
    // tools/* descriptor's implementation, a content-less prefix entry,
    // the window boundary, a content-less free key. Value-only entries
    // (inline prefix text, model/config, a free value) never touch it.
    const wantsFocus =
      read.block === undefined &&
      ((kind === "tool" && read.value !== undefined && typeof read.value !== "boolean") ||
        ((kind === "prefix" || kind === "window-after" || kind === "free") && read.value === undefined))
    // §14.5: a descriptor re-store on a STANDING tools key keeps the
    // standing implementation unless this very pass authored a new one
    // — narration is never wiring.
    let kept: BlockId | undefined
    if (wantsFocus && kind === "tool" && facts.focusAuthored !== true) {
      try {
        kept = view.resolveKey(read.key).block
      } catch {
        // not standing — creation takes the focus
      }
    }
    const block = read.block ?? kept ?? (wantsFocus ? view.resolveBlock(focusedBlock(assistant, facts.focus)) : undefined)
    const canonical = admitStoreShape(read.key, read.value, block !== undefined, facts.providers)
    const value = canonical ?? read.value
    view.overlayKey(read.key, {
      ...(block === undefined ? {} : { block }),
      ...(value === undefined ? {} : { value }),
    }) // §14.7: later same-output calls resolve
    return block === undefined ? { targets: {} } : { targets: { block } }
  },

  [SYS_RUN]: (view, input, assistant, facts) => {
    const targets: { [field: string]: BlockId } = {
      block: contentOperand(view, input, assistant, facts, "a standing prompt"),
    }
    // §15.5: `input` is CONTENT — the first assignment's text, which the
    // handler lands as the new head's first message; a digest is the
    // charitable delivery of an existing block.
    const first = input["input"]
    if (first !== undefined && typeof first !== "string") {
      throw fault("tool_input_invalid", { path: "$.input", expected: "the first assignment's text", observed: typeof first })
    }
    if (typeof first === "string" && readDigestText(first) !== undefined) {
      targets["input"] = view.resolveBlock(readDigestText(first)?.text as BlockId)
    }
    if (input["name"] !== undefined) {
      const name = headNameFrom(typeof input["name"] === "string" ? input["name"] : "")
      if (view.headFor(name) !== undefined) {
        throw fault("head_name_taken", { head: name }) // §6.6: names are never reused
      }
      view.reserveHead(name) // §14.7
    }
    return { targets }
  },

  [SYS_SPAWN]: (view, input, assistant, facts) => {
    const args = input["args"]
    if (args !== undefined && (!Array.isArray(args) || args.some((a) => typeof a !== "string"))) {
      throw fault("spawn_args_invalid", { expected: "args: string[]", observed: typeof args })
    }
    return { targets: { block: contentOperand(view, input, assistant, facts, "a program") } }
  },

  [SYS_SEND]: (view, input, assistant, facts) => {
    const to = headNameFrom(typeof input["to"] === "string" ? input["to"] : "")
    const target = view.headFor(to)
    if (target === undefined) throw fault(HEAD_UNKNOWN, { head: to })
    if (target.kind === "committed" && target.state.status !== "open") {
      throw fault(HEAD_CLOSED, { head: to }) // §7.1: input is never silently dropped
    }
    return { targets: { block: contentOperand(view, input, assistant, facts, "a delivery") } }
  },

  [SYS_STDIN]: (view, input, assistant, facts) => {
    processIdFrom(typeof input["process"] === "string" ? input["process"] : "")
    return { targets: { block: contentOperand(view, input, assistant, facts, "pipe input") } }
  },

  [SYS_CLOSE]: (view, input) => {
    const head = headNameFrom(typeof input["head"] === "string" ? input["head"] : "")
    const target = view.headFor(head)
    if (target === undefined) throw fault(HEAD_UNKNOWN, { head })
    if (target.kind === "committed" && target.state.status !== "open") {
      throw fault(HEAD_CLOSED, { head })
    }
    return { targets: {} }
  },

  [SYS_STOP]: (_view, input) => {
    processIdFrom(typeof input["process"] === "string" ? input["process"] : "")
    return { targets: {} }
  },
}

/**
 * User-tool admission (§14.4): the declared implementation block pins as
 * the `implementation` target and derives its §13 route through the one
 * route reader dispatch will consult again. A computer-routed call
 * without that capability is inert with its exact fault; a granted one
 * admits with the same pin as the Model route — dispatch consumes the
 * pin and rechecks authority.
 */
export const admitUserCall = (
  view: StepView,
  implementation: BlockId,
  computerGranted: boolean,
  route: (implementation: BlockId) => "model" | "computer",
  at = 0,
): AdmittedCall => {
  try {
    view.beginAdmission(at)
    view.resolveBlock(implementation)
    if (route(implementation) === "computer" && !computerGranted) {
      return { targets: null, fault: { code: "tool_route_ungranted", detail: { route: "computer" } } }
    }
    const dependsOn = view.consumedBarriers()
    return dependsOn.length === 0 ? { targets: { implementation } } : { targets: { implementation }, dependsOn }
  } catch (error) {
    return { targets: null, fault: asFault(error, "admission_failed") }
  }
}

/** §14.1: the pinned-input fields each admitter may resolve — consumed
 * from the contracts themselves, so an admitter and its declaration can
 * never drift. */
const CONTRACT_PINS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  SYSTOOL_CONTRACTS.map((c) => [c.name as string, new Set(c.pins)]),
)

/** §17.3: the construction-time coherence fact — a granted contract
 * without its admitter would project a tool whose every call settles
 * `tool_unknown`; Step refuses composition on it. */
export const hasAdmitter = (tool: ToolName): boolean => ADMITTERS[tool as string] !== undefined

export const admitSystoolCall = (
  view: StepView,
  tool: ToolName,
  input: JsonValue,
  assistant: BlockId | undefined,
  facts: AdmissionFacts = {},
  at = 0,
): AdmittedCall => {
  const admit = ADMITTERS[tool]
  if (admit === undefined) {
    return { targets: null, fault: { code: "tool_unknown", detail: { tool } } }
  }
  if (!isJsonObject(input)) {
    return { targets: null, fault: { code: "tool_input_invalid", detail: { expected: "a JSON object", observed: typeof input } } }
  }
  try {
    view.beginAdmission(at)
    const admitted = admit(view, input, assistant, facts)
    if (admitted.targets !== null) {
      const pins = CONTRACT_PINS.get(tool as string)
      for (const field of Object.keys(admitted.targets)) {
        if (pins === undefined || !pins.has(field)) {
          throw fault("systool_contract_violated", { tool, field, expected: pins === undefined ? [] : [...pins] })
        }
      }
    }
    const dependsOn = view.consumedBarriers()
    return dependsOn.length === 0 ? admitted : { ...admitted, dependsOn } // §14.7
  } catch (error) {
    return { targets: null, fault: asFault(error, "admission_failed") } // §14.6: inadmissible commits with its exact fault
  }
}
