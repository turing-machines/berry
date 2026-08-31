import type { Call, Completion } from "../memory/block.ts"

/** The processor's one interpretation of the two accepted call notations (§5, §8). */
export const callsOf = (completion: Completion): readonly Call[] =>
  completion.calls ?? (completion.call === undefined ? [] : [completion.call])
