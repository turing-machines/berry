---
name: conversation
description: A deterministic conversation using the explicitly selected acp.prompt binding. The native harness owns inference and its private session. Original events remain in the child call; this composition projects streamed text, read-only activity and bounded permission questions. It does not retry or reinterpret an unknown turn.
language: javascript
conversation: true
tools:
  - acp.prompt: {async: true}
  - machine.call.read
  - machine.call.send
  - machine.call.cancel
  - machine.user.request: {output: true}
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
  const reply = (message, text) => context.emit({type: 'response.completed', response: {id: 'response:' + message.id, content: text}});
  for (;;) {
    const message = queued.length ? queued.shift() : await take();
    if (message.content && typeof message.content === 'object' && message.content.inputResponse) continue;
    if (blocked) {reply(message, 'The previous native turn is unconfirmed. See Activity for its original events. This conversation will not send another prompt into that session.'); continue;}
    if (typeof message.content !== 'string' || !message.content.trim()) {
      reply(message, 'This harness connection accepts text only. No attachment or prompt was sent.'); continue;
    }
    context.emit({type: 'conversation.commands', commands: []});
    const work = tools['acp.prompt']({text: message.content, ...(session ? {session} : {})});
    void work.catch(() => {});
    const receipt = await context.receipt(work);
    let finished = false;
    let fragment = '', streamed = '', segment = 0;
    const reports = new Map();
    const flush = () => {
      if (!fragment) return;
      context.emit({type: 'response.completed', response: {id: message.id + ':segment:' + segment++, content: fragment}});
      fragment = '';
    };
    const project = update => {
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
        fragment += update.content.text; streamed += update.content.text;
        context.emit(update.content.text);
        return;
      }
      if (!['plan', 'tool_call', 'tool_call_update'].includes(update.sessionUpdate)) return;
      let abbreviated = false;
      const clip = (value, limit) => {
        if (value.length <= limit) return value;
        abbreviated = true; return value.slice(0, limit);
      };
      const status = value => ({pending: 'pending', in_progress: 'running', completed: 'completed', failed: 'failed'})[value] || 'unknown';
      let report;
      if (update.sessionUpdate === 'plan') {
        if (update.entries.length > 32) abbreviated = true;
        report = {type: 'activity.report', id: receipt.callId + ':plan', title: 'Plan',
          status: update.entries.length && update.entries.every(entry => entry.status === 'completed') ? 'completed' : 'running',
          steps: update.entries.slice(0, 32).map(entry => ({text: clip(entry.content, 1024), status: status(entry.status)}))};
      } else {
        if (typeof update.toolCallId !== 'string' || update.toolCallId.length > 512) return;
        const old = reports.get(update.toolCallId) || {};
        // ACP updates omit unchanged fields; null is also absence. Empty arrays
        // are replacements. This is turn-local projection, not native state.
        const current = {...old, ...Object.fromEntries(Object.entries(update).filter(([, value]) => value != null))};
        if (!reports.has(update.toolCallId) && reports.size >= 128) throw new Error('Native activity report allowance exceeded');
        reports.set(update.toolCallId, current);
        let text = '';
        const changes = [];
        for (const item of current.content || []) {
          if (item.type === 'content' && item.content.type === 'text') text += (text ? '\n' : '') + item.content.text;
          else if (item.type === 'diff') {
            if (changes.length < 8) changes.push({path: clip(item.path, 1024), before: item.oldText == null ? null : clip(item.oldText, 4096), after: clip(item.newText, 4096)});
            else abbreviated = true;
          } else abbreviated = true;
        }
        report = {type: 'activity.report', id: receipt.callId + ':tool:' + update.toolCallId,
          title: clip(current.title || 'Agent operation', 512), status: status(current.status),
          text: clip(text, 8192), changes};
      }
      flush();
      context.emit({...report, abbreviated});
    };
    try {
      let after = 0;
      for (;;) {
        const page = await tools["machine.call.read"]({call: receipt.callId, after, limit: 8, wait: 5000});
        after = page.cursor;
        for (const record of page.records) {
          if (record.direction !== 'output') continue;
          const event = record.content;
          if (event.type === 'acp.session') session = event.session;
          if (event.type === 'acp.update' && event.native.update.sessionUpdate === 'available_commands_update') {
            const names = new Set();
            const commands = event.native.update.availableCommands.filter(command => {
              if (!/^[^\s/\u0000-\u001f\u007f]{1,128}$/u.test(command.name) || names.has(command.name)) return false;
              names.add(command.name); return true;
            }).slice(0, 64).map(command => ({name: command.name, description: command.description.slice(0, 512),
              ...(command.input?.hint ? {hint: command.input.hint.slice(0, 200)} : {})}));
            context.emit({type: 'conversation.commands', commands});
          }
          // Loaded native history is already represented by Berry History.
          // Replaying it here would duplicate answers and reactivate old work.
          if (event.type === 'acp.update' && event.phase === 'turn') project(event.native.update);
          if (event.type !== 'acp.permission') continue;
          flush();
          const question = 'Native harness permission (one operation only):\n' + JSON.stringify(event.native.toolCall, null, 2);
          if (question.length > 2000 || event.options.some(option => option.name.length > 200))
            throw new Error('The native operation exceeds the supported permission presentation bounds');
          const options = event.options.map((option, index) => ({id: 'choice_' + index,
            label: (option.kind === 'allow_once' ? 'Allow once: ' : 'Reject once: ') + option.name}));
          const source = await tools["machine.user.request"]({question, options, multiple: false, allowText: false});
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
            if (response.status === 'declined') {await tools["machine.call.cancel"]({call: receipt.callId}); break;}
            const index = options.findIndex(option => response.selected?.length === 1 && option.id === response.selected[0]);
            if (index < 0) continue;
            await tools["machine.call.send"]({call: receipt.callId, content: {type: 'acp.permission', request: event.request,
              option: event.options[index].optionId}});
            break;
          }
        }
        if (page.outcome && !page.more) break;
      }
      const result = await work;
      finished = true;
      session = result.session;
      flush();
      if (!streamed) reply(message, result.text || (result.result.stopReason === 'cancelled' ? 'The native turn was cancelled.' : 'The native turn finished without a text reply. See Activity.'));
      else if (result.result.stopReason === 'cancelled') reply(message, 'The native turn was cancelled. Partial output is retained above.');
    } catch (_) {
      flush();
      blocked = true;
      reply(message, 'The native turn could not be completed with confirmed continuity. See Activity for the original events. No prompt was retried.');
    } finally {
      if (!finished) {
        try {await tools["machine.call.cancel"]({call: receipt.callId});} catch (_) {}
        try {await work;} catch (_) {}
      }
    }
  }
}
