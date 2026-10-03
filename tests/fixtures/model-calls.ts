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
