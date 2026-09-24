import type { Address } from "../history/address.ts"
import { Block } from "../history/block.ts"
import { canonicalBytes } from "../history/canonical.ts"

/** The model classes: each decides the shape of a model's answer (MODELS.md). */
export const MODEL_CLASSES: readonly string[] = ["generator", "classifier", "reranker", "embedder", "transcriber", "speaker", "realtime", "recognizer"]

export type EndpointFields = Readonly<{ class: string; provider: string; wire: string }>

/** A model as an assembly binds it: its class, the provider that serves it and the exact wire id, never an alias
 * (MODELS.md "Endpoint", after OpenRouter's endpoints). Its address is the model's identity in the history. A model
 * is called by the routine that runs on it; it is never offered to a model as a tool. */
export class Endpoint {
  readonly class: string
  readonly provider: string
  readonly wire: string
  readonly block: Block

  constructor(fields: EndpointFields) {
    if (!MODEL_CLASSES.includes(fields.class)) throw new Error(`${JSON.stringify(fields.class)} is not a model class`)
    for (const field of ["provider", "wire"] as const) if (typeof fields[field] !== "string" || fields[field].length === 0) throw new Error(`an endpoint has no ${field}`)
    this.class = fields.class
    this.provider = fields.provider
    this.wire = fields.wire
    this.block = new Block(canonicalBytes({ endpoint: { class: fields.class, provider: fields.provider, wire: fields.wire } }), [])
  }

  get address(): Address {
    return this.block.address
  }
}
