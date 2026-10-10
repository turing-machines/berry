# ACP native session integration

`berry/acp@1` is an optional configured component, not a default installation.
`berry/acp-conversation@1` supplies an ordinary deterministic code Conversation.
Its abstract `acp.session` connection maps to the selected `.converse` binding,
alongside `read_call`, `send_call`, `cancel_call`, `request_user_input`,
`request_user_interaction`, `request_user_terminal`, `unpublish_ui` and the
conversation's explicit UI grants (`show_ui`, `send_instance_input`,
`get_instance_state`, `set_instance_state`). Its captured `load` reads installed
catalog content. The exact connection is
captured at preparation; another installation needs its own reviewed mapping,
not an alias or a vendor branch in the shared client.

This is a bounded ACP v1 integration. `berry/harness@1` adds reviewed adoption of
installed runtimes through the ordinary Agents screen. The native account remains
owned by that runtime; Berry neither imports its login nor supplies ambient API
keys. Negotiated filesystem/terminal callbacks and scoped Berry MCP tools use
the bounded profiles below. Real OpenCode/Gemini qualification and same-session
terminal presentation remain separate acceptance gates.

The shipped conversation now projects retained text chunks, plans, tool reports,
before/after file content and available slash commands into the common client.
This is protocol-driven presentation, independent of native runtime brands.
Revision 2 adds a distinct `.session` operation to the same Resource. The
original `.prompt` definition, version, Port, session contract and bounds remain
exact. The bounded predecessor package-selection migration retains configuration,
dependencies and enabled state and adds no grants. Captured conversations keep
their original composition; new bundle content is selected through normal
installation/update semantics. See the [conversation contract](../../bundles/acp/README.md).

Revision 3 adds `.interact` to this same Resource for session-scoped form and URL
elicitation. At that revision, discovery selected this interactive profile.
Both predecessor Tools retain their exact definitions,
versions, Ports and session claims. Exact revision-1/2 package migration retains
configured selections and adds no authority; accepted compositions remain exact.

## User interactions

`.interact` and its `.connect`, `.operate` and `.delegate` successors advertise
form and URL elicitation. The connection accepts one
current question/permission at a time and at most 16 elicitations per operation.
A request must identify its current native session during the original prompt.
Foreign, request-scoped, oversized and unrepresentable requests receive an explicit
protocol refusal. Unknown constraints, including arbitrary regular expressions,
are never silently dropped. Original requests and validated answers remain in
the existing Port; full observations do not become permissions for another use.

`request_user_interaction` reuses UIInputs, Surfaces, UIActions and their one-answer
admission. Common controls support bounded flat forms: strings, declared choices,
multiple selections, booleans, numbers/integers, defaults and simple format/bound
validation. False and zero remain distinct from omission. Users review the entire
form and may accept, decline or cancel. Forms must not collect credentials. Drafts
use the publication's existing State/CAS; concurrent changes or unknown writes
cannot silently overwrite another view. The bundle retires the question when
the interaction ends; saved views and answers stay inert.

URL mode requires HTTPS without userinfo, shows the full URL and host, and opens
only from an explicit user gesture in an external browser context without an
opener. Answer-delivery recovery never repeats navigation. Acceptance records
consent, not authentication or external completion. Completion notifications are
retained only for a known outstanding URL ID on that connection; unknown,
declined, cancelled and duplicate IDs cannot complete another interaction.
Interactive terminal authentication uses the separate host-owned journey below.

## Native sign-in

Revision 4 adds `.connect`, keeping all three preceding bindings exact. Discovery
used this profile at that revision. Exact package migration
changes no saved permission ceiling or accepted composition. The additional
`request_user_terminal` grant publishes only an already opened terminal reference.
It cannot launch a command, choose another native program or grant an agent the
user's keystrokes. Older form/link grants do not accept terminal requests.

An existing authenticated profile opens normally. An explicit authentication
refusal from initial `session/new`, before a native session or prompt exists,
offers the agent's advertised sign-in choices. Agent methods use `authenticate`.
Terminal methods append their arguments and override declared environment on the
exact reviewed base invocation, then use Computer's PTY/ConPTY. No command can
come from the authentication descriptor. Successful terminal exit and joined
cleanup precede a new ACP connection, initialization and session creation.
Prompt-time authentication errors never retry inference or replace its session.
Declining sign-in or ending a login terminal refuses the pending input and allows
a later explicit attempt after confirmed cleanup. No logout is issued.

