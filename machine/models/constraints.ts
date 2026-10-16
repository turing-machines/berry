import { immutable, type Json } from '../memory/value.ts'

// A pure preparation refusal is an observed, structured outcome, not a
// transport error. It states a declared contract the input violates (modality,
// segmentation, batch shape), never an estimate that the input might not fit:
// whether an input fits a model context is decided by the provider alone.
export class ModelConstraintError extends Error {
  readonly content: Json

  constructor(content: Json) {
    super('Model input does not satisfy the selected connection constraints')
    this.content = immutable(content)
  }
}
