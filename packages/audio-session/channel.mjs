export async function connect(ctx, milliseconds, startPrompt) {
  const media = await ctx.call('audio.open', {seconds: Math.ceil(milliseconds / 1000) + 60})
  const close = async child => (await ctx.call('call_send', {call: child.id, value: {type: 'close'}})).wait()
  try {
    const invitation = await media.read()
    if (invitation.done) throw new Error('The audio invitation is unavailable')
    await ctx.io.write(invitation.value)
    let control = ctx.io.read().then(message => ({control: message}))
    const ready = media.read().then(message => ({message}))
    let connected = await Promise.race([ready, control])
    if ('control' in connected && !connected.control.done) {
      if (connected.control.value?.type !== 'close') throw new Error('Expected an audio close message')
      return {reason: 'closed-by-caller'}
    }
    if ('control' in connected) {control = null; connected = await ready}
    if (connected.message.done || connected.message.value.type !== 'audio.connected')
      throw new Error('The original audio channel did not connect')
    const prompt = await startPrompt({audio: {call: media.id, milliseconds}})
    let read = prompt.read().then(message => ({message}))
    for (;;) {
      const event = await Promise.race(control ? [read, control] : [read])
      if ('control' in event) {
        control = null
        if (!event.control.done) {
          if (event.control.value?.type !== 'close') throw new Error('Expected an audio close message')
          await close(prompt)
        }
      } else {
        if (event.message.done) break
        await ctx.io.write(event.message.value)
        read = prompt.read().then(message => ({message}))
      }
    }
    const outcome = await prompt.wait()
    if (outcome.status !== 'completed') throw new Error('The original voice prompt ended with status ' + outcome.status)
    return outcome.value
  } finally {
    await close(media)
    await media.wait()
  }
}
