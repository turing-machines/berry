import { immutable, type Json } from '../memory/value.ts'

// Operation implementations supply measurements. The common admission boundary
// does not know providers, request formats, or how to repair a violation.
export type Constraint = Readonly<{
  name: string
  scope: string
  unit: string
  value: number
  maximum: number
  estimated?: boolean
}>

export function exceededConstraints(constraints: readonly Constraint[]): readonly Constraint[] {
  for (const c of constraints) {
    if (!c.name || !c.scope || !c.unit || !Number.isFinite(c.value) || c.value < 0
      || !Number.isFinite(c.maximum) || c.maximum < 0) throw new Error('Invalid model constraint measurement')
  }
  return immutable(constraints.filter(c => c.value > c.maximum))
}

// A pure preparation refusal is an observed, structured outcome, not a
// transport error. Native execution can repair eligible context before it
// proposes inference. Other operations may supply other constraint outcomes.
export class ModelConstraintError extends Error {
  readonly content: Json

  constructor(content: Json) {
    super('Model input does not satisfy the selected connection constraints')
    this.content = immutable(content)
  }

  static check(problem: Json | undefined): void {
    if (problem !== undefined) throw new ModelConstraintError(problem)
  }
}
