import type { StepHandler } from '../machine/control/step.ts'

export const codeBytes = 1024 * 1024

// Native composition requires a host-supplied compiler; Control only sees its
// StepHandler. Compilation cannot perform IO or run the authored step.
export type CodeRuntime = Readonly<{ version: string; compile: (source: string) => StepHandler }>
