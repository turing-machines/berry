import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, fault, isFault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import { readDigestText } from "../core/codec.ts"
import type { Block, Provenance } from "../core/block.ts"
import { Block as BlockClass, BLOB_TYPE, MESSAGE_TYPE, modelProvenance } from "../core/block.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import type { MapKey, ToolName } from "../core/names.ts"
import { GRAPH_POINTER_PREFIX, headNameFrom, isSystoolName, mapKeyFrom, spawnNameFrom } from "../core/names.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import { classifyKey, systemDeclarationBlock, decodeToolDescriptor, HEAD_NOTE_KEY, readStoredJson, SYS_LOAD, SYS_STORE } from "../core/store.ts"
import { decodeSpawnViewAsk } from "../core/process.ts"
import type { ToolTargets } from "../core/message.ts"
import { decodeMessage } from "../core/message.ts"
import type { ModelConfig } from "../ports/model.ts"
import { VALUE_DESCRIPTION } from "../core/contracts.ts"
import { SYSTEM_ENTRY_INVALID } from "../mmi/context.ts"
import { toolDeclarationFault, VALUE_FORMAT } from "../mmi/teachings.ts"
import { readToolInputSchema, SCHEMA_MEND } from "./tool-schema.ts"
import { SYS_CLOSE, SYS_RUN, SYS_SEND, SYS_SIGN, SYS_SPAWN, SYS_STDIN, SYS_STOP, SYSTOOL_CONTRACTS } from "./systool-table.ts"
import type { StepView } from "./step-view.ts"
import { KEY_UNKNOWN } from "./step-view.ts"
import { headNoteFrom, callerAddressed } from "./unfinished.ts"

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
      /** §8.2: the content blocks THIS call's value reader minted from
       * literal parameters — committed with the call, so the pins in
       * `targets` never dangle. */
      minted?: readonly Block[]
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
 * disambiguates is refused with a hint computed from the observed
 * shape (§17 Priors 3).
 */
export const readKeyInput = (value: JsonValue, path: string, unwrapped = false): Readonly<{ block: BlockId }> | Readonly<{ key: MapKey }> => {
  if (typeof value === "string") {
    // §14.13: ONE pointer vocabulary — the explicit `graph:` spelling
    // names the same address the bare forms do. The machine taught the
    // operator everywhere and then refused its own spelling here on a
    // live record ("a key is a path name") while the model was reading
    // a block it lawfully held.
    const spelled = value.startsWith(GRAPH_POINTER_PREFIX) ? value.slice(GRAPH_POINTER_PREFIX.length) : value
    const digest = readDigestText(spelled)
    if (digest !== undefined) return { block: digest.text as BlockId }
    try {
      return { key: mapKeyFrom(spelled) }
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
        hint: 'a key is a path name like "notes/plan"',
      })
    }
  }
  if (isJsonObject(value) && !unwrapped) {
    const keys = Object.keys(value)
    if (keys.length === 1 && (keys[0] === "key" || keys[0] === "block") && value[keys[0] as string] !== undefined) {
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

/** The one fault of an absent content parameter — its hint teaches the
 * three readings, so the refusal is the whole lesson. */
const VALUE_MISSING = "value_missing"

/** §13.3: the birth map\'s taught shape — the whole lesson rides the
 * refusal. */
const MAP_GRANTS_EXPECTED =
  'map: the child\'s whole address space — entries { key, value } or a bare "the/key" string as the handing shorthand (your standing name links your own block); { key: "system", value: [ordered references] } is the standing declaration; head, window/after and map/checkpoint are the machine\'s own'


/** §8.2: minting is deterministic and content-addressed — a literal
 * string becomes one text part, any other JSON one json part, in one
 * `assistant` message wearing the author's provenance: model provenance
 * for a live parameter (the model spoke these very words), machine
 * provenance when the seed door writes (§19.5). Two calls minting the
 * same literal collapse into the same block — linking never copies, and
 * copying never forks. */
const mintContentBlock = (value: JsonValue, provenance: Provenance = modelProvenance): Block =>
  BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [typeof value === "string" ? { kind: "text", text: value } : { kind: "json", value }] },
    provenance,
    parents: [],
  })

/** §14.13: a string that is NOTHING BUT the digest shape — `sha256:`
 * followed exclusively by hex of the wrong count. Returns the hex
 * count for the hint, undefined for everything else (prose that
 * mentions a digest stays prose). */
const malformedDigestHexCount = (text: string): number | undefined => {
  const match = /^sha256:([0-9a-fA-F]+)$/.exec(text)
  return match !== null && match[1] !== undefined && match[1].length !== 64 ? match[1].length : undefined
}

const tryStandingKey = (view: StepView, text: string): BlockId | undefined => {
  let key: MapKey
  try {
    key = mapKeyFrom(text)
  } catch {
    return undefined
  }
  try {
    return view.resolveKey(key)
  } catch (error) {
    if (isFault(error) && error.fault.code === KEY_UNKNOWN) return undefined // not standing — the string is a literal
    throw error
  }
}

export type ValueOperand = Readonly<{
  block: BlockId
  /** The blocks this reading minted — empty for a link. */
  minted: readonly Block[]
  /** True when the parameter NAMED an existing block (digest or
   * standing key) — zero copying; false when the machine minted the
   * literal. */
  linked: boolean
}>

/**
 * THE VALUE READER (§8.2): the one reading of every systool content
 * parameter — the explicit `graph:` pointer links with declared intent
 * (dangling faults, never a literal); a `sha256:…` digest links the
 * block it names; a string exactly matching a STANDING key links that
 * key's block, the resolution pinned NOW (a key stands when the fold or
 * an EARLIER call of this output holds it — §8.3: an admitted call
 * keeps its emission-order reading, so a later store never rewrites an
 * earlier literal); anything else is a LITERAL — the machine mints the
 * content block and commits it with the call. Content travels in the
 * parameter, the model's native channel; there is no deictic register.
 * One pointer vocabulary everywhere (§14.13): here the pointer LINKS
 * because the consumer is graph-sighted; at a program's input the same
 * pointer INSERTS because the consumer is graph-blind — the caller
 * writes one thing and the machine delivers content the way each
 * consumer can read it.
 */
