/**
 * Deliver each new message from a granted mailbox to the current durable session or an explicitly granted recipient session. Keep the original input receipt when a reply is lost.
 * @param {{mailbox: string, session?: string, after?: string}} input
 */
export function receive(input) {
  return {resume: received, state: null, wait: {operation: 'call', binding: 'mail_receive', input}}
}

export function received(step) {
  const {status, value} = step.outcome
  if (status !== 'completed') throw new Error('Mailbox input admission ended with ' + status)
  return value
}
