import { address } from '../../machine/memory/value.ts'
import { codeBytes } from '../../routines/code.ts'

export const limits = Object.freeze({ bytes: codeBytes, memory: 16 * 1024 * 1024, stack: 512 * 1024, interrupts: 256 })
export const version = address({ implementation: 'javascript-v1', engine: 'quickjs-emscripten@0.32.0', limits })