export const readValueOperand = (view: StepView, raw: JsonValue, path: string, provenance?: Provenance): ValueOperand => {
  if (raw === null) {
    throw fault(VALUE_MISSING, { path, expected: VALUE_DESCRIPTION })
  }
  if (typeof raw === "string") {
    // §14.13: ONE pointer vocabulary everywhere — the graph: spelling is
    // the same link made explicit, read by the same reader as a program
    // input's pointer; explicit intent means dangling faults instead of
    // minting the operator string as a literal.
    const pointed = readGraphPointer(view, raw)
    if (pointed !== undefined) return { block: pointed, minted: [], linked: true }
    const digest = readDigestText(raw)
    if (digest !== undefined) {
      return { block: view.resolveBlock(digest.text as BlockId), minted: [], linked: true }
    }
    // §14.13: the bare digest shape (sha256: followed by nothing but
    // the wrong count of hex) is a spelled pointer too — it faults,
    // never mints; real prose merely mentioning a digest never matches.
    if (malformedDigestHexCount(raw) !== undefined) {
      throw fault("block_ref_invalid", {
        observed: raw.slice(0, 90),
        hint: `sha256:<exactly 64 hex> is the only digest spelling — this one carries ${malformedDigestHexCount(raw)} hex characters, the mark of an id spelled from memory; copy a real id from the record, or send the words themselves`,
      })
    }
    const standing = tryStandingKey(view, raw)
    if (standing !== undefined) return { block: standing, minted: [], linked: true }
  }
  const minted = mintContentBlock(raw, provenance)
  view.addBlock(minted)
  return { block: minted.id, minted: [minted], linked: false }
}

/** §14.13: the caller-side insertion operator — `graph:` marks a string
 * as DEFINITELY a pointer, so dereference is explicit intent, never a
 * sniff. The spelling itself is the machine's address vocabulary and
 * lives in core/names; re-exported here for the admission readers. */
export { GRAPH_POINTER_PREFIX }

/** §14.13: THE POINTER READER — the link-only half of THE VALUE READER
 * behind the explicit `graph:` prefix, for seams whose default is
 * literal (a program tool's input document). A whole-field
 * `graph:sha256:…` or `graph:<standing key>` resolves to the block it
 * names; `undefined` means the string is not a pointer and stays
 * literal content. Because the prefix declares intent, dangling never
 * degrades to literal: an unknown id faults through the view, and a
 * key-shaped address that is not standing faults AS `key_unknown` —
 * the class identity the §8.3 set round retries, so a same-output
 * store can still resolve it; a silent fallback would reintroduce
 * graph-state-dependent semantics. A live
 * model named an image's canonical descriptor id as write_file content
 * and the workspace received 71 bytes of text: the machine's address
 * vocabulary used to die at exactly this seam. */
export const readGraphPointer = (view: StepView, text: string): BlockId | undefined => {
  if (!text.startsWith(GRAPH_POINTER_PREFIX)) {
    // §14.13/§17 Priors: the bare STRICT digest is a pointer spelling
    // too — the machine's own acks and files fields teach it, and three
    // fresh lines in a row wrote a bare id as content and were refused
    // against the very prior the machine minted. Only the exact
    // sha256:<64 hex> spelling reads as a pointer; bare hex stays
    // literal here (a checksum file is real content) while value
    // positions keep their §8.2 charitable hex restoration; a dangling
    // digest faults, exactly as it does in a value position — the
    // digest-shaped literal un-collides by whitespace (§8.2).
    const digest = readDigestText(text)
    if (digest !== undefined && !digest.restored) return view.resolveBlock(digest.text as BlockId)
    return undefined
  }
  const rest = text.slice(GRAPH_POINTER_PREFIX.length)
  const digest = readDigestText(rest)
  if (digest !== undefined) return view.resolveBlock(digest.text as BlockId)
  // §14.13: the prefix DECLARED pointer intent — a malformed address
  // inside it FAULTS, never degrades to literal: a 65-hex memory-
  // spelled digest once slipped past the strict parser here, minted as
  // the words "graph:sha256:…", and a caller heard them read aloud.
  if (malformedDigestHexCount(rest) !== undefined) {
    throw fault("graph_pointer_unknown", {
      pointer: text.slice(0, 90),
      hint: `sha256:<exactly 64 hex> is the only digest spelling — this one carries ${malformedDigestHexCount(rest)} hex characters, the mark of an id spelled from memory; copy a real id from the record, or drop the graph: prefix and send the words themselves`,
    })
  }
  let key: MapKey
  try {
    key = mapKeyFrom(rest)
  } catch {
    return undefined // not an address SHAPE (prose after the prefix) — the string is literal content
  }
  try {
    return view.resolveKey(key)
  } catch (error) {
    if (isFault(error) && error.fault.code === KEY_UNKNOWN) {
      // §8.3: the refusal KEEPS the key_unknown identity — it is the one
      // code the set round retries, so a graph:<key> naming a key another
      // call of this output stores resolves exactly as the bare form does
      // (§14.13: one pointer vocabulary; the recode to a pointer-only
      // fault once made emission order carry a protocol here).
      // §17 Priors 3: the hint follows the observed shape — a live model
      // wrote `graph:bin/pw-mcp-daemon.sh`, a workspace path, and the generic
      // hint never said that the write which made the file had already
      // pinned its block in the result's `files` field.
      const pathShaped = /[/.]/.test(rest)
      throw fault(KEY_UNKNOWN, {
        pointer: text,
        hint: `graph:<address> claims insertion — name a committed sha256:… id or a STANDING key; for the literal text, drop the graph: prefix${pathShaped ? ". A workspace PATH is never a graph address: the write that made the file pinned its block in the result's files field — name that sha256:… id" : ""}`,
      })
    }
    throw error
  }
}

/** §14.1: a canonical descriptor block is TRANSPARENT TO EXECUTION and
 * opaque to transfer — the vector-table law: a jump goes through the
 * vector, a move copies it. Minted only beside its one thrower. */
const DESCRIPTOR_CHAINED = "descriptor_chained"

