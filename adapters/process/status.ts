import type {ProcessStatus} from './contract.ts'

// Status is a projection of the existing owner observation, without output or
// screen contents. Reading it never contacts a host or consumes an output cursor.
export function processStatus({state, exitCode, signal, timedOut, truncated, reason, refused}: ProcessStatus): ProcessStatus {
  return {state, exitCode, signal, timedOut, truncated, ...(reason === undefined ? {} : {reason}), ...(refused && {refused})}
}
