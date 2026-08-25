import type { Call, Completion } from "../memory/block.ts"

/** The processor's one interpretation of the two accepted call notations (§5, §8). */
export class CompletionView {
  readonly value: Completion

  constructor(value: Completion) {
    this.value = value
  }

  get calls(): readonly Call[] {
    return this.value.calls ?? (this.value.call === undefined ? [] : [this.value.call])
  }
}
