export async function observe(argument, ctx) {
  const {parameters: {turns}} = argument
  const publications = []
  let outcome = null
  async function subject(request) {
    const receipt = await (await ctx.call('subject', request)).wait()
    if (receipt.status !== 'completed') throw new Error(JSON.stringify(receipt.value))
    const event = receipt.value
    if (event?.type === 'outcome') {
      outcome = event.value.status
      if (outcome !== 'completed') throw new Error(JSON.stringify(event.value))
    } else if (event?.type === 'output') publications.push(event.value)
  }
  try {
    await subject({operation: 'start', value: null})
    for (const [i, {question}] of turns.entries()) {
      await subject({operation: 'send', value: question, until: 'text', step: 'Receive research report ' + (i + 1)})
      if (outcome) throw new Error('Session ended before publishing the requested report')
    }
    await subject({operation: 'end', until: 'text'})
    while (!outcome) await subject({operation: 'read', until: 'text'})
  } finally {
    // A completed empty response is observable. An interrupted run with no output supplies no grading evidence.
    if (publications.length || outcome === 'completed') {
      const receipt = await (await ctx.call('record', {name: 'delivered', value: {publications, outcome}})).wait()
      if (receipt.status !== 'completed') throw new Error(JSON.stringify(receipt.value))
    }
  }
  return null
}
