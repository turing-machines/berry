import type { Completion } from "../tape/block.ts"
import type { Context } from "../machine/compile.ts"

/**
 * The compute organ (§1): context → completion. The shared finite control of
 * every head. Designed stochasticity lives in the sampler; the machine's
 * determinism laws are about compilation, never about sampling (§2.3).
 *
 * This is the port alone; seated organs live in adapters (openai-chat,
 * scripted).
 */

export type Sampling = Readonly<{ temperature?: number; seed?: number }>

export interface Model {
  complete(context: Context, sampling: Sampling): Promise<Completion>
}
