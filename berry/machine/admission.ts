import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import type { FaultError } from "../core/fault.ts"
import { asFault, fault, isFault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import { readDigestText } from "../core/codec.ts"
import type { ToolName } from "../core/names.ts"
import { bindingKeyFrom, headNameFrom, isSystoolName, processIdFrom, refNameFrom } from "../core/names.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { BlockAddress } from "../core/address.ts"
import type { BindingKey } from "../core/names.ts"
import type { BindingValue } from "../core/binding.ts"
import { BINDING_RECORD_INVALID, checkBindingShape } from "../core/binding.ts"
import type { ToolTargets } from "../core/message.ts"
import { classifyKey, TOOLS_NAMESPACE } from "../core/binding-view.ts"
import { SYS_BIND, SYS_REF } from "../core/contracts.ts"
import type { ModelConfig } from "../ports/model.ts"
import { readToolInputSchema, SCHEMA_MEND } from "./tool-schema.ts"
import { SYS_CLOSE, SYS_READ, SYS_RUN, SYS_SEND, SYS_SPAWN, SYS_STDIN, SYS_STOP, SYSTOOL_CONTRACTS } from "./systool-table.ts"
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
       * resolution consumed — a failed one terminalizes this call
       * without execution. */
      dependsOn?: readonly BlockId[]
    }>
  | Readonly<{ targets: null; fault: Fault }>

/**
 * The enumerated address readings (§17 Priors 2): an `{ address: … }` husk
 * around a BlockAddress unwraps; a bare 64-hex digest restores its
 * `sha256:` tag. What no enumerated reading disambiguates is refused,
 * and the refusal teaches a mend computed from the observed shape
 * (§17 Priors 3). A hash pin never heals a typo (§17 Priors 4).
 */
export const readAddressInput = (value: JsonValue, path: string, unwrapped = false): BlockAddress => {
  if (typeof value === "string") {
    const digest = readDigestText(value)
    if (digest !== undefined) {
      return { block: digest.text as BlockId }
    }
    // §17 Priors 2: a bare name reads as { ref } — the two shapes cannot
    // collide (a digest is sha256-tagged or 64 hex; a path name is
    // neither), so the plain string is the simplest lawful address and
    // the object forms become the exception, not the requirement.
    try {
      return { ref: refNameFrom(value) }
    } catch {
      // §17 Priors 2 (this tape): a JSON-encoded address inside a string
      // husk IS the address — a live machine sent address: "{\"ref\":\"code/x\"}"
      // and was refused. A ref name can never begin a JSON document, so
      // the readings cannot collide; the husk decodes to exactly one
      // enumerated shape or the original refusal stands.
      const husk = decodeJsonHusk(value)
      if (husk !== undefined) {
        try {
          return readAddressInput(husk, path, unwrapped)
        } catch {
          // the decoded value names no address either — refuse the string
        }
      }
      throw fault("address_invalid", {
        path,
        observed: value.slice(0, 80),
        mend: 'an address is a ref name ("code/x") or a digest ("sha256:<64 hex>")',
      })
    }
  }
  if (isJsonObject(value)) {
    const keys = Object.keys(value)
    if (!unwrapped && keys.length === 1 && keys[0] === "address" && value["address"] !== undefined) {
      return readAddressInput(value["address"] as JsonValue, `${path}.address`, true)
    }
    if (keys.length === 1 && keys[0] === "block" && typeof value["block"] === "string") {
      const digest = readDigestText(value["block"])
      if (digest !== undefined) {
        return { block: digest.text as BlockId }
      }
      throw fault("address_invalid", { path: `${path}.block`, observed: value["block"].slice(0, 80), mend: "a block pin is sha256:<64 lowercase hex>; a hash pin never heals a typo" })
    }
    if (keys.length === 1 && keys[0] === "ref" && typeof value["ref"] === "string") {
      return { ref: refNameFrom(value["ref"]) }
    }
  }
  throw fault("address_invalid", {
    path,
    expected: 'an address string: a ref name ("code/x") or a digest ("sha256:<hex>")',
    observed: typeof value,
  })
}

