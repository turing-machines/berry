---
name: conversation
description: A deterministic conversation using the explicitly selected acp.session binding. The native harness owns inference and session settings. This composition projects text, activity, declared settings and permission questions. An interrupted turn continues the same native session with a new prompt; it never replays one.
language: javascript
catalog: true
conversation: true
tools:
  - machine.catalog.read
  - acp.session: {async: true}
  - machine.call.read: {async: true}
  - machine.call.send
  - machine.call.cancel
  - machine.user.request: {output: true}
  - machine.user.terminal: {output: true}
  - machine.ui.unpublish
  - machine.session.read
  - load
  - machine.ui.publish: {output: true}
  - machine.ui.send
  - machine.session.state.read
  - machine.session.state.write
port:
  input: true
  output: true
  limits: {messages: 4096, bytes: 8388608, pending: 16}
next: conversation
---
export default async function(input, tools, context) {
  const resume = input && typeof input === 'object' && input.resume && typeof input.resume.session === 'string' ? input.resume : undefined;
  if (!resume?.opened) context.emit({type: 'conversation.activity', state: 'preparing'}, 'progress');
  const own = await tools["machine.session.read"]({});
  const controls = new Set(['acp.session', 'machine.call.read', 'machine.call.send', 'machine.call.cancel', 'machine.user.request', 'machine.user.terminal', 'machine.ui.unpublish', 'machine.session.read']);
  const a2uiReply = 'For this prepared A2UI input handler, use machine.ui.publish format:"a2ui", not a catalog or renderer version. The document is an array: {version:"v0.9.1",createSurface:{surfaceId:"form",catalogId:theLoadedCatalogId}}, {version:"v0.9.1",updateComponents:{surfaceId:"form",components:yourComponents}}, {version:"v0.9.1",updateDataModel:{surfaceId:"form",value:{note:""}}}. Define root and all children using the loaded component schemas. Set the Button action to {event:{name:yourBoundActionName,context:{content:{path:"/note"}}}}. The user click produces the original A2UI envelope; a2ui_input validates it and forwards its content text.';
  const catalog = context.catalog().filter(item => !controls.has(item.name)).map(({binding, operation, ...item}) => item).map(item => item.name === 'machine.ui.publish'
    ? {...item, description: item.description + '\nDelivery in this conversation: use this Tool to display UI. Text from this external session is prose, not the installed inline-spec producer. Read the advertised catalog with load, then call machine.ui.publish with the structured document; do not print its JSON or spec patches in your reply. A completed publication is already displayed, so follow with a short explanation. Action tool names are the canonical names in this catalog, such as "machine.ui.send"; MCP client prefixes are invocation addresses, never action tool names. To submit a json-render form to this same conversation, bind an action to tool:"machine.ui.send" with access:{input:"thread"}, uses:1 and limits:{calls:1,steps:2,concurrency:1,timeout:30000}. Its input is {content:theUserResponse}. A2UI emits an action envelope instead: bind its button to the existing prepared handler with ' + JSON.stringify({root:own.preparation,entry:'a2ui_input',access:{input:'thread'},uses:1,limits:{calls:1,steps:4,concurrency:1,timeout:30000}}) + ', adding your action name. ' + a2uiReply + ' Do not call machine.ui.send yourself to simulate a click; wait for the user. Use machine.session.state.read/machine.session.state.write for retained session data. Reading the catalog grants no other tools.'}
    : item);
  const offered = new Set(catalog.map(item => item.name));
  let session = resume?.session, configuration = resume?.configuration, blocked = false, pending, opening = !resume?.opened, reconnectable = false;
  // Public invocation can carry its first request in the accepted arguments.
  // Ordinary chat opening has no input and waits for its first Port message.
  // An imported conversation keeps the native session it opened.
  const native = resume ? resume.native : input && typeof input === 'object' && input.type === 'conversation.open'
    && input.session && typeof input.session.$ref === 'string' && Object.keys(input).length === 2 ? input.session : undefined;
  const imported = native !== undefined;
  const queued = input === undefined || imported || resume ? [] : [{id: 'invocation-input', content: input}];
  const receive = () => pending ??= context.receive();
  const take = async () => {const value = await receive(); pending = undefined; return value;};
  const reply = (message, text) => context.emit({type: 'response.completed', response: {id: 'response:' + message.id, content: text}});
  // An interrupted turn continues the same native session: the agent's own
  // record shows what was already done, so this is a new prompt, never a replay.
  const continuation = 'Your previous turn was interrupted before it finished. Continue the task from where you stopped. Check what was already done and do not repeat completed steps.';
  const continued = new Map();
  // Every step replays this position's calls from a fresh heap. A finished
  // request ends the position, and the conversation continues as a new one
  // from its open session, so a step recomputes only the current turn, never
  // the whole conversation. A message already taken stays in this position.
  let settled = false;
  for (;;) {
    if (settled && !queued.length && pending === undefined && typeof session === 'string')
      return {resume: {session, ...(configuration === undefined ? {} : {configuration}), ...(imported ? {native} : {}), opened: true}};
    settled = false;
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
    const request = initial ? imported ? {operation: 'open', native} : {operation: 'inspect', ...(session ? {session} : {}), ...(configuration ? {configuration} : {})} : change ? {operation: 'configure', session,
      revision: message.content.revision, id: message.content.id, value: message.content.value, ...(configuration ? {configuration} : {})}
      // Another thread's, a schedule's or an endpoint's message tells the agent where it came from.
      : {operation: 'prompt', content: message.content, ...(message.source ? {from: {id: message.id, source: message.source,
        ...(message.correlation === undefined ? {} : {correlation: message.correlation})}} : {}), ...(session ? {session} : {}), ...(configuration ? {configuration} : {})};
    const owed = message.owed ?? message;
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
    let fragment = '', streamed = '', segment = 0, presented = false, omitted = false;
    const hostReports = new Map();
    const flush = () => {
      if (!fragment) return;
      context.emit({type: 'response.completed', response: {id: message.id + ':segment:' + segment++, content: fragment}});
      fragment = '';
    };
    const project = (update, report, content) => {
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') content = update.content.text;
      if (update.sessionUpdate === 'agent_message_chunk' && content !== undefined) {
        if (typeof content === 'string') {
          fragment += content; streamed += content;
          context.emit(content);
        } else {
          flush();
          context.emit({type: 'response.completed', response: {id: message.id + ':segment:' + segment++, content}});
        }
        presented ||= typeof content !== 'string' || content.length > 0;
        return;
      }
      if (report) {flush(); context.emit(report);}
    };
    // One question is open at a time. It never stops reading the turn: native
    // output keeps arriving while the person decides, and an answer can come
    // from the published question or as plain text naming an option.
    let question;
    const ask = async event => {
      flush();
      const interaction = event.type === 'acp.interaction';
      context.emit({type: 'conversation.activity', state: 'waiting'}, 'progress');
      question = {event, interaction, source: null};
      try {question.source = await tools[event.presentation.kind === 'terminal' ? 'machine.user.terminal' : 'machine.user.request'](event.presentation);}
      catch (_) {
        if (interaction) return;
        // Without a displayed question the plain form still answers it.
        const choices = event.presentation.options.map((option, index) => (index + 1) + '. ' + option.label).join('\n');
        reply({id: receipt.callId + ':' + event.request}, event.presentation.question + (event.presentation.details ? '\n' + event.presentation.details : '') + '\n' + choices);
      }
    };
    const close = async request => {
      if (!question || request !== undefined && question.event.request !== request) return;
      const {source} = question;
      question = undefined;
      if (source) {try {await tools["machine.ui.unpublish"](source);} catch (_) {}}
      context.emit({type: 'conversation.activity', state: 'responding'}, 'progress');
    };
    const answer = async incoming => {
      const response = incoming.content && typeof incoming.content === 'object' && (question.interaction ? incoming.content.interactionResponse : incoming.content.inputResponse);
      const {event} = question;
      if (response) {
        if (!question.source || response.source?.surface !== question.source.surface || response.source?.revision !== question.source.revision) return true;
        if (question.interaction) {
          const {source: _, ...value} = response;
          await tools["machine.call.send"]({call: receipt.callId, content: {type: 'acp.interaction', request: event.request, answer: value}});
          await close(event.request);
          return true;
        }
        const index = response.status === 'declined' ? event.options.findIndex(option => option.kind === 'reject_once')
          : event.presentation.options.findIndex(option => response.selected?.length === 1 && option.id === response.selected[0]);
        if (index < 0) {
          if (response.status === 'declined') {await close(event.request); await tools["machine.call.cancel"]({call: receipt.callId});}
          return true;
        }
        await tools["machine.call.send"]({call: receipt.callId, content: {type: 'acp.permission', request: event.request, option: event.options[index].optionId}});
        await close(event.request);
        return true;
      }
      if (question.interaction || typeof incoming.content !== 'string') return false;
      const text = incoming.content.trim().toLowerCase();
      const index = event.presentation.options.findIndex((option, position) => text === String(position + 1) || text === option.label.trim().toLowerCase());
      if (index < 0) return false;
      await tools["machine.call.send"]({call: receipt.callId, content: {type: 'acp.permission', request: event.request, option: event.options[index].optionId}});
      await close(event.request);
      return true;
    };
    try {
      let after = 0, reading;
      for (;;) {
        // A retained cancelled/unknown result is already final. Its receipt is
        // replay evidence, not authority to read or cancel an old child anew.
        if (failedWork) throw failedWork;
        reading ??= tools["machine.call.read"]({call: receipt.callId, after, limit: 8,
          wait: [...delegated.values()].some(item => !item.done) ? 250 : 30000});
        // Reads are background calls, so an answer is delivered while a read
        // still waits. Input is taken during a turn only while a question waits
        // for the person; other messages stay queued for the next turn.
        const next = question ? await Promise.race([reading.then(page => ({page})), receive().then(value => ({message: value}))])
          : {page: await reading};
        if (next.message) {
          pending = undefined;
          if (question && await answer(next.message)) continue;
          if (queued.length < 8) queued.push(next.message);
          else reply(next.message, 'The agent is still working. This message was not sent to it; send it again when the current turn ends.');
          continue;
        }
        reading = undefined;
        const page = next.page;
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
          if (event.type === 'activity.report') {flush(); context.emit(event);}
          if (event.type === 'acp.observations_omitted') omitted = true;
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
          if (event.type === 'acp.update' && event.phase === 'turn') project(event.native.update, event.presentation, event.content);
          if (event.type === 'acp.file_requested' || event.type === 'acp.terminal_requested') {
            const terminal = event.type === 'acp.terminal_requested';
            const key = terminal ? 'terminal:' + event.terminalId : 'file:' + event.request;
            // Activity cards are bounded presentation; the operation itself goes on.
            if (hostReports.size < 72) {
              const detail = terminal ? [event.native.command, ...(event.native.args || [])].join(' ') : event.native.path;
              const title = terminal ? 'Run command' : event.method === 'fs/read_text_file' ? 'Read file' : 'Write file';
              const report = {type: 'activity.report', id: receipt.callId + ':' + key, title,
                status: 'running', text: detail.slice(0, 8192), abbreviated: detail.length > 8192};
              hostReports.set(key, report); flush(); context.emit(report);
            }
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
          if (event.type === 'acp.permission' || event.type === 'acp.interaction') {await close(); await ask(event);}
          if (event.type === 'acp.permission_closed' || event.type === 'acp.interaction_closed'
            || event.type === 'acp.permission_selected' || event.type === 'acp.interaction_selected') await close(event.request);
        }
        if (page.outcome && !page.more) break;
      }
      await close();
      const result = await work;
      await Promise.all([...delegated.values()].map(item => item.work));
      if (callbackFailure) throw new Error('Original Tool callback delivery is unconfirmed');
      finished = true;
      settled = true;
      session = result.session;
      configuration = result.configuration;
      continued.delete(owed.id);
      context.emit({...result.settings, ...(result.status === 'refused' ? {notice: result.message} : {})});
      // Omitted live observations never shorten the reply: the result holds it.
      if (omitted && typeof result.text === 'string' && result.text.startsWith(streamed) && result.text.length > streamed.length) {
        fragment += result.text.slice(streamed.length); streamed = result.text; presented = true;
      }
      flush();
      if (change) continue;
      if (result.status === 'refused') reply(message, result.message);
      else if (!initial && !streamed && !presented) reply(message, result.text || (result.result?.stopReason === 'cancelled' ? 'The native turn was cancelled.' : 'The native turn finished without a text reply. See Activity.'));
      else if (result.result?.stopReason === 'cancelled') reply(message, 'The native turn was cancelled. Partial output is retained above.');
    } catch (error) {
      flush();
      await close();
      const failure = error.outcome?.status === 'failed' ? error.outcome.content?.error?.type : undefined;
      const refused = failure === 'acp_setup_refused', unavailable = failure === 'acp_continuation_refused';
      if (error.outcome?.status === 'cancelled' && session && !unavailable) {
        if (request.operation === 'prompt') reply(owed, 'The turn was cancelled. Partial output is retained above.');
      } else if (refused || unavailable || !session) {
        blocked = imported || !refused;
        reconnectable = imported && refused && !session;
        const notice = refused
          ? imported ? 'The selected session could not be opened. Review its host connection and approved project roots in Agents, then reconnect this exact session. No prompt was sent.'
          : 'Check this agent in Agents. Its installed program or host connection changed. Your message was not sent; you can send a new message after fixing the connection.'
          : imported ? 'Continuation could not be confirmed. This conversation remains bound to the selected native session. The request was not repeated. Review the connection in Agents.'
          : 'This agent session cannot continue. Continue here with a fresh agent session. Your messages stay saved; the interrupted request will not be sent again.';
        context.emit({type: 'conversation.settings', revision: null, options: [], attachments: [],
          notice, recovery: reconnectable ? 'reconnect-session' : imported ? 'blocked-session' : refused ? 'agent-settings' : 'restart-session'});
        if (request.operation === 'prompt') reply(owed, notice);
      } else {
        // The native session is intact; only this turn's result is unknown.
        const count = continued.get(owed.id) ?? 0;
        const resume = request.operation === 'prompt' && count < 2;
        context.emit({type: 'activity.report', id: receipt.callId + ':interrupted', title: 'Interrupted', status: 'failed',
          text: resume ? 'The agent stopped before finishing. It continues in the same session.' : 'The agent stopped before finishing. Its session is kept; send a message to continue.'});
        if (resume) {
          continued.set(owed.id, count + 1);
          queued.unshift({id: owed.id + ':continued:' + (count + 1), content: continuation, owed});
        } else if (request.operation === 'prompt') {
          continued.delete(owed.id);
          reply(owed, 'The agent was interrupted before it finished. Its session is kept; send a message to continue.');
        }
      }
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
