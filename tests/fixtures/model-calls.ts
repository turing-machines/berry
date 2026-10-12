// Controlled providers choose from the actual offered catalog. The readable
// prefix locates a fixture's intended operation; a missing or ambiguous offer
// fails the fixture instead of inventing a wire alias accepted by production.
export function offeredTools(names: readonly string[]) {
  const matches = (logical: string) => names.filter(name => name === logical
    || name.startsWith(logical.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 31) + '_'))
  return {
    has: (logical: string) => matches(logical).length === 1,
    name(logical: string) {
      const found = matches(logical)
      if (found.length !== 1) throw new Error(`Expected one offered ${logical}; found ${found.length}`)
      return found[0]!
    },
    is: (actual: string | undefined, logical: string) => actual !== undefined && matches(logical).includes(actual),
  }
}

// A scripted model's interpretation of the asynchronous wire protocol. Tests
// keep original requests separately; this never alters production context.
export function modelCalls(messages: readonly any[]) {
  const ids = new Map<string,string>(), pending = new Set<string>()
  const projected = messages.map(message => {
    let value
    try {value = JSON.parse(message.content)} catch {return message}
    if (message.role === 'tool' && value?.status === 'accepted') {
      ids.set(value.content.callId, message.tool_call_id)
      pending.add(value.content.callId)
    }
    if (message.role === 'user' && value?.type === 'call.completed') {
      pending.delete(value.callId)
      const content=value.outcome.status==='completed'?value.outcome.content:value.outcome
      return {role:'tool',tool_call_id:ids.get(value.callId),callId:value.callId,content:typeof content==='string'?content:JSON.stringify(content)}
    }
    return message
  })
  return {messages:projected,pending}
}