/** Only an object or a quoted string can husk an address — an array,
 * number or boolean never names one, so they fall to the refusal. */
const decodeJsonHusk = (text: string): JsonValue | undefined => {
  const lead = text.trimStart()
  if (!lead.startsWith("{") && !lead.startsWith('"')) return undefined
  try {
    return JSON.parse(text) as JsonValue
  } catch {
    return undefined
  }
}

const looksLikeAddress = (value: JsonValue): boolean => {
  if (typeof value === "string") return readDigestText(value) !== undefined
  if (!isJsonObject(value)) return false
  const keys = Object.keys(value)
  return keys.length === 1 && (keys[0] === "block" || keys[0] === "ref" || keys[0] === "address")
}

/**
 * The one reading of a sys_bind input (§9.1, §17 Priors 2) — shared by
 * admission and the handler, so the lift can never disagree with itself.
 * `address` stays the raw requested value; resolution is admission's.
 */
export const readBindingInput = (
  raw: Readonly<{ [key: string]: JsonValue }>,
): Readonly<{ key: BindingKey; value?: BindingValue | null; address?: JsonValue }> => {
  // §17 Priors 2: sibling fields folded into the `address` object unfold
  // to their canonical place, an outer copy winning — `address: { ref,
  // key, value }` reads as the sibling shape with `address` reduced to
  // its address; an `address` left empty by the unfold drops.
  let input = raw
  const rawAddress = raw["address"]
  if (isJsonObject(rawAddress) && (rawAddress["key"] !== undefined || rawAddress["value"] !== undefined)) {
    const { key: innerKey, value: innerValue, ...addressPart } = rawAddress
    const unfolded: { [k: string]: JsonValue } = { ...raw }
    if (Object.keys(addressPart).length > 0) unfolded["address"] = addressPart as JsonValue
    else delete unfolded["address"]
    if (raw["key"] === undefined && innerKey !== undefined) unfolded["key"] = innerKey
    if (raw["value"] === undefined && innerValue !== undefined) unfolded["value"] = innerValue
    input = unfolded
  }
  const key = bindingKeyFrom(typeof input["key"] === "string" ? input["key"] : "")
  let address = input["address"]
  let value = input["value"]
  // §17 Priors 2 (this tape): a JSON-encoded object inside a string husk
  // reads as the object it is — a constrained emitter stringified the
  // whole descriptor and the write refused three identical times while
  // the model hunted its own serializer. Only keys whose contract
  // demands an object reinterpret; a plain string stays itself, and an
  // inert key never reinterprets (§9.5). Unhusking precedes the lift so
  // a husked address composes through the same readings.
  if (typeof value === "string") {
    const kind = classifyKey(key).kind
    if (kind === "tool" || kind === "model-config") {
      try {
        const parsed = JSON.parse(value) as JsonValue
        if (isJsonObject(parsed)) {
          value = parsed
        }
      } catch {
        // not a husk — the string stays itself, refused by shape below
      }
    }
  }
  if (address === undefined && value !== undefined && value !== null && classifyKey(key).kind !== "inert" && looksLikeAddress(value)) {
    address = value // §17 Priors 2: a value-embedded address on a reserved key lifts to address
    value = undefined
  }
  // §17 Priors 2 (this tape): a descriptor carrying its address INSIDE —
  // value: { description, input, address } — reads to the canonical
  // sibling shape. A descriptor has no lawful `address` field, so the
  // meaning is single; an outer copy wins and the inner one drops either
  // way. A live machine put it there once and was refused eight passes
  // in a row.
  if (classifyKey(key).kind === "tool" && isJsonObject(value) && value["address"] !== undefined) {
    const inner = value["address"] as JsonValue
    if (typeof inner === "string" || looksLikeAddress(inner)) {
      const { address: _dropped, ...rest } = value
      if (address === undefined) address = inner
      value = rest as BindingValue
    }
  }
  // §9.1: the shape law is the fold's own — one statement in core,
  // consulted by the reader and this write door alike.
  checkBindingShape(value, address !== undefined, Object.keys(input).sort())
  if (value === null) return { key, value: null }
  if (value !== undefined) {
    const canonical = canonicalToolValue(key, value as BindingValue)
    if (address !== undefined) return { key, value: canonical, address }
    return { key, value: canonical }
  }
  return { key, address: address as JsonValue }
}