The shared terminal control owns one expiring human input lease. The existing
service terminal and task-scoped sign-in presentation use the same implementation.
The common client reads its live VT screen through an authenticated host channel;
input bypasses conversation messages, form drafts and model context. An uncertain
write is not repeated. Leaving the view releases input control, not the account.
Historical terminal references cannot reopen a process. Native process journals
remain Computer-owned; terminal screen output may be retained there. Declared
authentication environment values cross private process admission and are withheld
from ordinary initialization observations.

Request-scoped elicitation matches the actual SDK request ID on this connection,
and only a still-pending authentication or initial session-opening request. No
second JSON-RPC parser or request ID generator exists. Foreign and completed IDs,
unsupported constraints and concurrent questions refuse. A peer that returns
before resolving its question cannot cause Berry to proceed to inference.

The independent peer tests both auth modes, user cancellation, exact environment
and executable selection, no duplicate prompts, and absence of terminal input in
the call Port. The browser and packaged Windows scenarios additionally exercise
the shared terminal controls. Their current run receipts, and separate real
native-account qualifications, belong in the dated acceptance ledger; source
support alone does not establish those results.

## Declared settings and content

`inspect`, `configure` and `prompt` share the existing finite native connection
owner. Inspect performs no inference. Config options take precedence over the v1
`modes` fallback, including an explicit empty list. Boolean support is negotiated;
choice IDs, ordering and grouped labels come from the peer. Current values outside
the selectable list stay readable without inventing a selectable entry.
Configuration revision and declaration fingerprints are scoped to the Berry
association. A stale choice refuses without sending a prompt. Successful setters
return the complete observed state, including dependent options.

Native selectors need not persist across process openings. The caller may pass
the returned `configuration` as explicit input to its next operation. The owning
Resource validates each original option declaration, applies differing values in
declared order, retains native responses and checks all requested values again
before inference. The bundle carries this input in ordinary retained code
continuation, like other composition settings. It is not a second native-state
store or replay of an uncertain call. If later validation refuses after earlier
confirmed settings, those changes remain recorded; no prompt is sent.

ACP session/new alone does not attest that a transcript can be loaded after the
process exits. Before the first prompt, metadata-only openings are disposable
after confirmed cleanup; the original native IDs and results remain in History.
Once any prompt is dispatched, its exact native association cannot be replaced.
Loss during setup, configuration or prompt leaves the existing claim unresolved.

The complete canonical text/parts input is validated before configuration or
prompt dispatch. Images/audio require their advertised capability; other binary
files require embeddedContext. HTTPS references use resource_link without local
fetching or path translation. Embedded bytes use content-addressed URNs, not
invented native filenames. Transport support does not certify model understanding.
The shared client uses only generic `conversation.settings` and recorded
`conversation.configure` inputs; its outbox preserves the draft and original
message identity. Controls wait for confirmed output, never optimistic values.

## Ownership and explicit configuration

The component requires a Computer dependency with declared local durable process,
workspace and selective-environment contracts. It borrows that supplier's process
owner; no second supervisor, service, execution store or harness registry exists.
ACP's official `@agentclientprotocol/sdk@1.7.0` owns JSON-RPC and v1 schemas. The
connection adapter owns exclusive pipe access and finite framing/admission bounds.
The SDK's optional v2 interface is not negotiated or used by this profile.

Configuration contains `runtime: {candidate, integrity}`, the unchanged output
of an explicit `inspectRuntime` review; `cwd`, an exact physical directory inside
the machine workspace; `home`, an explicit physical native profile home; and
`seconds`, a 5–300 second turn allowance including setup and permission waits.
No runtime command executes during component construction or passive discovery.
Selection and permission review remain ordinary Components/Installations work.

The harness runs as the host account. Its home, workspace configuration, plugins,
native credentials, provider choice and native tools are part of that explicitly
borrowed scope. An empty ACP MCP list and omitted client filesystem/terminal
capabilities do not sandbox the harness or disable its own tools. Berry does not
read/import native credentials, guess provider keys or delete its native profile.
Only PATH, LANG, LC_ALL, SystemRoot, TEMP, TMP and PATHEXT may be inherited;
HOME/USERPROFILE are explicit configured paths. Host provider keys and execution
injection variables such as NODE_OPTIONS are excluded. This is environment
selection, not filesystem isolation or a guarantee about native subprocesses.

## Continuity and uncertainty

