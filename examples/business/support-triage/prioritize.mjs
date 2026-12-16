export async function prioritize(input, ctx) {
  const grouped = await (await ctx.call('./MAIN.md', input)).wait()
  if (grouped.status !== 'completed') throw new Error('Grouping failed: ' + JSON.stringify(grouped))
  const {queue} = grouped.value
  const ranked = await Promise.all(queue.map(async group => {
    const outcome = await (await ctx.call('priority', {impact: group.impact, evidence: group.evidence})).wait()
    if (outcome.status !== 'completed') throw new Error('Priority assessment failed: ' + JSON.stringify(outcome))
    return {...group, priority: outcome.value}
  }))
  const order = ['incident', 'investigate', 'scheduled']
  return {queue: ranked.sort((a, b) => order.indexOf(a.priority) - order.indexOf(b.priority))}
}