/**
 * §17 Priors 1-2 at the write: a `tools/*` descriptor's input schema
 * reads through the enumerated coercions and only the canonical form is
 * stored — the ack echoes it, so the canon is taught by success. What
 * no reading disambiguates refuses here, naming each path: a live tape
 * bound `required: {"item": "query"}`, the write blessed it verbatim
 * and projection carried the garbage to the provider on every later
 * pass. Inert keys never reinterpret (§9.5).
 */
const canonicalToolValue = (key: BindingKey, value: BindingValue): BindingValue => {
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
        mend: typeof declared === "string" ? `drop name from the descriptor, or bind under tools/${declared}` : "drop name from the descriptor",
      })
    }
    const { name: _dropped, ...rest } = value
    canonical = rest
  }
  if (canonical["input"] === undefined) return canonical as BindingValue
  const read = readToolInputSchema(canonical["input"] as JsonValue)
  if (read.defects.length > 0) {
    throw fault("tool_schema_invalid", { key, defects: read.defects as unknown as JsonValue, mend: SCHEMA_MEND })
  }
  return read.readings.length === 0 ? (canonical as BindingValue) : ({ ...canonical, input: read.schema } as BindingValue)
}

/** §9.5/§10.18: the one reader of a `model/config` binding value — the
 * write door refuses what it cannot read, and composition's resolve
 * consumes the same reading, so the two can never disagree. Modalities
 * never ride here (§10.5): the adapter answers them for the selected
 * ModelRef, so switching the model switches them by construction. */
export const readModelConfigValue = (value: JsonValue | undefined): ModelConfig | undefined => {
  if (!isJsonObject(value)) return undefined
  const model = value["model"]
  if (!isJsonObject(model) || typeof model["provider"] !== "string" || typeof model["model"] !== "string") return undefined
  const ref = { provider: model["provider"], model: model["model"] }
  return value["params"] !== undefined ? { model: ref, params: value["params"] as JsonValue } : { model: ref }
}

/** §19.5: the one write reading — sys_bind admission and the seed door
 * share it, so the two doors cannot drift: a defective seed descriptor
 * refuses at boot with the same pointed fault a live bind would earn. */
export const readLawfulBinding = (
  input: Readonly<{ [key: string]: JsonValue }>,
): ReturnType<typeof readBindingInput> => {
  const read = readBindingInput(input)
  admitBindingShape(read.key, read.value, read.address)
  return read
}

/**
 * §14.5 enforced at the write, for every reserved key (§9.5): a binding
 * that projection would forever omit — or brick — refuses now, naming
 * the mend. The rival — accept the write, fault at projection — acked
 * "ok" over a tool that runs nothing on one live tape, and over a
 * `prefix` that stalled every later pass on another. Inert keys never
 * validate (§9.5). `providers` carries the composition-admitted provider
 * names (§10.18); absent means unfenced.
 */
