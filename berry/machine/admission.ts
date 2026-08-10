import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import type { FaultError } from "../core/fault.ts"
import { asFault, fault, isFault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import { readDigestText } from "../core/codec.ts"
import type { ToolName } from "../core/names.ts"
import { bindingKeyFrom, headNameFrom, processIdFrom, refNameFrom } from "../core/names.ts"
import type { BlockAddress } from "../core/address.ts"
import type { BindingKey } from "../core/names.ts"
import type { BindingValue } from "../core/binding.ts"
import type { ToolTargets } from "../core/message.ts"
import { classifyKey } from "../core/binding-view.ts"
import { readToolInputSchema, SCHEMA_MEND } from "./tool-schema.ts"
import type { StepView } from "./step-view.ts"

/**
 * Systool admission (§14.6): every contract input resolves in the
 * StepView; `targets` carries the exact complete shape — empty only for a
 * contract pinning nothing; partial targets are forbidden. A decodable
 * but inadmissible call commits with `targets: null` and its exact
 * admission fault, so this function never throws — it answers.
 * `readings` lists the enumerated charitable readings that applied
 * (§17 Priors 1: the ack states the canonical reading).
 */
export type AdmittedCall =
  | Readonly<{ targets: ToolTargets; readings: readonly string[] }>
  | Readonly<{ targets: null; fault: Fault }>

/**
 * The enumerated address readings (§17 Priors 2): a `{ at: … }` husk
 * around a BlockAddress unwraps; a bare 64-hex digest restores its
 * `sha256:` tag. What no enumerated reading disambiguates is refused,
 * and the refusal teaches a mend computed from the observed shape
 * (§17 Priors 3). A hash pin never heals a typo (§17 Priors 4).
 */
export const readAddressInput = (
  value: JsonValue,
  path: string,
  unwrapped = false,
): Readonly<{ address: BlockAddress; readings: readonly string[] }> => {
  if (typeof value === "string") {
    const digest = readDigestText(value)
    if (digest !== undefined) {
      return {
        address: { block: digest.text as BlockId },
        readings: digest.restored ? ["digest_tag_restored"] : [],
      }
    }
    // §17 Priors 2: a bare name reads as { ref } — the two shapes cannot
    // collide (a digest is sha256-tagged or 64 hex; a path name is
    // neither), so the plain string is the simplest lawful address and
    // the object forms become the exception, not the requirement.
    try {
      return { address: { ref: refNameFrom(value) }, readings: ["bare_name_read_as_ref"] }
    } catch {
      throw fault("address_invalid", {
        path,
        observed: value.slice(0, 80),
        mend: 'an address is a ref name ("code/x") or a digest ("sha256:<64 hex>")',
      })
    }
  }
  if (isJsonObject(value)) {
    const keys = Object.keys(value)
    if (!unwrapped && keys.length === 1 && keys[0] === "at" && value["at"] !== undefined) {
      const inner = readAddressInput(value["at"] as JsonValue, `${path}.at`, true)
      return { address: inner.address, readings: ["husk_unwrapped", ...inner.readings] }
    }
    if (keys.length === 1 && keys[0] === "block" && typeof value["block"] === "string") {
      const digest = readDigestText(value["block"])
      if (digest !== undefined) {
        return {
          address: { block: digest.text as BlockId },
          readings: digest.restored ? ["digest_tag_restored"] : [],
        }
      }
      throw fault("address_invalid", { path: `${path}.block`, observed: value["block"].slice(0, 80), mend: "a block pin is sha256:<64 lowercase hex>; a hash pin never heals a typo" })
    }
    if (keys.length === 1 && keys[0] === "ref" && typeof value["ref"] === "string") {
      return { address: { ref: refNameFrom(value["ref"]) }, readings: [] }
    }
  }
  throw fault("address_invalid", {
    path,
    expected: 'a ref name ("code/x"), a digest ("sha256:<hex>"), or a { ref } / { block } object',
    observed: typeof value,
  })
}

const looksLikeAddress = (value: JsonValue): boolean => {
  if (typeof value === "string") return readDigestText(value) !== undefined
  if (!isJsonObject(value)) return false
  const keys = Object.keys(value)
  return keys.length === 1 && (keys[0] === "block" || keys[0] === "ref" || keys[0] === "at")
}

/**
 * The one reading of a sys_bind input (§9.1, §17 Priors 2) — shared by
 * admission and the handler, so the lift can never disagree with itself.
 * `at` stays the raw requested value; resolution is admission's.
 */
export const readBindingInput = (
  input: Readonly<{ [key: string]: JsonValue }>,
): Readonly<{ key: BindingKey; value?: BindingValue | null; at?: JsonValue; readings: readonly string[] }> => {
  const key = bindingKeyFrom(typeof input["key"] === "string" ? input["key"] : "")
  const readings: string[] = []
  let at = input["at"]
  let value = input["value"]
  if (at === undefined && value !== undefined && value !== null && classifyKey(key).kind !== "inert" && looksLikeAddress(value)) {
    at = value // §17 Priors 2: a value-embedded address on a reserved key lifts to at
    value = undefined
    readings.push("value_lifted_to_at")
  }
  // §17 Priors 2 (this tape): a descriptor carrying its address INSIDE —
  // value: { description, input, at } — reads to the canonical sibling
  // shape. The field is literally named `at` and a descriptor has no
  // lawful `at` field, so the meaning is single; an outer copy wins and
  // the inner one drops either way. A live machine put it there once and
  // was refused eight passes in a row.
  if (classifyKey(key).kind === "tool" && isJsonObject(value) && value["at"] !== undefined) {
    const inner = value["at"] as JsonValue
    if (typeof inner === "string" || looksLikeAddress(inner)) {
      const { at: _dropped, ...rest } = value
      if (at === undefined) at = inner
      value = rest as BindingValue
      readings.push("descriptor_at_lifted")
    }
  }
  if (value === null && at !== undefined) {
    throw fault("binding_record_invalid", { expected: "no at beside value: null", observed: Object.keys(input).sort() }) // §9.1
  }
  if (value === undefined && at === undefined) {
    throw fault("binding_record_invalid", { expected: "a value, an at, or value: null", observed: Object.keys(input).sort() }) // §9.1
  }
  if (value === null) return { key, value: null, readings }
  if (value !== undefined) {
    const canonical = canonicalToolValue(key, value as BindingValue, readings)
    if (at !== undefined) return { key, value: canonical, at, readings }
    return { key, value: canonical, readings }
  }
  return { key, at: at as JsonValue, readings }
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
const canonicalToolValue = (key: BindingKey, value: BindingValue, readings: string[]): BindingValue => {
  if (classifyKey(key).kind !== "tool" || !isJsonObject(value) || value["input"] === undefined) return value
  const read = readToolInputSchema(value["input"] as JsonValue)
  if (read.defects.length > 0) {
    throw fault("tool_schema_invalid", { key, defects: read.defects as unknown as JsonValue, mend: SCHEMA_MEND })
  }
  readings.push(...read.readings)
  return read.readings.length === 0 ? value : ({ ...value, input: read.schema } as BindingValue)
}

/**
 * §14.5 enforced at the write: a `tools/*` binding that projection would
 * forever omit refuses now, naming the mend. The rival — accept the
 * write, omit at projection, notice in context — acked "ok" over a tool
 * that runs nothing; a live machine bound a description without an
 * implementation twice, believed its tool existed, and hand-rolled a
 * four-call launch ritual per search instead of ever calling it.
 */
const admitToolBindingShape = (key: BindingKey, value: BindingValue | null | undefined, at: JsonValue | undefined): void => {
  const keyClass = classifyKey(key)
  if (keyClass.kind === "tool-malformed") {
    throw fault("tool_binding_invalid", {
      key,
      expected: "tools/<name> where <name> is a lawful ToolName: lowercase [a-z0-9_-], starting with a letter",
    })
  }
  if (keyClass.kind !== "tool") return
  if (value === null) return // the clear (§14.5)
  if (typeof value === "boolean" && at === undefined) return // the systool dial (§14.3)
  if (isJsonObject(value) && at !== undefined) return // a user declaration: descriptor + at (§14.5)
  throw toolBindingFault(key, value, at)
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
const toolBindingFault = (key: string, value: BindingValue | null | undefined, at: JsonValue | undefined): FaultError => {
  const received = ["key", ...(value !== undefined ? ["value"] : []), ...(at !== undefined ? ["at"] : [])]
  if (value === undefined && at === undefined) {
    return fault("tool_binding_invalid", {
      key,
      received,
      missing: ["value", "at"],
      value: VALUE_FORMAT,
      at: AT_FORMAT,
      example: TOOL_BIND_EXAMPLE,
      mend: "send ONE sys_bind carrying key, value and at together",
    })
  }
  if (isJsonObject(value) && at === undefined) {
    return fault("tool_binding_invalid", {
      key,
      received,
      missing: ["at"],
      at: AT_FORMAT,
      mend: "value arrived and is a descriptor — re-send the SAME call with at added beside it",
    })
  }
  if (value === undefined) {
    return fault("tool_binding_invalid", {
      key,
      received,
      missing: ["value"],
      value: VALUE_FORMAT,
      mend: "at arrived — re-send the SAME call with value added beside it",
    })
  }
  if (typeof value === "boolean") {
    return fault("tool_binding_invalid", {
      key,
      received,
      observed: `value: ${String(value)} WITH at`,
      expected: "true|false alone dials a granted systool and takes no at; a user tool takes a descriptor object as value",
      mend: "drop at to dial a systool, or replace value with the descriptor object",
    })
  }
  return fault("tool_binding_invalid", {
    key,
    received,
    observed: `value: ${JSON.stringify(value).slice(0, 60)}`,
    value: VALUE_FORMAT,
    example: TOOL_BIND_EXAMPLE,
    mend: "replace value with the descriptor object, keep at beside it; null clears, true|false dials a systool",
  })
}

const AT_FORMAT =
  'the implementation address, BESIDE key and value: at: "code/<name>" (a ref name — a later re-ref upgrades the tool) or at: "sha256:<digest>" (pins these exact bytes)'

const VALUE_FORMAT =
  "the descriptor object the caller sees: { description: what it does and what the input means, input: a JSON-Schema object }"

/** Models copy shapes far better than they parse prose — a live machine
 * assembled this object over three faults and two user nudges; the
 * example is the teaching. */
const TOOL_BIND_EXAMPLE = {
  key: "tools/<name>",
  value: { description: "what it does and what the input means", input: { type: "object", properties: {} } },
  at: "code/<name>",
}

type Admit = (
  view: StepView,
  input: Readonly<{ [key: string]: JsonValue }>,
  assistant: BlockId | undefined,
) => Readonly<{ targets: ToolTargets; readings: readonly string[] }>

/** §15.2: the omitted-`at` default — the same-Step `assistant` block —
 * pins by one standing rule (`sys_ref`, `sys_send`, `sys_stdin`,
 * `sys_spawn`). */
const defaultAssistant = (assistant: BlockId | undefined): BlockAddress => {
  if (assistant === undefined) {
    throw fault("no_same_step_assistant", {
      mend: "write the content first, or pass at explicitly",
    })
  }
  return { block: assistant }
}

const resolveAt = (
  view: StepView,
  value: JsonValue,
  readings: string[],
): BlockId => {
  const read = readAddressInput(value, "$.at")
  readings.push(...read.readings)
  return view.resolveAddress(read.address)
}

const ADMITTERS: Readonly<{ [tool: string]: Admit }> = {
  sys_read: (view, input) => {
    if (input["at"] === undefined) throw fault("address_missing", { path: "$.at", expected: "sys_read pins exactly one block" })
    const readings: string[] = []
    return { targets: { at: resolveAt(view, input["at"], readings) }, readings }
  },

  sys_ref: (view, input, assistant) => {
    const name = refNameFrom(typeof input["name"] === "string" ? input["name"] : "")
    const readings: string[] = []
    if (input["at"] === null) {
      view.overlayRef(name, null) // §14.7: the overlay predicts the clear
      return { targets: {}, readings }
    }
    const target =
      input["at"] === undefined
        ? view.resolveAddress(defaultAssistant(assistant))
        : resolveAt(view, input["at"], readings)
    view.overlayRef(name, target) // §14.7: later same-output calls resolve
    return { targets: { at: target }, readings }
  },

  sys_bind: (view, input) => {
    let read: ReturnType<typeof readBindingInput>
    try {
      read = readBindingInput(input)
    } catch (error) {
      // §14.5: a tools/* key earns the pointed tool fault even when the
      // generic §9.1 shape check fires first — a bare {key} taught
      // nothing on a live tape and the model went dark instead of
      // rebinding.
      if (isFault(error) && error.fault.code === "binding_record_invalid" && typeof input["key"] === "string" && input["key"].startsWith("tools/")) {
        if (input["value"] === null && input["at"] !== undefined) {
          throw fault("tool_binding_invalid", {
            key: input["key"],
            received: ["key", "value", "at"],
            expected: "value: null clears alone and takes no at",
            mend: "to clear, send key and value: null only; to declare, replace null with the descriptor object",
          })
        }
        throw toolBindingFault(input["key"], undefined, undefined)
      }
      throw error
    }
    admitToolBindingShape(read.key, read.value, read.at)
    const readings = [...read.readings]
    if (read.at === undefined) return { targets: {}, readings }
    return { targets: { at: resolveAt(view, read.at, readings) }, readings }
  },

  sys_run: (view, input) => {
    if (input["at"] === undefined) throw fault("address_missing", { path: "$.at", expected: "sys_run pins its entry block" })
    const readings: string[] = []
    const targets: { [field: string]: BlockId } = { at: resolveAt(view, input["at"], readings) }
    if (input["input"] !== undefined) {
      const read = readAddressInput(input["input"], "$.input")
      readings.push(...read.readings)
      targets["input"] = view.resolveAddress(read.address)
    }
    if (input["name"] !== undefined) {
      const name = headNameFrom(typeof input["name"] === "string" ? input["name"] : "")
      if (view.headFor(name) !== undefined) {
        throw fault("head_name_taken", { head: name }) // §6.6: names are never reused
      }
      view.reserveHead(name) // §14.7
    }
    return { targets, readings }
  },

  sys_spawn: (view, input, assistant) => {
    const args = input["args"]
    if (args !== undefined && (!Array.isArray(args) || args.some((a) => typeof a !== "string"))) {
      throw fault("spawn_args_invalid", { expected: "args: string[]", observed: typeof args })
    }
    const readings: string[] = []
    // §15.2: the omitted-at default — a model that wants to run the
    // one-liner it just wrote reaches for a shell that does not exist;
    // its own #! message IS the program, pinned by the standing rule.
    const target =
      input["at"] === undefined
        ? view.resolveAddress(defaultAssistant(assistant))
        : resolveAt(view, input["at"], readings)
    return { targets: { at: target }, readings }
  },

  sys_send: (view, input, assistant) => {
    const to = headNameFrom(typeof input["to"] === "string" ? input["to"] : "")
    const target = view.headFor(to)
    if (target === undefined) throw fault("head_unknown", { head: to })
    if (target.kind === "committed" && target.state.status !== "open") {
      throw fault("head_closed", { head: to }) // §7.1: input is never silently dropped
    }
    const readings: string[] = []
    const at =
      input["at"] === undefined
        ? view.resolveAddress(defaultAssistant(assistant))
        : resolveAt(view, input["at"], readings)
    return { targets: { at }, readings }
  },

  sys_stdin: (view, input, assistant) => {
    processIdFrom(typeof input["process"] === "string" ? input["process"] : "")
    const readings: string[] = []
    const at =
      input["at"] === undefined
        ? view.resolveAddress(defaultAssistant(assistant))
        : resolveAt(view, input["at"], readings)
    return { targets: { at }, readings }
  },

  sys_close: (view, input) => {
    const head = headNameFrom(typeof input["head"] === "string" ? input["head"] : "")
    const target = view.headFor(head)
    if (target === undefined) throw fault("head_unknown", { head })
    if (target.kind === "committed" && target.state.status !== "open") {
      throw fault("head_closed", { head })
    }
    return { targets: {}, readings: [] }
  },

  sys_stop: (_view, input) => {
    processIdFrom(typeof input["process"] === "string" ? input["process"] : "")
    return { targets: {}, readings: [] }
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
  at: BlockAddress,
  computerGranted: boolean,
  route: (implementation: BlockId) => "model" | "computer",
): AdmittedCall => {
  try {
    const implementation = view.resolveAddress(at)
    if (route(implementation) === "computer" && !computerGranted) {
      return { targets: null, fault: { code: "tool_route_ungranted", detail: { route: "computer" } } }
    }
    return { targets: { implementation }, readings: [] }
  } catch (error) {
    return { targets: null, fault: asFault(error, "admission_failed") }
  }
}

export const admitSystoolCall = (
  view: StepView,
  tool: ToolName,
  input: JsonValue,
  assistant: BlockId | undefined,
): AdmittedCall => {
  const admit = ADMITTERS[tool]
  if (admit === undefined) {
    return { targets: null, fault: { code: "tool_unknown", detail: { tool } } }
  }
  if (!isJsonObject(input)) {
    return { targets: null, fault: { code: "tool_input_invalid", detail: { expected: "a JSON object", observed: typeof input } } }
  }
  try {
    return admit(view, input, assistant)
  } catch (error) {
    return { targets: null, fault: asFault(error, "admission_failed") } // §14.6: inadmissible commits with its exact fault
  }
}
