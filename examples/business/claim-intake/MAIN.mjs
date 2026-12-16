/** @param {{claim: string, report: string, evidence: string[], intakeRules: string, [key: string]: unknown}} argument */
export async function intake(argument, ctx) {
  const {claim, ...file} = argument
  const routing = await (await ctx.call('claim_queue', file)).wait()
  if (routing.status !== 'completed') throw new Error('Claim routing failed: ' + JSON.stringify(routing))
  const brief = await (await ctx.call('handler_brief', {...file, queue: routing.value})).wait()
  if (brief.status !== 'completed') throw new Error('Claim handoff failed: ' + JSON.stringify(brief))
  return {claim, queue: routing.value, ...brief.value}
}
