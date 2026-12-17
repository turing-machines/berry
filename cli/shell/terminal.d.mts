import type {RuntimeTarget} from '../runtime-target.ts'

export function runShell(runtime: RuntimeTarget, signal: AbortSignal): Promise<void>
