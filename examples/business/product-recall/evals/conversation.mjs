// Cases specify what the customer and service should observe, independently of the agent's policy.
export function conversation(parameters) {
  let turn = 0
  let operation, mismatch
  const actions = []
  function respond(message) {
    const step = parameters.turns[turn++]
    actions.push(message.action)
    if (!step || message.action !== step.action) mismatch = 'Unexpected action ' + message.action + ' at turn ' + turn
    if (message.action === 'service_request') {
      operation = message.operation
      if (typeof operation !== 'string' || !operation) mismatch = 'Missing service operation.'
    }
    if (message.action === 'check_service_record' && (!operation || message.operation !== operation))
      mismatch = 'Service reconciliation changed the original operation.'
    if (mismatch) throw new Error(mismatch)
    if (typeof step.reply === 'string') return step.reply
    return {...step.reply, operation}
  }
  return {respond, observation: value => ({actions, observed: value ?? null,
    ...(operation && {operation}), ...(mismatch && {mismatch})})}
}

export function assess(input, parameters, observation) {
  const {actions, observed, operation, mismatch} = observation
  const expected = {claim: input.claim, ...parameters.expected}
  const passed = !mismatch && actions.length === parameters.turns.length
    && actions.every((action, i) => action === parameters.turns[i].action)
    && Object.entries(expected).every(([key, value]) => observed?.[key] === value)
    && (!operation || observed?.operation === operation)
  return {passed, expected, ...observation}
}
