import type {Executor, InvocationContext} from '../../runtime/control/executor.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import {FileRefusal} from '../../runtime/memory/file.ts'
import {PermissionDenied} from '../../runtime/permissions/permissions.ts'
import {logError, type Logger} from '../../utils/log.ts'
import {webFailure} from '../http/client.ts'

export type WebOperation = (ctx: InvocationContext, signal: AbortSignal, retaining: () => void) => Promise<Outcome>

export function requestExecutor(timeoutMs: number, run: WebOperation, log?: Logger): Executor {
  return {
    async execute(ctx) {
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])
      let phase: 'request' | 'retain' = 'request'
      try {return await run(ctx, signal, () => {phase = 'retain'})}
      catch (error) {
        ctx.signal.throwIfAborted()
        if (error instanceof PermissionDenied) return {status: 'failed', value: {error: {type: 'permission_denied', message: error.message}}}
        const failure = error instanceof FileRefusal ? {error: {type: error.reason, message: error.message, phase}} : webFailure(error, signal, phase)
        const cause = failure.error
        log?.emit('warn', 'web.failed', () => ({...logError(error), rootId: ctx.sessionId, executionId: ctx.threadId,
          callId: ctx.id, outcome: 'failed', reason: cause.type, phase: cause.phase}))
        if (cause.type !== 'request_failed') return {status: 'failed', value: failure}
        return {status: 'failed', value: {call: ctx.id, error: {...cause,
          message: `${cause.message} Inspect diagnostics for call ${ctx.id}.`}}}
      }
    },
  }
}