const admitBindingShape = (
  key: BindingKey,
  value: BindingValue | null | undefined,
  address: JsonValue | undefined,
  providers?: readonly string[],
): void => {
  const keyClass = classifyKey(key)
  if (keyClass.kind === "tool-malformed") {
    throw fault("tool_binding_invalid", {
      key,
      expected: "tools/<name> where <name> is a lawful ToolName: lowercase [a-z0-9_-], starting with a letter",
    })
  }
  if (keyClass.kind === "tool") {
    if (value === null) return // the clear (§14.5)
    if (typeof value === "boolean" && address === undefined) return // the systool dial (§14.3)
    // §14.1: the sys_* namespace is reserved — a user declaration wearing
    // a hardware name would change meaning the day the capability is
    // granted (§17.4: one ToolName, one stable contract).
    if (isSystoolName(keyClass.tool) && (value !== undefined || address !== undefined)) {
      throw fault("tool_name_reserved", {
        key,
        expected: "the sys_* namespace names machine systools only; true|false dials a granted one, null clears",
        mend: "declare the tool under another name: sys_bind(\"tools/<name>\", value: <descriptor>, address: ...)",
      })
    }
    if (isJsonObject(value) && address !== undefined) return // a user declaration: descriptor + address (§14.5)
    throw toolBindingFault(key, value, address)
  }
  if (keyClass.kind === "prefix") {
    // §9.6: prefix is standing content — an address, or a value
    // projected as text. A boolean is the tools/* dial vocabulary aimed
    // at a non-dial key: on a live tape `value: true` acked ok,
    // projected as the literal text "true", silently replaced the
    // machine's own instruction file and relinquished its seed
    // ownership (§19.4).
    if (typeof value === "boolean") {
      throw fault("prefix_binding_invalid", {
        key,
        observed: `value: ${String(value)}`,
        expected: "standing content — an address, or string/object value projected as text; there is no prefix dial",
        mend: "to set content, bind an address or the text itself; value: null clears the key",
      })
    }
    return
  }
  if (keyClass.kind === "window-after") {
    if (value === null || (value === undefined && address !== undefined)) return // the clear, or address-only; ancestry refuses at the handler write (§9.8) — shape admission holds no graph
    throw fault("window_after_invalid", {
      key,
      received: ["key", ...(value !== undefined ? ["value"] : []), ...(address !== undefined ? ["address"] : [])],
      expected: "an address only — the boundary carries no content (§9.5)",
      mend: 'send sys_bind("window/after", address: "sha256:<digest>" | "<ref name>"); value: null clears the boundary',
    })
  }
  if (keyClass.kind === "model-config") {
    if (value === null) return // the clear
    if (address !== undefined) {
      throw fault("model_config_invalid", {
        key,
        received: ["key", ...(value !== undefined ? ["value"] : []), "address"],
        expected: "one inline ModelConfig, no address — model and parameters change atomically (§9.5)",
        mend: "send the config object as value and drop address",
      })
    }
    const read = readModelConfigValue(value)
    if (read === undefined) {
      throw fault("model_config_invalid", {
        key,
        observed: isJsonObject(value) ? Object.keys(value).sort() : typeof value,
        expected: '{ model: { provider: string, model: string }, params?: object }',
        mend: "re-send with model.provider and model.model as strings",
      })
    }
    // §10.18: the binding selects among the composed provider's models —
    // any {provider, model} once reached the wired adapter with its
    // credentials; a foreign provider refuses at the write, naming the
    // admitted ones (§14.10).
    if (providers !== undefined && !providers.includes(read.model.provider)) {
      throw fault("model_provider_unadmitted", {
        key,
        observed: read.model.provider,
        admitted: [...providers],
        mend: `composition wired ${providers.join(", ")} — select one of its models, or recompose the machine with the provider you need`,
      })
    }
  }
}

/**
 * §17 Priors 3: the refusal is COMPUTED from the observed shape — it
 * confirms which fields arrived, names ONLY what is missing or wrong
 * and states that field's exact format. The rival — one unconditional
 * wall listing every lawful shape — fired fifteen times on a live tape:
 * never told the machine had SEEN its value, the model decided the
 * parser was dropping parameters and spiraled into empty strings,
 * null-byte probes and wrapper files.
 */
