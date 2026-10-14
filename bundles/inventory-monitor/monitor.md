---
name: monitor
description: Notify once for a new low-stock snapshot; optionally choose this instance's next scheduled check.
language: javascript
input:
  type: object
  properties:
    sourceKey:
      type: string
    checkpointKey:
      type: string
    minimum:
      type: integer
      minimum: 0
    adaptive:
      type: boolean
  required:
    - sourceKey
    - checkpointKey
    - minimum
  additionalProperties: false
output:
  type: object
tools:
  - machine.state.read
  - machine.state.write
  - machine.notification.publish
  - machine.schedule.next
---
export default async function (input, tools) {
  if (input.sourceKey === input.checkpointKey) throw Error('Source and checkpoint must use different keys');
  const source = await tools['machine.state.read']({key: input.sourceKey});
  const checkpoint = await tools['machine.state.read']({key: input.checkpointKey});
  if (checkpoint.value && checkpoint.value.phase !== 'settled') return {status: 'review_required'};
  if (source.value !== null && (!Number.isSafeInteger(source.value.count) || source.value.count < 0)) throw Error('Expected a nonnegative integer count');
  const low = source.value !== null && source.value.count < input.minimum;
  let status = 'unchanged';
  if (source.value !== null && checkpoint.value?.sourceVersion !== source.version) {
    const key = input.checkpointKey;
    const held = await tools['machine.state.write']({key, version: checkpoint.version,
      value: {phase: low ? 'notification_pending' : 'settled', sourceVersion: source.version, count: source.value.count}});
    if (low) {
      const receipt = await tools['machine.notification.publish']({title: 'Inventory needs attention',
        text: `The supplied inventory has ${source.value.count} items; the configured minimum is ${input.minimum}. Check the inventory before ordering.`});
      await tools['machine.state.write']({key, version: held.version, value: {...held.value, phase: 'settled', receipt}});
    }
    status = low ? 'notified' : 'quiet';
  }
  if (input.adaptive) {
    const schedule = await tools['machine.schedule.next']({});
    const bounded = schedule.configuration;
    const start = schedule.now + (low ? 60000 : 3600000);
    if ((bounded.maxRuns === undefined || schedule.runs < bounded.maxRuns) && (bounded.until === undefined || start < bounded.until)) {
      await tools['machine.schedule.next']({id: schedule.id, version: schedule.version, start});
    }
  }
  return {status, count: source.value?.count ?? null};
}