One admitted operation uses one owned ACP v1 connection. The delegated conversation
profile reuses its exact initialized process, native session and captured Tool
catalog across confirmed turns. ACPResource owns at most four idle connections;
they occupy no Tool slot and accept no callbacks without another admitted use.
An idle connection closes after five minutes. Its original finite process deadline
is six hours (or the operation allowance if greater), with at most 128 uses;
insufficient remaining time retires it before accepting another turn. Reopening
loads only confirmed native history and never resends a prompt. The predecessor
non-delegated profiles retain their finite process-per-use behavior. Explicit load
or resume support is required; optional methods are not inferred from runtime names.

The same connection retains its last admitted command advertisement and projects
it into each new use, including an explicit empty replacement. Peers that only
advertise commands during session creation therefore keep their command menu on
later turns without another native process or a separate client command registry.

The resource stores its native association in installation-scoped State/History.
It claims the original call with CAS before launch/load and retains a newly
acknowledged native ID before prompt dispatch. That claim is an external session
ownership fact, not a duplicate Control outcome. Only an observed native terminal
reply, admitted original output and confirmed per-use callback cleanup release it.
An idle connection retains the exact original Computer owner IDs. Host reopening
stops those original owners before loading history. A
lost claim acknowledgement or unfinished native operation leaves the claim pending.
Later calls cannot enter that session, including after reconstruction. If the
release itself was committed before its acknowledgement was lost, reconstruction
keeps that accepted native-continuity fact; it does not invent a Control outcome.
Before release, a reusable connection becomes idle and detaches the completed
use's cancellation signal. A lost acknowledgment or later closure of that old
Port cannot close a new claimant's connection. If release did not commit, the
idle connection remains fenced by the pending State claim and expires normally.
The conversation still blocks on its original unknown Tool outcome. Recovery can
attach and stop the original process; it cannot send another prompt or clear
uncertain continuity. The conversation can offer an explicit fresh native session
inside the same Berry instance. This preserves its messages and the old unresolved
claim; it sends neither the interrupted request nor historical prompts again.

Failed calls retain the failing boundary and a numeric SDK JSON-RPC error code
in Control's existing error cause. A protocol `auth_required` identifies native
sign-in separately from process, output admission and claim-release failures.
SDK error bodies, arbitrary messages and credentials are not copied into this
diagnostic. It neither changes the original outcome nor releases a pending claim.
The optional cause is additive; input, success output, authority, accepted Targets
and native execution behavior remain unchanged.