const isDescriptorBlock = (block: Block | undefined): boolean => {
  if (block === undefined) return false
  try {
    decodeToolDescriptor(block)
    return true
  } catch {
    return false
  }
}

/** The ONE thrower of the chain refusal — the execution deref and the
 * adoption door consult the same predicate, so a chained descriptor is
 * unrepresentable in the store from either side. */
const checkChain = (view: StepView, descriptor: BlockId, body: BlockId): void => {
  if (isDescriptorBlock(view.block(body))) {
    throw fault(DESCRIPTOR_CHAINED, {
      descriptor,
      body,
      expected: "a descriptor's body is content — a program or a prompt, never another descriptor",
      hint: "descriptors do not chain: link the implementation itself, or the inner tool's key",
    })
  }
}

/**
 * §14.1: the execution readings — `sys_run`, `sys_spawn` and a
 * descriptor's own `body` — dereference a canonical descriptor to its
 * body at admission, ONE level: running a tool's key runs its
 * implementation, and the pin carries the one truth of what ran (§8).
 * The door mints no chained descriptor (its own body reading runs this
 * deref), so a chain arrives only by import and refuses here instead
 * of running metadata as content. Transfer operands — `sys_send`,
 * `sys_stdin`, `sys_store`, `sys_load` — move the block itself: a
 * descriptor's closure carries the whole tool.
 */
/** §7.2: the DOOR-side spelling of the execution reading — THE VALUE
 * READER plus the §14.1 descriptor dereference, exactly what sys_run's
 * admission performs. One dialect at every door: literal content
 * mints, a `sha256:…` digest or a standing key links, a tool's key
 * runs its body. An instruction a model runs under is a BLOCK — the
 * same for every modality — so no door grows a text lane of its own. */
export const readExecutionValue = (view: StepView, raw: JsonValue, path = "$.value", provenance?: Provenance): ValueOperand =>
  derefExecution(view, readValueOperand(view, raw, path, provenance))

const derefExecution = (view: StepView, operand: ValueOperand): ValueOperand => {
  const block = view.block(operand.block)
  if (block === undefined) return operand
  let descriptor: ReturnType<typeof decodeToolDescriptor>
  try {
    descriptor = decodeToolDescriptor(block)
  } catch {
    return operand // content — runs as itself
  }
  const body = view.resolveBlock(descriptor.body)
  checkChain(view, operand.block, body)
  return { block: body, minted: operand.minted, linked: true }
}

/** §19.5: one write outcome for every door — the sys_store admitter and
 * the seed door share it, so the two cannot drift: a defective seed
 * descriptor refuses at boot with the same pointed fault a live store
 * would earn. `block: null` is the clear. */
export type StoreWrite = Readonly<{ block: BlockId | null; minted: readonly Block[] }>

/**
 * §14.5 enforced at the write, for every system key class (§9.1): an
 * entry that projection would forever omit — or brick — refuses now,
 * naming the hint. The rival — accept the write, fault at projection —
 * acked "ok" over a tool that runs nothing on one live tape, and over a
 * `prefix` that stalled every later pass on another. Free keys admit
 * any value verbatim through the value reader. `providers` carries the
 * composition-admitted provider names (§10.18); absent means unfenced.
 */