const toolBindingFault = (key: string, value: BindingValue | null | undefined, address: JsonValue | undefined): FaultError => {
  const received = ["key", ...(value !== undefined ? ["value"] : []), ...(address !== undefined ? ["address"] : [])]
  if (value === undefined && address === undefined) {
    return fault("tool_binding_invalid", {
      key,
      received,
      missing: ["value", "address"],
      value: VALUE_FORMAT,
      address: ADDRESS_FORMAT,
      example: TOOL_BIND_EXAMPLE,
      mend: "send ONE sys_bind carrying key, value and address together",
    })
  }
  if (isJsonObject(value) && address === undefined) {
    return fault("tool_binding_invalid", {
      key,
      received,
      missing: ["address"],
      address: ADDRESS_FORMAT,
      mend: "value arrived and is a descriptor — re-send the SAME call with address added beside it",
    })
  }
  if (value === undefined) {
    return fault("tool_binding_invalid", {
      key,
      received,
      missing: ["value"],
      value: VALUE_FORMAT,
      mend: "address arrived — re-send the SAME call with value added beside it",
    })
  }
  if (typeof value === "boolean") {
    return fault("tool_binding_invalid", {
      key,
      received,
      observed: `value: ${String(value)} WITH address`,
      expected: "true|false alone dials a granted systool and takes no address; a user tool takes a descriptor object as value",
      mend: "drop address to dial a systool, or replace value with the descriptor object",
    })
  }
  return fault("tool_binding_invalid", {
    key,
    received,
    observed: `value: ${JSON.stringify(value).slice(0, 60)}`,
    value: VALUE_FORMAT,
    example: TOOL_BIND_EXAMPLE,
    mend: "replace value with the descriptor object, keep address beside it; null clears, true|false dials a systool",
  })
}

const ADDRESS_FORMAT =
  'the implementation address, BESIDE key and value: address: "code/<name>" (a ref name — a later re-ref upgrades the tool) or address: "sha256:<digest>" (pins these exact bytes)'

const VALUE_FORMAT =
  "the descriptor object the caller sees: { description: what it does and what the input means, input: a JSON-Schema object }"

/** Models copy shapes far better than they parse prose — a live machine
 * assembled this object over three faults and two user nudges; the
 * example is the teaching. */
const TOOL_BIND_EXAMPLE = {
  key: "tools/<name>",
  value: { description: "what it does and what the input means", input: { type: "object", properties: {} } },
  address: "code/<name>",
}

/** The Machine facts admission consults beyond the StepView (§10.18):
 * the composition-admitted provider names; absent means unfenced. */
export type AdmissionFacts = Readonly<{ providers?: readonly string[] }>

type Admit = (
  view: StepView,
  input: Readonly<{ [key: string]: JsonValue }>,
  assistant: BlockId | undefined,
  facts: AdmissionFacts,
) => Readonly<{ targets: ToolTargets }>

/** §15.2: the omitted-`address` default — the same-Step `assistant` block —
 * pins by one standing rule (`sys_ref`, `sys_send`, `sys_stdin`,
 * `sys_spawn`). */
const defaultAssistant = (assistant: BlockId | undefined): BlockAddress => {
  if (assistant === undefined) {
    throw fault("no_same_step_assistant", {
      mend: "write the content first, or pass address explicitly",
    })
  }
  return { block: assistant }
}

const resolveAddress = (view: StepView, value: JsonValue, path = "$.address"): BlockId =>
  view.resolveAddress(readAddressInput(value, path))

