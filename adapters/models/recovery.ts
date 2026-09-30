import type { Tool } from '../../machine/control/tool.ts'
import type { InterruptedInference } from '../../machine/models/error.ts'

// Only finite inference adapters without provider-side actions use this rule.
// Model tool proposals cannot execute before Control accepts the full result.
// A fresh native call gets its own stream identities; retained partial output
// stays in history. Live sessions and remote actions need their own recovery.
export const recoverInference: NonNullable<Tool['recover']> = async (_args, call) => {
  call.signal.throwIfAborted()
  const content: InterruptedInference = {error: {type: 'interrupted_inference',
    message: 'Machine stopped before the inference result was recorded. Retained partial output is preserved; no tool proposals from this incomplete response were executed. Remote usage may still have been charged.'}}
  return {isError: true, content}
}