export const admitStoreWrite = (
  view: StepView,
  key: MapKey,
  raw: JsonValue,
  opts: Readonly<{
    /** §10.18: the composition-admitted provider names; absent means unfenced. */
    providers?: readonly string[]
    /** §19.5: the seed door writes with machine provenance; absent, the model's. */
    provenance?: Provenance
    /** §14.5: pre-hydrated blob text for a value linking a pinned file. */
    blobText?: (blob: string) => string | undefined
    /** §14.3: WHOSE standing state governs attenuation — the writer's
     * own. Defaults to `view`; a BIRTH passes the child's (empty)
     * view, because "only a freshly spawned head can hold a wider
     * table" is the law's own sentence: the monotone dial binds a
     * head's OWN later life, never its caller's construction of it. */
    standing?: StepView
  }> = {},
): StoreWrite => {
  const { providers, provenance, blobText } = opts
  const standing = opts.standing ?? view
  const keyClass = classifyKey(key)
  if (keyClass.kind === "tool-malformed") {
    throw fault("tool_declaration_invalid", {
      key,
      expected: "tools/<name> where <name> is a lawful ToolName: lowercase [a-z0-9_-], starting with a letter",
    })
  }
  if (keyClass.kind === "checkpoint") {
    // §8.4: the checkpoint is the fold's own cache — machine-minted at
    // birth and compaction, never written through any door: a written
    // one would let a claim rewire the store the chain established.
    throw fault("key_invalid", {
      key,
      observed: "a write to the machine's fold checkpoint",
      hint: "the machine lays map/checkpoint itself; standing content belongs under any free key",
    })
  }
  if (raw === null) {
    refuseUnhide(standing, key, keyClass) // a clear returns the default — for a hidden systool that IS amplification
    return { block: null, minted: [] }
  }
  let value = raw
  // §17 Priors 2 (a live tape): a JSON-encoded object inside a string
  // husk reads as the object it is — a constrained emitter stringified
  // the whole descriptor and the write refused three identical times.
  // Only classes whose contract demands an object reinterpret; a digest
  // is a link, never a husk; a free key never reinterprets (§8.4).
  if (
    typeof value === "string" &&
    (keyClass.kind === "tool" || keyClass.kind === "model-config" || keyClass.kind === "table-held") &&
    readDigestText(value) === undefined &&
    (value.trimStart().startsWith("{") || (keyClass.kind === "table-held" && value.trimStart().startsWith("[")))
  ) {
    try {
      const parsed = JSON.parse(value) as JsonValue
      if (isJsonObject(parsed) || (keyClass.kind === "table-held" && Array.isArray(parsed))) value = parsed
    } catch {
      // not a husk — the string stays itself, refused by shape below
    }
  }
  if (keyClass.kind === "table-held") {
    // §9.1/§14.3 THE HELD TABLE: the head's table holds EXACTLY these
    // names. ATTENUATION IS MONOTONE — a standing list can only
    // narrow; widening (or clearing, handled above) is amplification
    // and refuses toward the caller's wider line.
    const names = Array.isArray(value) && value.every((name) => typeof name === "string") ? (value as string[]) : undefined
    if (names === undefined) {
      throw fault("table_held_invalid", {
        key,
        observed: typeof value,
        expected: "a JSON array of tool names — the table holds exactly these",
        hint: `sys_store(key: "${key}", value: ["sys_send", "sys_close", ...])`,
      })
    }
    let held: string[] | undefined
    try {
      const block = standing.block(standing.resolveKey(key))
      const inline = block === undefined ? undefined : readStoredJson(block)
      if (Array.isArray(inline)) held = inline.filter((name) => typeof name === "string") as string[]
    } catch {
      held = undefined // absent — the universe; any first narrowing is lawful
    }
    if (held !== undefined) {
      const wide = new Set(held)
      const escapees = names.filter((name) => !wide.has(name))
      if (escapees.length > 0) {
        throw fault("tool_dial_monotone", {
          key,
          observed: escapees,
          expected: "attenuation is monotone — the held table can only narrow",
          hint: "keep a subset of the standing list; wider work belongs to the caller's line (sys_send)",
        })
      }
    }
    const minted = mintContentBlock(names as unknown as JsonValue, provenance)
    view.addBlock(minted)
    return { block: minted.id, minted: [minted] }
  }
  if (keyClass.kind === "tool") return admitToolWrite(view, standing, key, keyClass.tool, value, provenance, blobText)
  if (keyClass.kind === "system") {
    // §9.2 THE LIST IS THE LAW OF THE PROMPT: `context` is the head's one
    // ordered declaration of its standing prompt. The value is an array
    // of references, each read by the ONE §8.2 reader — a sha256 digest
    // or a STANDING key LINKS, any other JSON mints a literal — and the
    // door mints ONE message block whose ordered block parts pin them
    // (resolution at the write, §8.2: no late binding, and the pins are
    // parents, so a closure carries the whole prompt). A single string
    // reads as a one-entry list; a boolean is the dial vocabulary aimed
    // at a non-dial key and refuses.
    if (typeof value === "boolean") {
      throw fault("system_store_invalid", {
        key,
        observed: `value: ${String(value)}`,
        expected: "an ordered array of references — sha256 ids, standing keys, or literal text entries",
        hint: "send the ordered list as value; value: null clears the whole declaration",
      })
    }
    const listed = Array.isArray(value) ? value : [value]
    if (listed.length === 0) return { block: null, minted: [] } // an empty list IS a bare prompt
    const minted: Block[] = []
    const pins: BlockId[] = []
    for (const [at, element] of listed.entries()) {
      const operand = readValueOperand(view, element as JsonValue, `$.value[${at}]`, provenance)
      if (operand.linked) {
        const target = view.block(operand.block)
        if (target !== undefined && target.type === MESSAGE_TYPE) {
          const message = decodeMessage(target.payload)
          if (message.role === "tool_call" || message.role === "tool_result") {
            throw fault(SYSTEM_ENTRY_INVALID, {
              key,
              at,
              observed: message.role,
              expected: "standing content — a system/user/assistant message or a UTF-8 blob (§9.2)",
              hint: "declare a content block, or send the standing text itself as a list element",
            })
          }
        }
      }
      minted.push(...operand.minted)
      pins.push(operand.block)
    }
    const declaration = systemDeclarationBlock(pins, provenance ?? modelProvenance)
    view.addBlock(declaration)
    return { block: declaration.id, minted: [...minted, declaration] }
  }
  if (keyClass.kind === "window-after") {
    const operand = typeof value === "string" ? readValueOperand(view, value, "$.value") : undefined
    if (operand === undefined || !operand.linked) {
      throw fault("window_after_invalid", {
        key,
        observed: "literal content",
        expected: "a boundary is a BLOCK on this head's own first-parent path — the key carries no content (§9.1)",
        hint: "send the block's sha256:… id or a standing key as value; value: null clears the boundary",
      })
    }
    return { block: operand.block, minted: [] }
  }
  if (keyClass.kind === "model-config") {
    // §17 Priors 3 (a live tape, 2026-08-16): "" IS absence — a model
    // restoring its config after a spawn spelled the clear as an
    // empty string, the
    // refusal left the LIVE config standing on the caller, and the
    // root line was covered as a live head. The charitable read makes
    // the natural spelling of "back to the default" lawful.
    if (value === "") return { block: null, minted: [] }
    if (typeof value === "string") {
      const operand = readValueOperand(view, value, "$.value")
      if (operand.linked) {
        const target = view.block(operand.block)
        const read = target === undefined ? undefined : readModelConfigValue(readStoredJson(target))
        if (read === undefined) {
          throw fault("model_config_invalid", {
            key,
            observed: "the linked block holds no config",
            expected: CONFIG_SHAPE,
            hint: "link a block holding the config object, or send the object itself as value",
          })
        }
        checkProvider(read, providers)
        return { block: operand.block, minted: [] }
      }
      throw fault("model_config_invalid", { key, observed: value.slice(0, 80), expected: CONFIG_SHAPE, hint: "send the config object as value" })
    }
    const read = readModelConfigValue(value)
    if (read === undefined) {
      throw fault("model_config_invalid", {
        key,
        observed: isJsonObject(value) ? Object.keys(value).sort() : typeof value,
        expected: CONFIG_SHAPE,
        hint: "re-send with model.provider and model.model as strings",
      })
    }
    checkProvider(read, providers)
    const minted = mintContentBlock(value, provenance)
    view.addBlock(minted)
    return { block: minted.id, minted: [minted] }
  }
  const operand = readValueOperand(view, value, "$.value", provenance) // free keys store verbatim (§8.4)
  return { block: operand.block, minted: operand.minted }
}

/**
 * §14.1/§14.5 at the write: a `tools/*` value is a boolean dial, a link
 * to a canonical descriptor block (adoption — the arrival listing and
 * the sys_load echo both hand this very digest), or the descriptor
 * object whose `body` the value reader resolves — the door mints ONE
 * canonical descriptor block, so projection and dispatch read one shape
 * through one decoder and a mangled schema can never be stored raw.
 */
