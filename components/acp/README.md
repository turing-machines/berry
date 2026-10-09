# ACP local text integration

`berry/acp@1` is an optional configured component, not a default installation.
`berry/acp-conversation@1` supplies an ordinary deterministic code Conversation.
It uses the existing `acp.prompt`, `read_call`, `send_call`, `cancel_call` and
`request_user_input` grants. The bundled composition selects installation `acp`;
another installation needs an explicitly captured composition with its exact
binding name, not an alias or a vendor branch in the shared client.

This is a bounded text integration. `berry/harness@1` adds reviewed adoption of
installed runtimes through the ordinary Agents screen. The native account remains
owned by that runtime; Berry neither imports its login nor supplies ambient API
keys. Attachment transport, real OpenCode/Gemini qualification and same-session
terminal presentation remain separate H2/H3 gates.

The shipped conversation now projects retained text chunks, plans, tool reports,
before/after file content and available slash commands into the common client.
This is protocol-driven presentation, independent of native runtime brands.
The ACP operation and its accepted identity are unchanged by that projection.
Existing captured conversations retain their original composition; new bundle
content is selected through normal installation/update semantics. Full session
configuration, attachments, client callbacks and native authentication UI are
not implied by the richer output. See the [conversation contract](../../bundles/acp/README.md).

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

One admitted prompt opens one finite owned process, negotiates ACP v1, creates
or loads the exact native session and sends one text prompt. Explicit load or
resume support is required. Optional method support is never inferred from a
runtime name. Idle conversations hold no process or Tool slot.

The resource stores its native association in installation-scoped State/History.
It claims the original call with CAS before launch/load and retains a newly
acknowledged native ID before prompt dispatch. That claim is an external session
ownership fact, not a duplicate Control outcome. Only an observed native terminal
reply, admitted original output and confirmed process cleanup release it. A
lost claim acknowledgement or unfinished native operation leaves the claim pending.
Later calls cannot enter that session, including after reconstruction. If the
release itself was committed before its acknowledgement was lost, reconstruction
keeps that accepted native-continuity fact; it does not invent a Control outcome.
The conversation still blocks on its original unknown Tool outcome. Recovery can
attach and stop the original process; it cannot send another prompt or clear
uncertain continuity. There is no automatic migration, retry, fallback or repair.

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
code continuation. An unknown turn blocks further native prompts in this
conversation. Attachments are explicitly refused without sending a text fallback.

There are at most four active turns per resource, one active turn per native
association, one pending permission and 16 permissions per turn. Other limits:
64 KiB text input, 256 KiB protocol frame, 1,024 input lines, 4 MiB observed process output, 1 MiB
Computer retention, 512 admitted events/2 MiB event content, 32 queued emissions,
two-second IO/admission waits and 1 MiB collected reply text. Storage pressure
closes the original connection; late admission remains original History evidence.
The composition needs ordinary concurrency for ACP, read/writes and UI actions;
the integration witness uses four Tool slots. It creates no separate scheduler.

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
