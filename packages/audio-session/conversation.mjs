// Provider proposals carry no execution rights. The package offers its exact
// granted bindings and sends the outcome from the original admitted child.
export async function converse(input, ctx, instructions, offered) {
  const bindings = Object.keys(offered)
  const wait = async child => (await child).wait()
  const listed = bindings.length ? await wait(ctx.call('operation_list', {bindings})) : {status: 'completed', value: []}
  if (listed.status !== 'completed') throw new Error('The offered voice tools could not be read')
  const live = await ctx.call('live', {audio: input.audio, instructions, tools: listed.value}, {permissions: ['live', 'content_retain']})
  const tools = new Map()
  const send = async value => {
    const receipt = await wait(ctx.call('call_send', {call: live.id, value}))
    if (receipt.status !== 'completed') throw new Error('The original live call refused this message')
  }
  let read = live.read().then(message => ({message}))
  let control = ctx.io.read().then(message => ({control: message}))
  try {
    for (;;) {
      const event = await Promise.race([read, ...(control ? [control] : []), ...Array.from(tools.values(), tool => tool.done)])
      if ('control' in event) {
        control = null
        if (!event.control.done) {
          if (event.control.value?.type !== 'close') throw new Error('A live prompt accepts a close message')
          await send({type: 'close'})
        }
      } else if ('message' in event) {
        if (event.message.done) break
        read = live.read().then(message => ({message}))
        const value = event.message.value
        if (value.type === 'tool.call') {
          const {id, binding, input, inputError} = value.proposal
          if (tools.has(id)) throw new Error('Provider repeated an active tool proposal')
          if (inputError || !bindings.includes(binding)) {
            await send({type: 'tool.result', id, outcome: {status: 'failed', value: inputError || 'Tool not offered'}})
            continue
          }
          const child = await offered[binding](input)
          tools.set(id, {child, done: child.wait().then(outcome => ({id, outcome}))})
        } else if (value.type === 'tool.cancel') {
          const held = tools.get(value.id)
          if (held) {
            await wait(ctx.call('call_cancel', {call: held.child.id}))
            tools.delete(value.id)
          }
        } else await ctx.io.write(value)
      } else {
        tools.delete(event.id)
        await send({type: 'tool.result', id: event.id, outcome: event.outcome})
      }
    }
    const outcome = await live.wait()
    if (outcome.status !== 'completed') throw new Error('The original voice call ended with status ' + outcome.status)
    return outcome.value
  } finally {
    for (const {child} of tools.values()) await wait(ctx.call('call_cancel', {call: child.id}))
  }
}
