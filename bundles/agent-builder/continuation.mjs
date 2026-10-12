// Development is a series of bounded invocations. A position that cannot infer
// within its allowance ends at a checkpoint: a failed outcome whose reason
// begins with "Call allowance exhausted", naming the position and carrying its
// exact input (native/model.ts), or a deadline outcome with the same fields
// (machine/control/control.ts). A continuation
// routine that returns a checkpoint presents it as a completed value. A
// position that ended for another reason, such as exhausted corrections,
// carries the same fields; only a reader in the conversation continues it,
// never an unattended occurrence, which could repeat a lasting failure.
export function checkpoint(outcome, unattended = false) {
  const content = outcome?.content
  if (!content || typeof content !== 'object' || Array.isArray(content)) return undefined
  if (outcome.status === 'completed' && content.status === 'checkpoint') return checkpointFields(content.checkpoint)
  if (outcome.status === 'deadline' || outcome.status === 'failed' && typeof content.reason === 'string' && content.reason.startsWith('Call allowance exhausted')) return checkpointFields(content)
  if (!unattended && outcome.status === 'failed' && typeof content.reason === 'string') return checkpointFields(content)
  return undefined
}

function checkpointFields(value) {
  return value && typeof value === 'object' && typeof value.position === 'string' && 'input' in value
    ? {position: value.position, input: value.input} : undefined
}

// The checkpointed position runs again with its exact input under the
// allowance of its connection. The chain's end is classified by form only:
// a completed value is the delivery (an installation receipt or a report),
// another checkpoint continues the work, any other outcome ends it.
export async function continueAt(tools, point) {
  const position = tools[point.position]
  if (typeof position !== 'function') return {status: 'failed', outcome: {status: 'failed', content: `Position ${point.position} is not connected to this routine`}}
  try {
    return {status: 'completed', result: await position(point.input)}
  } catch (error) {
    if (!error?.outcome) throw error
    const next = checkpoint(error.outcome, true)
    return next ? {status: 'checkpoint', checkpoint: next} : {status: 'failed', outcome: error.outcome}
  }
}

// The exact recorded outcome of one call of the caller, found by its ID from
// the caller's own notification; the bare list carries identities only.
export async function callOutcome(tools, id) {
  const list = await tools["machine.context.read"]({select: ['$.parent.calls']})
  const index = list.values['$.parent.calls'].findIndex(call => call.id === id)
  if (index < 0) throw new Error(`No call ${id} in the calling conversation. Pass the callId of the develop, resume or handoff result that ended at a checkpoint.`)
  const path = `$.parent.calls[${index}].outcome`
  return (await tools["machine.context.read"]({select: [path]})).values[path]
}
