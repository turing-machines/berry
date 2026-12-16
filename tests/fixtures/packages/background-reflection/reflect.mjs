/**
 * Review a changed State note once, preserve the decision, and publish only an explicit notification.
 * @param {{sourceKey: string, checkpointKey: string}} input
 * @returns {object}
 */
export async function reflect(input, ctx) {
  async function call(pending) {
    const outcome = await (await pending).wait()
    if (outcome.status !== 'completed') throw new Error(String(outcome.value))
    return outcome.value
  }
  if (input.sourceKey === input.checkpointKey) throw Error('Source and checkpoint must use different keys');
  const source = await call(ctx.call('state_read', {key: input.sourceKey}));
  const checkpoint = await call(ctx.call('state_read', {key: input.checkpointKey}));
  if (checkpoint.value && checkpoint.value.phase !== 'settled') {
    return {status: 'review_required', detail: 'An earlier attempt has an unresolved effect. Inspect its History before changing the checkpoint.'};
  }
  if (source.value === null || checkpoint.value?.sourceVersion === source.version) return {status: 'unchanged'};
  if (typeof source.value.text !== 'string' || source.value.text.length > 30000) throw Error('Source must contain text of at most 30000 characters');
  const key = input.checkpointKey;
  let held = await call(ctx.call('state_write', {key, version: checkpoint.version,
    value: {phase: 'review_pending', sourceVersion: source.version}}));
  const decision = await call(ctx.call('review', {text: source.value.text}));
  if (decision.notify && (!decision.title.trim() || decision.title.length > 128 || !decision.text.trim() || decision.text.length > 8192)) {
    throw Error('Notification decision exceeds the publication contract; inspect this attempt');
  }
  const reviewed = {phase: decision.notify ? 'notification_pending' : 'settled', sourceVersion: source.version, decision};
  held = await call(ctx.call('state_write', {key, version: held.version, value: reviewed}));
  if (!decision.notify) return {status: 'quiet', sourceVersion: source.version};
  const receipt = await call(ctx.call('notification.publish', {title: decision.title, text: decision.text}));
  await call(ctx.call('state_write', {key, version: held.version,
    value: {...reviewed, phase: 'settled', receipt}}));
  return {status: 'notified', receipt};
}
