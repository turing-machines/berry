---
name: call
description: Open one bounded WebRTC use, expose its signaling reference, and run the chosen voice prompt after the client reports connected. Send {type:connected} after authorized host negotiation, then {type:close} to end early. PCM and SDP are not Port messages. The supplied duration is finite; loss never reconnects.
language: javascript
tools:
  - rtc.open_audio: {async: true}
  - voice: {async: true, output: true}
  - dictation: {async: true, output: true}
  - machine.call.read
  - machine.call.send
port:
  input: true
  output: true
  limits: {messages: 300, bytes: 2097152, pending: 4}
input:
  type: object
  properties:
    milliseconds: {type: integer, minimum: 10, maximum: 120000}
    mode: {type: string, enum: [conversation, dictation]}
  required: [milliseconds, mode]
  additionalProperties: false
---
export default async function(input, tools, context) {
  if (input.milliseconds % 10) throw new Error('Duration must use 10 ms increments');
  const opened = tools['rtc.open_audio']({seconds: Math.min(150, Math.ceil(input.milliseconds / 1000) + 20)});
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
    const work = tools[input.mode === 'dictation' ? 'dictation' : 'voice']({audio: {call: audio.callId, milliseconds: input.milliseconds}});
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
