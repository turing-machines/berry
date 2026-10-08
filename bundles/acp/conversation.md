---
name: conversation
description: A deterministic text conversation using the explicitly selected acp.prompt binding. The native harness owns inference and its private session. Original native activity remains in the child call; this composition publishes ordinary responses and bounded permission questions. It does not retry or reinterpret an unknown turn.
language: javascript
conversation: true
tools:
  - acp.prompt: {async: true}
  - read_call
  - send_call
  - cancel_call
  - request_user_input: {output: true}
port:
  input: true
  output: true
  limits: {messages: 4096, bytes: 8388608, pending: 16}
---
export default async function(_, tools, context) {
  let session, blocked = false, pending;
  const queued = [];
  const receive = () => pending ??= context.receive();
  const take = async () => {const value = await receive(); pending = undefined; return value;};
  const reply = (message, text) => context.emit({type: 'response.completed', response: {id: message.id, content: text}});
  for (;;) {
    const message = queued.length ? queued.shift() : await take();
    if (message.content && typeof message.content === 'object' && message.content.inputResponse) continue;
    if (blocked) {reply(message, 'The previous native turn is unconfirmed. See Activity for its original events. This conversation will not send another prompt into that session.'); continue;}
    if (typeof message.content !== 'string' || !message.content.trim()) {
      reply(message, 'This harness connection accepts text only. No attachment or prompt was sent.'); continue;
    }
    const work = tools['acp.prompt']({text: message.content, ...(session ? {session} : {})});
    void work.catch(() => {});
    const receipt = await context.receipt(work);
    let finished = false;
    try {
      let after = 0;
      for (;;) {
        const page = await tools.read_call({call: receipt.callId, after, limit: 8, wait: 5000});
        after = page.cursor;
        for (const record of page.records) {
          if (record.direction !== 'output') continue;
          const event = record.content;
          if (event.type === 'acp.session') session = event.session;
          if (event.type !== 'acp.permission') continue;
          const question = 'Native harness permission (one operation only):\n' + JSON.stringify(event.native.toolCall, null, 2);
          if (question.length > 2000 || event.options.some(option => option.name.length > 200))
            throw new Error('The native operation exceeds the supported permission presentation bounds');
          const options = event.options.map((option, index) => ({id: 'choice_' + index,
            label: (option.kind === 'allow_once' ? 'Allow once: ' : 'Reject once: ') + option.name}));
          const source = await tools.request_user_input({question, options, multiple: false, allowText: false});
          for (;;) {
            const next = await Promise.race([receive().then(value => ({message: value})),
              work.then(() => ({ended: true}), () => ({ended: true}))]);
            if (next.ended) break;
            const incoming = next.message; pending = undefined;
            const response = incoming.content && typeof incoming.content === 'object' && incoming.content.inputResponse;
            if (!response) {
              if (queued.length < 8) queued.push(incoming);
              else reply(incoming, 'Finish the pending permission question before sending more messages. This message was not sent to the harness.');
              continue;
            }
            if (response.source?.surface !== source.surface || response.source?.revision !== source.revision) continue;
            if (response.status === 'declined') {await tools.cancel_call({call: receipt.callId}); break;}
            const index = options.findIndex(option => response.selected?.length === 1 && option.id === response.selected[0]);
            if (index < 0) continue;
            await tools.send_call({call: receipt.callId, content: {type: 'acp.permission', request: event.request,
              option: event.options[index].optionId}});
            break;
          }
        }
        if (page.outcome && !page.more) break;
      }
      const result = await work;
      finished = true;
      session = result.session;
      reply(message, result.text || (result.result.stopReason === 'cancelled' ? 'The native turn was cancelled.' : 'The native turn finished without a text reply. See Activity.'));
    } catch (_) {
      blocked = true;
      reply(message, 'The native turn could not be completed with confirmed continuity. See Activity for the original events. No prompt was retried.');
    } finally {
      if (!finished) {
        try {await tools.cancel_call({call: receipt.callId});} catch (_) {}
        try {await work;} catch (_) {}
      }
    }
  }
}
