/**
 * @param {object} argument
 * @returns {null}
 */
export async function MAIN(argument, ctx) {
  const {input} = argument
  async function call(pending) {
    const outcome = await (await pending).wait()
    if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome))
    return outcome.value
  }
  const request = await call(ctx.call('subject', {operation: 'start', value: input, until: 'output', step: 'Request source evidence'}))
  await call(ctx.call('record', {name: 'request', value: request.value}))
  if (request.type === 'outcome') {
    await call(ctx.call('record', {name: 'invoice', value: request.value}))
    return null
  }
  const invoice = await call(ctx.call('subject', {operation: 'send', until: 'outcome',
    step: 'Reprice after gate confirmation',
    value: {container: 'BOX-9', freeThrough: '2026-09-30', returned: '2026-10-02', source: 'gate-92'}}))
  await call(ctx.call('record', {name: 'invoice', value: invoice.value}))
  return null
}
