/**
 * Notify once for a new low-stock snapshot; optionally choose this instance's next scheduled check.
 * @param {{sourceKey: string, checkpointKey: string, minimum: number, adaptive?: boolean}} input
 * @returns {object}
 */
export async function monitor(input, ctx) {
  if (!Number.isInteger(input.minimum) || input.minimum < 0) throw new RangeError("Invalid input")
  async function call(pending) {
    const outcome = await (await pending).wait()
    if (outcome.status !== 'completed') throw new Error(String(outcome.value))
    return outcome.value
  }
  if (input.sourceKey === input.checkpointKey) throw Error('Source and checkpoint must use different keys');
  const source = await call(ctx.call('state_read', {key: input.sourceKey}));
  const checkpoint = await call(ctx.call('state_read', {key: input.checkpointKey}));
  if (checkpoint.value && checkpoint.value.phase !== 'settled') return {status: 'review_required'};
  if (source.value !== null && (!Number.isSafeInteger(source.value.count) || source.value.count < 0)) throw Error('Expected a nonnegative integer count');
  const low = source.value !== null && source.value.count < input.minimum;
  let status = 'unchanged';
  if (source.value !== null && checkpoint.value?.sourceVersion !== source.version) {
    const key = input.checkpointKey;
    const observed = {phase: low ? 'notification_pending' : 'settled', sourceVersion: source.version, count: source.value.count};
    const held = await call(ctx.call('state_write', {key, version: checkpoint.version, value: observed}));
    if (low) {
      const receipt = await call(ctx.call('notification.publish', {title: 'Inventory needs attention',
        text: `The supplied inventory has ${source.value.count} items; the configured minimum is ${input.minimum}. Check the inventory before ordering.`}));
      await call(ctx.call('state_write', {key, version: held.version, value: {...observed, phase: 'settled', receipt}}));
    }
    status = low ? 'notified' : 'quiet';
  }
  if (input.adaptive) {
    const schedule = await call(ctx.call('schedule.next', {}));
    const bounded = schedule.configuration;
    const start = schedule.now + (low ? 60000 : 3600000);
    if ((bounded.maxRuns === undefined || schedule.runs < bounded.maxRuns) && (bounded.until === undefined || start < bounded.until)) {
      await call(ctx.call('schedule.next', {id: schedule.id, version: schedule.version, start}));
    }
  }
  return {status, count: source.value?.count ?? null};
}
