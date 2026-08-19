import type { Completion } from "../tape/block.ts"
import type { Context } from "../processor/compile.ts"

/**
 * The compute organ (§1): context → completion — the machine's finite
 * control. Designed stochasticity lives in the sampler; its operands
 * (temperature) are seated at composition from the catalog; the machine's
 * determinism laws are about compilation, never about sampling (§2.3).
 *
 * This is the port alone; seated organs live in adapters (openai,
 * openrouter, scripted).
 */

export interface Model {
  complete(context: Context): Promise<Completion>
}