The native profile must itself be authenticated. Claude Desktop's interactive
Chat/Code interface and the standalone CLI are separate launch surfaces; a working
desktop tab is not a CLI authentication check. Anthropic documents scripting via
the CLI/Agent SDK and an interactive-only Desktop in its
[feature comparison](https://code.claude.com/docs/en/desktop#feature-comparison).
The observed Windows CLI's `claude auth status` and actual Berry invocation qualify
that particular account scope independently of WSL or the Desktop application.

Association IDs identify Berry's retained records, not arbitrary native sessions.
The configured profile and implementation participate in exact binding identity.
Updating the candidate/profile changes that identity; this slice does not promise
native session migration across versions. The grant authorizes the installation's
native scope, not a private per-conversation filesystem or native-session ACL.

Original SDK-decoded updates, initialization and terminal replies stay in the
call Port. Loaded history and setup notifications are inert observations; they
are not republished as fresh responses. This profile accepts valid UTF-8 protocol
text through Computer's decoded output; it does not attest original byte encoding.
Retained native tool/usage reports remain external observations, not Berry Tool
receipts or verified/priced Usage entries. The code composition emits standard
`response.completed` output; shared Conversation needs no protocol-specific code.

## Permissions and bounds

Permission replies resolve only an actual current request on the owning call
Port and exact native session. Only `allow_once`/`reject_once` options are offered;
permanent options cannot widen a saved grant. Stale, foreign and malformed answers
do not authorize anything. Cancellation returns the native cancelled outcome for
a pending permission and permits at most 500 ms for cooperative session shutdown,
then joins Computer cleanup. A cancel notification is not proof of remote stop.

The composition uses the existing one-answer UI publication. It matches the
publication's exact surface/revision before sending a selected native option.
Its question includes the complete bounded native tool-call description; an
operation too large for that UI is refused, not truncated into misleading consent.
While waiting, at most eight ordinary user messages are deferred in the existing
code continuation. An unknown turn blocks further prompts into that native session.
The predecessor text operation still refuses attachments. The
session operation gates them on the peer's prompt capabilities.

There are at most four active turns per resource, one active turn per native
association, one pending permission and 16 permissions per turn. Other limits:
64 KiB text input, 256 KiB protocol frame, 1,024 input lines, 4 MiB observed process output, 1 MiB
Computer retention, 512 admitted events/2 MiB event content, 32 queued emissions,
two-second stdin writes and 1 MiB collected reply text. Event admission follows
the original operation deadline and cancellation, without a separate two-second
storage timer. Late admission remains original History evidence.
The transport applies backpressure between parsed `session/update` notifications:
the next frame waits for the current notification's original admission. Native
bursts therefore cannot fill the queue merely because the SDK dispatches handlers
concurrently. It does not batch, drop or rewrite native observations. Requests
still run independently, so human answers and tool responses cannot deadlock
behind their own pending request. A malformed or unadmitted notification reaches
the same bounded failure path. In the finite profile, after a terminal response the original process
is stopped and its already buffered output is drained before the protocol
consumer closes; final-phase observations never append to the completed answer.
The reusable profile resets its bounded ACP framing allowance at each confirmed
use boundary. Its captured MCP helper retains its original finite allowance and
exact implementation identity. After a turn uses a Berry MCP Tool, the connection
closes with confirmed cleanup; the next use restores confirmed native history
with a fresh scoped endpoint. Turns that do not invoke Berry Tools can reuse the
same native connection. The CAS winner alone may borrow or retire that connection;
a losing claimant cannot close another admitted operation. Idle updates
are bounded inert observations; current settings are revalidated before inference.
The composition needs ordinary concurrency for ACP, read/writes and UI actions;
the integration witness uses four Tool slots. It creates no separate scheduler.

Those are the unchanged predecessor text bounds. The new session operation
accepts at most 32 parts, 64 KiB text and 3 MiB binary input. It permits 6 MiB
protocol frames, 16 MiB total observed output, 8 MiB process retention and event
content, and a 12 MiB call Port. All count, queue, deadline, permission and reply
limits above still apply. Larger outgoing JSON lines cross bounded exclusive
stdin writes with one two-second deadline; native/cross-host Computer envelope
limits are unchanged. Loading a native history that exceeds this finite profile
still refuses; this is not unbounded native transcript loading. Controls allow
32 options and 128 values per selector. Full native metadata remains evidence.

## Passive discovery

`adapters/discovery/executables.ts` performs bounded, passive observation in one host execution scope.
Its trusted caller supplies supported command names and explicit absolute search
directories. It never executes candidates, reads credential files, searches
recursively, imports a module, or downloads an adapter.

Workspace-local entries, relative paths and physical workspace aliases are
excluded. Windows observation accepts local drive-qualified paths, not a
drive-relative path or automatic network-share traversal. Different paths and
symlinks remain distinct candidates. Limits and inaccessible locations are
reported; an incomplete search cannot establish that a runtime is absent.
An inaccessible location makes the search incomplete while preserving positive
observations elsewhere. Missing paths alone are ordinary absence. Profiles,
search scope and the selected candidate are captured through the existing JSON
snapshot owner before asynchronous filesystem work; later caller mutations
cannot change the operation being reviewed.

After selection, `inspectRuntime` revalidates the observation and hashes the
entrypoint bytes through a checked file handle. This is not an attestation of
the dependency tree, a sandbox, a protocol handshake, an installation receipt or
permission to execute. A changed candidate requires a new review.
The observation includes file-change time as well as modification time, identity
and size. These timestamps have filesystem-dependent precision: they are change
observations, not proof against same-tick or privileged replacement. The reviewed
digest covers only bytes actually read; dependency qualification and revalidation
at an eventual launch remain separate obligations.

The authenticated host's `harnesses` channel observes local installations and,
where available, Windows/WSL peers automatically. Its disposable observation is
not another installation inventory. Opening the Agents view starts no candidate
program. The bounded scan refreshes after 60 seconds while observed; partial
failure retains candidates found in other scopes.
`tests/runtime-discovery.test.ts` exercises Linux filesystem boundaries and a
sentinel executable that must never run. It does not qualify Windows discovery,
native authentication, ACP session behavior or reviewed adoption.
The audit's predecessor control also exercises mutation during an asynchronous
scan/review, inaccessible paths and replacement with restored modification time.
See the [research and coverage record](../../docs/PLATFORM_EXTENSION_ARCHITECTURE_REVIEW_2026_10_07.md#10-renewed-platform-audit-and-primary-source-study)
for primary sources, original failures and evidence limits.

The authoritative rollout is [External harnesses](../../docs/EXTERNAL_HARNESSES.md#r13-proposed-implementation-gates).
The optional integration uses the official ACP SDK and existing Computer,
Components, Installations, State/History, Control and client presentation owners.
`tests/acp.test.ts` drives an independent newline-protocol process through actual
durable Computer ownership, then the shipped code composition through actual
Agents, Control, UI permission actions and History reconstruction. It exercises
exact continuation, stale/permanent permission refusal, candidate replacement,
State failure, loss, frame overflow, cancellation and competing turns. Those are
controlled Linux contract observations, not a real provider, native harness,
physical UI, native authentication or packaged Windows acceptance.

## Installed harness adoption

`HarnessProfile` describes one shipped integration: command names, ACP arguments
and, where required, a pinned protocol bridge. `ExecutableSource` owns passive
observation in one OS/account scope. Local and foreign sources share the same
scanner and review contract. To add another supported runtime, extend its profile;
do not add vendor branches to Agents, Conversation or machine admission.

Codex uses `@agentclientprotocol/codex-acp@2.1.1`; Claude Code uses
`@agentclientprotocol/claude-agent-acp@0.88.0`. The distribution build installs
their locked dependency tree. Each receives the exact reviewed native executable;
there is no runtime package installation or bundled-CLI fallback. OpenCode and
Gemini profiles use their native ACP command. Only Codex's upstream Windows
launcher supports `.cmd` in this slice; other Windows profiles require native
`.exe` entrypoints. Unix version-manager directories are inspected with finite
bounds, without loading shell startup files. Discovery is not an exhaustive disk
search and does not qualify every installation layout.

The Claude release has a reviewed build correction in `bridges/release.ts`.
Upstream launches background `claude auth status --json` at initialize and before
each prompt. The native command can start token refresh and exit before saving
its result. The correction removes those two probes; the actual native session
owns authentication and still reports its account through the SDK. Berry does
not copy native credentials, delete refresh locks or implement native refresh.
Run `npm run acp:build` after installing the bridge dependencies. Desktop runtime
builds apply the same source-hash checked correction. Its directory and bridge
identity differ from upstream; the original exact distribution remains available
to retained selections until an ordinary connection review. Codex's identity is
unchanged. No runtime patching, prototype override or package installation occurs.

Conversation version 9 exposes the authored `call_tool` routine over the existing
scoped MCP connection. It loads an already granted Tool's exact Native interface,
then calls it through ordinary Control when explicit JSON arguments are supplied.
This supports configured OAuth services without handing their credentials to the
native process or creating a second provider connection. The component retains
provider authentication, catalog and connection ownership. ACP session access,
upstream OAuth readiness and the preparation's operation grants stay separate.
There are no vendor branches in Conversation or the MCP projection.

Add/Manage access reviews offer current Tools under the saved machine ceiling.
Selected access is part of the same reviewed Installations transaction; neither
service login nor discovery grants it. Revocation or a changed review refuses
before selection. Existing conversations keep their original exact preparations;
new conversations use the explicitly reviewed access. The native host-account
permissions of the external executable remain a separate boundary.

`tests/oauth.test.ts` exercises two ACP conversations sharing one configured
OAuth service, one refused preparation, one rotating refresh, provider disconnect,
ordinary nested Control calls and absence of credentials in native/History output.
`tests/acp-bridge-release.test.ts` uses unchanged upstream as a positive control
for the removed native probes. These controlled checks do not certify every
provider's optional MCP capabilities or native credential implementation.

Review rehashes the selected entrypoint, captures its working/account scope and
shows native access. Add combines the existing Components, MachinePermissions
and Installations proposals in one State/History transaction. Until the next
host opening, the ordinary installation remains pending. On the local desktop,
`Add and open` confirms the reviewed selection, reopens the machine and carries
the selected agent destination into the shared Conversation in one user action.
The review explains the restart before confirmation. An interrupted activation
keeps the ordinary pending selection and its explicit apply action; it never
repeats an uncertain Add or asks for another native provider key. Removing that selection leaves native software, account,
sessions and retained Berry conversations intact.

For another OS scope, optional `berry/host-computer@1` supplies ProcessResource.
Its shipped helper uses the same native LocalComputerResource/ProcessOwners.
Transport loss never proves process termination. Native owners keep their finite
deadline and can be attached/stopped without relaunching accepted work.

Native process journals stay on the native private filesystem. The original
scope address is durably retained under `<machine state>.host-processes` before
any process launch; this contains no transcript, credential or process status.
It survives component removal so Reset can ask the original ProcessOwners to
validate completion and erase its evidence. A changed principal/location,
unavailable host or unconfirmed process blocks erasure. WSL's default DrvFS
permission translation cannot substitute for Linux private-directory semantics.
See [Microsoft's filesystem contract](https://learn.microsoft.com/en-us/windows/wsl/file-permissions).

`tests/harness-discovery.test.ts` checks inert discovery/review, atomic Add,
changed-review refusal and ordinary continuation with an independent ACP peer.
`tests/host-computer.test.ts` checks native transport loss and bounded capacity;
`tests/host-cross-scope.test.ts` runs Windows-to-WSL ownership and reset refusal.
`evals/scenarios/harness-native.ts` explicitly borrows only the selected runtime's
native profile for two real text turns across an isolated Berry restart. Codex
and Claude Max passed that Linux witness; earlier expired-login and obsolete-key
failures remain recorded. `evals/scenarios/harness-discovery.ts` is the independent
packaged Windows Add/open/continuation journey. These are narrow protocol and
account witnesses, not broad native tool safety, task quality or billing audits.

Adding a harness expands the selected host permission ceiling. Existing agents
retain their exact Hosting, process-driver and Communication delegations through
ordinary Content/History constructor evidence and complete Target matching.
The existing Services owner resolves retained driver versions without selecting
them for new work or broadening their recipient access. A removed grant refuses
restoration. The version 2 Windows journey begins with the pinned predecessor,
reproduces unavailable original agents after Add, and qualifies candidate adoption
before adding the second harness and checking both conversations across restart.

Revision 5 adds `.operate`; all four preceding bindings remain exact. Add at that
revision used this reviewed capability. Negotiation enables text files only when the
selected Computer supplies `berry.workspace.text/1`, and terminals only with
`berry.process.ordered-output/1`. Both local and cross-host Computer use their
existing Workspace and durable ProcessOwners. No native callback selects a
different host or grants unrestricted Berry Tool dispatch.

File replacement requires a whole-file version observed in this original use;
concurrent modification and an unread existing file refuse. Reads use one-based
line windows, preserve UTF-8/line endings and return at most 128 KiB. Terminals
have four concurrent handles and eight launches per use, a 128 KiB maximum
UTF-8 output tail and the original finite process deadline. Wait cancellation
does not repeat or implicitly kill the command; kill retains output, release
invalidates the handle, and ending the original use stops and joins all owners.
The native account remains a host account, not an OS sandbox. Command arguments
and bounded output are retained; environment values are withheld from the callback
observation. Generic Activity reports project the original file/command events.

`tests/host-computer.test.ts` also checks the shipped host protocol's text CAS,
path refusal and ordered output cursor after reconstruction. Independent ACP
controls cover line windows, conflict, foreign/released handles, Unicode tails,
kill/release and native loss without a delayed side effect or prompt replay.

Revision 6 adds `.delegate`. New Add uses this binding; the five prior bindings
remain available with their accepted identities. The conversation's `catalog:
true` asks Native for copies of its captured Tool definitions. It excludes its
transport and human-control helpers from the offered MCP catalog. Additional
Tools must be declared in that composition's frontmatter and prepared under its
ordinary saved grants. An empty catalog opens no MCP server. Discovery does not
automatically expose account management or every installed component.

The scoped MCP helper runs under the original Computer on the native host. It
has one private loopback endpoint, a random per-use bearer, 32 definitions, four
pending callbacks, 64 calls, bounded IO and the original finite process lifetime.
HTTP is negotiated; a stdio adapter supports the mandatory ACP transport without
cross-host localhost assumptions. The helper has no Berry administrator token,
binding registry or Tool implementation. Protocol requests travel through the
original child Port. The parent invokes only its captured Tool functions, retains
the actual Control call ID/outcome and returns the correlated result. Native
cancellation addresses only that original child. Duplicate native request IDs
refuse; unknown effects stop the native use and block continuation. Submission
to the helper is not proof of remote consumption and is never retried.

The generic MCP transport lives in `adapters/mcp`; ACP owns its association and
protocol requests. Existing Computer owns process cleanup, Native owns captured
interfaces, Control owns effects/accounting, and History owns original evidence.
Private endpoint credentials are not published in normal Port observations.
No global MCP configuration file is written. This is isolation of Berry authority
between supported native processes, not an OS sandbox against another process
running under the same host account.

Controlled tests cover actual Control success/failure/unknown outcomes, two
simultaneous conversations with different catalogs in one workspace, foreign
bearers/origins, duplicate requests, cancellation, HTTP/stdio and joined cleanup.
Real installed-harness configuration sharing, cross-host delivery and upgrade
acceptance remain separate qualification gates.

### Embedded text interoperability

The client and admission path use the original MIME type to distinguish text
files from opaque bytes. UTF-8 text uses ACP's text resource variant, preserving
Unicode, BOM and line endings; invalid encoding refuses the whole prompt. Image
and audio blocks still require their separately negotiated capabilities. Content
identity continues to derive from the original admitted MIME type and bytes.

The pinned Claude bridge advertises embedded context but ignores blob resources.
Its concrete runtime profile therefore narrows embedded resources to text. The
common Conversation convention projects `text-file` attachment support; the
shared client has no Claude/ACP branch. An older or other client submitting a
binary document receives an explicit refusal before inference. This correction
does not change native sign-in, grants, retained content or prior call evidence.
Native tools may independently read documents in their own authorized workspace.

### File delivery

Revision 8 adds `.converse`; discovery selects it with conversation version 7.
All six preceding Tools retain their exact descriptors and behavior. Component
selection migration adds no grants; adopting file delivery uses ordinary reviewed
agent update. Existing conversations retain their accepted preparations.

This profile accepts up to 100 MiB of files per message. Negotiated inline text,
images and audio keep their native ACP blocks. Binary documents and retained
Content file references are streamed to absent paths under the supplied machine
workspace's `.berry-attachments` directory. Unsupported inline media uses this
same file path. Content is read only through the original call's scoped operands;
the manifest must match the submitted size, MIME type and filename. Workspace
verifies the complete digest before publication. The original filename is display
metadata and cannot select a filesystem path. An interrupted publication does not
dispatch the prompt or repeat the original write.

The reviewed host's existing path access resolves Windows/WSL shared files into
the native execution scope; local Linux/macOS/Windows use their local paths. ACP
receives `resource_link` plus the actual native path, never an opaque binary
base64 string substituted as text. The native harness reads the file with its
own tools and permissions. Accepted attachment types describe delivery, not a
guarantee that a particular model/tool can interpret every format. External URLs
remain references and are never fetched during attachment publication.
This follows ACP v1's [resource-link contract](https://agentclientprotocol.com/protocol/v1/content#resource-link),
which requires the referenced resource to be accessible to the agent. An
unmapped Berry Content address alone does not satisfy that requirement.

Native tool reports can repeat attached bytes in opaque metadata and raw output.
For this profile, large reports retain their complete decoded JSON as a chunked
Content file; the Port carries that reference and the bounded semantic fields.
Opaque fields above 32 KiB are omitted only from this explicitly referenced
projection; semantic fields still use the existing event allowance and are never
silently truncated. The native wire profile allows a 16 MiB frame and 32 MiB per turn;
the ordinary 8 MiB event allowance and 12 MiB Port remain unchanged. Wire bounds
are distinct from the 100 MiB attachment-input allowance: a harness's file-reading
tools still impose their own format, rendering and response-size limits.

Original bytes remain in Content/History. Workspace copies remain available to
the conversation across process and client restarts and are erased with ordinary
workspace Reset. There is no separate attachment inventory or session database.
Tests in `tests/acp-attachments.test.ts` and the independent ACP peer cover exact
bytes, scoped references, corruption, cancellation, safe filenames and reopening.
`evals/scenarios/harness-attachments.ts` separately requires real PDF reading and
a binary digest through the packaged client; code support alone is not a passing
native or cross-host qualification.

The local 2026-10-10 attachment candidate `01f5a78570cbf3fc5cb168691dbe6c7c1564d576c878e30f8bc88899d5712b4c`
passed isolated packaged Windows journeys for Codex in WSL, Claude in WSL and
Claude in Windows. Each journey picked a small PDF, a 4 MiB PDF and a binary file
through the actual composer, checked previously undisclosed document markers and
the binary SHA-256, verified exported bytes, then reopened without another prompt.
The complete feeds were read. Missing native PDF command/rendering dependencies
remain visible as original failed tool attempts before the harness's successful
fallback; this is not qualification of arbitrary PDF extraction or every format.

Both typechecks, the 504-file architecture check and 106 focused checks passed.
The exact renderer also passed the complete controlled browser journey, including
bounded permission details, forms, catalog UI and retained answers. Earlier runs
retain a missing browser mount, an older unbounded renderer and JavaScript worker
deadline failures. A deadline coincided with a 0.25-CPU aggregate host allowance;
the later pass does not prove the deadline's root cause repaired. The earlier
full suite had 1,892 passes, fifteen failures and twelve skips; fourteen nested
snapshot setup failures passed after removing a generated manifest from the
test checkout, while the separate Assistant recovery mismatch remains recorded.
These focused results do not make that full run green. Exact trials, thermal
observations and delivery status belong to
`artifacts/acp-attachments-2026-10-10/qualification.json`.

This artifact was differentially delivered to `C:\Berry`, preserving all 208
preceding current Targets, 28 models, settings, secret references and four
conversations. The installed Claude selection then adopted conversation version
7 through ordinary reviewed update, adding only its `.converse` host grant.
The explicit ceiling changes nineteen current delegation identities; all eight
original preparations retain their exact accepted Targets and permissions.
The delivery workload was thermally cancelled after installation and adoption,
before its final readback. No mutation was repeated. A subsequent read-only
verification confirmed retained preparations, conversations, native configuration,
account and every original Usage event. Original cancellation and exact stale
lease cleanup remain evidence; they are not rewritten as a successful workload.

### Session notifications after a response

ACP session notifications are not restricted to active prompt turns. Updates
received for the original session after its response retain `phase: finished`;
they do not append to the confirmed answer or authorize file, terminal, Tool or
permission callbacks. Settings are projected after transport cleanup and retained
notification admission. A foreign session remains a protocol failure, with its
original refused notification recorded. Cleanup and incomplete observation still
keep continuity unconfirmed; no prompt is repeated to repair them.

### Reviewed runtime updates and interrupted conversations

Discovery compares the saved candidate and bridge with passive host observations.
`Review update` verifies the new entrypoint and retains the original native home,
workspace, host, installed-agent identity, behavioral package and permission ceiling.
Components and Installations accept the reviewed selection in one existing State
transaction. Reopening prepares new conversations with that selection; accepted
instances retain their original Targets and histories. This is not an automatic
migration of native session formats. A stale review or revoked grant refuses.

Directory and runtime verification precede the durable session claim. A failure
at this read-only boundary returns `acp_setup_refused`; no process or prompt was
opened, and an earlier confirmed association remains usable after its connection
is repaired. An uncertain claim acknowledgement, native opening or prompt keeps
the existing conservative continuity rules. No automatic retry is requested.

The shipped composition projects these outcomes through common
`conversation.settings.recovery` values. `agent-settings` offers connection review;
`restart-session` disables sending into the interrupted native session and offers
an explicit fresh native session inside the same Berry conversation. The older
`new-conversation` value remains readable for accepted predecessor programs. Neither action
replays the previous message or imports native account credentials. Previously
accepted behavioral packages retain their original source until an ordinary
reviewed package update; editing this bundle cannot rewrite those instances.

### Separate startup, work and human allowances

Revision 7 accepts either the exact predecessor `seconds` profile or explicit
`timeouts: {setup, work, human}` in seconds. They are mutually exclusive. New
discovered-agent adoption uses 60 seconds of setup, 1,800 seconds of native work
and 900 seconds total for human interactions. Existing selections retain their
original configuration, Targets and grants, including their earlier finite bound.
Only the six complete predecessor package descriptors migrate automatically.
Changing a saved allowance requires ordinary component review.

The opened ACP use measures elapsed phase time with a monotonic clock. Native
session creation, restoration and configuration consume setup; an admitted prompt
consumes work. Explicit permission, elicitation and terminal-login interactions
consume one cumulative human budget. Returning from a question resumes the
remaining earlier budget. Repeated questions cannot renew it. For finite profiles,
Computer retains the finite sum as its process wall-clock ceiling. The delegated
profile uses the bounded connection lifetime described above; each use still has
its original independent allowance. Control's caller deadline
can end the use earlier. Cancellation, bounded cleanup and unknown-effect rules
remain unchanged. No restart or timed-out prompt is retried.

Longer time does not enlarge byte, frame, event, callback or Port allowances.
These independent limits may end a verbose operation before its time budget;
partial original output remains retained. Reusable idle connections authorize no
work and expire within five minutes. This remains bounded foreground work.
