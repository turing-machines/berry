# ACP native sessions

`berry/acp@2` configures a reviewed native ACP runtime. `berry/harness@2` adds
passive discovery and explicit adoption through Agents. Both supply the following
Tools under the installation name:

| Tool | Contract |
| --- | --- |
| `<installation>.prompt` | One finite text turn; its owned process closes after the use. |
| `<installation>.session` | Inspect, configure or prompt the selected session with the installation's explicit capabilities. |
| `<installation>.sessions` | Page native session discovery or resolve an exact listed reference without inference or added authority. |

The ordinary deterministic `berry/acp-conversation@1` package captures its
abstract `acp.session` connection at preparation. It uses the common call,
instance and UI owners; there is no vendor branch in the client. See the
[conversation contract](../../bundles/acp/README.md).

## Configuration and authority

Configuration requires `runtime: {candidate, integrity}` from explicit byte
review, physical `cwd` and `home` paths, and all five booleans in
`session: {interaction, authentication, workspace, tools, attachments}`:

| Capability | Negotiated behavior |
| --- | --- |
| `interaction` | Bounded session forms and HTTPS consent requests. |
| `authentication` | Native sign-in after an explicit authentication-required setup response; requires `interaction`. |
| `workspace` | File and terminal callbacks through this Computer workspace. |
| `tools` | The caller's captured Tool catalog, with each invocation admitted through Control. |
| `attachments` | Verified delivery of scoped retained files into the native workspace. |

There are no implied defaults. Changing this profile changes the exact Resource
and Tool binding. The caller cannot turn capabilities on in operation arguments.
Discovery Add and a reviewed source update select the profile explicitly.

`berry/harness@2` treats the reviewed runtime as an approved installation (user
decision, 2026-10-17). When its command was updated in place or switched to a
versioned file in the same directory, with the same entrypoint form, the next
use starts the new executable and records `{approved, candidate, integrity, at}`
in the component's `runtime` State; running processes are never replaced and
the binding keeps the reviewed configuration. A command that now starts another
installation is refused until its update is reviewed in Agents. The shipped
connector (`bridges/`) is Berry's own code: a configuration keeps the identity
it was reviewed with, and every use runs the connector of this distribution.
Discovery adopts a newer conversation setup that adds no access by itself;
one that adds Tools or session capabilities is reviewed.
The old `.interact`, `.connect`, `.operate`, `.delegate` and `.converse` execution
facades are removed. Original Targets, grants, preparations and History remain
exact; an unavailable predecessor is not silently mapped to `.session`.

Choose either `seconds` (5–300 seconds for a use) or
`timeouts: {setup, work, human}`. Setup (5–300 seconds) is cumulative. Work
(5–3600) bounds inactivity: every native update renews it, so a turn that keeps
progressing is never cut by a wall budget. Human (5–1800) is the allowance of
each question; expiry declines only that question and the turn continues. A
phased use is bounded by its process lifetime (six hours) and its caller.

ACP borrows the selected Computer's durable process owner. The official ACP
SDK owns JSON-RPC and v1 schemas; the transport owns finite framing, pipe access
and admission. No second supervisor, session registry or execution store exists.
Construction and discovery never execute the native program.

The harness runs as the host account. Its profile, native tools, plugins and
credentials remain its own scope; disabling callbacks is not an OS sandbox.
Only PATH, LANG, LC_ALL, SystemRoot, TEMP, TMP and PATHEXT can be inherited.
HOME/USERPROFILE come from explicit configuration. Berry neither imports native
credentials nor supplies ambient provider keys or NODE_OPTIONS.

## Session operations and continuity

`inspect` obtains declared metadata without inference. `configure` requires the
exact returned revision and a declared option/value. Subsequent operations carry
the returned configuration when persistence is required; changed declarations
refuse before prompting. Explicit empty configuration options take precedence
over the protocol's older mode advertisement.

Continue only with the returned Berry session identity. State owns its exclusive
claim and original pending operation. An interrupted use (lost process, failed
admission, host restart, deadline) keeps its unknown Control result, but once
every owned native process is confirmed stopped nothing of it can still run:
the claim is released and records `interrupted`. The next use restores the
agent's own record (`session/load` or `session/resume`) and sends only its new
prompt; recovery never repeats uncertain work. Unconfirmed cleanup keeps the
claim. Reopening loads native history and does not resend prompts.

Baseline ACP does not require optional list/load/resume support. A live session
can accept successive admitted uses on its original connection. If that peer
cannot restore sessions, closing the connection makes continuation unavailable;
Berry never substitutes a new native session. Known ownership and read-only
preflight refusals are failed Tool results. A failure after native dispatch keeps
the original uncertainty of its result, not of the session.

A canonical session may reuse its initialized process after confirmed work.
At most four idle connections are retained; they occupy no Tool slot, accept no
callbacks without an admitted use, and close after five minutes. Each process
has a finite deadline and use count. After invoking a Berry MCP Tool, confirmed
cleanup closes the connection; the next use restores native history with a fresh
scoped endpoint. The CAS winner alone may borrow or retire a connection.

The `tools` profile requires an explicit captured catalog on every operation.
Native tool requests return through the parent Port; the composition invokes the
captured Tool through Control and returns its original call receipt/outcome.
Cancellation addresses that original child only. The endpoint provides no
arbitrary machine administration. Foreign schemas and observations remain data.

## Human input and native callbacks

`machine.user.request` publishes a question, form or HTTPS consent request through
UIInputs/Surfaces/UIActions. One validated answer returns to its exact requesting
instance and publication. Forms preserve false/zero and enforce all declared
constraints; unsupported constraints refuse rather than disappear. Credentials
do not belong in forms. HTTPS navigation requires an explicit user gesture;
acceptance means consent, not authentication or external completion.

