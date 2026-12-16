// After a stall in the parent, timers can run before the poll phase that
// delivers an already posted worker reply. Allow that poll before fencing.
export function replyDeadline(milliseconds: number, expire: () => void) {
  let poll: NodeJS.Immediate | undefined
  const timer = setTimeout(() => {poll = setImmediate(expire)}, milliseconds)
  return () => {
    clearTimeout(timer)
    clearImmediate(poll)
  }
}