/** §14.3 ATTENUATION IS MONOTONE: a head may dial its own
 * instructions OFF, never back on — a hidden systool restored by its
 * own holder would make the dial a suggestion, not a right. The wider
 * table lives on the caller's line. Restating `false` and touching an
 * unhidden dial stay lawful; only the unhide (a `true` or a clear over
 * a standing `false`) refuses. */
const refuseUnhide = (view: StepView, key: MapKey, keyClass: ReturnType<typeof classifyKey>): void => {
  if (keyClass.kind === "table-held") {
    try {
      view.resolveKey(key)
    } catch {
      return // no held table stands — nothing widens by clearing
    }
    throw fault("tool_dial_monotone", {
      key,
      expected: "attenuation is monotone — a standing held table cannot be cleared by its own head",
      hint: "narrow the list instead (a subset), or hand the work to the caller's wider line (sys_send)",
    })
  }
  if (keyClass.kind !== "tool" || !isSystoolName(keyClass.tool)) return
  let standing
  try {
    standing = view.resolveKey(key)
  } catch {
    return // no dial stands — nothing to unhide
  }
  const block = view.block(standing)
  if (block !== undefined && readStoredJson(block) === false) {
    throw fault("tool_dial_monotone", {
      key,
      expected: "attenuation is monotone — a hidden systool cannot be restored by its own head",
      hint: "hand the work to the caller's wider line (sys_send); only a freshly spawned head can hold a wider table",
    })
  }
}

const admitToolWrite = (
  view: StepView,
  standing: StepView,
  key: MapKey,
  tool: ToolName,
  value: JsonValue,
  provenance?: Provenance,
  blobText?: (blob: string) => string | undefined,
): StoreWrite => {
  if (typeof value === "boolean") {
    // §14.3: the dial — hide a granted systool or restate its default;
    // projection reads the dial block, exposure grants nothing.
    if (value === true) refuseUnhide(standing, key, classifyKey(key))
    const minted = mintContentBlock(value, provenance)
    view.addBlock(minted)
    return { block: minted.id, minted: [minted] }
  }
  // §14.1: the sys_* namespace is reserved — a user declaration wearing
  // a hardware name would change meaning the day the capability is
  // granted (§17.4: one ToolName, one stable contract).
  if (isSystoolName(tool)) {
    throw fault("tool_name_reserved", {
      key,
      expected: "the sys_* namespace names machine systools only; true|false dials a granted one, null clears",
      hint: "declare the tool under another name: sys_store with the descriptor object as value",
    })
  }
  if (typeof value === "string") {
    // §8.2: the one value reader — a link adopts; a literal string is
    // no descriptor and refuses (its pending mint never commits).
    const operand = readValueOperand(view, value, "$.value", provenance)
    if (!operand.linked) throw toolDeclarationFault(key, value)
    const linked = view.block(operand.block) as Block
    let adopted: ReturnType<typeof decodeToolDescriptor> | undefined
    try {
      adopted = decodeToolDescriptor(linked)
    } catch {
      adopted = undefined
    }
    if (adopted !== undefined) {
      checkChain(view, operand.block, adopted.body) // §14.1: adoption is a door too — an imported chain refuses here
      return { block: operand.block, minted: [] }
    }
    // §17 charity: a pinned FILE holding one JSON object IS the
    // descriptor — write_file's own ack teaches "use that sha256 id as
    // a value — store it", and a live model obeying it was refused
    // twice into retyping its whole descriptor inline. The bytes ride
    // the caller's hydration (content-addressed — deterministic), and
    // the object walks the one minting door below like any other.
    if (linked.type === BLOB_TYPE && blobText !== undefined) {
      const text = blobText(decodeBlobRecord(linked.payload).blob)
      if (text !== undefined) {
        try {
          const parsed = JSON.parse(text) as JsonValue
          if (isJsonObject(parsed)) return admitToolWrite(view, standing, key, tool, parsed, provenance)
        } catch {
          // not JSON — the stating fault below names the file it was
        }
      }
    }
    throw fault("tool_declaration_invalid", {
      key,
      observed:
        linked.type === BLOB_TYPE
          ? `the linked block is a pinned FILE (${decodeBlobRecord(linked.payload).mediaType}) whose bytes did not read as one JSON descriptor object`
          : "the linked block is not a canonical descriptor",
      value: VALUE_FORMAT,
      hint: "link the descriptor block a store ack or arrival listing named, pin a file holding exactly one JSON descriptor object, or send the descriptor object itself — its body links the implementation",
    })
  }
  if (!isJsonObject(value)) throw toolDeclarationFault(key, value)
  // §17 Priors 2 at the write: a descriptor `name` equal to the derived
  // ToolName drops; a differing one refuses — the tools/<name> suffix is
  // the one ToolName (§14.1) and the record stores no second copy.
  let canonical: Readonly<{ [k: string]: JsonValue }> = value
  const declared = value["name"]
  if (declared !== undefined) {
    if (declared !== (tool as string)) {
      throw fault("tool_name_conflict", {
        key,
        declared: typeof declared === "string" ? declared.slice(0, 80) : typeof declared,
        expected: "the tools/<name> suffix is the tool's one name; a descriptor carries no second copy",
        hint: typeof declared === "string" ? `drop name from the descriptor, or store under tools/${declared}` : "drop name from the descriptor",
      })
    }
    const { name: _dropped, ...rest } = value
    canonical = rest
  }
  if (typeof canonical["description"] !== "string" || canonical["body"] === undefined) {
    throw toolDeclarationFault(key, canonical)
  }
  if (canonical["input"] !== undefined) {
    // §17 Priors 1 at the ONE minting: only the canonical schema is
    // stored — a live handler once stored `required: {"query":""}` raw
    // while dispatch validated against the healed [""] and the model
    // chased a phantom required field.
    const read = readToolInputSchema(canonical["input"] as JsonValue)
    if (read.defects.length > 0) {
      throw fault("tool_schema_invalid", { key, defects: read.defects as unknown as JsonValue, hint: SCHEMA_MEND })
    }
    if (read.readings.length > 0) canonical = { ...canonical, input: read.schema }
  }
  // §14.1: body is an EXECUTION reading — a body naming another tool's
  // key or descriptor hands the implementation it wires, so "same
  // implementation as tools/y" is one link and no chained descriptor is
  // ever minted at this door.
  const body = derefExecution(view, readValueOperand(view, canonical["body"] as JsonValue, "$.value.body", provenance))
  // §14.1/§5.6: the implementation is the descriptor block's PARENT —
  // the closure of a descriptor block carries the whole tool, so
  // sharing exports one root and adoption links one id.
  const descriptor = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "json", value: { ...canonical, body: body.block as string } }] },
    provenance: provenance ?? modelProvenance,
    parents: [body.block],
  })
  view.addBlock(descriptor)
  return { block: descriptor.id, minted: [...body.minted, descriptor] }
}