const ADMITTERS: Readonly<{ [tool: string]: Admit }> = {
  [SYS_READ]: (view, input) => {
    if (input["address"] === undefined) throw fault("address_missing", { path: "$.address", expected: "sys_read reads exactly one block" })
    return { targets: { address: resolveAddress(view, input["address"]) } }
  },

  [SYS_REF]: (view, input, assistant) => {
    const name = refNameFrom(typeof input["name"] === "string" ? input["name"] : "")
    if (input["address"] === null) {
      view.overlayRef(name, null) // §14.7: the overlay predicts the clear
      return { targets: {} }
    }
    const target =
      input["address"] === undefined
        ? view.resolveAddress(defaultAssistant(assistant))
        : resolveAddress(view, input["address"])
    view.overlayRef(name, target) // §14.7: later same-output calls resolve
    return { targets: { address: target } }
  },

  [SYS_BIND]: (view, input, _assistant, facts) => {
    let read: ReturnType<typeof readBindingInput>
    try {
      read = readBindingInput(input)
    } catch (error) {
      // §14.5: a tools/* key earns the pointed tool fault even when the
      // generic §9.1 shape check fires first — a bare {key} taught
      // nothing on a live tape and the model went dark instead of
      // rebinding.
      if (isFault(error) && error.fault.code === BINDING_RECORD_INVALID && typeof input["key"] === "string" && input["key"].startsWith(TOOLS_NAMESPACE)) {
        if (input["value"] === null && input["address"] !== undefined) {
          throw fault("tool_binding_invalid", {
            key: input["key"],
            received: ["key", "value", "address"],
            expected: "value: null clears alone and takes no address",
            mend: "to clear, send key and value: null only; to declare, replace null with the descriptor object",
          })
        }
        throw toolBindingFault(input["key"], undefined, undefined)
      }
      throw error
    }
    admitBindingShape(read.key, read.value, read.address, facts.providers)
    if (read.address === undefined) return { targets: {} }
    return { targets: { address: resolveAddress(view, read.address) } }
  },

  [SYS_RUN]: (view, input) => {
    if (input["address"] === undefined) throw fault("address_missing", { path: "$.address", expected: "sys_run needs its entry block" })
    const targets: { [field: string]: BlockId } = { address: resolveAddress(view, input["address"]) }
    if (input["input"] !== undefined) {
      targets["input"] = resolveAddress(view, input["input"], "$.input")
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

  [SYS_SPAWN]: (view, input, assistant) => {
    const args = input["args"]
    if (args !== undefined && (!Array.isArray(args) || args.some((a) => typeof a !== "string"))) {
      throw fault("spawn_args_invalid", { expected: "args: string[]", observed: typeof args })
    }
    // §15.2: the omitted-address default — a model that wants to run the
    // one-liner it just wrote reaches for a shell that does not exist;
    // its own #! message IS the program, pinned by the standing rule.
    const target =
      input["address"] === undefined
        ? view.resolveAddress(defaultAssistant(assistant))
        : resolveAddress(view, input["address"])
    return { targets: { address: target } }
  },

  [SYS_SEND]: (view, input, assistant) => {
    const to = headNameFrom(typeof input["to"] === "string" ? input["to"] : "")
    const target = view.headFor(to)
    if (target === undefined) throw fault(HEAD_UNKNOWN, { head: to })
    if (target.kind === "committed" && target.state.status !== "open") {
      throw fault(HEAD_CLOSED, { head: to }) // §7.1: input is never silently dropped
    }
    const block =
      input["address"] === undefined
        ? view.resolveAddress(defaultAssistant(assistant))
        : resolveAddress(view, input["address"])
    return { targets: { address: block } }
  },

  [SYS_STDIN]: (view, input, assistant) => {
    processIdFrom(typeof input["process"] === "string" ? input["process"] : "")
    const block =
      input["address"] === undefined
        ? view.resolveAddress(defaultAssistant(assistant))
        : resolveAddress(view, input["address"])
    return { targets: { address: block } }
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
 * User-tool admission (§14.4): resolves the declared address once against
 * the StepView, pins it as the `implementation` target and derives its
 * §13 route through the one route reader dispatch will consult again. A
 * computer-routed call without that capability is inert with its exact
 * fault; a granted one admits with the same pin as the Model route —
 * dispatch consumes the pin and rechecks authority.
 */
export const admitUserCall = (
  view: StepView,
  address: BlockAddress,
  computerGranted: boolean,
  route: (implementation: BlockId) => "model" | "computer",
): AdmittedCall => {
  try {
    view.beginAdmission()
    const implementation = view.resolveAddress(address)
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
): AdmittedCall => {
  const admit = ADMITTERS[tool]
  if (admit === undefined) {
    return { targets: null, fault: { code: "tool_unknown", detail: { tool } } }
  }
  if (!isJsonObject(input)) {
    return { targets: null, fault: { code: "tool_input_invalid", detail: { expected: "a JSON object", observed: typeof input } } }
  }
  try {
    view.beginAdmission()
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
