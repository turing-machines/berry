import {ApiError, contentProblem} from '../http/problem.ts'
import type {RetryNotice} from '../../runtime/control/call/notices.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import {isObject} from '../../utils/object.ts'

export function retryMessage(retry: RetryNotice) {
  return 'Attempt ' + retry.attempt + ' scheduled for ' + new Date(retry.at).toLocaleTimeString() + '. ' + retry.reason
}

export function outcomeMessage(value: unknown): string | undefined {
  const cause = isObject(value) ? value.message ?? value.error : value
  let message = typeof cause === 'string' ? cause : isObject(cause) && typeof cause.message === 'string' ? cause.message : undefined
  if (isObject(cause) && typeof cause.code === 'string' && cause.type === 'transport_error')
    message = message ? message + ' (' + cause.code + ')' : cause.code
  if (isObject(value) && typeof value.status === 'number') {
    const status = 'HTTP ' + value.status
    if (!message) return status
    if (!message.includes(status)) return message + ' (' + status + ')'
  }
  return message
}

// All session clients receive the same terminal evidence, including the cause
// of an unconfirmed effect. A detached observer has no terminal result.
export function completedValue(outcome: Outcome | null) {
  if (!outcome) throw new Error('The session detached before returning a result. Check whether the action took effect before starting another run.')
  if (outcome.status === 'completed') return outcome.value
  const value = outcome.value
  const detail = outcomeMessage(value)
  if (outcome.status === 'unknown') {
    const reason = detail || 'The runtime could not confirm the result.'
    throw new Error(reason + ' Check whether the action took effect before starting another run.')
  }
  if (outcome.status === 'deadline' || outcome.status === 'cancelled') {
    const guidance = outcome.status === 'deadline' ? 'Execution reached its deadline. Check for completed actions before increasing the timeout and running again.'
      : 'Execution was cancelled. Check which actions completed before starting another run.'
    throw new Error(detail ? detail + ' ' + guidance : guidance)
  }
  const problem = contentProblem(value)
  if (problem) throw new ApiError(problem)
  if (!detail) throw new Error('Execution failed without an error message. Check the runtime logs for this session.')
  if (isObject(value) && typeof value.status === 'number') throw new Error(detail)
  throw new Error('Agent execution failed. ' + detail + ' Check the failing routine or tool and the input it received.')
}
