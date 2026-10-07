# ACP local text integration

`berry/acp@1` is an optional configured component, not a default installation.
`berry/acp-conversation@1` supplies an ordinary deterministic code Conversation.
It uses the existing `acp.prompt`, `read_call`, `send_call`, `cancel_call` and
`request_user_input` grants. The bundled composition selects installation `acp`;
another installation needs an explicitly captured composition with its exact
binding name, not an alias or a vendor branch in the shared client.

This is a bounded text foundation. Discovery-to-Add UX, attachment transport,
real OpenCode/Gemini qualification, Windows packaging and terminal presentation
remain the existing H1/H2/H3 gates. Do not equate the controlled protocol witness
with a qualified third-party runtime or a finished installation flow.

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

`discovery.ts` performs bounded, passive observation in one host execution scope.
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

The detector is an internal first step of H1. It is not a default scanner or
connected to an automatic installer yet.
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