Native permission replies match a currently pending request on the original call
Port. Only `allow_once` and `reject_once` options are offered. Foreign, stale and
permanent choices do not authorize anything. Questions are asked one at a time
in arrival order; a later request waits instead of failing the turn. A request
that expires unanswered, exceeds 64 per use or cannot be presented is declined
alone with the agent's `reject_once` option (or `cancelled` without one) and
recorded as `acp.permission_refused`/`acp.permission_closed`; a question the
agent withdraws closes alone. Each `acp.permission` event carries
its `presentation`: one plain question naming the agent and what the ACP tool kind
does, the operation title as `details`, and the agent's option names as answers.
Requests must fit the complete UI contract; a truncated operation cannot become
misleading consent. Permissions and elicitations share one question loop.

Authentication is offered only after a setup refusal before a session/prompt
exists. The exact reviewed invocation supplies native authentication methods;
terminal methods use the selected Computer's PTY/ConPTY. Confirmed terminal exit
and cleanup precede a fresh setup connection. A prompt-time authentication error
never retries inference. Request-scoped elicitation must match the SDK's actual
pending setup/authentication request ID.

`machine.user.terminal` has separate permission and publishes only an already
admitted terminal reference. Its host channel owns the process and expiring input
lease. Keystrokes bypass conversation messages, form drafts and model context;
historical references cannot reopen a process or repeat uncertain input.

Workspace callbacks resolve through the selected Computer. Replacing an existing
file requires the version read during that same use. Terminal handles belong to
the original use and are released with it. Attachments are validated before any
prompt dispatch; scoped retained files use verified bytes and digests, up to
100 MiB total. File delivery proves neither model understanding nor media quality.

## Bounds and evidence

One resource admits at most four active uses and one use per native association.
Each use admits one open human question at a time, at most 64 permissions and
16 elicitations, and 32 queued emissions. Consecutive text chunks of one native
message are one observation (`chunks` counts them): chunk boundaries are
transport framing. Protocol events may use the whole call Port; native
observations stop being recorded before that reserve with one
`acp.observations_omitted` record, and the turn continues with its complete reply
in the result. Presentation derivation is bounded too: past its limit an
operation keeps only its original observation. Notification admission applies
backpressure. Requests can proceed independently so their own responses cannot
deadlock behind notification writes. Cancellation allows five seconds of
cooperative grace, then joins Computer cleanup.

The text profile accepts up to 64 KiB input. The session profile accepts up to 32
parts, 64 KiB text and 3 MiB direct binary input, 6 MiB frames, 96 MiB and
100,256 frames of observed process output per use, 9 MiB of observations and a
12 MiB call Port. Structured
native reports too large for inline presentation use retained Content evidence.
Lost evidence blocks completion rather than silently certifying a partial report.

`tests/acp.test.ts`, `tests/oauth.test.ts`, `tests/harness-discovery.test.ts` and
the maintained ACP/native harness scenarios own the controlled and real backend
witnesses. Current results belong to the task's dated qualification receipt.
Controlled peer success does not qualify a native account, WAN, paid model
quality, packaged client or installed application. Earlier failed trials remain
in their original artifacts; removing obsolete facades does not erase them.

## Native session discovery and continuation

The [session continuation contract](../../docs/HARNESS_SESSION_CONTINUATION.md)
retains the original profile, native project directory and imported transcript.
The separately granted session catalog never creates a native session, prompts
a model or grants access. Opening a listed reference uses the same session owner,
reviewed project roots and durable native-session claim. A known native session
resolves to its original Berry instance; discovery cannot create another writer.
Origin-bound transcript import preserves original messages as historical evidence.

Opaque discovery cursors belong to one initialized connection, including locally
retained page slices. An explicit fresh scan retires the previous scan. Idle scans
expire after 60 seconds and their owned process has a 300-second total lifetime.
A stale cursor cannot launch a replacement or retire another active scan.

`berry/harness-sessions.continue_session` composes exact opening with ordinary
instance input delivery. Its input receipt establishes acceptance, not completion.
Assistant must not call another instance's native prompt Tool directly.

Replay streams into bounded immutable Content chunks independently of live Port
event limits. The manifest retains original ACP updates as well as the display
projection. Obtained image, audio and embedded binary bytes use ordinary Content
files. Native resource links remain observations until an authorized reader
obtains their bytes. Live and imported plans/Tool patches share `ACPReports`;
reported native activity grants no Berry Tool or action authority.
Live and imported message content share `acpMessageContent`. Image, audio and
embedded file bytes use ordinary Content and media components; resource links
stay observations. Displaying output requires no attachment input grant and
does not claim that the harness understood supplied media.
The common Activity tab observes these same reports from the original instance's
complete continuation chain and captured transcript chunks. It replaces each
source-scoped report with its latest snapshot, alongside the ordinary admitted
call tree. Closing the tab aborts reads without cancelling the agent's work.

The shared Conversation feed reads overlapping transcript windows and pages at
scroll edges. Stable native message IDs join exact chunks; equal text without IDs
never merges separate observations. Imported prose, media and activity use the
common feed components and remain inert. Bookmarks retain capture and ordinal,
without writing machine History. Later load-only replays remain evidence, and a
common activity report discloses the possible gap after outside native work;
the opening snapshot is never advertised as a current native-store revision.

The current discovery packages expose this catalog in addition to the explicit
session capability profile. Retained predecessor package descriptors remain exact;
changing a component selection is an explicit reviewed operation. No alias or
automatic grant expansion converts an older captured execution.