/** §9.1/§10.18: the one reader of a `model/config` content — the write
 * door refuses what it cannot read, and composition's resolve consumes
 * the same reading, so the two can never disagree. Modalities never
 * ride here (§10.5). */
export const readModelConfigValue = (value: JsonValue | undefined): ModelConfig | undefined => {
  if (!isJsonObject(value)) return undefined
  const model = value["model"]
  if (!isJsonObject(model) || typeof model["provider"] !== "string" || typeof model["model"] !== "string") return undefined
  const ref = { provider: model["provider"], model: model["model"] }
  return value["params"] !== undefined ? { model: ref, params: value["params"] as JsonValue } : { model: ref }
}

const CONFIG_SHAPE = "{ model: { provider: string, model: string }, params?: object }"

export const checkProvider = (read: ModelConfig, providers?: readonly string[]): void => {
  if (providers !== undefined && !providers.includes(read.model.provider)) {
    throw fault("model_provider_unadmitted", {
      observed: read.model.provider,
      admitted: [...providers],
      hint: `composition wired ${providers.join(", ")} — select one of its models, or recompose the machine with the provider you need`,
    })
  }
}


/** The Machine facts admission consults beyond the StepView (§10.18,
 * §15 sys_sign): the composition-admitted provider names and the
 * granted signer names; absent means unfenced. `blobText` is the
 * caller's PRE-HYDRATED strict-UTF-8 reading of blob bytes a store
 * value may link (§14.5) — bytes are content-addressed, so the sync
 * door stays a pure function of the record. */
export type AdmissionFacts = Readonly<{
  providers?: readonly string[]
  signers?: readonly string[]
  blobText?: (blob: string) => string | undefined
}>

type Admit = (
  view: StepView,
  input: Readonly<{ [key: string]: JsonValue }>,
  facts: AdmissionFacts,
) => Readonly<{ targets: ToolTargets; minted?: readonly Block[] }>

/** The content operand every acting systool shares (§15.2): the `value`
 * parameter through the one value reader. There is no implicit operand
 * — the refusal teaches the parameter's three readings. */
const contentOperand = (view: StepView, input: Readonly<{ [key: string]: JsonValue }>, role: string): ValueOperand => {
  const raw = input["value"]
  if (raw === undefined || raw === null) {
    throw fault(VALUE_MISSING, {
      path: "$.value",
      expected: VALUE_DESCRIPTION,
      hint: `${role} rides in value: the content itself, a sha256:… block id, or a standing key`,
    })
  }
  return readValueOperand(view, raw, "$.value")
}

/** §13.3 THE ONE BIRTH READER — the model\'s sys_run and the run door
 * read the SAME `map` the same way; two spellings of a birth would
 * drift. `provenance` marks door-minted literals; absent, the model\'s. */
export type BirthMap = Readonly<{
  declared: readonly BlockId[]
  carries: readonly Readonly<{ key: MapKey; block: BlockId }>[]
  minted: readonly Block[]
}>

export const readBirthMap = (view: StepView, rawMap: JsonValue | undefined, facts: AdmissionFacts, provenance?: Provenance): BirthMap => {
  if (rawMap === undefined) return { declared: [], carries: [], minted: [] }
  if (!Array.isArray(rawMap)) {
    throw fault("tool_input_invalid", { path: "$.map", expected: MAP_GRANTS_EXPECTED, observed: typeof rawMap })
  }
  const declared: BlockId[] = []
  const carries: { key: MapKey; block: BlockId }[] = []
  const minted: Block[] = []
  const bound = new Set<string>()
  const birthStanding = view.bareStanding()
  for (const [at, element] of rawMap.entries()) {
    const entry = typeof element === "string" ? { key: element, value: element } : element
    if (!isJsonObject(entry) || typeof entry["key"] !== "string" || entry["value"] === undefined || entry["value"] === null) {
      throw fault("tool_input_invalid", { path: `$.map[${at}]`, expected: MAP_GRANTS_EXPECTED, observed: typeof element })
    }
    const key = mapKeyFrom(entry["key"])
    if (bound.has(key as string)) {
      throw fault("tool_input_invalid", { path: `$.map[${at}]`, observed: entry["key"], expected: "one entry per key — a birth binds each name once" })
    }
    bound.add(key as string)
    const kind = classifyKey(key).kind
    if (kind === "window-after" || kind === "head-note") {
      throw fault("tool_input_invalid", {
        path: `$.map[${at}]`,
        observed: entry["key"],
        expected: "machine wiring — the machine lays the child\'s boundary and its head note itself; a forged caller link is unrepresentable",
      })
    }
    if (kind === "system") {
      const listed = Array.isArray(entry["value"]) ? entry["value"] : [entry["value"]]
      for (const [el, part] of listed.entries()) {
        const ref = readExecutionValue(view, part as JsonValue, `$.map[${at}].value[${el}]`, provenance)
        declared.push(ref.block)
        minted.push(...ref.minted)
      }
      continue
    }
    const write = admitStoreWrite(view, key, entry["value"] as JsonValue, {
      ...(facts.providers === undefined ? {} : { providers: facts.providers }),
      ...(provenance === undefined ? {} : { provenance }),
      ...(facts.blobText === undefined ? {} : { blobText: facts.blobText }),
      standing: birthStanding, // §14.3: a fresh head's standing state is EMPTY — its caller may construct it wider
    })
    if (write.block === null) {
      throw fault("tool_input_invalid", { path: `$.map[${at}]`, observed: "a clear", expected: "a birth entry binds a name — there is nothing to clear on an empty map" })
    }
    carries.push({ key, block: write.block })
    minted.push(...write.minted)
  }
  return { declared, carries, minted }
}

