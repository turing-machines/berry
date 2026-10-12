---
name: call
description: Start one voice conversation. A message starts a call with a 30-minute allowance; code callers may pass {milliseconds} from 10 to 1800000 in 10 ms increments. Connect audio explicitly before the model listens. Send close through the call Port to end early.
language: javascript
tools:
  - webrtc-audio.open_audio: {async: true}
  - conversation: {async: true, output: true}
  - machine.call.read
  - machine.call.send
port:
  input: true
  output: true
  limits: {messages: 2048, bytes: 8388608, pending: 4}
---
export default async function(input, tools, context) {
  const milliseconds = input && typeof input === 'object' && 'milliseconds' in input ? input.milliseconds : 1800000;
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 10 || milliseconds > 1800000 || milliseconds % 10)
    throw new Error('Choose a duration from 10 to 1800000 milliseconds in 10 ms increments. No audio was opened.');
  const opened = tools['webrtc-audio.open_audio']({seconds: Math.ceil(milliseconds / 1000) + 60});
  void opened.catch(() => {});
  const audio = await context.receipt(opened);
  let failed = false;
  try {
    const page = await tools["machine.call.read"]({call: audio.callId, limit: 1, wait: 5000});
    const ready = page.records.find(record => record.direction === 'output' && record.content.type === 'audio.ready');
    if (!ready) throw new Error('The original audio use did not publish readiness');
    context.emit(ready.content);
    const message = await Promise.race([context.receive(), opened.then(() => {throw new Error('Audio ended before client connection');})]);
    if (message.content.type === 'close') return {status: 'closed-before-listening'};
    if (message.content.type !== 'connected') throw new Error('Expected connected after host negotiation, or close');
    const work = tools.conversation({audio: {call: audio.callId, milliseconds}});
    void work.catch(() => {});
    const voice = await context.receipt(work);
    const next = await Promise.race([
      work.then(result => ({result}), error => ({error})),
      context.receive().then(message => ({message}))
    ]);
    if (next.message) {
      if (next.message.content.type !== 'close') throw new Error('An active audio session accepts only close');
      await tools["machine.call.send"]({call: voice.callId, content: {type: 'close'}});
    }
    return await work;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      const final = await tools["machine.call.read"]({call: audio.callId, limit: 1});
      if (!final.outcome) await tools["machine.call.send"]({call: audio.callId, content: {type: 'close'}});
      await opened;
    } catch (error) {
      // Original child outcomes retain cleanup failure without replacing the
      // primary model or transport error already being returned by this call.
      if (!failed) throw error;
    }
  }
}
