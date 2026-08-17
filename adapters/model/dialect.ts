/**
 * Cross-dialect wire helpers — the derivations every chat dialect
 * performs identically, stated ONCE. A fact each dialect respelled
 * for itself drifted one adapter at a time (three spellings of the
 * token estimate, two of the call id).
 */

import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { fault } from "../../core/fault.ts"
import type { ModelCard, ProjectedPart } from "../../ports/model.ts"
import { MODEL_REJECTED } from "../../ports/model.ts"

/** §10.16: the machine's call identity on a provider wire — the digest
 * hex without its `sha256:` prefix, so BOTH correlation sides derive
 * one id from the block identity and length-capped vendors still fit. */
export const wireCallId = (id: string): string => (id.startsWith("sha256:") ? id.slice("sha256:".length) : id)

/** The ONE stream-side token estimate (ports/model.ts: progress speaks
 * tokens, the model's own unit): chars/4, the prose floor — the
 * provider's stated usage supersedes it the moment the stream ends. */
export const approxTokens = (chars: number): number => Math.ceil(chars / 4)

/** §10.22 CONSUMED: the card's temperature fact refuses the doomed
 * request BEFORE any wire — `false` states the model rejects the
 * param, a number states the model mandates that pinned value, and a
 * params value the card refutes would draw the vendor's own
 * deterministic 400 on every pass. The refusal speaks the same
 * deterministic teaching class (§10.13) the vendor would answer with;
 * an absent fact checks nothing — the degrade is the vendor's word. */
export const checkCardTemperature = (params: JsonValue | undefined, card: ModelCard | undefined): void => {
  const stated = card?.temperature
  if (stated === undefined || stated === true) return
  if (!isJsonObject(params) || params["temperature"] === undefined) return
  if (stated === false) {
    throw fault(MODEL_REJECTED, {
      param: "temperature",
      expected: "the model's card states it rejects `temperature` — drop the param from model/config params",
    })
  }
  if (params["temperature"] !== stated) {
    throw fault(MODEL_REJECTED, {
      param: "temperature",
      observed: params["temperature"],
      expected: `the model's card states it mandates temperature ${stated} — drop the param or restate the pinned value`,
    })
  }
}

/** The ONE prose rendering of projected parts: media never degrade to
 * prose — they ride as the dialect's own content shapes or fault
 * (§10.5); a raw block part can only mean projection never ran, so the
 * dialect refuses instead of leaking an id the provider cannot read
 * (§10.2). */
export const renderProse = (parts: readonly ProjectedPart[]): string =>
  parts
    .flatMap((part) => {
      if (part.kind === "media") return []
      if (part.kind === "text") return [part.text]
      if (part.kind === "json") return [JSON.stringify(part.value)]
      throw fault("part_unprojected", { block: part.block, expected: "projected parts only (§10.2)" })
    })
    .join("\n")
