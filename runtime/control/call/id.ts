// The session admits the primary Call first. Its address survives release and recovery.
export function callId(session: string, sequence: number): string {return `${session}/call/${sequence}`}
export function primaryCallId(session: string): string {return callId(session, 1)}

export function executionAddress(id: string) {
  const match = /^(.+)\/(call|thread)\/([1-9]\d*)$/s.exec(id)
  if (!match) return
  const sequence = Number(match[3])
  if (!Number.isSafeInteger(sequence)) return
  return {session: match[1]!, kind: match[2]!, sequence}
}

export function sequenceOf(id: string) {
  const address = executionAddress(id)
  if (!address) throw new Error('Invalid execution address')
  return address.sequence
}