const ADMITTERS: Readonly<{ [tool: string]: Admit }> = {
  [SYS_LOAD]: (view, input) => {
    const raw = input["key"] ?? input["block"]
    if (raw === undefined) throw fault("key_missing", { path: "$.key", expected: "sys_load loads exactly one key" })
    const target = readKeyInput(raw, "$.key")
    if ("block" in target) return { targets: { block: view.resolveBlock(target.block) } } // §17 Priors 2: forensic digest, read not taught
    return { targets: { block: view.resolveKey(target.key) } }
  },

  [SYS_STORE]: (view, input, facts) => {
    const rawKey = input["key"]
    if (rawKey === undefined) throw fault("key_missing", { path: "$.key", expected: "the key the entry stands under" })
    const read = readKeyInput(rawKey, "$.key")
    if ("block" in read) {
      throw fault("key_invalid", { path: "$.key", observed: "a block id", hint: "a store entry is named by a key; links ride in value" })
    }
    const key = read.key
    const raw = input["value"]
    if (raw === undefined) {
      if (classifyKey(key).kind === "tool") throw toolDeclarationFault(key, undefined)
      throw fault(VALUE_MISSING, { path: "$.value", expected: `${VALUE_DESCRIPTION}; value: null clears the key` })
    }
    const write = admitStoreWrite(view, key, raw, {
      ...(facts.providers === undefined ? {} : { providers: facts.providers }),
      ...(facts.blobText === undefined ? {} : { blobText: facts.blobText }),
    })
    view.overlayKey(key, write.block) // §14.7: later same-output calls resolve
    if (write.block === null) return { targets: {} }
    return { targets: { block: write.block }, ...(write.minted.length === 0 ? {} : { minted: write.minted }) }
  },

  [SYS_RUN]: (view, input, facts) => {
    const targets: { [field: string]: BlockId } = {}
    const minted: Block[] = []
    // §13.3 THE BIRTH IS A MAP: `map` is the child\'s WHOLE address
    // space — nothing else crosses (the fold stops at the birth base,
    // so inheritance is unrepresentable). A bare string "tools/bash"
    // is the handing shorthand: the caller\'s standing name links its
    // own block under the same word. The `system` entry is the
    // standing declaration — its value reads as the ordered §8.2 list,
    // each element §14.1-dereffed (a tools/* key runs its
    // IMPLEMENTATION), pinned as system0..N. Every other entry admits
    // through THE ONE write door over the CALLER\'s view, so the
    // child\'s authority is a subset of the caller\'s by construction;
    // machine wiring (`head`, `window/after`, `map/checkpoint`)
    // refuses — the machine lays its own.
    const birth = readBirthMap(view, input["map"], facts)
    for (const [at, pin] of birth.declared.entries()) targets[`system${at}`] = pin
    for (const [at, grant] of birth.carries.entries()) targets[`map${at}`] = grant.block
    minted.push(...birth.minted)
    // §13.3: `input` is CONTENT — the first assignment's text, which the
    // handler lands as the new head's first message; a digest is the
    // charitable delivery of an existing block.
    const first = input["input"]
    if (first !== undefined && typeof first !== "string") {
      throw fault("tool_input_invalid", { path: "$.input", expected: "the first assignment's text", observed: typeof first })
    }
    const delivered = typeof first === "string" ? readDigestText(first) : undefined
    if (delivered !== undefined) targets["input"] = view.resolveBlock(delivered.text as BlockId)
    // §13.3: the rest dial — absent or false, rest is RETURN (the first
    // call-free pass ends the head); `wait: true` makes rest WAIT
    // (sleep until input). A boolean position spelled "true"/"false"
    // reads as the boolean (§17 Priors 2).
    const wait = input["wait"]
    if (wait !== undefined && typeof wait !== "boolean" && wait !== "true" && wait !== "false") {
      throw fault("tool_input_invalid", {
        path: "$.wait",
        expected: "true makes rest WAIT — the head sleeps between turns and serves; absent or false, rest is RETURN — its first call-free pass is its ending",
        observed: typeof wait,
      })
    }
    if (input["name"] !== undefined) {
      const name = spawnNameFrom(typeof input["name"] === "string" ? input["name"] : "")
      if (view.headFor(name) !== undefined) {
        throw fault("head_name_taken", { head: name }) // §6.6: names are never reused
      }
      view.reserveHead(name) // §14.7
    }
    return { targets, ...(minted.length === 0 ? {} : { minted }) }
  },

  [SYS_SPAWN]: (view, input) => {
    const args = input["args"]
    if (args !== undefined && (!Array.isArray(args) || args.some((a) => typeof a !== "string"))) {
      throw fault("spawn_args_invalid", { expected: "args: string[]", observed: typeof args })
    }
    // §13.2 boundary teaching: a one-line command whose FIRST word is a
    // standing tools/* key is a disambiguated prior — the model meant
    // the key-plus-args spawn, but the command lane hands the line to
    // sh, which hunts the filesystem for "tools/..." and dies "not
    // found" (a live line then ran the gateway from the repo's source
    // path, bypassing the store entirely). The refusal computes the
    // exact hint; no shell parser hides inside charity.
    const program = input["value"]
    if (typeof program === "string" && !program.includes("\n")) {
      const line = program.trim()
      const space = line.search(/\s/)
      const first = space > 0 ? line.slice(0, space) : ""
      if (/^tools\/[a-z0-9][a-z0-9_-]*$/.test(first) && tryStandingKey(view, first) !== undefined) {
        const tail = line.slice(space).trim()
        throw fault("spawn_value_is_tool_command", {
          observed: line.slice(0, 160),
          hint: /["'`\\]/.test(tail)
            ? { value: first, args: "split the command's tail into the args array, one argv entry each" }
            : { value: first, args: tail.split(/\s+/) },
          expected: "a standing tool spawns by its key ALONE in value, flags in args — a command line's first word never resolves as a store key",
        })
      }
    }
    // §12.8: a stated view ask must be readable — a junk shape refuses
    // at admission teaching the one entrance, never launches blind.
    if (input["view"] !== undefined && decodeSpawnViewAsk(input["view"]) === undefined) {
      throw fault("spawn_view_invalid", {
        expected:
          'view: { transport: "attach", offer: "<a client\'s announced attach offer — the ANNOUNCEMENTS region lists them>", label?: string, raise?: boolean } — the machine reserves the view to that offer\'s client, provisions the relay, and hands BERRY_VIEW_WIRE / BERRY_VIEW_GUARD to the program environment',
        observed: input["view"],
      })
    }
    // §14.1: execution dereferences a descriptor — spawning a tool's key
    // spawns its implementation.
    const operand = derefExecution(view, contentOperand(view, input, "the program"))
    return { targets: { block: operand.block }, ...(operand.minted.length === 0 ? {} : { minted: operand.minted }) }
  },

  [SYS_SEND]: (view, input) => {
    // §7.5 THE ROLE IS AN ADDRESS: "caller" resolves through the
    // sender's own standing note — the machine's vocabulary read back
    // as an address; a head without a note keeps the literal.
    const note = headNoteFrom((id) => view.block(id), tryStandingKey(view, HEAD_NOTE_KEY as string))
    const to = headNameFrom(callerAddressed(typeof input["to"] === "string" ? input["to"] : "", note))
    const target = view.headFor(to)
    if (target === undefined) {
      // §17 Priors 3: the refusal teaches where exact names come from —
      // a live line heard a bare head_unknown, told its caller "some
      // failure happened" and rested on a promise to retry.
      throw fault(HEAD_UNKNOWN, {
        head: to,
        hint: `no open head bears this name — copy an exact name from your system context (RUNS lists heads you started)${note === undefined ? "" : '; your own caller answers to the address "caller"'}`,
      })
    }
    if (target.kind === "committed" && target.state.status !== "open") {
      // §7.1/§6.7: input is never silently dropped, and a closed line
      // is not an error to mourn — the hint states the one lawful
      // ending, so an answer to a hung-up caller settles as words in
      // the sender's own record instead of a retry.
      throw fault(HEAD_CLOSED, {
        head: to,
        hint: "the line is closed and will never read this — state the outcome in your own words instead; a closed head's record stays readable but takes no input",
      })
    }
    const operand = contentOperand(view, input, "the delivery")
    return { targets: { block: operand.block }, ...(operand.minted.length === 0 ? {} : { minted: operand.minted }) }
  },

  // §11.1: the `process` operand's one validating reader is the handler's
  // boundary constructor — computer-systools mints the brand where the id
  // is consumed; a second parse here would be the same witness asked twice.
  [SYS_STDIN]: (view, input) => {
    const operand = contentOperand(view, input, "the pipe input")
    return { targets: { block: operand.block }, ...(operand.minted.length === 0 ? {} : { minted: operand.minted }) }
  },

  [SYS_CLOSE]: (view, input) => {
    const head = headNameFrom(typeof input["head"] === "string" ? input["head"] : "")
    const target = view.headFor(head)
    if (target === undefined) {
      throw fault(HEAD_UNKNOWN, { head, hint: "no open head bears this name — copy an exact name from your system context (your head note names your own)" })
    }
    if (target.kind === "committed" && target.state.status !== "open") {
      throw fault(HEAD_CLOSED, { head })
    }
    return { targets: {} }
  },

  [SYS_STOP]: (_view, _input) => {
    return { targets: {} } // §11.1: the handler's constructor reads `process`
  },

  /** §15 sys_sign: the signed content through the one value reader — a
   * link signs the named block, a literal signs the block it mints; the
   * pin IS what was signed, forever. An unknown signer refuses at
   * admission, before any call commits as admissible. */
  [SYS_SIGN]: (view, input, facts) => {
    const signer = input["signer"]
    if (signer !== undefined && typeof signer !== "string") {
      throw fault("tool_input_invalid", { path: "$.signer", expected: "a composition signer name, or absent for the identity key", observed: typeof signer })
    }
    if (typeof signer === "string" && facts.signers !== undefined && !facts.signers.includes(signer)) {
      throw fault("signer_unknown", {
        observed: signer.slice(0, 80),
        granted: [...facts.signers].sort(),
        hint: "name a granted signer, or omit signer to use the machine's identity key",
      })
    }
    const operand = contentOperand(view, input, "the signed content")
    return { targets: { block: operand.block }, ...(operand.minted.length === 0 ? {} : { minted: operand.minted }) }
  },
}

/**
 * User-tool admission (§14.4): the declared implementation block PINS
 * as the `implementation` target — and nothing more. Admission never
 * routes: a blob's route is its bytes' (§13.1) and bytes live beyond
 * this sync boundary, so the route derives where bytes decide —
 * projection omits an ungranted route, dispatch consumes the pin and
 * rechecks authority with the one reader.
 */
export const admitUserCall = (view: StepView, implementation: BlockId, at = 0): AdmittedCall => {
  try {
    view.beginAdmission(at)
    view.resolveBlock(implementation)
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
    const admitted = admit(view, input, facts)
    const pins = CONTRACT_PINS.get(tool as string)
    // §14.6: a trailing `*` in a contract pin declares an INDEXED
    // family (`system*` → system0..N, `map*` → map0..N) — the ordered pins an
    // admission mints one per list element; the family is the
    // contract's own statement, never a validator loophole.
    const pinAllowed = (field: string): boolean => {
      if (pins === undefined) return false
      if (pins.has(field)) return true
      for (const pin of pins) {
        if (!pin.endsWith("*")) continue
        const stem = pin.slice(0, -1)
        if (field.startsWith(stem) && /^\d+$/.test(field.slice(stem.length))) return true
      }
      return false
    }
    for (const field of Object.keys(admitted.targets)) {
      if (!pinAllowed(field)) {
        throw fault("systool_contract_violated", { tool, field, expected: pins === undefined ? [] : [...pins] })
      }
    }
    const dependsOn = view.consumedBarriers()
    return dependsOn.length === 0 ? admitted : { ...admitted, dependsOn } // §14.7
  } catch (error) {
    return { targets: null, fault: asFault(error, "admission_failed") } // §14.6: inadmissible commits with its exact fault
  }
}
