import { address } from '../../machine/memory/value.ts'
import { codeBytes } from '../../routines/code.ts'
import { callProtocol } from '../../machine/control/call.ts'

// Step envelopes include input, retained state and recorded call arguments.
// A 1 MiB port frame must fit through a code composition with its child call.
export const limits = Object.freeze({ source: codeBytes, bytes: 4 * 1024 * 1024,
  memory: 64 * 1024 * 1024, stack: 512 * 1024, interrupts: 256 })
export const microtasks = 8192
export const arena = 2 * limits.memory
export const version = address({implementation: 'javascript-function-replay', calls: callProtocol, engine: 'quickjs-emscripten@0.32.0', limits, microtasks, arena})
