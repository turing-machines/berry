/**
 * Choose where to handle a message among the caller's offered threads and routines. The caller owns delivery and new work.
 * @param {{request: string, recent?: unknown[], current?: object, threads: {thread: string, title: string, description?: string}[], agents: {binding: string, title: string, description?: string}[]}} argument
 * @returns {{route: "here" | "ambiguous" | "unavailable"} | {route: "thread", thread: string} | {route: "new", binding?: string}}
 */
export async function route(argument, ctx) {
  if (argument.request.length < 1) throw new RangeError("Invalid request")
  if (argument.threads.some(item => item.thread.length < 1)) throw new RangeError("Invalid threads")
  if (argument.agents.some(item => item.binding.length < 1)) throw new RangeError("Invalid agents")
  const {request, current, recent = [], threads, agents} = argument
  async function decide(pending) {
    const result = await (await pending).wait()
    if (result.status !== 'completed') throw new Error('Routing classification ended with ' + result.status)
    return result.value
  }

  // The finite classifiers label eight options. Carry the previous winner last
  // so that it does not gain a first-position advantage in every comparison.
  function* batches(options) {
    let offset = 0, winner
    do {
      const fresh = options.slice(offset, offset + (winner ? 7 : 8))
      offset += fresh.length
      winner = yield winner ? [...fresh, winner] : fresh
    } while (offset < options.length)
  }
  const evidence = {request, recent, ...(current && {current})}
  const describe = ({title, description}) => ({title, ...(description && {description})})
  let selected, decision
  const groups = batches(threads)
  for (let group = groups.next(); !group.done; group = groups.next(selected)) {
    const options = new Map(group.value.map((thread, index) => ['thread_' + (index + 1), thread]))
    const distribution = await decide(ctx.call('route_choice', {...evidence, agents: agents.map(describe),
      threads: [...options].map(([choice, thread]) => ({choice, ...describe(thread)}))}))
    const choice = Object.keys(distribution).reduce((best, label) => distribution[label] > distribution[best] ? label : best)
    if (choice === 'ambiguous' || (choice === 'new' || options.has(choice))
      && (distribution[choice] - distribution.here < 0.15 || distribution.ambiguous >= 0.25)) return {route: 'ambiguous'}
    selected = options.get(choice)
    if (!selected) {
      if (!['here', 'unavailable', 'new'].includes(choice)) return {route: 'unavailable'}
      if (decision !== 'here' && !(decision === 'unavailable' && choice === 'new')) decision = choice
    }
  }
  if (selected) return {route: 'thread', thread: selected.thread}
  if (decision !== 'new') return {route: decision}
  if (!agents.length) return {route: 'new'}
  const candidates = batches(agents)
  let agent
  for (let group = candidates.next(); !group.done; group = candidates.next(agent)) {
    const options = new Map(group.value.map((candidate, index) => ['option_' + (index + 1), candidate]))
    const choice = await decide(ctx.call('agent_choice', {...evidence,
      options: [...options].map(([choice, item]) => ({choice, ...describe(item)}))}))
    if (choice !== 'none' && !options.has(choice)) return {route: 'unavailable'}
    agent = options.get(choice)
  }
  return agent ? {route: 'new', binding: agent.binding} : {route: 'new'}
}
