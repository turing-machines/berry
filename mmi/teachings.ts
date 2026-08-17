import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { FaultError } from "../core/fault.ts"
import { fault } from "../core/fault.ts"

/**
 * Model-facing teachings (§17): the standing wordings Machine lands as
 * evidence or input. Wording lives in MMI; the mechanisms that carry it
 * (ingress, the failure ladder) stay Machine's and add no semantics.
 */

/** §10.13: the one act that can change a failed pass — lands inside the
 * teaching input the ladder enqueues. */
export const FAILED_PASS_ACT =
  "this window produced nothing that settles; do the WORK the standing input asks — answer it in words or make the calls that PERFORM it. Your window already shows the machine whole (the record, STORE, SPAWNED, PROCESSES); reading the machine's own HTTP door tells you nothing new and performs nothing"

/**
 * §5.6/§7.1: the arrival note beside a landed closure — teaches the
 * adoption gesture beside the inertness (told just "no entry", a live
 * machine rebuilt from scratch a tool whose working implementation sat
 * addressable inside the closure it had just received), and, when store
 * records rode inside, the re-emission teaching with the §8 target fact
 * (a key inside an imported record does not travel).
 */
export const closureArrivalNote = (hasEntries: boolean): string =>
  "A closure bundle landed inert — no key, no head references it — " +
  "but every block inside is loadable: sys_load a root by its block id to open its chain, and " +
  "adopt content by storing its block id under your own key — " +
  "never by rebuilding what the closure already carries. The roots follow as parts." +
  (hasEntries
    ? " Store records rode inside, listed under store: each entry names its key, the block " +
      "the source wiring named, and the record that names it. An entry is trajectory-local " +
      'and never takes effect from an import — adopt with one call: sys_store(key: "your/key", ' +
      'value: "<the entry\'s block id>"); a link never copies, and sys_load the block first if ' +
      "you want to read what you are adopting."
    : "")

/**
 * §17 Priors 3: the refusal is COMPUTED from the observed shape — it
 * confirms which fields arrived, names ONLY what is missing or wrong
 * and states that field's exact format. The rival — one unconditional
 * wall listing every lawful shape — fired fifteen times on a live tape.
 */
export const toolDeclarationFault = (key: string, value: JsonValue | undefined): FaultError => {
  if (value === undefined) {
    return fault("tool_declaration_invalid", {
      key,
      received: ["key"],
      missing: ["value"],
      value: VALUE_FORMAT,
      example: TOOL_STORE_EXAMPLE,
      hint: "send ONE sys_store carrying key and the descriptor value — body carries the implementation",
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
      received: ["key"],
      observed: 'value: "" — the empty string arrived; whatever your emitter held, none of it reached the machine',
      value: VALUE_FORMAT,
      example: TOOL_STORE_EXAMPLE,
      hint: 'send the descriptor as the JSON object — or, if your tool emitter can only carry strings, as ONE string holding the object\'s JSON text (double quotes): value: "{\\"description\\":...,\\"body\\":...}" reads as the object',
    })
  }
  if (typeof value === "string") {
    return fault("tool_declaration_invalid", {
      key,
      received: ["key", "value"],
      observed: `value: a string that is neither a block link nor descriptor JSON (${JSON.stringify(value).slice(0, 60)}…)`,
      value: VALUE_FORMAT,
      hint: "a string value links a descriptor block (sha256:… or a standing key) or reads as the descriptor's JSON text — or send the object itself",
    })
  }
  if (isJsonObject(value)) {
    const received = ["key", ...Object.keys(value).sort().map((k) => `value.${k}`)]
    const missing = [
      ...(typeof value["description"] === "string" ? [] : ["value.description"]),
      ...(value["body"] === undefined ? ["value.body"] : []),
    ]
    return fault("tool_declaration_invalid", {
      key,
      received,
      missing,
      value: VALUE_FORMAT,
      example: TOOL_STORE_EXAMPLE,
      hint: "body carries the implementation: literal program or prompt text, a sha256:… block id, or a standing key",
    })
  }
  return fault("tool_declaration_invalid", {
    key,
    received: ["key", "value"],
    observed: `value: ${JSON.stringify(value).slice(0, 60)}`,
    value: VALUE_FORMAT,
    example: TOOL_STORE_EXAMPLE,
    hint: "replace value with the descriptor object; null clears, true|false dials a systool",
  })
}

export const VALUE_FORMAT =
  "the descriptor object the caller sees plus its wiring: { description: what it does and what the input means, input: a JSON-Schema object, body: the implementation — literal program or prompt text, a sha256:… block id, or a standing key }"

/** Models copy shapes far better than they parse prose — a live machine
 * assembled this object over three faults and two user nudges; the
 * example is the teaching. */
const TOOL_STORE_EXAMPLE = {
  key: "tools/<name>",
  value: {
    description: "what it does and what the input means",
    input: { type: "object", properties: {} },
    body: "the implementation: program or prompt text, a sha256:… id, or a standing key",
  },
}
