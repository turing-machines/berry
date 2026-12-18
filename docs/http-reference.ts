import {routes, type RouteId} from '../server/routes.ts'

// The listener supplies the method and path. Each row documents its wire-specific
// arguments (including fields that move into the path or query on HTTP).
function section(title: string, access: string, operations: Partial<Record<RouteId, readonly [string, string, string]>>) {
  const rows = Object.entries(operations).map(([id, [input, result, recovery]]) => {
    const {method, path} = routes[id as RouteId]
    return `| \`${id}\` | ${method} | \`${path}\` | ${input} | ${result} | ${recovery} |`
  })
  return [`## ${title}`, '', access, '', '| Operation | Method | Path | Request | Success | Refusals and retry |',
    '| --- | --- | --- | --- | --- | --- |', ...rows].join('\n')
}

export function httpReference(): string {
  return [
    'Use the selected runtime URL and send `Authorization: Bearer TOKEN`. Encode each path parameter as one segment. Send bodies as `application/json` unless using the file upload form. Fields marked optional can be omitted. Expand the [SDK data types](/reference/sdk#public-data-types) for the structures named below.',
    'Refusals before a stream opens use JSON, for example `{"error":{"domain":"runtime","code":"invalid","reason":"INVALID","message":"Invalid start request"}}`. Inspect the reason and retain the request reference for the operator. A malformed request can return 400, an invalid credential 401, insufficient authority 403 and an unavailable route or resource 404. A lost HTTP reply leaves acceptance uncertain. [Execution and replay guarantees](/recovery).',
    section('Session lifecycle', 'The session grant limits startable entries, callable bindings, deadline and visible sessions. Each operation below runs within that scope.', {
      readRuntime: ['No body.', 'The full runtime ID in the `id` field.', 'Repeat the read after reconnecting.'],
      startSession: ['Supply `binding` (string), `input` (JSON value) and `requestId` (string). Optional fields include `title`, `persist`, `recordWorkspace` (requires `persist`), absolute `deadline` in Unix ms, `permissions` binding IDs, `sendTo` session IDs, `models` keyed by slot and `ports:"both"`. Each slot accepts `model` with optional `provider`, `config`, or both.', '202 `Admission` or 200 SSE with `Accept: text/event-stream`.', 'A start outside the entry, permission or deadline grant is refused. Replay the same command and files with the same identity while retained.'],
      forkSession: ['Supply a history `position`, `mode` (`continue` or `call`) and `requestId`. Optional fields include `binding`, `title`, `deadline`, `permissions` and `models`. Grant `allowEffects: true` only if replaying effects is intended.', '202 `Admission` for the new persistent session.', 'Session-scoped connections cannot fork. Retry the same request with the same identity after a lost reply.'],
      listSessions: ['JSON object. Optional `idPrefix`, `status`, `bindings`, `since` (creation time, Unix ms), `persist`, `sort` (created/updated), `after`, `limit` (1–100).', '`SessionPage` with `items` and `next`.', 'Read again or pass the returned cursor as after. Invalid filters/cursors are refused.'],
      readSession: ['No body.', '`SessionObservation` including the primary call and its outcome.', 'Read again while visible and retained. Check the ID and selected runtime if absent.'],
      listSessionModels: ['No body.', '`SessionModelsView` with available models (including supported `settings`), current primary selection, and per-slot `slots` state.', 'Repeat the read to inspect the current selection.'],
      renameSession: ['Supply the new session `title` as a nonempty string.', 'JSON null.', 'Read the title to confirm a rename. Retained sessions can be renamed after completion.'],
      configureSession: ['Supply optional `slot` (defaults to the primary slot) with `model` (`{provider?, model}` or `null` to reset to baseline), `config`, or both.', '`SessionConfiguration` applied to subsequent calls (including updated `slots`).', 'After a lost reply, read the current settings with `listSessionModels`. Choose an available provider, model and supported settings if selection is refused.'],
      stopCurrentChildCall: ['Query: optional `callId` of the original child (omit to stop the active child call). No body.', 'JSON null.', 'Inspect the session after a lost reply. A supplied stale call ID cannot target another child.'],
      stopSession: ['No body.', 'JSON null.', 'Inspect the session for its terminal status before another stop. External effects can require reconciliation.'],
      deleteSession: ['No body. Requires a grant allowing session deletion.', 'JSON null.', 'Deletion can stop active work and removes retained history. Unsettled recovery obligations can block it. Check the ID after a lost reply.'],
    }),
    section('Session input and output', 'Use a session grant for the addressed run. A start with ports set to both and JSON delivery also returns a short-lived attachment in x-berry-port-token. Use that token as a bearer for primary input and one includeInput=true stream.', {
      writeSessionInput: ['Required: `value` (JSON), `requestId`. Optional `thread` (published child thread). File uploads supported.', '`Receipt` with `request`, `revision`, `input`.', 'Closed input or a finished session can refuse delivery. Replay the same request, thread, files and value.'],
      closeSessionInput: ['No body. Closes the addressed session input.', 'JSON null. A pending read can observe EOF.', 'Later writes can return INPUT_CLOSED. Inspect delivery before retrying.'],
      streamSessionEvents: ['Optional query parameters include `includeInput=true` or `false` and either `after` (last processed position) or `tail` (0–100 recent messages, 0 for live only). No body.', '200 SSE of `SessionEvent`.', 'Supply a retained position from this session. A broken stream can be reopened. See the exchange below.'],
    }),
    section('Retained history', 'Each read checks the session scope. A restricted view sees only published activity. A content read must cite a reference actually published at that position.', {
      'history.readEntries': ['JSON object. Optional `from` (inclusive) or `cursor` (page token), `limit` (1–100), `order:"desc"`, `ancestors:true`, `published:true`, `afterRevision`.', '`HistoryPage`: session, revision, entries and next.', 'Page with the returned next cursor. Invalid cursor combinations are refused. Restricted views require published=true.'],
      'history.searchEntries': ['Required: `sessionIds` (1–8 unique IDs), `query` (1–256 characters). Optional `limit` (1–50).', '`SearchResult` with matches and coverage per session.', 'Repeat within the same scope. Read a match using its session and position.'],
      'history.readValue': ['Required: `position`, `ref` (content digest).', 'The referenced JSON value.', 'Repeat the same read. An unrelated ref or unavailable position cannot be resolved.'],
      'history.readFile': ['Required query: `position`, `ref`. Optional HTTP Range header.', 'File bytes (200), or a byte range (206).', 'Resume with a range on the same file. A range outside the file can return 416.'],
    }),
    section('Published web views', 'Requires a visible session and a host serving its published web surface. Treat the returned view URL as private.', {
      openSessionView: ['JSON object. Optional `surface` (publication name).', '`{"url":"…"}`.', 'Reopen the same publication. Missing views or unsupported hosts refuse the request.'],
      viewFile: ['Use the view URL exactly as issued. The remaining path and query identify an application asset or GET endpoint.', 'Asset bytes or an application response.', 'Retry a read against a live view. Availability and errors depend on the publication.'],
      viewCall: ['The published application defines the path, content type and body of each POST.', 'Application-defined response.', 'Consult that endpoint’s replay contract before resending an action.'],
    }),
    section('Streaming protocols', 'Each protocol needs its host adapter and authority for the original binding or session.', {
      runAgentWithAGUI: ['AG-UI RunAgentInput including threadId, runId, messages, tools, context, state and forwardedProps.target (authorized finite export). Use empty tools for this host. Optional protocolVersion must be 1.0.', 'SSE from RUN_STARTED through RUN_FINISHED or RUN_ERROR.', 'Invalid input, client tools and interrupt resumption are refused. Keep target, threadId, runId and payload identical for replay.'],
      audio: ['WebSocket upgrade. Required query: `call` (original call ID). Offer protocols `berry-pcm-v1` and `bearer.BASE64URL` (unpadded encoding of the session bearer).', '101 switches to the authorized call’s audio connection.', 'A plain GET returns 426. Reconnect only to the original live call. PCM frames have no HTTP replay contract.'],
    }),
    section('Runtime management', 'Use the management credential as the bearer for the selected runtime. Session tokens have a separate scope. [Configuration fields and limits](/configuration#runtime-config-api).', {
      readRuntimeConfig: ['No body.', 'Snapshot with config and revision.', 'Repeat the read to obtain the current revision.'],
      updateRuntimeConfig: ['Required: `expected` (observed revision), `config` (partial configuration object).', 'Applied snapshot with its revision.', '409 on stale revision. Read current settings after a conflict or lost reply and compare before editing again.'],
      listModels: ['JSON object. Optional `kind`, `provider` and `view:"settings"`. For a passive preview send only `kind` and `view:"preview"`.', 'Model rows (kind, provider, model, selected, optional unavailable). Settings include kinds, provider connection status and models. A [preview](/models#model-defaults-api) returns `configured`, `model` and optional `config`.', 'Read again. Invalid filters are refused. Check provider readiness for an unavailable model.'],
      setDefaultModel: ['Required `kind`, and at least one of `model` (with optional `provider`) or `config`. Optional `view:"settings"`.', 'Returns the selected row or requested settings.', 'Inspect listModels after a lost reply. An unavailable or unauthorized choice requires a new selection.'],
    }),
    '## Start and reconnect',
    'Install [Echo](/reference/echo) and substitute its binding in this example request. Start with `POST /sessions` and `Accept: text/event-stream`.',
    '```json\n' + JSON.stringify({binding: 'ECHO_BINDING', input: {name: 'Ada'}, requestId: 'hello-1', persist: true}, null, 2) + '\n```',
    'The first data frame carries admission. Echo returns directly, so the next frame can be the outcome. Identifiers below stand for values returned by the runtime.',
    '```text\ndata: {"type":"admitted","value":{"sessionId":"SESSION_ID","receipt":{"request":"CLAIM_ID","revision":1,"input":"INPUT_REF"}}}\n\ndata: {"type":"outcome","value":{"status":"completed","value":{"message":"Hello, Ada!"}}}\n\n```',
    'A waiting routine can emit `{"type":"output","value":"Draft ready","position":"POSITION"}`. Save each delivered port position after processing it. Reconnect with `GET /sessions/SESSION_ID/events?after=POSITION&includeInput=true`, URL-encoding both values. This GET follows output without another admission frame. Input events are opt-in. Save the position on each processed event that carries one. SSE comment heartbeats carry no position.',
    'An `activity` event can carry a call ID, binding and phase (`started` or `finished`). A finished activity can include a bounded preview of the tool outcome. Use [history](/reference/http#retained-history) for the recorded value. Events of type `retry`, `progress` or `telemetry` describe work in progress.',
    'An outcome closes the stream. A detached frame ends observation. After headers, an `event: problem` frame carries the refusal. After a network EOF without an outcome, read the session or reconnect. Closing an HTTP reader releases that observer.',
    'See [Manage deployments](/packages#manage-deployments) for the host package registry and its management credential.',
    '## Upload files',
    'For start or input, use multipart/form-data. The first text field named `command` contains JSON with `command` (the regular request object) and `files` (ordered metadata). Each entry has `at` (JSON pointer), `filename`, `mediaType` and optional byte length `bytes` and hex `sha256`. Supply binary parts named `0`, `1` and so on in that order. The [SDK](/reference/sdk#public-data-types) constructs this form from file uploads.',
  ].join('\n\n')
}
