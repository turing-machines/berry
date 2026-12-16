/** @param {{load: string, lane: string, serviceDay: string, maxUsd: number, minC: number, maxC: number, pickupFrom: number, pickupUntil: number, deliverBy: number, handling: string, offers: ({ref: string, allInUsd: number, setpointC: number | null, pickup: number | null, delivery: number | null, terms: string, [key: string]: unknown})[], [key: string]: unknown}} load */
export async function dispatch(load, ctx) {
  if (!Number.isInteger(load.maxUsd) || load.maxUsd < 0) throw new RangeError("Invalid load")
  if (!Number.isInteger(load.pickupFrom) || load.pickupFrom < 0 || load.pickupFrom > 1439) throw new RangeError("Invalid load")
  if (!Number.isInteger(load.pickupUntil) || load.pickupUntil < 0 || load.pickupUntil > 1439) throw new RangeError("Invalid load")
  if (!Number.isInteger(load.deliverBy) || load.deliverBy < 0 || load.deliverBy > 1439) throw new RangeError("Invalid load")
  if (load.offers.some(item => !Number.isInteger(item.allInUsd) || item.allInUsd < 0 || item.pickup < 0 || item.pickup > 1439 || item.delivery < 0 || item.delivery > 1439)) throw new RangeError("Invalid offers")
  if (new Set(load.offers.map(offer => offer.ref)).size !== load.offers.length)
    throw new Error('Offer references must be unique within the load.')
  if (load.minC > load.maxC || load.pickupFrom > load.pickupUntil || load.pickupUntil > load.deliverBy)
    throw new Error('Supply ordered temperature and same-day dock windows.')

  const assessments = await Promise.all(load.offers.map(async offer => {
    const reasons = []
    if (offer.allInUsd > load.maxUsd) reasons.push('Above the rate ceiling.')
    if (offer.setpointC === null || offer.setpointC < load.minC || offer.setpointC > load.maxC)
      reasons.push('Temperature requirement unmet.')
    if (offer.pickup === null || offer.pickup < load.pickupFrom || offer.pickup > load.pickupUntil)
      reasons.push('Pickup dock outside the window or unconfirmed.')
    if (offer.delivery === null || offer.delivery > load.deliverBy || (offer.pickup !== null && offer.delivery < offer.pickup))
      reasons.push('Delivery dock outside the window or unconfirmed.')

    if (!reasons.length && load.handling.trim()) {
      const call = await ctx.call('assess_terms', {handling: load.handling, terms: offer.terms})
      const result = await call.wait()
      if (result.status !== 'completed') throw new Error('Carrier terms assessment failed: ' + JSON.stringify(result))
      if (!result.value) reasons.push('Handling commitment insufficient: ' + offer.terms)
    }
    return {offer, reasons}
  }))
  const [best] = assessments.filter(item => !item.reasons.length).sort((a, b) => a.offer.allInUsd - b.offer.allInUsd)
  if (!best) return {load: load.load, lane: load.lane, serviceDay: load.serviceDay, action: 'ask_dispatcher', draft: null, assessments}
  const note = await (await ctx.call('dispatch_note', {lane: load.lane, offer: best.offer, handling: load.handling})).wait()
  if (note.status !== 'completed') throw new Error('Dispatch handoff failed: ' + JSON.stringify(note))
  return {load: load.load, lane: load.lane, serviceDay: load.serviceDay,
    action: 'prepare_tender', draft: best.offer, handoff: note.value, assessments}
}
