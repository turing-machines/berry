// Fixture catalogs are scoped to a campaign. An unlisted number goes to staff for verification.
const campaigns = {
  'window-ac': {
    notice: 'AC-2026-04',
    models: ['AC-U08', 'AC-U10', 'AC-U12'],
    remedies: ['technician', 'repair_kit', 'refund']
  },
  'platform-bed': {
    notice: 'BED-2026-07',
    models: ['PF-210', 'PF-215'],
    remedies: ['replacement_parts']
  }
}

/** @param {{claim: string, campaign: "window-ac" | "platform-bed", message: string}} argument */
export async function intake(argument, ctx) {
  if (argument.claim.length < 1) throw new RangeError("Invalid claim")
  if (argument.message.length < 1) throw new RangeError("Invalid message")
  const {claim, campaign, message} = argument
  const [remedy, reading] = await Promise.all([ctx.call('requested_remedy', message), ctx.call('read_request', message)].map(async child => {
    const result = await (await child).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }))
  const rule = campaigns[campaign]
  const result = {claim, notice: rule.notice, remedy}
  if (remedy === 'needs_review') return {...result, status: 'needs_review', reason: 'unclear_request'}
  if (!rule.remedies.includes(remedy)) return {...result, status: 'needs_review', reason: 'unsupported_remedy'}
  let label = reading.label
  if (label ? !message.includes(label) : !reading.question.trim())
    return {...result, status: 'needs_review', reason: 'unconfirmed_reading'}
  for (let attempt = 0; !label?.trim() && attempt < 2; attempt++) {
    await ctx.io.write({action: attempt ? 'retake_label' : 'request_label', claim,
      question: attempt ? 'The identifier is unreadable. Send a closer photo or type the exact number.'
        : reading.question})
    const reply = await ctx.io.read()
    if (reply.done) return {...result, status: 'incomplete', reason: 'missing_label'}
    if (typeof reply.value === 'string') label = reply.value
    else if (Array.isArray(reply.value?.parts) && reply.value.parts.some(part => part?.file)) {
      const read = await (await ctx.call('read_label', reply.value)).wait()
      if (read.status !== 'completed') return {...result, status: 'needs_review', reason: 'label_read_failed'}
      label = read.value.model
    }
  }
  const model = typeof label === 'string' ? label.trim().toUpperCase() : ''
  if (!rule.models.includes(model)) return {...result, model, status: 'needs_review', reason: 'unconfirmed_model'}
  let evidence
  if (remedy === 'refund' || campaign === 'platform-bed') {
    await ctx.io.write({claim, action: 'request_evidence', question: remedy === 'refund'
      ? 'Supply the verified return or refund evidence reference for service review.'
      : 'Supply a verified purchase record or the bed and label photo record.'})
    const reply = await ctx.io.read()
    evidence = reply.done ? null : reply.value
    if (typeof evidence !== 'string' || !evidence.trim())
      return {...result, model, status: 'incomplete', reason: 'missing_evidence'}
  }
  // The demo service owns fulfillment. Emit one request and reconcile its reference even if its reply is lost.
  const request = {claim, model, remedy, notice: rule.notice, operation: ctx.sessionId, ...(evidence && {evidence})}
  await ctx.io.write({...request, action: 'service_request'})
  for (;;) {
    const reply = await ctx.io.read()
    if (reply.done) return {...request, status: 'unconfirmed'}
    const receipt = reply.value
    if (receipt?.operation !== request.operation || receipt.status !== 'confirmed' || typeof receipt.reference !== 'string' || !receipt.reference.trim()) {
      await ctx.io.write({action: 'check_service_record', operation: request.operation})
      continue
    }
    return {...request, status: 'confirmed', reference: receipt.reference}
  }
}
