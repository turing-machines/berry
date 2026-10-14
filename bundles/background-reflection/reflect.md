---
name: reflect
description: Review a changed State note once, preserve the decision, and publish only an explicit notification.
language: javascript
input:
  type: object
  properties:
    sourceKey:
      type: string
    checkpointKey:
      type: string
  required:
    - sourceKey
    - checkpointKey
  additionalProperties: false
output:
  type: object
tools:
  - machine.state.read
  - machine.state.write
  - machine.notification.publish
  - review
---
export default async function (input, tools) {
  if (input.sourceKey === input.checkpointKey) throw Error('Source and checkpoint must use different keys');
  const source = await tools['machine.state.read']({key: input.sourceKey});
  const checkpoint = await tools['machine.state.read']({key: input.checkpointKey});
  if (checkpoint.value && checkpoint.value.phase !== 'settled') {
    return {status: 'review_required', detail: 'An earlier attempt has an unresolved effect. Inspect its History before changing the checkpoint.'};
  }
  if (source.value === null || checkpoint.value?.sourceVersion === source.version) return {status: 'unchanged'};
  if (typeof source.value.text !== 'string' || source.value.text.length > 30000) throw Error('Source must contain text of at most 30000 characters');
  const key = input.checkpointKey;
  let held = await tools['machine.state.write']({key, version: checkpoint.version,
    value: {phase: 'review_pending', sourceVersion: source.version}});
  const decision = await tools.review({text: source.value.text});
  if (decision.notify && (!decision.title.trim() || decision.title.length > 128 || !decision.text.trim() || decision.text.length > 8192)) {
    throw Error('Notification decision exceeds the publication contract; inspect this attempt');
  }
  held = await tools['machine.state.write']({key, version: held.version,
    value: {phase: decision.notify ? 'notification_pending' : 'settled', sourceVersion: source.version, decision}});
  if (!decision.notify) return {status: 'quiet', sourceVersion: source.version};
  const receipt = await tools['machine.notification.publish']({title: decision.title, text: decision.text});
  await tools['machine.state.write']({key, version: held.version,
    value: {...held.value, phase: 'settled', receipt}});
  return {status: 'notified', receipt};
}
