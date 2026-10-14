---
name: conversation
description: A deterministic conversation using the explicitly selected acp.session binding. The native harness owns inference and session settings. This composition projects text, activity, declared settings and permission questions. It never retries an unknown operation.
language: javascript
catalog: true
conversation: true
tools:
  - machine.catalog.read
  - acp.session: {async: true}
  - machine.call.read
  - machine.call.send
  - machine.call.cancel
  - machine.user.request: {output: true}
  - machine.user.terminal: {output: true}
  - machine.ui.unpublish
  - machine.instance.read
  - load
  - machine.ui.publish: {output: true}
  - machine.instance.send
  - machine.instance.state.read
  - machine.instance.state.write
port:
  input: true
  output: true
  limits: {messages: 4096, bytes: 8388608, pending: 16}
---
export default async function(input, tools, context) {
  context.emit({type: 'conversation.activity', state: 'preparing'}, 'progress');
  const instance = await tools["machine.instance.read"]({});
  const controls = new Set(['acp.session', 'machine.call.read', 'machine.call.send', 'machine.call.cancel', 'machine.user.request', 'machine.user.terminal', 'machine.ui.unpublish', 'machine.instance.read']);
  const a2uiReply = 'For this prepared A2UI input handler, use machine.ui.publish format:"a2ui", not a catalog or renderer version. The document is an array: {version:"v0.9.1",createSurface:{surfaceId:"form",catalogId:theLoadedCatalogId}}, {version:"v0.9.1",updateComponents:{surfaceId:"form",components:yourComponents}}, {version:"v0.9.1",updateDataModel:{surfaceId:"form",value:{note:""}}}. Define root and all children using the loaded component schemas. Set the Button action to {event:{name:yourBoundActionName,context:{content:{path:"/note"}}}}. The user click produces the original A2UI envelope; a2ui_input validates it and forwards its content text.';
  const catalog = context.catalog().filter(item => !controls.has(item.name)).map(({binding, operation, ...item}) => item).map(item => item.name === 'machine.ui.publish'
    ? {...item, description: item.description + '\nDelivery in this conversation: use this Tool to display UI. Text from this external session is prose, not the installed inline-spec producer. Read the advertised catalog with load, then call machine.ui.publish with the structured document; do not print its JSON or spec patches in your reply. A completed publication is already displayed, so follow with a short explanation. Action tool names are the canonical names in this catalog, such as "machine.instance.send"; MCP client prefixes are invocation addresses, never action tool names. To submit a json-render form to this same conversation, bind an action to tool:"machine.instance.send" with access:{input:"instance"}, uses:1 and limits:{calls:1,steps:2,concurrency:1,timeout:30000}. Its input is {content:theUserResponse}. A2UI emits an action envelope instead: bind its button to the existing prepared handler with ' + JSON.stringify({root:instance.preparation,entry:'a2ui_input',access:{input:'instance'},uses:1,limits:{calls:1,steps:4,concurrency:1,timeout:30000}}) + ', adding your action name. ' + a2uiReply + ' Do not call machine.instance.send yourself to simulate a click; wait for the user. Use machine.instance.state.read/machine.instance.state.write for retained instance data. Reading the catalog grants no other tools.'}
    : item);
  const offered = new Set(catalog.map(item => item.name));
  const resume = input && typeof input === 'object' && input.resume && typeof input.resume.session === 'string' ? input.resume : undefined;
  let session = resume?.session, configuration = resume?.configuration, blocked = false, pending, opening = true, reconnectable = false;
  // Public invocation can carry its first request in the accepted arguments.
  // Ordinary chat opening has no input and waits for its first Port message.
  const imported = input && typeof input === 'object' && input.type === 'conversation.open'
    && input.session && typeof input.session.$ref === 'string' && Object.keys(input).length === 2;
  const queued = input === undefined || imported ? [] : [{id: 'invocation-input', content: input}];
  const receive = () => pending ??= context.receive();
  const take = async () => {const value = await receive(); pending = undefined; return value;};
  const reply = (message, text) => context.emit({type: 'response.completed', response: {id: 'response:' + message.id, content: text}});
  for (;;) {
    // Explicitly opening this agent inspects its native session without a prompt.
    // Reopening the client reads the same retained execution, not a new session.
    const starting = opening; opening = false;
    const message = starting ? {id: 'session-opening', content: null} : queued.length ? queued.shift() : await take();
    const restart = !imported && blocked && message.content && typeof message.content === 'object'
      && message.content.type === 'conversation.restart' && Object.keys(message.content).length === 1;
    const reconnect = imported && blocked && reconnectable && message.content && typeof message.content === 'object'
      && message.content.type === 'conversation.reconnect' && Object.keys(message.content).length === 1;
    if (restart || reconnect) {session = undefined; configuration = undefined; blocked = false; reconnectable = false;}
    const initial = starting || restart || reconnect;
    if (message.content && typeof message.content === 'object' && (message.content.inputResponse || message.content.interactionResponse)) continue;
    if (blocked) continue;
    const change = message.content && typeof message.content === 'object' && message.content.type === 'conversation.configure';
    const request = initial ? imported ? {operation: 'open', native: input.session} : {operation: 'inspect', ...(session ? {session} : {}), ...(configuration ? {configuration} : {})} : change ? {operation: 'configure', session,
      revision: message.content.revision, id: message.content.id, value: message.content.value, ...(configuration ? {configuration} : {})}
      : {operation: 'prompt', content: message.content, ...(session ? {session} : {}), ...(configuration ? {configuration} : {})};
    if (request.operation === 'prompt') context.emit({type: 'conversation.commands', commands: []});
    context.emit({type: 'conversation.settings', revision: null, options: [], attachments: []});
    context.emit({type: 'conversation.activity', state: request.operation === 'prompt' ? 'responding' : 'preparing'}, 'progress');
    const work = tools['acp.session']({...request, tools: catalog});
    let ended = false, failedWork;
    void work.then(() => {ended = true;}, error => {ended = true; failedWork = error;});
    const receipt = await context.receipt(work);
    let finished = false;
    const delegated = new Map();
    let callbackFailure = false;
    const delegate = event => {
      if (!offered.has(event.name) || delegated.has(event.request) || delegated.size >= 64) throw new Error('Tool callback is outside this captured catalog');
      const original = {call: null, cancel: false, work: null, done: false};
      delegated.set(event.request, original);
      original.work = (async () => {
        const called = tools[event.name](event.args);
        void called.catch(() => {});
        try {original.call = (await context.receipt(called)).callId;} catch (_) {}
        if (original.cancel && original.call) {try {await tools["machine.call.cancel"]({call: original.call});} catch (_) {}}
        let outcome;
        try {outcome = {status: 'completed', content: await called};} catch (error) {outcome = error.outcome;}
        await tools["machine.call.send"]({call: receipt.callId, content: {type: 'acp.tool_result', request: event.request, call: original.call, outcome}});
      })().catch(() => {callbackFailure = true;}).finally(() => {original.done = true;});
    };
    let fragment = '', streamed = '', segment = 0;
    const reports = new Map();
    const hostReports = new Map();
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
        // A retained cancelled/unknown result is already final. Its receipt is
        // replay evidence, not authority to read or cancel an old child anew.
        if (failedWork) throw failedWork;
        const page = await tools["machine.call.read"]({call: receipt.callId, after, limit: 8,
          wait: [...delegated.values()].some(item => !item.done) ? 250 : 5000});
        after = page.cursor;
        for (const record of page.records) {
          if (record.direction !== 'output') continue;
          const event = record.content;
          if (event.type === 'acp.tool_request') delegate(event);
          if (event.type === 'acp.tool_cancel') {
            const original = delegated.get(event.request);
            if (original) {original.cancel = true;if (original.call) {try {await tools["machine.call.cancel"]({call: original.call});} catch (_) {}}}
          }
          if (event.type === 'acp.session') session = event.session;
          if (event.type === 'conversation.history') context.emit(event);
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
          if (event.type === 'acp.file_requested' || event.type === 'acp.terminal_requested') {
            const terminal = event.type === 'acp.terminal_requested';
            const key = terminal ? 'terminal:' + event.terminalId : 'file:' + event.request;
            if (hostReports.size >= 72) throw new Error('Host activity report allowance exceeded');
            const detail = terminal ? [event.native.command, ...(event.native.args || [])].join(' ') : event.native.path;
            const title = terminal ? 'Run command' : event.method === 'fs/read_text_file' ? 'Read file' : 'Write file';
            const report = {type: 'activity.report', id: receipt.callId + ':' + key, title,
              status: 'running', text: detail.slice(0, 8192), abbreviated: detail.length > 8192};
            hostReports.set(key, report); flush(); context.emit(report);
          }
          if (event.type === 'acp.file_completed' || event.type === 'acp.file_refused' || event.type === 'acp.terminal') {
            const terminal = event.type === 'acp.terminal';
            const report = hostReports.get(terminal ? 'terminal:' + event.terminalId : 'file:' + event.request);
            if (report) {
              const text = terminal ? event.output.slice(-8192) : report.text;
              context.emit({...report, text, status: terminal ? event.exitStatus
                ? event.exitStatus.exitCode === 0 ? 'completed' : 'failed' : 'running'
                : event.type === 'acp.file_completed' ? 'completed' : 'failed',
                abbreviated: terminal ? event.truncated || event.output.length > 8192 : report.abbreviated});
            }
          }
          if (event.type !== 'acp.permission' && event.type !== 'acp.interaction') continue;
          flush();
          const elicitation = event.type === 'acp.interaction';
          let interaction = elicitation;
          let source, options;
          if (interaction) source = await tools[event.presentation.kind==='terminal' ? 'machine.user.terminal' : 'machine.user.request'](event.presentation);
          else {
            const question = 'Native harness permission (one operation only):\n' + JSON.stringify(event.native.toolCall, null, 2);
            if (event.options.some(option => option.name.length > 200))
              throw new Error('The native operation exceeds the supported permission presentation bounds');
            options = event.options.map((option, index) => ({id: 'choice_' + index,
              label: (option.kind === 'allow_once' ? 'Allow once: ' : 'Reject once: ') + option.name}));
            if (question.length <= 2000) source = await tools["machine.user.request"]({question, options, multiple: false, allowText: false});
            else {
              // Full operation details belong to the existing retained form,
              // not a truncated question or an inferred approval.
              interaction = true;
              source = await tools["machine.user.request"]({kind:'form',title:'Review native operation',
                message:'Native harness permission (one operation only). Open Details to review the complete request, then choose whether to allow it.',
                details:JSON.stringify(event.native.toolCall,null,2),fields:[{id:'permission',label:'Decision',type:'string',required:true,
                  choices:options.map(option=>({value:option.id,label:option.label}))}]});
            }
          }
          try {for (;;) {
            const next = await Promise.race([receive().then(value => ({message: value})),
              work.then(() => ({ended: true}), () => ({ended: true}))]);
            if (next.ended) break;
            const incoming = next.message; pending = undefined;
            const response = incoming.content && typeof incoming.content === 'object' && (interaction ? incoming.content.interactionResponse : incoming.content.inputResponse);
            if (!response) {
              if (queued.length < 8) queued.push(incoming);
              else reply(incoming, 'Finish the pending question before sending more messages. This message was not sent to the harness.');
              continue;
            }
            if (response.source?.surface !== source.surface || response.source?.revision !== source.revision) continue;
            if (elicitation) {
              const {source: _, ...answer} = response;
              await tools["machine.call.send"]({call: receipt.callId, content: {type: 'acp.interaction', request: event.request, answer}});
              break;
            }
            if (interaction ? response.action !== 'accept' : response.status === 'declined') {await tools["machine.call.cancel"]({call: receipt.callId}); break;}
            const selected = interaction ? [response.values?.permission] : response.selected;
            const index = options.findIndex(option => selected?.length === 1 && option.id === selected[0]);
            if (index < 0) continue;
            await tools["machine.call.send"]({call: receipt.callId, content: {type: 'acp.permission', request: event.request,
              option: event.options[index].optionId}});
            break;
          }} finally {await tools["machine.ui.unpublish"](source);}
        }
        if (page.outcome && !page.more) break;
      }
      const result = await work;
      await Promise.all([...delegated.values()].map(item => item.work));
      if (callbackFailure) throw new Error('Original Tool callback delivery is unconfirmed');
      finished = true;
      session = result.session;
      configuration = result.configuration;
      context.emit({...result.settings, ...(result.status === 'refused' ? {notice: result.message} : {})});
      flush();
      if (change) continue;
      if (result.status === 'refused') reply(message, result.message);
      else if (!initial && !streamed) reply(message, result.text || (result.result?.stopReason === 'cancelled' ? 'The native turn was cancelled.' : 'The native turn finished without a text reply. See Activity.'));
      else if (result.result?.stopReason === 'cancelled') reply(message, 'The native turn was cancelled. Partial output is retained above.');
    } catch (error) {
      flush();
      const refused = error.outcome?.status === 'failed' && error.outcome.content?.error?.type === 'acp_setup_refused';
      blocked = imported || !refused;
      reconnectable = imported && refused && !session;
      const notice = refused
        ? imported ? 'The selected session could not be opened. Review its host connection and approved project roots in Agents, then reconnect this exact session. No prompt was sent.'
        : 'Check this agent in Agents. Its installed program or host connection changed. Your message was not sent; you can send a new message after fixing the connection.'
        : imported ? 'Continuation could not be confirmed. This conversation remains bound to the selected native session. The request was not repeated. Review the connection in Agents.'
        : 'The connection was interrupted. Continue here with a fresh agent session. Your messages stay saved; the interrupted request will not be sent again.';
      context.emit({type: 'conversation.settings', revision: null, options: [], attachments: [],
        notice, recovery: reconnectable ? 'reconnect-session' : imported ? 'blocked-session' : refused ? 'agent-settings' : 'restart-session'});
    } finally {
      context.emit({type: 'conversation.activity', state: 'waiting'}, 'progress');
      if (!finished) {
        if (!ended) {try {await tools["machine.call.cancel"]({call: receipt.callId});} catch (_) {}}
        for (const original of delegated.values()) {
          original.cancel = true;
          if (original.call && !original.done) {try {await tools["machine.call.cancel"]({call: original.call});} catch (_) {}}
        }
        await Promise.all([...delegated.values()].map(item => item.work));
        try {await work;} catch (_) {}
      }
    }
  }
}
