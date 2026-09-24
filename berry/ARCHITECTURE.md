# Berry architecture

This file is the implementation contract. The core is rebuilt from these laws,
not from former APIs or their names.

Names follow the entity's role. A source definition compiles to a
`ContextDescriptor`; its body supplies system instructions, and its dependency
closure is a descriptor graph. A compiled `Context` is the model's current view.
A Berry session is an independent computation identified by `sessid`; a frame
is a child invocation within that session. Programs, executables and processes
refer to software running on the attached Computer or infrastructure host.
`ProcessAttachment` reads and controls one such process; it is not a Berry session.
Provider, browser and account sessions retain their qualified protocol names.

## 1. Machine boundary

Runtime updates are host lifecycle, never Processor atoms or model tools.
Composition checks the stored runtime format before boot can mutate a machine.
Compatibility inspection reads graph closure and execution lines without running
models or installing tools. Participating writers establish their format requirement
before writes; checkpoints preserve that requirement. Unsupported formats fail
without resetting history. This guard cannot make older, nonparticipating binaries
safe downgrade targets.
Storage requirement 2 adds descriptor contracts. Requirement 3 adds attributed
input and background delivery. Requirement 4 retains host obligations whose clock
and admission older runtimes cannot execute. This reader accepts requirements 1–3;
writer admission upgrades the requirement before writes. Earlier participating
writers must refuse history whose background input they cannot interpret.
Read-only inspection never upgrades or rewrites the graph.

Update preparation is shared by local and hosted Composition. It refuses active
calls, generations, Computer processes and unsettled executable work. Once ready,
World closes admission synchronously without cancelling work or creating another
input queue. The host must confirm the old writer stopped before installation;
failed or cancelled preparation releases admission. Desktop delegates downloading
and installation to its vendor updater, disables installation on ordinary quit,
and requires explicit restart intent. Window hiding never authorizes an update.
User state lives outside distribution files; updating is never a reset or logout.
User downloads transport the existing `MachineCheckpoint` with vendor node-tar.
Archive paths contain only its manifest and numbered payload files; user paths
and links remain hashed manifest values. Hosts own stopped-writer admission,
private staging and download expiry. Archiving introduces no second graph format.
User exports omit the host-selected browser identity directory without changing
operator recovery checkpoints. Desktop exports use the same preparation barrier,
confirm runtime stop, and restart it after success or failure. Temporary copies
stay in private host storage; downloads never embed service configuration.
Physical disk retirement is an explicit storage-adapter operation, separate from
detach. It records an irreversible identity tombstone before removing bytes,
requires released mounts and locks, and refuses future preparation of that ID.

Glass owns unsent content and view state, outside the machine graph.
The human account boundary owns support requests, notification preferences and
optional product analytics. Reports attach selected text only after explicit
consent; reporting never grants support a machine capability. Product events
contain allowlisted actions and platform labels, never graph content. Client
events cannot establish payment or entitlement authority.
A single file selection is validated before reading: at most eight attachments, eight MiB
per file and sixteen MiB per draft. Unknown sizes require recovery instead of an
unbounded read. Platform readers enforce the per-file bound; files are read in
sequence and a failed batch never publishes partial attachments. Reset or disposal
discards an in-flight selection, picker resources are released, and sending waits
for selection to settle. Failures remain visible in the composer on every platform.
A single workspace presentation owner persists draft text and attachment bytes, addressed
dock selection and per-session scroll anchors under the stable machine identity.
Generation changes discard that record; runtime port changes do not. Restoring a
viewer resolves its graph references through the current transport, never a saved
loopback URL. Storage adapters use IndexedDB on Web/Desktop and the application
document directory on native clients. A failed save stays visible and prevents
update readiness rather than silently treating unsent content as a disposable cache.
Bare World transports without a host identity remain usable with volatile view
state; Glass never invents a persistent machine identity from their URL, and they
cannot acknowledge restoration readiness for an installer.
Before an installer can stop the writer, the exact application frame acknowledges
its saved presentation and fences editing. File selection and pending send
acknowledgements defer this barrier. Cancellation releases both owners; a timed-out,
replaced or crashed renderer cannot authorize installation with a late reply.

Candidate inspection uses the reader shipped inside the downloaded release,
not the installed reader. Desktop delegates package delivery to electron-updater;
its package adapter checks the delivered checksum, extracts into separate staging,
and verifies release/platform identity. Windows accepts only full NSIS payloads;
macOS verifies the installed application's designated signing requirement before
running code from the extracted ZIP. A pinned vendor 7-Zip handles archive formats;
the machine knows none of them. The common `berry-machine/probe` entrypoint reads
the standing graph without booting Composition. Hosts execute it with Node's
filesystem permission boundary, no write grant, no inherited service credentials,
a cancellation signal and a wall limit. Its receipt must match the prepared head.
An incompatible reader or interrupted probe releases admission and keeps the old
writer. The installer checksum is checked again before activation. FileHead reads
are side-effect free; only compareExchange creates its physical directory.

Cloud rollout policy consumes these same public preparation and probe boundaries.
It cannot infer readiness from client disconnection or replace the graph reader
with a SQL-schema comparison. A host confirms all former writers stopped before
candidate inspection and release activation; rollback must pass that same reader
compatibility gate against the state that actually remains.

Supporting services have explicit per-service connections: Berry Cloud, a
self-hosted endpoint, or an external provider with the operator's own key (BYOK).
This is a composition boundary, never a Memory or Processor atom. Machine
placement does not select service placement. Product installations default every
service to Berry Cloud and present no routing choices during ordinary sign-in.
Advanced host configuration may override individual services or model entries;
changing embeddings cannot reroute search or inference. A Cloud-bound service
receives only a scoped account credential; provider keys stay behind that boundary.
Self-hosting does not require a provider key; BYOK does not imply local hosting.
Catalog destinations and connection authority are validated before boot, and
unavailable capabilities never fall back to another route or ambient keys.
Each service retains its typed protocol. Request/live models, search and embeddings
use shared selection rules; acoustic features join them through a typed service
port, and future ASR/TTS adapters must join those same rules.
Public HTTP reads and local computation do not acquire paid-service authority.

Audio inference is a supporting Cloud service, independent of machine placement.
Clients own capture, playback and device echo cancellation; neither clients nor
machine executors load acoustic model weights. Cloud owns account admission,
allowance and owner-voice profile authority. A private acoustic worker receives
bounded PCM and an internal service credential, never an account database or
machine head. Shared model weights do not imply shared recurrent state. Native
inference retains its capacity until actual settlement, including disconnected
callers. Failure is unavailable evidence, never silence or a non-owner decision.
The first unary acoustic port accepts at most fifteen seconds of mono 16 kHz
PCM16 and returns speech ranges and normalized speaker vectors on the original
sample clock. Its model identity includes weights and preprocessing. Independent
utterance requests do not promise streaming state or cross-request continuity.
Cloud service routing reuses the existing admission and monetary journal;
owner labels remain observations, never authentication or permission to execute.
Cloud stores one versioned owner profile per account: a bank of exemplars, each
tagged with the device it was captured on (desktop, phone, web). Human account
authority alone may enroll, replace or delete it; machine installation authority
may ask for a decision. Enrollment derives vectors from 10–15 s of bounded PCM
through the trusted worker, each speech part its own exemplar, asks only for
enough speech (the person records alone, so every part is theirs), and requires
the observed profile revision. Profile publication and
its paid receipt share one SQL transaction. Deletion advances a tombstone
revision under the same account lock, fencing late enrollment and stale
recognition replay across Cloud replicas. The worker embeds a speech span up to
8 s whole and longer ones in equal parts of at most 6 s, never a part under 1 s
alone. Recognition takes each part's best cosine against the bank, weights the
parts by duration, and turns that similarity and the utterance's length into a
probability by a logistic calibration fitted per acoustic model
(cloud/audio/calibrate.py) and bound to its exact identity; no evidence is
unknown, never a guess. A stream judges each utterance by its own sound, never by
a belief carried from the one before; the owner's long, sure utterances that no
other voice came within ten seconds of refine the profile at the stream's end
under the same revision, per device, the newest twenty beside every enrolled
exemplar. While the computer plays a call, the machine moves the microphone's
belief toward the owner in log-odds and keeps the move beside the evidence.
Enrollment, identification and refinement receipts contain metadata or
decisions, not voice vectors or PCM. Derived profile vectors participate in
account export and erasure.
A speech stream is a machine-authority WebSocket into Cloud. The acoustic
worker segments it with per-stream recurrent state that ends with the socket;
Cloud retains no audio and turns each settled utterance into the same paid
transcription and identification operations as the unary routes, under a key
derived from the stream's operation and the utterance's sequence, so receipts,
admission and replay are one law for both. Text is final when it arrives, in
sequence order on the stream's sample clock; speech the stream could not serve
is a gap with its reason, never silence or an unknown owner; an account that
can no longer pay, revoked authority or the caller's duration end the stream
with its code. Calls stay on the native live models: one realtime model hears
and speaks, and the stream is never composed into a call. The stream serves
passive recording admission, independent transcription and owner evidence;
Glass enrolls the person's voice under their own account session in the
account's Voice section: a bounded microphone sample kept only in memory, posted
under the profile revision read with its own operation key, judged by Cloud
alone. Client streaming grants for the recorder device are the subsequent stage
described in `cloud/docs/audio.md`.

The host samples UTC time as ordinary observation evidence independently of
the scheduler's monotonic clock. Time-sensitive work uses that observation,
not a date guessed from model training. Machine-authored maintenance results
retain ordinary graph semantics. When only automatic compaction has settled
after an answer, the scheduler completes with that standing answer without a
new Model generation. New input or model-requested results retain normal resumption.
A completed summary may move a returned computation's window without executing
another generation; window movement leaves its completion state unchanged.
Shell offers public search and page retrieval directly when the selected service
authority connects them. Persisted descriptors remain immutable; connecting a
previously unavailable tool does not rewrite a selected context descriptor.

Berry crosses these boundaries:

```text
source --compile--> RelocatableGraph --link(Memory)--> root ContextDescriptor
Memory + root --exportBundle--> Bundle
Bundle --import--> Memory + root
Memory + Bundle + HeadStorage --Machine.start--> computation
Memory + head --Processor.compile--> Context
Context + Model --generate--> Generation
head --Processor.state--> terminal | waiting | ready(Compiled), each with open children and tools
ready(Compiled) + Generation --Processor.step--> head
Tool invocation + handler --Machine--> result Address
```

Compilation and linking remain outside Processor execution. First start applies
them before Machine start; a running machine may request the same transformation
through a connected handler. The Processor never reads source, resolves a source
symbol, parses a path, discovers an entry file, or applies a source convention.
The same Bundle is independent of the Model that later executes it.

`seed/`, file names, directories, frontmatter, manifests, namespaces, tool
declarations, and entry-file conventions are possible source-language layers.
None of them is a Memory or Processor concept.

The boot source reader collects Markdown definitions from one `seed/` library.
The source parser canonicalizes CRLF to LF before parsing definitions and their
bodies, so platform checkout conventions cannot change the compiled graph.
On every runtime start Composition compiles the installed shell and validates its
bindings. A fresh machine starts at that descriptor; an existing machine records
a context selection only when its selected descriptor differs. Updating the
installed source therefore updates instructions and direct tools without resetting
history, files, session identity or the message window. There is no second mutable
instruction registry: the graph records the selected version. Earlier heads and
already admitted invocations retain their exact descriptors. Source ownership is
Composition policy; a bare Machine restores its recorded context unchanged.
Composition selects each entrypoint's source dependency closure using the
compiler's own traversal, then compiles that closed definition graph. Shell and voice
have the same source format, loader, compiler and distribution. Adjacent TypeScript
programs, their HTML assets and their compiled JavaScript distribution are installed Computer software, executed as ordinary processes rather
than descriptor bodies. They have no machine-layer imports or graph authority.
Their dependencies are installation dependencies pinned by the lockfile, and
composition supplies their installed paths explicitly in the Computer environment.

Hosted integrations consume the versioned `berry-machine` package through
`public.ts`; package exports do not expose internal module subpaths. Its emitted
JavaScript, declarations and installed seed/catalog assets form one distribution.
The additional `berry-machine/probe` export is an executable host entrypoint, not
an import of machine internals. Public machine code never imports a private hosted composition.

Composition receives an explicit environment and optional model/catalog/Computer
dependencies. It never discovers or loads a host `.env`; CLI entrypoints own that
choice. Each composition owns one durable machine's lifecycle and directories.

MachineHost is the public lifecycle for one machine endpoint. It composes the
same Composition and BerryServer with an explicitly supplied access policy.
Connection accounting, idle parking, update admission and cleanup are not private
Cloud behavior. Host closure fences late authorization before releasing the
runtime; its `closed` receipt settles only after both transport and runtime
cleanup. A failed cleanup is evidence of uncertainty, never permission to mount
another writer. Cloud supplies its isolated Computer, placement and access policy.

RuntimePool owns a bounded set of MachineHosts in one trusted physical executor.
Resident slots include mounts in progress and failed teardown. Startup has its
own bound; overflow is refused before construction rather than hidden in an
unbounded queue. Each host retains independent graph, workspace, services,
cancellation and reset. Native file adapters share one explicit FileIo allocator;
one RuntimeUsage sampler observes the executor, not a copy of RSS per machine.
Supplied Computer/Files pairs remain in their own namespaces and carry their own
physical resource admission. The pool checks overlapping canonical state paths
and local resource paths, including aliases through existing symlink ancestors.
Remote workspace spellings alone do not imply a shared physical directory.

Pool mount authority is host-supplied: in-process path exclusion does not replace
an OS writer lock or a placement fence. A composed WriterLocks adapter acquires
each mount's physical lock before construction; successful host cleanup releases
it before returning capacity. Failed or uncertain cleanup retains ownership.
LinuxWriterLocks uses the OS flock on an inherited open file description, held
by Node after the acquisition helper exits. Reset preserves the locked inode;
unlinking or replacing a live lock file would permit a second writer. Process
death releases the OS handle without stale-PID recovery. This Linux adapter does
not replace Desktop's platform-specific lifecycle owner.

RuntimeChannel is the shared bounded control transport. Each request and reply
names the machine, placement revision, mount incarnation and request identity.
Retired routes cannot be rebound; late replies cannot reach a replacement.
Pending requests, active handlers, messages, buffered bytes and waits are bounded.
Cancellation signals the handler but retains its slot until actual settlement.
No uncertain lifecycle operation is automatically replayed. Closing the channel
cancels its owners; Cloud terminates a child that loses control connectivity.
Transport errors alone never confirm that an existing OS writer has exited.

RuntimeExecutor owns one trusted child process and its control channel; a
RuntimeExecutorServer inside that child hosts a bounded RuntimePool and answers
mount, unmount and sample requests over the same channel. Each RuntimeMount is a
scoped owner of one machine in that process: its closure is a confirmed unmount
or the physical exit of the executor, never a disconnected channel or an expired
request. An unmount whose cleanup fails or cannot be acknowledged contains the
whole executor before any owner observes closure, so a slot is never returned
while a process that may still write survives. Slots include admitted startup;
closing an admitted mount joins its cancellation without stopping a sibling.
Successful unmount removes the parent's exit subscription immediately; old
mounts must not be retained by an unresolved executor-exit promise. Child heap
and descriptors are measured separately from parent control-object retention.
Cohort size, executor count and placement remain host policy; Cloud composes them
above this adapter and selects a bounded cohort from measurements. A returned
MachineHost handle cannot be reused after close. Mounting the same machine again
restores its durable selection; closing the pool joins admitted startup and
cannot publish a late mount receipt.

Full machine reset belongs to this shared composition, equally for local and hosted
machines. It fences transport admission, closes the old World, stops owned work
and browser sessions, erases the Computer's workspace and temporary state through
its lifecycle port, and replaces graph, head, journals and runtime diagnostics with
a freshly seeded generation. It never deletes account identity, credentials or
subscription authority. Browser profiles and their site authorizations are user
identity state: reset closes pages and clears work/UI state, but preserves native
cookies, local storage and other profile data. Native adapters own their physical
profile directories and exclusive leases; temporary browser profiles remain
disposable when no persistent profile root is composed.
A durable reset intent prevents opening partially erased
state after a crash; recovery repeats the same reset before admitting clients.
`POST /reset` confirms the observed generation. Stale confirmations cannot erase a
newer generation, and requests whose bodies span a reset cannot mutate it. Within
each generation Memory remains append-only. Glass observes the durable generation
and discards its draft, attachment/viewer state and presentation preferences when
that generation changes, including after reconnection. Platform adapters only own
physical cleanup (host files/processes and container resources).

Transport access is a host-supplied policy over HTTP requests and WebSocket
upgrades, before route resolution or side effects. Graph addresses, CORS and
browser session paths do not replace that policy. Policy failure is closed;
admission has a bounded wait. An admitted socket lives only while its access
grant does. Anonymous standalone mode is loopback-only. Access grant observers
are released when the response or socket closes, including
admission that completes after cancellation. Account sessions, tenant
membership, subscriptions and monetary grants remain outside the machine.

Desktop, hosted web, Android and iOS use the same Glass application in `clients/app`.
Consumer-facing Glass calls the assistant an agent. Runtime configuration and
diagnostics (endpoint, model selection, graph head, compiled context and tool
inventory) are not Glass settings or dock pages. They remain host/operator
interfaces. Glass retains account usage, appearance, notifications and explicit
agent reset/resume actions; the underlying Machine and wire names do not change.
Mobile connects to the build's fixed HTTPS account origin and the same hosted
machine as web; it never creates an installation or owns a local runtime. Native
transport supplies the account's vendor-managed SecureStore session to that origin
only. Better Auth's Expo adapter owns OAuth callbacks and session persistence.
Platform components adapt pixels, touch, file sharing and sanitized Markdown;
account, profile, conversation and machine wire semantics remain shared. A mobile
screen loads the trusted Glass screen container using a single-use session handoff;
generated content stays inside the existing screen sandbox without account authority.
Backgrounding releases native live viewers and foregrounding reconnects them;
the machine lifecycle remains server-owned.
A host
may supply its default machine URL through the `berry-server` HTML meta element;
that composed endpoint overrides saved UI addresses. Glass has no endpoint editor;
without a supplied endpoint it retains its standalone loopback default. Browser requests keep
same-origin credentials, including browser-managed cookies on media and sockets.
Account entry, profile categories, plan presentation and security are React Native
screens in that same Expo application, sharing its theme tokens and appearance
preference. Light and dark remain supported. Cloud owns authentication and billing
authority; Glass consumes their HTTP projections, never prices or grant rules.
Native subscriptions use the platform store and its localized product price.
Cloud verifies store facts, binds purchases to a stable account token and funds
the existing allowance ledger once per payment period. Restore never transfers
a purchase to another account or issues a second grant. Device transactions finish
only after server acceptance; pending or unknown payments authorize no allowance.
Cloud owns Google acknowledgement; the client does not acknowledge it again.
Apple finishes on the device, and a user-requested restore synchronizes StoreKit.
Store and web purchase attempts share the account billing lock. Signed store
notifications trigger fresh reconciliation; their arrival order is not authority.
Store purchase references are encrypted at rest. Remaining funded allowance may
follow a verified grace extension without a new grant; stale store verification
cannot authorize continued paid work. Account deletion revokes Berry access;
the user separately cancels subscriptions owned by mobile stores.
Receipt submission is durably recorded before contacting the store. A failed
first verification remains recoverable after the client disappears, without
being treated as payment evidence. Automatic retries are bounded and unresolved
submissions remain visible for review; only fresh provider facts can settle them.
An empty writable conversation offers ordinary example tasks. Choosing one fills
the existing draft for review, never sends a message, overwrites unsent work or
grants permission for outside actions.
Shared preference writes merge the fields changed by that window with the stored
preferences. An unchanged field in a stale window cannot overwrite another window's
later choice when its save timer or pagehide runs.
Account artwork and icon fonts belong to that same compiled Expo artifact.
Glass exposes voice calling and recording in the composer, one row for both.
One media session controller owns signaling, microphone capture and playback
until hangup or stop, denied permission, disconnection or unmount; a call and a
recording are its two kinds, each with its own start line, ready line, words
for every ending and capture profile, on the same road: a call cancels the echo
of what Berry says through the speakers, a recording keeps the room as it
sounds, what the computer plays included. A recording stands in the feed as a chip
like a call's and opens its transcript the way a call opens its conversation. Web and Desktop use browser WebRTC; native Glass supplies vendor WebRTC
devices to the same media lifecycle. No client runs another Processor. The trusted
Desktop renderer may capture audio only; foreign screen/browser content cannot.
Constructing the media capability does not load its codec or WebRTC engine.
The physical adapter loads vendor implementations when a peer needs them;
idle machines retain the same capability without paying its resident code cost.

The catalog's `berry` live protocol transports the existing LiveSession port to
a trusted inference host. The machine retains tools, head ownership and input
event addresses. Transport occurrence labels only correlate native speech with
the caller's graph events; they never create graph values on the inference host.
Each connection admits one session and one outstanding generate, without replay
or redial. Disconnect cancels its remote owner. Binary-bearing values retain their
types without reinterpreting arbitrary tool JSON as transport markers. Host
authentication, monetary policy and vendor credentials remain outside the machine.
Desktop installation validation fences every provider to the account inference
endpoint and installation credential. It does not pin model/provider counts or
names; the catalog the Cloud projects owns model semantics, and the public package
ships only a BYOK example (`BERRY_CATALOG` names another file). Renewed catalogs reach the local
runtime on startup, and an invalid renewal cannot silently restore stale capabilities.
Session discovery and workspace admission render a centered progress indicator;
there is no signed-in confirmation step. A plan refusal leads to the plan screen
with its public reason, while transient failures remain retryable.
The host advertises `/profile` through `berry-profile` metadata and serves the
same compiled application for account and workspace routes. Native navigation is fixed
by the shell's configured account origin and callable only by its own Glass.
Normal hosted entry uses sign-in/registration, never developer account selectors.
Opening profile is read-only: it neither provisions a machine nor issues credit.
Development data reset preserves account identity and linked authentication
methods. Machine graphs/files, placement and test usage may be reset independently;
the identity database and signing secret are not machine runtime state.
Desktop social sign-in uses an external browser and a bounded, unpredictable
loopback callback. The hosted account service exchanges a single-use credential
into the shell's account session; it never forwards that session to the machine.
The shell requests a separate window of installed Chrome with its existing profile.
On Windows it sizes and observes that new native window; closing it cancels the
attempt. Browser sign-in never locks out email. Cancellation retires the callback
before admitting another attempt, and late results cannot navigate or overwrite
the UI after the user switches methods. No provider page inherits shell privileges.

Desktop retains its local machine, including when paid inference uses Cloud.
An explicit development launch supplies distinct loopback account-service and
local-machine origins. Its account page may request local installation pairing;
the native shell then loads its packaged Glass at `berry://app` with the local
machine endpoint. Human credentials never accompany browser-host sockets or
local machine requests. A paid plan's identity and budget belong to the account;
neither location nor credential issuance creates a second budget or merges machines.
Installation labels describe the native computer's hostname, OS and architecture;
the process platform identifier is never treated as a bitness measurement.
Credential renewal refreshes descriptive metadata without changing installation
identity. Equal labels never establish equal installations or justify revocation.
A browser, a phone and a Desktop are each a sign-in, and the account page lists
them as one: where the account is signed in, any of which its owner ends from any
client. An installation credential lives no longer than the sign-in that paired it,
so there is no separate list of installations and no separate revocation. An ending
takes effect at once on the client it ends: Glass asks whether its sign-in stands
when the machine's wire closes and presents sign-in when it does not; the Desktop
shell holds the credential's lifetime door open at the account service and, when
the door closes, asks for renewal, which alone is the authority, since a closed door
is also a restarted or older service. A refused renewal stops the local runtime,
erases the credential and presents sign-in; the machine's history and files stay.
Signing out on the Desktop itself takes the same road. The native app shows its sign-in
as a signed Bearer on every road of its own, sockets included, never as a cookie:
the platform's cookie jar is shared with web views and is put on a WebSocket before
the app's own headers, so a cookie of an ended sign-in would shadow the live one,
while a Bearer is read alone. A host that composes machines writes the machines' own
log: the public package exports the logger, its thresholds and its rotating sink.
When a development host composes account services beside a local machine, it
explicitly excludes its service-secret paths from the default Computer through
`computerHidden`. This host policy is independent of package layout; service keys
also remain absent from the Computer's explicitly composed process environment.
The shell retains an explicitly selected development target in its native user
configuration. An unpackaged development relaunch can restore that target.
A packaged release ignores saved development targets and starts its own local
backend without a Development menu; development requires explicit launch arguments.
An explicit standalone launch clears the saved target. This
configuration carries no credentials and does not discover or choose a machine.

An independently installed Desktop owns its local backend through LocalDesktop
and LocalRuntime. The distribution carries the public compiled package, its
locked production dependencies, and a checksum-verified vendor Node executable
for its target OS/architecture. Neither a private repository nor an external
development server, WSL, Docker or a preinstalled Node is a boot dependency.
The native shell owns single-instance admission, encrypted provider settings,
bounded backend startup/shutdown and the child IPC lease. Boot credentials cross
only that IPC into ModelFactory; they are not process arguments, tool environment
or graph values. The native parent is a resident supervisor, not the Glass
window. Closing Glass hides it by default and preserves the backend, browser
guests and work. Browser pages remain executable while hidden: Electron disables background
throttling for Glass and its guests; the Chromium host applies the corresponding
automation launch policy. Window visibility cannot suspend a browser tool.
The tray/menu-bar entry reopens Glass, exposes preferences and offers explicit
Quit Berry, which drains the runtime before exiting. A native
installation preference may opt into full shutdown on window close; it defaults
to background operation on Windows, macOS and Linux. Single-instance admission
prevents a second supervisor when the user launches Berry again.
Opening Glass and a bounded watchdog verify the owned backend over its live IPC
channel and HTTP listener. An unhealthy child is stopped before replacement;
recovery retries at most three times and never replays user input. Losing the
supervisor itself ends the backend with its IPC lease; the next Desktop start
opens the selected graph. No remembered port or PID proves runtime identity.
An incompatible saved tool contract is a terminal admission failure, reported
with a stable diagnostic code. Recovery never erases history or silently
rebinds an old tool address to a new definition.
The backend publishes its loopback origin only after owning the listener; it
never trusts a saved port as proof that the expected machine occupies it.
Desktop explicitly composes processLifetime: machine: orderly shutdown stops
all attached sessions and foreground work through ComputerTools. A shared host
may instead keep sessions on its computer. This lifecycle policy does not imply
OS containment or termination of descendants which escaped their attachment.
The packaged Desktop opens the shared account screen at its distribution's fixed
account origin. A retained human session enters the local workspace automatically;
otherwise it presents sign-in. It exposes no provider-key or server configuration.
Standalone OSS compositions retain direct BYOK independently of this product flow.
The OS credential adapter refuses plaintext persistence, including Electron's
basic_text backend; when protected storage is unavailable keys live for this
application session only. Account pairing and paid credential renewal remain
separate Cloud-client responsibilities, not machine operations.

Development deployment updates the unpacked Desktop distribution independently
of native account and machine data. It may retire only files in its previous
delivery manifest, never erase the shared destination directory recursively.

At composition admission, every external tool definition in the installed boot
descriptor closure must still match the offered host interface by its exact Address.
Unavailable optional capabilities may remain declared when their definition is
still offered by policy. An incompatible descriptor closure is refused before any
model generation; it is never silently rebound by name or treated as a reason to erase the machine. Descriptor
reads explicitly report unavailable tool addresses rather than implying that
repeated reads can connect missing host code.

Glass conversation history follows the root predecessor chain from the selected
machine head. Model base movement, context truncation and selected child frames
do not remove user-visible messages. The server projects this history from the
standing graph through /conversation; /compile remains the current model window
for inspection. Event Addresses identify rows, while content Addresses identify
their files and attachments. Automatic machine invocations and their reports
remain in the trace without becoming conversation messages.

## 2. Address

An `Address` is exactly 32 bytes:

```text
Address = SHA-256(canonical Block bytes)
```

Its external spelling is exactly 64 lowercase hexadecimal digits. The text is
boundary notation, not a second address form. Addresses are compared by their
32 unsigned bytes.

## 3. Block

A Block is the sole unit written to Memory:

```text
Block = Data × finite-set(Address)
```

`Data` is an uninterpreted finite byte string. `edges` is a mathematical set:
it has no names, order, roles, or repeated members. Any such meaning belongs in
`Data` and may refer to an edge by its index in the canonical serialization.

The one canonical Block encoding is:

```text
u32be edge-count
edge addresses sorted by their 32-byte value
data bytes
```

Sorting is only the unique byte representation of a set. It does not give the
edges semantic order. A decoder rejects duplicates and any other order.

A Block is immutable. Its address is derived from its complete canonical
encoding and reverified on every read.
The value owns one canonical byte representation. Data/byte projections return
independent copies, including when construction or decoding receives a Node
Buffer or an offset view. Address owns its bytes under the same rule. A Block may
memoize its derived address only within that immutable value; Memory still reads,
decodes and verifies storage on every get. This is not a cache of storage presence
or integrity. Data size is a byte count and does not require materializing a copy.

Canonical JSON is read by re-encoding: a decoded value must spell back to the
exact text it was read from, and content additionally must spell back through
its content items. Strict UTF-8 decoding is injective, so comparing canonical
text is the same check as comparing re-encoded bytes. A text without edges to
bind is not scanned for references; an unpaired surrogate is refused before
any spelling exists.

Content addressing identifies a representation, not its interpretation.
Different representations that a Model understands alike may have different
Addresses. Memory never decides semantic equivalence. Fixed operand formats
belong to deterministic operations; application meaning belongs to the context instructions
that consumes the value.

## 4. Memory and graph

Memory is a verified partial function:

```text
Memory : Address ⇀ Block
```

Its complete primitive interface is:

```text
append(data, edges) -> Address
get(address) -> Block | absent
```

Before a Block may stand, every member of its edge set must already stand.
Therefore the standing relation is a DAG by construction. Repeating an append
of the same value is idempotent. Memory never interprets `Data`, enumerates its
storage, resolves a name, or performs execution.

Physical persistence is the two-operation `ByteStorage` port `read/write`. Memory
does not choose or construct a storage adapter.

Memory may emit structured diagnostic observations for `get`, `append`, and
faults through an explicitly supplied observer. Observation creates no Block,
cannot change an Address, and is not another Memory operation or state channel.
Observer exceptions are isolated at each emitting owner: they cannot interrupt
a transition, replace its original failure, or leave lifecycle ownership held.

Graph operations are derived solely from `get` and Block edges. The
closure traversal uses an explicit work stack: finite graph depth is not bounded
by the host language's call stack. Bundle validation uses the same canonical
postorder over its already decoded Blocks. The current
primitive derived operation is:

```text
closure(root) = the finite down-set reachable through edges
```

`walk(root)` lazily yields that same target-before-referrer traversal; `closure`
collects it. `difference(before, after)` computes the addresses in the after
closure only (`added`) and the before closure only (`removed`). Removed means
absent from a selected closure, never deleted from Memory. `referrers(root,
target)` selects Blocks in that closure whose direct edges contain target.
These are finite compositions of `get`, not additional Memory primitives.
They never enumerate storage or interpret data. Traversal order is deterministic,
not chronological, and a reference does not establish truth or endorsement.
`walkAsync` uses the same traversal steps and accepts a host-owned pause. Pauses
occur during descent as well as between completed subtrees: a deep chain must
not require reading every ancestor before the host can yield or cancel. This
changes scheduling, not graph order or verification. A single get remains the
synchronous Memory atom; the host pause does not turn that atom into asynchronous
physical storage.

## 5. Bundle

A closure is a mathematical graph value. A `Bundle` is the canonical byte
form of one rooted closure. It is transport, not runtime state and not a
Block.

```text
Bundle = encode(root, closure(root))
```

The Bundle contains every closure Block exactly once in target-before-referrer
order. It is a nonempty sequence of byte-length followed by canonical Block
bytes; EOF terminates the sequence. The address of each Block is derived from
those bytes, and the root is derived as the final Block. Decode verifies standing order, uniqueness, full
reachability from that root, and the absence of trailing bytes. Blocks outside
the root closure are invalid. The calling operation already supplies the
format, so no count, magic, repeated address, root field, or version prefix
remains.

`exportBundle(memory, root)` produces those bytes. `importBundle(memory,
bundle)` appends the verified Blocks and returns `root`. Once imported, the
Processor receives only that address. There is no runtime Bundle object,
`Image` object, or image registry.

## 6. Compiler and linker

Source syntax is a frontend concern. A compiler erases that syntax into a
`RelocatableGraph`: named blocks of bytes whose dependencies are still source
symbols. The linker knows only those blocks, dependency symbols, and one root
symbol. Each relocatable Block contains byte parts, edge symbols, and optional
relocations that emit the resolved 32-byte Address, its `u32be` index in the
canonical edge set, or its textual `sha256:` reference spelling. In the
Markdown frontend `[[name]]` inside a definition body references that definition's
whole ContextDescriptor, rendered as its name, frontmatter description and spelled
load address. The containing system Block carries the descriptor edge. The
transclusion `{{name}}` on a line writes that definition's body here whole.
Both forms accept whitespace inside their delimiters. A bare name identifies a
definition in the same source container, otherwise the library's unique definition
of that name. Ambiguous names are refused. A relative path names a Markdown container,
with the `.md` suffix optional; `path.md#name` selects one definition within it.
Without a selector the container must hold exactly one definition. `#name` selects
within the referring file. Paths cannot escape the source root; `#` is reserved
as the selector separator. The same resolution law applies to `tools` and continuation `call` targets. A callable
name is unique within its source container and within each direct tool interface,
not across independent containers. File names need not match callable names.
Nested inclusions resolve paths from their own source file before expansion.
Container paths exist only in the filesystem frontend and are erased before
linking; sources built from graph Blocks use definition names. The seed defers routine-work, screen-work, browser-work,
computer-work and terminal-work through descriptor references; their specialized tools belong to
their own descriptors. There is no runtime skill type, activation operation or
source parser. Fenced code is left as written; an unknown reference, self-reference
or recursive inclusion is refused. The linker writes dependencies before referrers and
erases every symbol. A symbolic dependency
cycle is rejected because a direct content-addressed cycle has no finite
construction under the standing-parent law.

`compiler/` is a deterministic transformation layer, not runtime composition.
It may know canonical Memory and Processor encodings but owns no authority,
storage, provider, selected head, or lifecycle. `composition/` only chooses its
source containers, destination Memory, limits, and the moment it is invoked.

The linker returns only the Address of the linked root. Source symbols and paths
are absent from Memory; callable names remain in descriptor interfaces. `exportBundle` serializes
its closure.

Berry's first source frontend reads one or more top-level Markdown definitions
per source Block, each beginning with required `model` and its explicit `class`,
followed by required `name` and `description`, optional
`parameters` and `tools`, and a text body. Omitted `parameters` means
`{type: "object", additionalProperties: false}`; omitted `tools` means `[]`.
Only omission supplies defaults: explicit invalid values are refused. The
normalized definition and its linked graph equal the explicitly written form.
An omitted schema therefore declares a zero-parameter callable, whose invocation
still carries the ordinary empty-object argument.
The root selector is supplied explicitly to the compiler. Boot supplies `chat`;
the runtime `build` frontend always supplies `main`. `tools` selects direct
routine dependencies or offered world tools. Files and directories are source containers: no
file name or entry-file convention has runtime meaning. The compiler emits one
text Block and one ContextDescriptor Block per definition. Frontmatter, source locations,
and source symbols are erased. Another source grammar may compile to the same
RelocatableGraph; it does not require another linker.

The seed is operating-system source, not an evaluation fixture. Its `language`
definition is an ordinary ContextDescriptor linked as one of `task`'s direct
tools. Only its ToolDefinition is initially projected in the task;
its full language and development guide becomes system text only after the model
invokes it. Linking resolves the source symbol `language`: runtime invocation
records its descriptor Address, not a name-to-address table.
Its required `task` argument carries the operator's development request across
the clean frame boundary; a child never relies on its caller's unprojected input.

The same parser, compiler, and linker serve first start and a running machine.
The filesystem reader is only a boot-source container adapter. At runtime
the connected `build` tool receives one ordinary graph argument:

```text
BuildArgument = Block(canonical JSON {sources: ["sha256:..."]}, finite-set(Source Address))
```

Every source Address selects one UTF-8 leaf Block containing one or more complete
definitions. A repeated top-level frontmatter whose first field is `model` begins
the next definition; fenced examples remain body text. One terminal LF belongs
to the source container and is not part of the entry body, so distributing an
unchanged definition among files cannot change its compiled value. Exactly one definition is
named `main`, and every supplied definition must be reachable from it. `build`
parses those exact values,
compiles a RelocatableGraph, links it directly into the standing Memory, and
returns only its root ContextDescriptor Address. It does not create a registry,
Bundle, mutable descriptor identity, or second execution path. The returned Address
is visible to the caller and therefore immediately invocable. Rebuilding equal
sources derives the same root; changed sources derive a new root while the old
closure continues to stand.

## 7. Text

Memory does not know text Blocks. Where the Processor requires text, it decodes
the Block data as UTF-8. There is no embedded structure, type tag, magic, or
version prefix. Edges remain the Block's independent graph relation and do not
become text implicitly.

Text is arbitrary textual data. It is not intrinsically code or executable.
`system` is only the role of an Address selected by a ContextDescriptor. Any Block whose
data is valid UTF-8 can occupy that role. A selected Model consumes compiled
Context and produces a Generation outside the deterministic step. Model identity
is not embedded in the system Block or origin record. A shebang has no Processor
meaning; classical code runs only through an explicitly invoked World tool.

Binary data requires no second memory species. Its bytes are the `Data` of an
ordinary Block, normally a leaf. A media type is not a property of those bytes:
it belongs to the particular event that uses their Address. Thus the same
Block may be used under different interpretations without changing identity.

Processor records use RFC 8785 JSON Canonicalization Scheme bytes. In
particular, strings reject unpaired UTF-16 surrogates, object names sort by
their raw UTF-16 code units, numbers use ECMAScript serialization with negative
zero rendered as `0`, and no insignificant whitespace exists. Decode accepts a
value only when re-encoding it produces the exact observed bytes. Decoded JSON
is recursively immutable.

`utils/parse-json.cjs` owns text-to-JSON parsing across providers, transports, clients,
projections, and evaluation tools. It first parses valid JSON unchanged, then
uses the pinned `jsonrepair` library on syntax failure and parses its output.
Repair is a deterministic boundary interpretation; it does not prove intended
meaning or satisfy an operation's operand contract. Existing value, reference,
and authority validation still applies. Exact operand validation reports missing
and unknown fields together with the required, optional, and received field names;
it does not unwrap objects or guess intended operands. Canonical decoding uses this same parser
but accepts a value only if re-encoding equals the original bytes, so repaired
or otherwise noncanonical standing records remain invalid. No read rewrites a
Block. Arbitrary text and file contents are not implicitly parsed or repaired.
The shared parser is pure and has no dependency on a machine layer or host API.

`utils/` owns reusable operations with no dependency on Berry's machine layers:
JSON and binary/text codecs, media and URL notation, collections, diagnostics,
bounded HTTP reading, and explicit host configuration helpers. Domain roles,
graph traversal, reference visibility, invocation, and execution stay with their
existing owners. Consumers import a utility's concrete module; there are no
legacy forwarding modules or barrel that mixes host dependencies into the core.
Only the named host utilities may use filesystem/process capabilities. Pure
utilities depend only on each other and the admitted JSON repair library.
Memory's utility grants remain limited to byte/hex operations and diagnostics.
`scripts/arch-check.ts` enforces these dependency directions.

`llmjson/` is an independent application library, not a machine layer. It reduces
an explicit JSON state and observation under a caller-supplied schema and
instructions. Preparation captures immutable input; generation is an injected
capability returning decoded JSON; admission applies ordered set/remove/splice
operations on a private candidate and validates the whole final state. Invalid
output, paths or final state reject the entire proposal. An empty operation list
with an explanation is an explicit no-change decision, never an error fallback.
Changed status derives from value equality, not a model claim. The library
imports only itself; schema validation and generation are explicit ports, and
provider parsing remains outside. It owns no persistence, clock, retry, eviction,
user model or execution authority. Its prepare/apply stages allow a host to
record generation through ordinary routines. Publication and stale-snapshot
admission belong to the existing writer; a candidate is not a receipt. Reflection
composes this library through recorded execution and the understanding writer.
Its pure `render` projection reads title/description annotations and property,
map and item schemas to present existing values as Markdown. The understanding
writer may use this library for presentation; Processor does not import it or
interpret user-profile fields. Rendering changes neither state nor validation.

External files require no Memory species either. A file admitted by a connected
tool is the exact byte data of an ordinary leaf Block. A directory is an
application graph protocol: its ordinary Block data is canonical JSON
`{entries:[{name,kind,edge}]}`, and each `edge` integer selects one member of
that Block's canonical edge set. The parent entry supplies whether the selected
child is another directory manifest or file bytes; selecting a directory root
is supplied by the operation. This encoding is outside Memory and Processor.

## 8. Context descriptor

A ContextDescriptor is not a Memory species. It is the Processor's contextual decoding
of an ordinary Block selected as an execution target:

```text
ContextDescriptor = ToolDefinition x optional-contract x system-edge x optional-continuation-edge x finite-set(callable Address)
ToolDefinition = { name, description, parameters }
```

ContextDescriptor data is `u32be system-edge-index`, then the canonical JSON form
of its ToolDefinition and optional contract fields. No tag, magic, or version is present: selection as an
execution target supplies the decoder. The indexed edge must stand as UTF-8
text. Decoding checks that this mandatory edge exists before interpreting the
JSON definition; ordinary data with no such edge requires no JSON parse.
Optional role matching and required execution use one descriptor decoder.
A failed format match is distinct from a storage-integrity fault: target
discovery propagates Memory failures instead of silently hiding their addresses.
The optional `on_stop` field references a canonical JSON continuation Block.
Its edges bind declared call targets; those targets do not become model tools.
Every edge other than system and continuation is a directly available callable. Their ToolDefinitions supply their names,
descriptions, and JSON Schemas. Direct tool names are unique and cannot equal
a connected tool name or the Processor's `call` projection. There is no separate context registry, Scope,
Environment, Namespace, Gate, function table, or named edge in Memory.

A root ContextDescriptor and its dependencies are exactly its graph closure. Sharing is
ordinary DAG sharing. Lexical visibility is the finite direct tool set of the
currently selected ContextDescriptor. A called descriptor starts with its own
direct tools; retained explicit descriptor reads can add direct bindings to its
Context under the reading law below. Merely naming a descriptor does not offer its exports.
The linker rejects cycles in these static descriptor dependencies. Runtime
recursion needs no such cycle: an already-standing ContextDescriptor Address
may be passed in an argument and invoked through raw `call` when visible.
Each invocation opens a new frame; its argument and execution events refer to
already-standing Blocks, so Memory remains a DAG.

Descriptor contracts are model-independent. JSON matching `parameters`
is required before either a named or raw call opens a frame. An existing argument
Block retains its exact identity; files and other non-JSON Blocks are passed as
references in its fields. `returns` is an optional portable
JSON Schema for the final JSON text. The compiler presents it to the Model, and
Processor refuses a malformed return before joining it, feeding the field error
and expected schema back to the same invocation for correction under its bounds.
Catalog `structured_output` is a model/endpoint capability, false when omitted.
With a response schema, true enables Responses `text.format` (strict JSON Schema)
or Messages `output_config.format` on a turn that cannot call a tool (none
offered, or `toolChoice: none`). A strict schema binds the whole output, and a
routed host that decodes under it leaves no road for a tool call, so a turn
with tools carries the schema in its instructions alone. The original schema
and runtime validation remain authoritative. Native schema incompatibility is an explicit error, never
implicit contract rewriting. Cloud projections preserve this capability.
Omission of `returns` retains ordinary
free-form output. Schema validation establishes shape, never semantic correctness.
Unsupported validation keywords fail at definition time rather than being ignored.
For routine arguments, `default` is a schema annotation, not an instruction to
fill missing values; named and addressed calls validate the same supplied JSON.
Connected tools retain their boundary adaptation for foreign schemas and emissions.

The Memory dependency DAG, a program's control graph and an execution's event
history are different structures. Repeating an instruction creates new events,
not a backward dependency in Memory. A return belongs to one invocation; a file
path names source, not a running session or a return destination. The current
frontend admits runtime recursion through addressed calls, but rejects static
descriptor dependency cycles. `on_stop` describes a structured continuation:
`if/matches/then/else`, `return`, or `resume: true`. Calls are expressions whose
arguments may themselves contain calls. There are no
source instruction labels or model-free routines. A complete model stop retains
its output and starts that continuation. A call receipt belongs to its invoking
line and is visible to a resumed model without becoming operator input. `resume`
keeps the same invocation; its next stop starts the continuation again. A declared
continuation resumes a model at most twice between waking inputs; the next stop is
admitted by its accepting branch, and the return names the conditions it still
missed as `unconfirmed`, which its delivery says to the line that asked. A check
whose refusal is such a bounded resume is advisory: when its call cannot answer,
the stop is admitted by its accepting branch as the spent bound admits it, with
`unconfirmed: [unchecked]`, never as success and never as a failure of the work.
JSON templates bind arguments explicitly; schemas validate inputs and branch values.
Unknown data, unavailable targets and execution failure do not select success.
An expression names an address with `head` and dereferences it with `$head`.
Own-field and array selection use ordinary dot/bracket access. YAML quotes
preserve literal strings; only unquoted value expressions are compiled to
internal `$expr` nodes. Calls use `call` in both source and execution, without
alternate spellings. Literal objects with reserved
keys are escaped with `$literal`. Data read from Memory is never evaluated as source.
There are no legacy register/read/select operator objects or derived `value`
name. All register addresses are frozen at the stop; `argument` derives from
the invocation without additional mutable state. Dereference returns the physical
Block from Memory.get: its existing edges, address, dataSize, data() and bytes()
are accessible. JSON decoding is explicit through json(); no Event or Content
projection is implicit. JSON argument transport preserves Block data bytes and
edge addresses. A Block-valued return must satisfy the existing Content contract.
Media summary arguments contain evidence, not preformatted navigation links.
History preserves arbitrary tool results: JSON and UTF-8 text are readable
values; binary results retain their address and media type. A binary result is
not a text-decoding failure. Explicitly declared JSON still requires valid JSON.
Operational observations remain addressed events; history expands invocation
arguments and model/tool content, not repeated snapshots of machine state.
Classifier inputs use the same unambiguous short reference spellings as other
model windows. Canonical arguments and their full addressed edges remain in Memory.
Independent routine calls record the same invoke, origin and launch receipt
whether the interface or a model initiated them. Their origin binds the request.
An independent return is delivered to the line that asked last: the line of the
newest request routed into the session while it ran (`runtime:route` names it), or
else the initiating session; if that line ended, its causal ancestry selects the
nearest open session.
Routine and declared continuation returns preserve their own authorship. Only
a lifecycle return with `source: machine` carries runtime cancellation/failure;
fields named `cancelled` or `error` in an ordinary result are application data.
Machine commits the original returned Content address as runtime:return input,
preserving its bound edges. Delivery never re-encodes it as unbound operator text.
Visible references grant only edges carried by that value; raw address-shaped
input text still grants none. That input is the
delivery receipt; scanning selected trajectories prevents duplicate delivery,
including after its recipient ends or the machine restarts. No second journal exists.
Cancellation is returned as non-waking data; empty Content creates no answer.
A returned value with words for the person (its text, or a structured result's
`text`) that its check passed, delivered to the person's conversation (the root
line), is the message the person reads as it stands: the conversation shows it
with its files and it wakes nothing, standing in the root's window as evidence. A
failure, a result delivered `unconfirmed`, and any delivery to another line (a
call speaks it, a task goes on with it) wake the line, since words of its own are
owed there (phone 2026-09-20..23: woken, the chat re-told 32 of 44 results, 577 s
of generation, the words the check had judged replaced by a paraphrase no check read).
An internal host computation without an invoking request has no implicit return
destination. Ordinary nested calls retain their existing frame join contract.
No application role, routine name or model class selects a delivery mechanism.
History
reads an inclusive predecessor range ending at a visible head, bounded by its
invocation's origin/frame; base is only the moving model window. The range is
not a graph closure. It preserves source/wake attribution and decoded own
content and receipts; arguments of machine-generated calls stay addressed to
avoid recursively embedding earlier snapshots. Inspection limits fail the read
explicitly, never certify a partial projection. No routine name selects a
different execution or history rule. The source contract is in FORMAT.md.

`effects: memory` restricts admitted calls to the Processor's Memory operations,
including through raw call and after loading another descriptor. Context selection
cannot broaden the invocation's original restriction.
`effects: none` forbids model and declarative continuation calls, including
Memory reads and writes. No tools are offered and the provider receives
`tool_choice: none`; Processor
also rejects a call if the provider ignores it. It does not force an early return
or bypass validation. This restriction survives context replacement and replay.
Its complete argument is pinned as the first addressed user message, instead of
an operand to locate in system text. Context retains the raw argument for ports
such as classification; the provider renders its contents once, including after
a base move. This also avoids suggesting a graph-reading step to a pure reducer.
Every child presents
the argument's linked Blocks as data within 4 KiB or the result-byte budget,
whichever is smaller, retaining their addresses for further reads; a picture
among them is presented as the picture, up to four, as a receipt's are.
`wait: true` suspends the caller until that
invocation settles; new input releases the wait. Other calls remain asynchronous.
All these properties are carried by immutable descriptors and replayed from the
graph. There is no policy registry or seed-name dispatch in Processor.

## 9. Execution record

Processor state is itself appended as ordinary Blocks. Their data uses the
Processor event codec; their address dependencies use the same unnamed Block
edge set as every other value. Event fields that distinguish `predecessor`, `target`,
`request`, and other operands contain indices into that set. Those roles are
Processor semantics in data, never edge kinds in Memory.
Event data is its canonical record directly. Selection through an execution
line supplies the decoder, so events carry no magic or version prefix.

The event algebra is:

```text
origin(target, argument, parent?)
frame(request, slot)
selection(predecessor, head)
session(predecessor, head)
input(predecessor, content, source?, origin?, wake?)
observation(predecessor, value)
base(predecessor, value)
context(predecessor, target)
control(predecessor, path | null, at, request?)
rejection(predecessor, reason)
output(predecessor, items, continuation?, source?, awaitInput?)
return(predecessor, value, continuation?, source?)
result(predecessor, request, slot, value)
```

Perception is the admission of sourced evidence into a computation's history.
It is a contract over the existing input, observation and result transitions,
not another event kind, Memory operation, sensory journal or executor. Results
retain their request/slot settlement law. Observations retain their decision
boundary. An input carries an occurrence of delivered content, independently
of whether that occurrence requests another decision.

An input's optional `origin = {via, from?}` identifies its source and an actor
within that source. Both are nonempty strings supplied by the admitting host.
The provenance of legacy/operator input remains its existing World admission;
`source="machine"` still distinguishes machine authorship. Provenance is data,
not an authority grant or a graph edge. Payload text cannot assign its own
origin, elevate its sender or select its activation policy. An adapter must
authenticate and scope its source before invoking World; the ordinary operator
HTTP door accepts content only. Source identifiers need not be platform names.
Routing chooses a computation independently of the source. No rule equates a
channel with a session or requires a separate session per source.

Absent `wake` retains ordinary activating input semantics. `wake=false` records
background evidence without changing readiness, clearing an input/routine wait,
unpausing execution, settling a call or reopening a returned computation. It
does not cancel a prior activation. Such evidence enters the next compiled
window under ordinary delivery, visibility and media bounds; retention never
promises that all content fits one Model decision. Background input during a
generation does not itself prevent that generation from stopping or yielding.
Only activating input or a result requires continuation for an unread arrival.
Returned child frames and independent sessions reject either delivery mode;
the long-lived root may retain background evidence while its answer stands.
Two equal payloads may be different occurrences. External retry identities,
deduplication, source cursors and sampling policies belong to adapters; content
hash equality is not delivery deduplication or proof of exactly-once effects.

Input attention is recorded, so reconstruction derives the same readiness from
the selected history. The scheduler's transient notification is not a second
truth. World acknowledges either delivery mode only after durable publication;
activating delivery also requests execution, while background delivery does not
start a run. A restored host resumes eligible work through ordinary scheduling.
Activation permits a decision subject to existing waits and budgets; it does
not require speech or grant permission to execute a task.

Composition supplies source policy, including subscriptions and time-based
arrivals, through this same door. Model-selected subscriptions are ordinary
tool effects. No clock, webhook, messenger, camera or MCP protocol enters the
Processor algebra. Raw media may use the live transport; the host must state
which evidence it persists. A transcript alone cannot promise faithful replay
of its audio. Internal diagnostics and transport control are not perceptions
unless explicitly admitted as evidence; automatic inference from logs is absent.

Mail is a host capability of the same shape. A machine's own address is the
host's fact, learned through the `mail` tool; a letter that reaches it is an
ordinary input on the root line with `origin = {via: "mail", from: <sender>}`,
admitted by the trusted host adapter after the host authenticated its provider,
with the letter's fields as one JSON data part and each attachment as a named
data part. The words are outside evidence, never the person's; routing at the
door decides which computation a letter continues, and no address equals a
session. A letter sent is a `mail` invocation recorded like any other; the host
owns delivery, suppression and bounds, and the receipt names the sending
address, not a delivery. The machine reads its inbox through one bounded
subscription and acknowledges each letter after its durable acceptance, so a
letter lands at least once; a host without an address withholds the seed's
mail program and the tool refuses.

Timers and passive recordings are host capabilities expressed with this algebra,
not Processor atoms. Their current state is projected from machine-authored
background input on the root line (`host:timers`, `host:recordings`). These source
names belong to the trusted host; adapters cannot admit payload-supplied source
names. Mutable projections and clock handles are disposable. The selected graph
is the only durable authority, including after compaction, export and restart.

A host publication derives an immutable value against the latest serialized
head. It may compose one ordinary input, invoke or independent origin with that
value. When called by a connected tool, its exact pending request/slot result is
included in the same head CAS. Thus a crash selects neither the effect nor its
acknowledgement, or both; it cannot select a receipt without the admitted work.
Only an activating effect asks World to run. This is a finite composition of
existing transitions, not a transaction log, delayed invocation kind or second
execution queue. External effects after invocation still require their own
idempotency contracts; atomic admission is not exactly-once external execution.

Understanding of the person is an application value, never a Memory species or
Processor register. The connected `understanding` tool reads one current snapshot
projected from `host:understanding` background inputs. A revision names the exact
snapshot it read, or null at first creation, and supplies addressed evidence and
changes to stable entry keys. Writer admission compares that snapshot against the
latest root before publishing the whole revision and its invocation receipt in
one commit. A conflict changes nothing; its caller must read and reconsider.
All changed entries publish together or none do. Equal contents retain the same
snapshot; an old expected revision is still refused even for an equal patch.
Snapshots link their predecessor and change evidence, so compaction, export and
restart retain both provenance and the selected view. Archiving removes an entry
from that view, not from the append-only history. Entry count and snapshot bytes
are bounded by explicit host limits; no eviction silently drops an obligation.

The same snapshot may contain `account`: the authenticated account service's id,
registered name and email. Its schema is `world/account-profile.schema.json`.
Cloud-backed compositions read their own `/api/services/profile` at startup and
every thirty seconds, with one request at a time and a five-second request bound.
The first attempt settles before recovered conversations resume; failures retain
the last recorded value and retry in the background. BYOK has no implied account.
Equal reads append nothing. Changed fields replace the selected account value
under writer admission, preserving learned entries and historical snapshots.
This is passive input and never triggers a reply or model call. Reflection gets
account data as read-only context outside its reducer state; its publication
preserves account fields, and a concurrent account update rejects a stale revision.
The portrait renders account fields before learned entries from the same graph.
An account name and a learned preferred form of address remain distinct facts.

Entries describe beliefs, situations, intentions or lessons, with a contextual
claim, stated/observed/inferred basis, active/resolved/retracted status, supporting
and contrary evidence, and a condition for revisiting the claim. An intention
also names a cue and proposed action. These are structured application data, not
subscriptions, timers, authorization or proof that an act happened. Schema and
edge validation establish shape and provenance only. No score promotes an
inference into fact, and repeated summaries supply no independent evidence.

Chat and voice offer `reflect` as a connected host tool for tasks that specifically
require a confirmed persistence result; ordinary replies use current statements
immediately and leave reflection to the background observer. A newer statement
takes precedence over an older portrait. `understanding` is a read-only model
interface. Reflection prepares the current snapshot, its schema
and bounded original passages before launching the seed's private
`reflection-update` routine. Content references resolve through their actual
conversation events; role, source, speaker uncertainty and excerpt completeness
are explicit. Evidence is bounded by the reading model's window, never by a count:
what the window holds goes whole, and what it does not is fitted (see below).
Passages are fitted and detached before the first execution so generation and
admission observe the same evidence; the assessment reads those passages fitted
to its own window, with the whole previous and proposed states when they fit
beside them and only the entries the candidate changes when they do not. A
revision names the sources its changed entries cite, or every passage read when
they cite none. Stored paraphrases do not acquire user attribution. The routine
returns llmjson operations and a reason, never a self-reported persistence result.
The host applies the whole candidate and checks its schema and evidence membership.
When a classifier and the seed's private `reflection-assessment` program are bound,
the candidate then receives a recorded semantic assessment against the previous
state and original observations. Loss of independent prior information and
unassessed useful evidence at 0.5 or above request reconsideration; unsupported
assertions and evidence links use 0.65. Preservation is screened more sensitively without requiring certainty
of every new inferred hypothesis.
Current boundaries must remain active to reach the portrait; retiring an obsolete
intention does not retire the person's refusal. A concrete reported outcome can
establish a scoped lesson without establishing a general preference.
These are error-screening thresholds, not truth probabilities or authority to
promote a hypothesis. Missing or failed assessments refuse admission; they never
silently bypass the check. No-change candidates are assessed too. The host
publishes a `host:reflection` receipt and any `host:understanding` snapshot in
one writer commit, together with the pending tool result when invoked. No-change
checks the exact revision too and does not mint another understanding snapshot.
An invalid candidate or stale snapshot permits one reconsidered execution, with
the refusal supplied as feedback; failure cannot become a successful no-op.
The receipt links the generation's terminal trace and the accepted assessment's
terminal head, retaining their actual outcomes and inputs on export; an origin
reference alone cannot retain a later return. Assessment is null when no assessor
is configured. Semantic assessment remains fallible and establishes no
proof about the person. Executions of identical inputs are reused after restart.
Generation waits use the deployment's generation bound (`BERRY_GENERATION_WALL_MS`,
ten minutes by default), not a separate conversational latency target; assessment
waits are bounded to eight seconds.
The reflection reducer uses the configured generation role and its reasoning
settings. Diagnostic effort comparisons belong to the eval's recorded program,
not the production seed. Original inputs, validation and semantic admission
remain the same across those experiments.
Its `effects: none` declaration makes it a reducer of the supplied input: it
cannot spend a generation loading those same inputs or store scratch work.
Abandoning either wait interrupts its execution. Failed and cancelled sessions
cannot supply a reusable successful result, and a cancellation's record is never
read as a candidate. One reflection identity has one live execution of a
routine: launching other input under the same identity interrupts the standing
one, which has no waiter left. An explicit caller's evidence-current
guard cancels an obsolete execution; automatic background review instead finishes
its immutable batch while new input accumulates for the next pass. Writer admission
compares the current understanding revision in either case. Schema errors, semantic concerns
and snapshot conflicts share the same single reconsideration budget. One topic stands
under one key: a candidate that adds a second spelling of a standing key (the same
words in the singular) is refused as a schema error is, and reconsidered.

The person's interaction with the machine is read in episodes, one notion for every
channel: the chat, a call and a captured recording are the same kind of evidence.
Composition's `Episodes` projects them from the record onto one timeline on the
machine's clock: a line's passages take the instants of their admission
observations (`utc`), a recording's words take its start plus their offset. An
episode is a stretch of that timeline closed by quiet on every channel at once
(`BERRY_EPISODE_QUIET_MS`, ten minutes by default; a development Cloud sets one
minute); hanging up or stopping a recording is not itself the end, and what
happened inside never decides where it ends. No rule reads a host: hosted,
desktop and self-hosted machines cut the same episodes, the host only decides
when the process is awake, and what came due while it slept is done when it
wakes. An episode holds the person's own words, words heard from others or played
by the computer (never attributed to the person), and the assistant's words to the
person; the machine's own publications, tool traffic and private routines are not
interaction. `Episodes` keeps no state beyond disposable caches; its readers keep
their watermarks as graph data and tell it what they have settled.

Composition's reflection observer reflects on-action: nothing is reviewed while an
episode goes on, and the portrait a conversation reads does not change under it
from its own words. Both generation and classifier must be available for
automatic review. Reflection starts from the instant it is first started; history
before it is not reviewed afresh. The timer that notices quiet keeps nothing awake.
An episode of heard voices alone, with no passage of the person's, is settled with
no classification and no generation.
Each closed episode receives one classification over the whole episode and what is
already understood, within the classifier's window: the understanding takes at
most a quarter of it, whole when it fits and as its compact portrait otherwise,
and the episode the rest. An episode scoring at least 0.7 is reviewed at once together
with the weak episodes waiting; weak episodes are reviewed together once their
scores add up to 1.5; a weak episode nothing salient came for expires after a day,
acknowledged without a generation. These are routing thresholds, never truth
probabilities. At most `BERRY_REFLECTION_DAILY` reviews (six by default) run in
any day; a salient episode past the bound waits for the window to reopen. One
review reads everything from the reviewed watermark through the last waiting
episode, across channels, within its model's window and at most
`BERRY_REFLECTION_TOKENS` (131 072 by default), the one bound on what a review
costs; nothing is left for a later pass. Fitting to a window drops nothing that
could fit: whatever fits goes whole; otherwise the assistant's words are shortened
first, heard voices next and the person's own words last, each tier to one common
length so the longest give first, and shortened passages are marked partial. Only
when even the least of every passage cannot fit are passages thinned out, evenly
across the span and lowest tier first. A token is estimated at four bytes, the
machine's one estimate. A line is scanned back to its first
admission at or before a watermark, at most 65 536 events; a longer backlog is
skipped with a warning rather than blocking review forever. From there each channel is
read as it grows: a newer head, or a recording's newer tail, is read back only to the
one already read, each event once, and what the reviewed watermark settles is let go,
so a commit costs detection what it added, however long a task keeps the chat silent
(a scan back to the watermark on every commit made a long task quadratic). Passive room audio is heard evidence,
not an attributed user statement. When the snapshot stands past three quarters of
either host limit, the review is also asked to remove resolved and retracted
entries and to merge duplicates, since a revision past the limits is refused.
Cost is thereby bounded per machine: one classifier call per episode and at most
the daily number of reviews of at most `BERRY_REFLECTION_TOKENS`, whatever the
traffic.
Durable `host:reflection-observer` state records two watermarks on the machine's
clock (assessed through, reviewed through), waiting episodes with their spans and
scores, and the day's reviews; nothing assessed is assessed again after restart.
A batch is published, with its addressed passages, the instant it reviews through
and its attempt count, before its first generation. A restart resumes that exact batch rather than
a window recomputed from the live graph, so the standing execution is adopted,
never duplicated beside it. A resumed batch whose revision receipt already stands is
acknowledged with that receipt, never reviewed again: a restart between the revision
and its acknowledgment wrote the same facts twice. Failure leaves watermarks and waiting episodes unchanged.
Up to two background retries wait 30 and 60 seconds, with separate attempt
identities so an abandoned generation cannot be reused while cancellation settles;
the attempt count is graph data and survives restart. An exhausted batch's episodes
weigh nothing afterwards: they ride along with the next salient episode or expire;
neither restart nor activation grants them another round. A failed classification
is retried the same way, after 30 and then 60 seconds, its attempt count graph data
beside the watermarks; an episode whose classification failed three times waits
weightless as an exhausted batch's episodes do, never retried each half minute.
An unreadable graph or failed publication waits for the retry timer, never the
next event. Shutdown cancels pending timers. Episodes lists the live lines on each
read and follows ended ones by identity until a reader has settled their latest
passage; the whole record is listed once per process.
New input does not cancel an automatic review or wait for it. Independent Machine
sessions continue while the reducer awaits its provider; only brief graph
publications serialize. Review itself never wakes a conversation.
Explicit reflect calls bypass the filter. Model instructions preserve scoped
hypotheses, alternative explanations and observed outcomes; no score promotes a
hypothesis to fact and silence is not an outcome. A repeated episodic request
does not state a general preference, and a correction must preserve independent
claims it does not contradict, such as an interest alongside a new boundary on
unsolicited recommendations. These are semantic policies,
not guarantees supplied by JSON validation.

Before each chat or voice generation, Composition supplies a compact portrait
derived from the selected understanding snapshot. Machine's generic background
observation port takes an addressed JSON value and records its contents and edge
with the observation; it assigns no application meaning. The ordinary context
projection presents string values directly as readable text under the same
data-not-instructions boundary, retaining their source address. Other JSON values
retain their structural presentation. The model does not need to choose a memory
read first. `world/understanding.schema.json` is the schema for learned entries: field
titles, descriptions and constraints reach both the llmjson reducer and the
generic Markdown renderer. Topic-key constraints are validated in this schema
as well as in explicit revision commands. The portrait selects complete active
entries within an 8000-byte rendered-body budget, including account data and field meanings,
prioritizing stated claims, and states its revision and omitted
count. The full snapshot remains readable. No separate portrait file or mutable
user-profile store exists; the addressed Markdown string is a derived view, not
a second editable state. Reflection receives the complete bounded JSON snapshot.

Composition's prospection observer checks active intentions against the last eight
outside inputs on the root line, after the conversation has finished. New inputs
or revised understanding permit another check; internal outputs cannot trigger
themselves. Text excerpts are bounded to 4000 characters per input, with explicit
source attribution and completeness. Binary material and omitted text remain
unknown. No external source is polled; time passing alone starts no work. Without
a bound classifier and review routine the observer is absent.

The private `intention-signal` classifier only routes a candidate: due at least
0.8 with invalidated below 0.5, or invalidated at least 0.8, runs the ordinary
`prospect` routine. These are policy thresholds, not calibrated truth. That routine
reads actual evidence, current understanding and the recent conversation, can
reflect a cancellation, and returns structured offer/reason/proposal data. It can
explicitly defer without waking the conversation. Only a useful offer publishes
a waking `host:prospection` input; the conversation owns any resulting response
and action under its existing authority. Classification is bounded to eight
seconds and review to sixty seconds; abandoning either wait interrupts its
execution. Shutdown withdraws the observer before closing World.

Checks and offers are graph publications, never a second queue. Their records
name the entry version, source event, snapshot and private executions. Restart
reuses an already launched execution of the same target and check identity.
Publication rechecks the current snapshot, latest outside input and latest root
reply in serialized writer admission, so cancellation, newer evidence and help
already given defeat stale decisions.
Waiting, deferred and failed checks do not repeat on the same evidence and
snapshot; an offered entry version does not repeat on later inputs. At most one
offer is admitted per source event. A materially revised intention may be checked
again; recurring work belongs to explicit timers or routines. Delivery is not an
outcome, and silence is not rejection. Historical decisions remain reachable.

What a person sees of the machine's own inputs is decided in one place, the conversation's projection
(`server/conversation.ts`, `delivered` and the chips), which the feed, the notices and the push all read; a client
draws what that page holds and decides nothing. Routine returns are model input,
never automatically presented as the caller's speech. The caller writes the
user-facing answer. Existing screen descriptors referenced by returned Content
produce artifact chips independently of that answer and remain available in
Screens. A fired timer's explicit say action is an authored message. Session
launches and recording openings remain chips; cancellation and runtime receipts
remain machine evidence.

A timer records one absolute UTC due time and a say, input or invoke action:
say is a reminder's stored words, which the fired record itself publishes on the root
line as Berry's own, with no effect and no generation; input wakes a computation.
Invoke uses the same routine/tool binding as a model call. A `session: true`
routine runs independently; no separate timer launch operation exists.
Its immutable identity distinguishes repeated equal requests. At clock admission
the writer rechecks time and pending status. Fired state and the ordinary action
share one publication; cancellation and firing therefore have a single order.
Cancellation after firing cannot retract work. A closed input recipient records
a failed outcome; busy admission retains the pending obligation. A busy invoke
cannot hold later due inputs or independent invocations. The physical clock is injected and
rechecks at bounded intervals; it never calls the Model directly. Stopping it
cancels waits, not obligations. On restart overdue occurrences are eligible once;
no timer promises real-time deadlines or wakes a powered-off host. Composition
keeps hosts with pending timers active rather than allowing automatic idle
parking. An explicit update barrier defers admission and preserves obligations.
It waits for work in flight (an active call, a busy line, a command a call awaits or
a process a session spawned), never for the machine's own module processes (an MCP
server, a browser's automation), which a restart ends and restores (Stan staging trace
2026-09-23: the automation of a browser a finished task had opened held a deployment
for nine minutes). Recurrence, local-calendar policy and chains of work are ordinary routine policy.

A passive recording is an immutable manifest identifying an ordered chain of
material Blocks. It owns neither a session nor a frame. Admission uses an explicit
zero-based source sequence: a retry of the same sequence and value is acknowledged,
a conflicting value or gap is refused. Raw media references, transcripts, speaker
labels and source timestamps remain source data. Ingestion stores a new manifest
as background evidence without starting a run. Closing prevents new chunks but
still acknowledges identical retries of admitted chunks. A snapshot is a fixed
manifest Address; later collection cannot change its contents. A transcript alone
does not imply retained audio or faithful acoustic replay. Capture, ASR and source
authentication belong to adapters, not to the recording value.

A recording session is a media session, as a call is: one signaling socket owns
the road, the sound goes to the Cloud speech stream, and every settled utterance
is appended as one chunk of one open captured recording with its span on the
capture's sample clock and the owner evidence beside it; a span the stream could
not carry is appended as a gap under the next sequence, so the source timeline is
never compressed in silence. The manifest is the only durable state: open means a
capture owns it; the person's stop flushes the stream and closes it with the
host's clock, a lost road closes it the same way, and recovery closes what a
dead process left open, while the model's own recordings are untouched. A
speech stream lost to its transport (a restarted Cloud, a lost wire, a worker
gone) is not a lost road: the capture keeps the sound since its last settled
span (a minute), reopens a stream with a bounded backoff, hands it that sound at
a pace under the Cloud's input bound and places its spans where it began on
the capture's clock; sound that outgrew the keeping is a `speech_reconnect`
gap. A refusal on its merits (access, budget, not offered, duration) and a
bounded run of consecutive losses end the capture with their cause.
The capture keeps each lane's sound beside the graph, in the machine's
directory (`sound/<recording>/<lane>.wav`, mono 16 kHz PCM16 whose sample index
is the capture's clock): the samples its streams heard, so a transcript line,
which names its lane and span, is heard again from `GET /recording/sound`, and a
recording can be replayed through another pipeline. The sound stays outside
Memory, so it can be let go while the transcript stands, and keeping never fails
the recording: a disk under its floor or a refused write ends the keeping alone.
A road carries one or two sources: the microphone, duplex on the offer's first
audio line, and, where the client gives it (the desktop shell's loopback on
Windows), what the computer itself plays, sent only on a second line. Each
source is a lane of its own speech stream on the capture's clock; the
computer's lane asks no owner decision and its chunks carry `played: true`,
rendered as `computer`, never as the person. Where the loopback stands, the
client opens the microphone with `echoCancellation: "all"` (every process's
playback as the reference; gain control off), so the speakers are cancelled
before the microphone is heard. On the machine, a microphone utterance is held
a few seconds, then dropped as echo when its loudness follows the computer's
lane or its words are the computer's of the same moment. A call hears the
microphone alone. A recording's microphone adapts nothing (no gain control, no
noise suppression, no echo cancellation beyond the loopback's), so it sounds as
the owner's voice profile was captured; on Android the profile reaches native
WebRTC as its `goog*` switches, the only names the engine reads. One
hierarchy carries calls and recordings: the `MediaSession` port with `Call` and
`Recording`, one composition owner with one active session and one duration law,
one socket law, and one client. The feed shows a recording's opening publication
as a chip, read from the root line's recordings at the page's head, and its
transcript pages by the conversation's window law under the machine's head.

Media owners attach to ordinary independent invocations, complete model exchanges
and release physical resources. An interface control starts the invocation or
attaches its media to one already requested by an authorized model. Pending media
requests are a read-only projection of open invocations and resource bindings.
Client attachment uses the same signaling and microphone permissions in both
cases; it cannot start a second invocation or attach to a closed/foreign one.
A voice
exchange records its ending metadata; its routine's `on_stop`
passes its execution history to a summary routine. A captured
recording invokes a speech routine, then binds its manifest to that invocation;
its live adapter waits for the capture's settled transcript, returning JSON data.
The speech routine's `on_stop` selects its subsequent processing. The host binds
the entry routine and speech capability, never a post-close summary callback.
Both continuations use the same Processor call/result mechanism. Empty transcripts
can select an explicit empty return. The summary routines write full Markdown
reports with the ordinary file tool, store existing screen descriptors and return
short text with an artifact reference under their declared output schemas.
Machine delivers that result to the initiating chat; its model writes the reply.

Processing a snapshot is an ordinary invocation: call opens a child frame and
launch opens an independent session only when work is requested. The seed's
summarize routine reads the supplied recording snapshot or conversation head and
returns new values with evidence references. There is no summary event, recorder
executor or implicit change from background evidence into a command. Summarizing
a live recording again uses a new snapshot; processing a historical snapshot never
silently selects the latest data. Host quotas bound pending timers, open recordings
and admitted value bytes; larger material is passed by ordinary Block reference.

An observation is a Machine-supplied value sampled for a ready computation's
next Model decision. Its predecessor selects that exact computation and decision
boundary; its value is an ordinary standing Block. It advances only `head`,
never opens or revives a frame, completes an invocation, or changes the argument.
It is invalid on a waiting or terminal computation. This is distinct from
operator input, model output, and a result belonging to an actual invocation.
The Model has no operation to mint an observation event. The observation is
data: its preamble carries no conversational framing to echo, only the sample's
attribution and the execution meaning of ending a turn. The pictures scroll:
media (image, video, audio, PDF) stands in the compiled window newest first within
`mediaBytes` (the composition ties it to half the byte bound), and by recency
measured in the person's exchanges: a picture rides whole through every
generation of the exchange that received it and through the next exchange (the
newest of them whatever the budget), then it is named in its own message by a
stub stating that it did not reach the model's eyes in this window, with its
reference and size, so `load` puts it back for the exchange that asks (a
picture that rode in every later request cost a window its size each time: a
4.9 MB video riding through small talk made every reply a 25k-token request);
a frame-by-frame look at a video thus fills the window in bytes without
breaking the request. Two walls, one
pressure: the model's own token fill and the machine's byte count of the
projection each start compaction on their own, whichever first; a window of
pictures is empty in tokens and full in bytes. The token wall is the catalog's
`window`, its context less the output a request reserves, and the catalog's
context is what its pinned host serves (`cloud/scripts/catalog-windows.ts` proves
each router row live). A provider's refusal of a window's size is `ContextOverflow`
on every road; the machine narrows that program's window to what fit, compacts at
the wall and generates again, at most three times in a row with nothing generated
between (Stan staging trace 2026-09-23: a task grew to 296 602 input tokens under a
catalog context of 1 048 576 its host did not serve, met HTTP 400 and died).

An output without `source` records a Model generation. `source="machine"`
records invocations initiated by the Machine; it admits only invocation items,
with no model words or opaque continuation. `Processor.invoke` shares the same
output lowering, frame creation, handler scheduling and result correspondence
as Model calls. Its launch and running receipt are machine-attributed user
messages, never fabricated assistant calls. Its final child result uses the
ordinary result projection. A Generation cannot mint machine authorship.

A response may yield without returning its invocation. `finishReason: yield`
records ordinary output with `awaitInput: true`; it admits no tool calls, cut
generation or final-budget admission. This decision survives export and restart.
Activating input or a result clears the wait; background input and mere child
progress do not. If activating input arrived
during the generating snapshot, the output stays ready to consume it instead of
parking over unread work. Machine waits without polling the Model, bounded by
its input timeout and caller cancellation. A line the composition names held
(`held`) has no input clock: whoever holds it open from outside the machine ends
it, and only the run's deadline bounds its wait. The session's kind says which
lines those are, a call being one, held by the person until they hang up and
ended by its media session's closing. No voice, socket or media type enters
this rule. Provider adapters distinguish response completion from invocation
return; a completed spoken sentence alone must not end the call session.

An invocation is exactly two standing graph values:

```text
Invocation = Tool Address x Argument Address
```

The Address is held by an event edge and becomes visible to the callee without
copying or recursively expanding its graph. Values use one JSON notation with
reserved reference literals: an exact `sha256:` followed by 64 lowercase
hexadecimal digits selects a Block. Complete reference tokens inside text bind
the same edges, including inside JSON-looking strings and object names. Tokens
cannot be embedded in a longer alphanumeric or underscore token. One Processor
reference scanner governs materialization and final speech. A standalone
malformed `sha256:` operand is an error. In a Model proposal, unique visible
`sha256:` prefixes are resolved to full
references before materialization; neither spelling creates authority. Outside
that window, local references cannot be stored as unresolved edges.
Every recognized reference must pass the
calling boundary's authority check before the value is appended.

All materialized values, including strings, use canonical JSON bytes. Thus
`"1"` and `1` are distinct; decoding retains the value notation. Object fields
carry roles and arrays carry order and repetitions. References derive the complete
edge set, independently of traversal order.
A top-level reference selects the existing Block without wrapping it. It may
select any Block, including raw file bytes or a ContextDescriptor.

The same materialization operation governs `store.value` and invocation arguments. Model links must be visible; a connected handler
can resolve only links carried by its argument's edges. Validation precedes the
value append. Host materialization uses the same notation and verifies standing
links without a calling Model visibility check. A raw `call.tool` selector is
explicitly an address field and uses the same reference-literal spelling.
The execution record retains none of this boundary provenance. There is no absent
argument in Processor semantics. A source frontend that exposes a zero-argument
entry supplies the Address of its ordinary unit value.

Input, output, and return content use this algebra:

```text
text(value) | data(address, mediaType, name?)
```

`data` projects the addressed Block's
bytes as a native model content part under a canonical lowercase IANA media
type. On outside input, and on binary Model output, Processor first appends the
bytes as a leaf and records `data(address, mediaType)` in content. Input,
nonterminal output and return address an ordinary canonical Content Block.
An output keeps invocation items in place and indexes its non-invocation items
into that Content sequence. The content stands before its execution record;
it has no predecessor edge. Outside text binds no printed references, while
accepted Model text binds its validated references. Historical inline records
remain readable and retain their execution record as their displayed source.
All retain the bytes in the execution closure. There is no Blob,
Attachment, Media Block, registry, URL, filename, or encoding in Memory.

There is no mutable event. A later fact is another Block whose `predecessor`
names the earlier head. Several successors of one head form a cactus stack
over the DAG.

Only the selected `head` is mutable outside Memory. All registers are a pure
fold of its predecessor line:

```text
Registers = { head, base, sessid, frame?, context? }
```

- `head` is the selected newest event.
- `base` is the inclusive beginning of the message window on this computation's
  predecessor line. It is independent of invocation ownership. Context walks
  from `head` back to `base` and presents the selected messages oldest first.
- `sessid` identifies the computation space, analogous to a processor ASID. At
  initial origin it names that space's origin event; context frames inherit it.
- `frame`, when present, is its most recent context frame. The current
  computation segment begins after `frame`, or after `sessid` at the root.
  Selections and results in a shared ancestral prefix are history, never runnable
  work of the current computation.
- `target` and `argument` of a frame are derived from the invocation at its
  request and slot. Neither is repeated in the frame.
- `context`, when present, selects a ContextDescriptor for subsequent decisions
  in this computation. Otherwise its origin or invocation supplies the target.
  A new frame starts with its own invocation target, not the caller's selection.

`Processor.context(head, target)` appends a context selection, or returns the
same head when the descriptor is unchanged. It changes neither readiness nor
pending work and creates no conversation message. It preserves `base`, `sessid`,
`frame` and the original argument. Old heads still compile their old instructions;
exporting and restoring the new head retains the selection. Machine exposes this
through `updateContext(Bundle)` between runs. An admitted generation cannot
commit across this transition. Previous token usage no longer measures the new
context; pressure falls back to the current projection until its next generation.
The scheduler selects future compaction from the current root, while recognizing
compactors selected by earlier root versions when finishing admitted maintenance.
That recognition is a disposable projection of recorded context selections;
changing or removing the installed compactor cannot turn an old maintenance return
into another user-facing generation.

Machine start appends `origin(target=root, argument)`. Both operands must stand,
and the target must decode as a ContextDescriptor. Origin has no predecessor and is the zero of its line.
Its address becomes `head`, `base` and `sessid`, so the initial event window is
empty. Any Model that produces a Generation can be replaced without changing
the imported Bundle.

## 10. Context compilation and addressability

Every Memory-backed value shown in Context names its standing source explicitly.
Message `address` carries that provenance separately from raw content;
native calls carry their request, argument and target references plus the stable
invocation ID. The source is the Content Block for input and assistant words,
the returned value for results, the sample for observations, and the request
record for running receipts. Private child frame heads are not exposed by receipts.
The descriptor's system and the pinned argument each name their own source.
Native tool descriptions name their descriptor or connected-tool Block as a
projection; the native name and parameter schema remain unchanged. The synthetic
raw `call` definition has no invented Block.
Synthetic role framing and correction prose need no invented Block.

Context carries raw `system` text with `systemAddress`, and the pinned argument's
text, address and semantic notice separately. The compiler bakes no source wrapper
into them. `model.ts` owns address rendering; the catalog selects `address_format`
for the model adapter. `line` uses `[sha256:<12 hex>]`, one newline, then content;
`address` uses `[address=sha256:<12 hex>]`, one newline, then content.
`xml` uses `<block address="sha256:<12 hex>">`, one newline, content, one newline
and `</block>`. The default is `line`; the current catalog selects `line` for
GPT-5-mini and `address` for MiniMax-M3. One selected format renders system, argument,
messages, media sources and tool descriptions for the entire provider request.
The common metadata instruction is added once to that request's instructions.
Changing presentation writes no Blocks and does not change opaque continuation
identity; the adapter can render the same standing context in either format.
The prefix must uniquely identify a visible Block;
otherwise the label carries its full `sha256:` address. The same reference
without brackets is used directly as an operand; accepted prefixes become full
references before storage. The spelling and token rules live in `utils/reference-text.ts`;
Processor alone resolves them against visible graph authority.
Adapters render labels from explicit provenance, never by discovering addresses
in content. Media parts name their byte Blocks. Range notices identify excerpts.
There are no presentation-view types. Native tool receipts carry
one flat `[request=… argument=… target=…]` line beside their source and result;
their native call ID supplies the pairing. Argument values remain unchanged.
Labels are presentation, not a parsing or authority protocol. Native roles keep
their meaning. Models produce content normally; only after storage can a later
request show its address. Model output is not stripped based on label-like text.
Compilation does not append Blocks. Visible source references participate in the same bounded
address authority and base pruning as all other shown references. Passing a
content reference transfers that value's closure, not its execution predecessor.

Every generated text part is checked against the generation's visible references
before accepting Content, including text beside a tool call or under a limit.
An invented reference rejects the whole proposal through the ordinary rejection
path; it cannot fault execution while appending the output or execute a call from
that rejected proposal. Rejected words remain literal unbound data. Native call
metadata belongs to its paired tool receipt, even when results arrive out of order;
the adapter does not teach the assistant to author metadata through synthetic
assistant messages.

`Processor.setBase(head, value)` records `base(predecessor=head, value)` on a
ready computation. `value` must already stand on that computation's own line,
or name its caller's base at the frame's fixed predecessor snapshot, and begin
a complete message exchange. The addressed event is included; earlier
messages, including the initial argument when displaced, leave the window.
Moving backward may expose earlier messages again. A base write produces no
model message, summary, copied history or separate persistence channel.
System text and tool bindings still come from the current invocation.

The move changes `head` and `base` only. Readiness, pending calls, result
correspondence, `sessid` and `frame` derive from the full execution line. A base
cannot split a native call from its receipts or a deferred delivery from the
response ahead of it. An in-flight generation cannot commit across a base write;
its original snapshot no longer describes the selected window. Opaque provider
continuation preceding the write is dropped, while later continuation remains.
Direct address visibility comes only from the selected messages, system and tool descriptions;
text and JSON input already displayed to the Model grant references that are
backed by their own graph edges. Hidden edges and unbound address-like literals
grant nothing; reading an envelope a second time is not required to use a link
already shown in its native text. This does not install direct tools.
displaced blocks remain immutable in the execution closure. Replaying that
closure restores the same base and window. Window validation may inspect the
earlier execution prefix to reconstruct pairing and delivery order; that prefix
is not sent to the model.

Setting a child's base to its caller's snapshot base inherits the caller's
already projected window before the child's own argument and history. The
source ends at the frame's predecessor; subsequent parent events cannot enter
it. Parent message roles and call identities are retained with explicit source
provenance, while parent observations and opaque provider continuation are
excluded. The child's system and callable bindings remain its own. Only its
sampled observation is marked `observation: true` in Context. Other machine
messages, including automatic launch descriptions, retain their chronology and
authorship when inherited; machine authorship alone is not a sampling marker.
The child's own frame supplies runnable calls and the live invocation ledger. Inherited
visibility is restricted to addresses actually shown; there is no copied
history argument or inherited access to an unshown predecessor. Returning base
to the child's frame hides the inherited prefix again. This is a general window
operation, not a special compaction event or Memory type.

Before a model step, the Processor deterministically compiles the selected line
into a context:

```text
request  = origin Address, or the exact frame request:slot
system   = rendered text at the current ContextDescriptor's system edge
messages = messages from base through head in delivery order, plus observation at head
tools    = direct ContextDescriptors + connected tools + visible raw call
```

The execution line is an event stream; the Model boundary is a message stream.
At origin and at a new frame, `base = head`. For routines permitting calls, the invocation argument is rendered
once in its own addressed region after the descriptor's system text; this pin
survives a base move. The first user message is a derived execution directive,
not an `input` event. It begins with `Execute this invocation using your instructions.`,
then names the pinned argument's address or states that the argument is empty.
The same execution directive applies to every origin and child frame: the
context has already been invoked. Even an empty-object argument names its Block
in the system region. This changes only
the Context presentation, never the argument Block or its identity. Input becomes
its user content with structured `origin` and `wake=false` metadata when present.
Portable provider presentation labels that origin and background status outside
the addressed content, preserving its bytes and granting no origin references.
Background delivery does not advance the media exchange age. Output becomes an
assistant message with optional calls, and a
rejected invalid Generation becomes one user-role correction for the next Model
step without becoming operator input. A routine's first selection projects one
native tool receipt `{invocation, status:"running", message}`; subsequent selections remain
unprojected. The receipt explains in plain language that this call successfully
started a child, its answer or execution error will arrive automatically in a
later machine message with the same explicit invocation ID, and calling again
starts separate work rather than polling. It explains that independent work may
continue; otherwise ending the assistant turn without calls waits for a child
result or new input to resume it. This is Processor-owned presentation of the
standing execution laws, shared by named and addressed routine calls and all
Models. It adds neither a scheduling operation nor a task-success claim.
Machine-initiated calls identify their argument Block without copying its value
into the caller's window. The child receives that value normally; the caller can
load it by address. Repeated deterministic checks cannot duplicate their evidence
in the caller's context merely by running again.
The receipt's addressed provenance is the initial frame; it is not
the child's output or a new value Block. Its later result projects a user-role message with `source:"machine"`,
the same `call` identifier, and the result Address. This is a machine execution
event, not operator input or the parent's own speech. Connected results remain
native tool messages. There is exactly one native result per call; a routine's
completion is never a second tool result. The admission observation identifies
the snapshot consumed by a generation. Input and completion events arriving
after that observation are delivered after its response, so stale assistant
words cannot appear to acknowledge facts they never consumed. If that response
opens a native call batch, delivery follows its complete receipts. A new
observation also releases arrivals from a cancelled generation. Incoming messages
retain their relative order; their graph events remain in actual arrival order.
No new decision event or scheduling barrier is introduced. The system remains
the separate system projection. A call identifier is exactly `request:slot`; a
result's `address` identifies its returned Block. Its `call` identifies the
invocation that produced the observation. The underlying result event still
holds its value Address; changing its presentation creates no new event.
These fields are the model message algebra, not provider identifiers.
Text and addressed data remain ordered content parts. Compilation reads the
addressed Block into a transient `{address, data, mediaType}` part; clients omit
the bytes and providers encode them in their native multimodal wire shape.
Base64, data URLs, image/audio/video/file discriminators, and media previews exist
only in transports and adapters. Provider adapters render addressed UTF-8
text/plain and application/json data as native text content while preserving
the addressed content part in Context and the graph. This permits structured
outside evidence to retain graph edges without requiring a binary-file modality.
PDF is addressed data in this same algebra. Compilation preserves bounded native
media and counts its bytes separately from text pressure. Recognized PDF bytes
returned by `load` or a file read use that same path; an explicit byte window
still inspects raw bytes. The catalog declares `modalities.input` and `modalities.output` independently
using `text`, `image`, `audio`, `video`, and `file`. `Modalities` validates and
freezes both lists; omitted fixture configuration is text-only. Every shipped
model declares both lists explicitly. There are no image/PDF capability flags.
Effective capabilities are the intersection of model, protocol and host
allowance. Unsupported media remains an honest addressed reference; it never
enters a transport that would refuse the entire conversation. Native `file`
input currently renders PDF; other file formats remain available to tools.
Output modalities bound the requested and admitted native generation; an
undeclared output modality fails explicitly. Tool-call operands and opaque
reasoning are protocol structure, not additional modalities. Only the Model adapter
selects native file input or an honest type/size/address notice that the contents
are unavailable to this model; the notice states the fact and names no road, which
is the seed's. A routine names the modalities its row must read in its `model`
block, spelled as a catalog row spells its own: the role's row runs it when it
covers them, else the first generation row in catalog order that does, and with
none the routine is withheld. The seed's `look` reads pictures this way for a line
whose row cannot see them. OpenRouter native PDF requests explicitly require
its native parser, never an implicit paid OCR fallback. Unsupported documents
are processed by model-selected Computer programs, described by the ordinary
document-work descriptor; neither Processor nor load extracts document text.

Persistent interaction is independent of media modality. Catalog rows declare
`class: live`; ordinary model pickers and `ModelFactory.create` admit only
generation models. `ModelFactory.openLive` creates a separate session resource for
an already compiled frame window. `LiveSession` implements the same `Model`
port: complete calls become ordinary Generation operands, spoken responses yield,
and PCM, playback cuts and modality-specific usage travel through a separate
event sink. A transcript enters through the host's addressed-input callback;
the adapter receives its saved input-event address and never owns Memory or a head.
An audio transcript whose native input already exists is not replayed as another
human utterance. Output audio is generated audio, not proof of actual playback.

The compute organ has three classes, one axis in the catalog and in the seed,
named by what a frame does on them: `generation` is the `Model` port, `live` the
`LiveSession` port, `classifier` the `Classifier` port, typed questions over a state
answered with calibrated probabilities and no text, the System One wire. A row
declares its class; `ModelCatalog.names` lists a class's rows, generation by
default; `ModelFactory.create`, `openLive` and `classify` each open one class and
refuse the others, so no picker, projection or rate card mistakes a classifier for
a model a frame runs on. The port's data is the contract's: `classifierQuestions`
admits named, typed, worded questions with bounded options (255) and levels
(10); `classifierAnswers` admits one answer per question of its type, a choice
among the options asked, a score within the levels asked, every probability a
probability, so a road's answer enters the machine checked and never by the
vendor's promise alone. The classifier adapter is one HTTP exchange under the same
transport observation, backoff and attempts as the Responses road, on the
router's decisions endpoint or a gateway's base URL; its usage rides under the
catalog's wire id.

A program declares the model it runs on, and the catalog binds it. The
definition's `model` block names the class, generation when absent, the language's
own law; the role, the class when absent; and the class's parameters within the
row's ceilings, effort and window for generation, voice for live. It names no
provider and no wire: the seed is the product's and travels between
deployments, the rows, hosts and prices are the catalog's. The catalog's `roles`
bind a name to a row: a class name is its class's default, checked; a class with
exactly one row needs no name; several rows and no name are no default, since an
order is not a choice. The composition binds every role the seed's programs
declare once at boot, `BERRY_MODEL_<ROLE>` for the run, then `roles`, then the
class's row, and logs the binding; a role bound to a row of another class is a
fault at boot; a role with no row leaves the program withheld: not on the
surface (`Processor` compiles it out of the offered routines) and refused by
address with the reason, as a computer's tools are absent without the computer,
so a catalog without an organ still boots, and the compaction ladder skips the
rung. The words of a question are a prompt and live in the seed, never in code:
a routine of the classifier class carries `questions:` in its frontmatter, is
compiled and linked as any definition (no `tools`; `session` remains independent of model class), and its frame
runs the same frame path as every other, with one difference the composition
makes at model selection: a frame of such a program gets `classifierFrame`, a
`Model` whose one generation asks the questions of the Classifier port over the
frame's argument as the state, the program's words as its context, and answers
with a stop whose text is the answers as JSON and whose usage is the road's. So a
classification is an output event and a return like any generation's, metered,
guarded, replayed and priced by the same laws, and the machine and the
processor know nothing of classifications.

The seed's attention program is the first classification the machine asks for the
person rather than for the window. The server knows who is looking: each
client's word on its events socket. When a client asks for its notices while
nobody is, the notices page asks the composition's attention owner once per
reply it names, by the reply's event address; the owner launches the program
as a session of its own off the chat line, waits for its ending, and reads its
answers, urgency and interrupt, into the notice. This private decision’s ending is data for its caller. The assistant explicitly
binds the routine as private; classifier protocol alone never hides a session.
Machine lists no session of a withheld routine among those the model addresses. The record is the only memory: the launch's
argument names the reply, so a second client, a second page or a restart finds
the classification and never asks twice. A client under 0.5 on `interrupt` shows the
notice silently; an unclassified notice shows as it always did, so a machine
without a classifier row loses nothing but the quiet.

The task seed declares its completion policy in `on_stop`. A model stop retains
the candidate; register and projection expressions bind the request, the entire latest
candidate, subsequent external inputs and paired actions/receipts to an ordinary
classifier invocation. `calls(head)` projects the existing call view within 24 KiB:
failed and pending acts first, then recent successes. A failure that a later call of
the same tool returned past is `superseded` and ranks after open failures. Publication
by a link in the stop's words is evidence: each `screen:` or `sha256:` destination is a
`publish` item listed first. Each web link of the stop's words that no read of the
line opened (a fetch of the page or a success status, a browser step's own address;
never a search result) is a `cite` item with outcome `unopened`, listed after the
`publish` items, and a refusal names it (Stan staging trace 2026-09-23: 38 searches,
no page opened, ratings cited from snippets). It excludes machine maintenance and the machine's own
check calls, source-code bodies and binary payloads, retaining action subjects and receipts' address,
full byte size and first 512 characters. `inputs(head)` projects subsequent external
inputs newest first within 8 KiB and 2048 characters per input. Both declare omitted
item counts, and inputs declare omitted characters. Partial evidence is unknown,
never proof of absence; raw `history` remains available for flows that need a transcript.
The candidate remains separate: a promise of future action at stop is unfinished work.
The declaration
requires `covered >= 0.5` and all declared defects below `0.5` to return the
candidate. Otherwise it resumes the same task, and the refusal names each unmet
question with its value, its instruction and the facts the check read, never a bare
score, and forbids delivering the answer by `send`. After two refusals the third stop
is admitted with `unconfirmed` naming the unmet questions: a stochastic verdict bounds
the work, it never withholds made work forever (Stan staging trace 2026-09-23: a
finished page was refused 12 times and never reached the person; a search was checked
63 times for 14.46 M input tokens). There is no TypeScript completion gate or
completion-off switch. Invalid classifier answers, a receipt that answers none of a
question, unavailable classifiers and provider failures never become branch data, even
when a failure receipt has an `error` field just like a valid structured return: the
check could not run, so the candidate is delivered with `unconfirmed: [unchecked]` and
its delivery says the check could not run (phone 2026-09-20: a finished site's check
failed on the provider twelve times, the task was sent back to work and the site never
reached the person). A check whose refusal is not a resume stays a gate, and its
failure fails the invocation. Cancellation
ends the check and its owner. The resume bound, model bounds and a deterministic-transition
bound of 64 times the run step allowance prevent unbounded continuation work.
Outside input received after the candidate forces model resumption before return.

Continuation state is a `control` event. Its path selects a branch or expression
occurrence in `on_stop`; null means the model has resumed. `at` names the frozen
stop output event and `request` identifies a declared call. Its ordinary receipt
supplies the expression's value; no duplicate result register is stored.
A cold fold and a compacted model window recover the same position from the graph.
Settled calls are consumed, not dispatched again. A host-completed live exchange
uses `complete` to enter the same continuation as model stop; forced termination
uses `finish` and never runs success continuations.


Call composition supplies a bounded recent conversation as an explicit initial
argument, derived solely from the standing root and its host-owned voice sessions.
It includes source events and the snapshot head for ordinary addressed recall;
it is quoted past conversation, never a new request or an inherited tool grant.
An oversized recent message contributes an explicitly marked UTF-8-safe excerpt
within that same byte window; it cannot erase the entire recent conversation.
Before opening or advancing a live provider, voice-call composition projects every
binary content part to its type, size, name and standing address. Text and JSON
evidence stay readable; microphone audio uses the separate live input port.
This applies equally to inputs, task returns and tool results, including `load`,
regardless of a provider's visual capabilities. File contents remain in Memory
and available to delegated tasks and clients; a call neither uploads them nor
claims to have inspected them. Projection precedes transport encoding and request
size admission, so a returned attachment cannot end the call by inflating its request.
Redial creates a new `sessid` and media owner without resurrecting an old session.
Hangup records the media outcome and enters the routine's declared continuation.
The summary routine receives the call's history through the same register/range
expressions as any other pipeline; the media owner assembles no second transcript.
The selected session remains reachable for recall, without joining or waking its
initiator. There is no separate call-memory
database or implicit history inheritance in Processor. Chat and delegated requests
use the same receiving frame and capabilities, retaining their distinct provenance.

Vendor SDKs own their protocols: `openai` Realtime and `@google/genai` Live.
OpenAI disables automatic responses and uses an explicit input window on each
response, with native microphone-item references only while they remain visible.
Gemini 3.1 has automatic speech turns and a session-level tool table. Its adapter
seeds historical roles once with the SDK history configuration; subsequent text
uses realtime input and function receipts use native tool responses. Native
setup for a new invocation does not synthesize a human request: its opening
directive stays in history and the session yields until actual input arrives.
Native
function schemas declare concrete types. Values outside the vendor's schema
subset use reversible JSON text, decoded before Processor admission and encoded
again when projecting historical calls. Original tool schemas remain authoritative;
no function name or machine tool receives a special provider-side implementation.
MiniMax's schema-dependent tool grammar uses the same reversible JSON-value codec
for unconstrained operands. Each Responses request binds its own immutable tool
schemas; concurrent frames cannot change one another's argument interpretation.
That value grammar decodes valid JSON exactly and preserves other text verbatim;
repair must not turn prose containing commas into a fabricated array.
Decode precedes Processor admission, and replay uses the original native
continuation or re-encodes the recorded value. Arrays are never guessed into
parameter objects and model-generated tool-like prose is never executed.
Native call IDs, names and encoded arguments belong to the provider continuation;
Processor may resolve an addressed call to a differently named target. Receipt
correlation follows invocation order and native identity, never target-name equality.
If Processor refuses a native call before admitting its invocation, that call is
absent from the compiled window. The adapter replaces the stale provider session
from that window instead of leaving it waiting for a nonexistent tool receipt.
Its adapter
retains the conversation prefix and native IDs; changed tools or removed dialogue
require a fresh SDK connection seeded from the current window. Ephemeral,
host-enforced execution gauges are excluded from Gemini's persistent dialogue;
they must not become repeated speech prompts or force a reconnect every step.
Gemini may compact its ephemeral native audio cache; durable transcript history
and addressed recall remain in the graph. A changed Processor window still
replaces the native context. A planned GoAway may renew the connection only from
a current vendor-declared resumable checkpoint, preserving the session and native
tool IDs. New writes invalidate stale checkpoints. Inputs during renewal have a
bounded queue. Ambiguous failures never automatically replay tool calls.
Only structurally complete call operands reach Processor, using the same JSON
structure check as request/response models. No SDK callback executes tools.

Gemini's SDK setup wait runs in a bounded worker resource because its Session
handle is unavailable until setup completes. Terminating that resource releases
even an unfinished handshake; worker placement changes no frame or model
semantics. PCM queues, response bytes, setup and generation have explicit bounds.
Call lifetime is owned by caller cancellation; an explicitly supplied duration
remains a hard bound, but ordinary calls have no artificial preview timer.
The pinned Google SDK's missing history-field projection
is corrected by one hash-verified installation patch shared by source installs,
Desktop packaging and hosted images. It never replaces the SDK's connection,
authentication or message handling; changing SDK bytes requires reviewing the patch.
Old-connection callbacks are fenced during replacement.
Gemini's response timeout measures stalled output, not the length of speech.
Substantive output renews the idle deadline; usage-only messages cannot renew it.
Received PCM grants its exact remaining realtime playback duration before that
idle deadline: Gemini can generate audio faster than playback and defer the
native turn boundary until playback ends. Interruption discards that allowance.
An explicit generation wall and the session lifetime remain absolute bounds.
Gemini speech settles at `turnComplete`, including trailing usage, rather than
`generationComplete`; tool batches settle on their structural call event.
An explicitly completed silent response also releases a pending generation;
absence of audio does not invalidate the provider's completion boundary.
Usage events also preserve text/audio/image token details for hosted reconciliation.
Usage reports carry an occurrence identity: OpenAI response/item IDs and Gemini
connection-epoch/response ordinals. Equal counts never imply equal occurrences.
Gemini metadata updates replace the current response snapshot; its final snapshot
is published once at native `turnComplete`. Closing or replacing a connection
flushes its last received, unpublished snapshot even without that boundary.
Metadata updates and intermediate Processor tool batches are never separately
charged as additional occurrences.
These identities describe observations, not money or proof of a fully settled
session. Closing media does not prove that every billable provider effect has
reported usage. Incomplete reports remain incomplete rather than guessed zeros.
Provider shutdown or GoAway is explicit; an old graph cannot silently redial.
Composition binds one ephemeral call resource to its Processor-minted origin.
It selects the voice model once, passes the session cancellation scope into the
vendor SDK and persists settled speech through World's ordinary addressed input.
Token-window pressure follows that session's selected model, independently of the
parent chat model; observations and compaction use the same bound.
Context retains both the Content address and its input-event occurrence. Repeated
words can share content without aliasing their distinct native microphone items.
The SDK binding uses that event address; display still uses Content. A yield
keeps the connection open without another inference request. Hangup, setup
failure, the caller's own duration or the provider's final refusal closes that
scope exactly once; a stalled or cancelled generation, a lost provider
connection, a provider internal error or a media sink hiccup fails only that
turn or drops those bytes, and the media session reconnects from the record
within its recovery window, so a call ends by the person's hand and not by a
timer. Work sent to the parent continues under its own owner. Setup callbacks arriving
after closure cannot deliver speech or retain a late SDK handle. The complete
call has no implicit preview lifetime. An explicitly composed duration is bounded
to thirty minutes; provider/account admission and cancellation remain authoritative.

`seed/voice` belongs to the same source set as the shell and every other language
computation, reusing messaging instructions by ordinary transclusion. Its
`voice` entry is an ordinary descriptor with the existing `send` tool. The
composition reserves that source name for host-launched voice invocations.
The reservation includes historical descriptors with that name, even when a
Model attempts to invoke one itself; none may fall back to request inference.
Recovery closes selected voice sessions whose media owner was lost, including an
older version of that descriptor. It neither redials nor
starts paid parent inference. An unbound voice computation never falls back to the
chat model. A supplied hosted Model factory without `openLive` offers no calls;
composition cannot bypass it through local provider keys.

Voice call signaling is an authenticated `/voice` WebSocket over the same transport
access policy as other machine routes, and recording signaling an authenticated
`/record` one, offered where the composition can transcribe. A socket owns one
media session and one media peer; it owns no head or execution loop. The socket
law is one, with the kind of session its subclass's: it advertises what it
offers and the ICE servers, accepts one `start` and opaque `signal` messages, and
publishes the owner's identity, a call's sessid or a recording's id, after media
and owner setup. Inference starts only after the media peer is
connected. Closing the socket, revoking its grant, resetting the machine or
stopping the server releases both resources. Reset fences new admission before
waiting for media cleanup; late readiness cannot start work in a new generation.
The composed generation lifetime also retires unfinished negotiations when a
host resets or shuts down directly, before any call session exists.
Handshake time, signal size and pending count, concurrent handshakes, output
backpressure and half-open connections have explicit bounds. Usage stays with
the supplied model authority, never the signaling socket.

Reviewed live failure codes cross SDK, inference transport, call lifecycle and
Glass unchanged. The call's return records its code alongside the ending reason;
private SDK error text and credentials never cross this public boundary. A
provider failure, account refusal and time limit must not collapse into a generic
connection error. Restoration does not replay unacknowledged speech or tools.

The composed MediaPeers port is independent of the call model. Its WebRTC adapter
uses Werift for ICE/DTLS/SRTP and Libopus through opusscript for mono PCM encoding,
decoding and native sample-rate conversion, on a worker thread of its own per
call, so a pause of the machine's loop reaches the road as late PCM its ring
absorbs and never as a late playout tick. It accepts one duplex Opus audio
track and preserves the negotiated payload type. PCM queues are bounded rings;
playout runs at 20 ms with a 48 kHz RTP clock, including silence. A late tick
sends every frame that fell due within a 200 ms catch-up bound, in step with
the audio's own clock, so a stalled event loop costs jitter the receiver's
buffer absorbs and never a hole it must conceal; only a longer stall skips the
RTP time it lost, so a pause never returns as a burst the receiver must
squeeze. Every ten seconds the call's log carries both sides of the road: the
pacer's late frames, skipped slots and underruns with the loop's delay, and the
browser's jitter-buffer concealment, stretching and round trip. Interrupted
speech clears queued audio without resetting the clock. Normal completion may drain at
most three seconds; transport failures and hangup stop playback immediately.
Closing releases codec and network resources, including unfinished negotiation.
The media worker closes its message port and drains native work before exiting;
the parent joins that exit, not only the close acknowledgement. Only a worker
that fails to exit within four seconds is forcibly terminated. Terminating just
after a close receipt could interrupt certificate generation and abort Node.
Both media endpoints use the same bounded connection-grace owner. A transient
disconnect allows ten seconds for ICE to recover; repeated disconnect events do
not renew that deadline. A connected event cancels it; terminal failure and
explicit closure release it. Recovery never starts another Model or replays tools.
ICE/TURN configuration and UDP port ranges are explicit deployment inputs, not
model or graph values. No third-party STUN server is selected implicitly.

Shared Glass controls and web/native microphone leaves consume these ports;
Cloud composes incremental admission and deployed TURN. A hosted factory without
live authority still refuses calls before creating a media peer.

Connected results and executor failures use bounded Block projection. Normally
completed context results use the final-message projection described below.
An untruncated Block whose JSON notation reconstructs its complete identity,
including edges, retains that JSON value in projection. Machine observations
use an addressed `application/json` data part. This uses the existing content
algebra and adds no Memory type. Processor presents each invocation result as
`{invocation, request, caller, result:{address,value|content}, references?}`. `request`
spells the existing invocation's output Address as a visible reference: a receipt
keeps an explicit road into its own recorded history after a window move. It is
not the current head, a second invocation identity, or the callee's private head.
Routine completion
also includes `source:"machine"` and `status:"completed"|"failed"`. Completed means
execution ended, never that its answer is correct. The result
object names the returned Block itself; a child's final text stays inside its
content field, attributed to that invocation. Attribution and the returned
Block precede linked evidence in the transient message; canonical Block bytes
are unaffected by this presentation order. Numbers, strings, objects and
arrays retain their actual values. Raw bytes, noncanonical JSON and JSON that
cannot encode their Block edges retain their bounded byte/edge presentation.
Adapters only encode these already-composed content parts into native messages;
they do not construct an address/value wrapper or interpret execution facts.

Every direct result edge is listed separately by exact Address. For a normally
completed child result, Processor may show its UTF-8 content within one shared allowance of min(resultBytes, 4096)
bytes, in canonical edge order. This is a one-level projection, never a recursive
closure expansion or implicit selection of a final artifact. Each entry states
whether its content is shown. Unshown entries carry exact `load {from}` operands.
A shown Block's own edges are listed and become visible like an explicit read;
their contents are not expanded. The allowance bounds preview data, not reference
metadata. Previewing creates no Blocks and changes no stored bytes. Invocation
identity and caller identity are execution facts, never a judgment of task success.
Connected results, including load and store, show the selected value and list its
neighbors as unshown with exact load operands. They never preview those neighbors
or grant visibility to their unprinted descendants. A read of B must not also
unfold C merely because B points to C.

An observation uses the same bounded value projection as a tool result and
exposes its value Address and projected edges under the ordinary visibility
law. Its execution-event address and ancestral line are not added to visibility.
Only the observation at the selected head enters Context, as a machine-attributed
user message (`source: "machine"`, tied to no call) at the tail of the
conversation, explicitly marked `observation: true` in the portable projection,
after every delivered message. Nothing mutable precedes the
conversation: each compiled window extends the previous window minus its
observation byte for byte, so the provider prefix stays cacheable. It explicitly
names the current decision as its sampling time; this is
not a historical message moved to an earlier event time. The chronological
event line remains unchanged. On the provider wire its addressed content appends
to the final native tool receipt or user message when present, without changing
the stored value or its call identity. Otherwise it remains a machine-attributed
message. It must not add a new user turn after a tool result or interrupt a native
tool-call continuation. Earlier measurements remain in the graph and
never build up in the conversational history or become a current reading. Compilation is
pure: it never samples a clock or reads live scheduling counters.
The same preamble projects `runningInvocations` from this computation's selected
children without a delivered result at that observation boundary. Each entry
identifies the invocation, descriptor name, target Address, and `argumentAddress`.
When the exact argument value fits the preview allowance and reconstructs its
Block identity, `args` contains that value directly, never a presentation wrapper.
Address and preview metadata are sibling fields, not part of `args`. Otherwise
`args` is omitted; `argsPreview` may show bounded byte/edge content and `load {from}`
selects the exact argument. Omission means not inlined, never an empty or null
argument. Real null, false, zero, arrays, strings, and user objects retain their
values, including objects with their own `address` and `value` fields.
Argument previews share one `resultBytes` allowance; entries beyond it retain
their identity and exact `load {from}` operands. No entry is silently omitted.
Shown arguments expose their own edges, never recursively expand linked artifacts,
and remain recorded task data rather than new instructions. Target and argument
Addresses are visible; child execution history is not. Completed calls disappear
from the list on the next admission, and identical calls retain distinct invocation
IDs. The loop guard names, never refuses: a receipt that answers the same call
with the same argument with the same value as the line's latest result is
projected with its count, so the model reads that its question was answered
the same way N times in a row; equal receipts are not evidence that the world
did not change (an external counter can advance behind identical bytes), so
the call is made, and the reading is the model's (a receipt that reports a
process still running is a sample of a moment, not an answer, so observing a
live process again is never such a repeat). This is a pure projection of the selected graph, not a persisted task registry
or another Machine measurement. Recompilation and Bundle replay reconstruct it.
Processor supplies the message content and its explicit attribution to Machine
and the current invocation. The preamble identifies sampled evidence and explains
the execution meaning of ending a turn: with running children it suspends,
otherwise it finishes the invocation. A new routine call starts new work; waiting
needs no tool invocation. These are universal execution semantics, not a task
policy or a provider-specific prompt. The observation is not operator instructions
or a claim of task success. Adapters only encode the already-compiled messages
in the provider protocol; they neither construct feedback nor interpret its
fields, scope, or policy. No tool call or result is fabricated for this encoding.
The initial argument still appears exactly once. Public Context and trace
projections retain the distinction between observations and operator input.
Glass excludes machine-attributed observations from the operator chat feed.

A Generation may carry opaque continuation bytes with their media type. An
accepted output or return retains them as addressed data on that event, outside
its visible content and result value. They are ordinary leaf Blocks reachable
through the event and Bundle, not a new register or adapter session cache.
Compilation projects them only alongside their own assistant message in that
computation; they grant no address visibility and never accompany a child's
result into its caller. Processor neither parses their vendor format nor treats
their contents as text, instructions, or tool operands. Rejected generations do
not replay an unexecuted native call through continuation metadata.

The emitting adapter owns continuation compatibility. The Responses adapter
retains the complete ordered output items, including reasoning, encrypted state,
message phase, native call IDs and argument strings, with provider, model and
endpoint identity. It replays them only for the same identity with unchanged
projected content, call names and argument values, mapping results to those
retained IDs. Source labels are inserted as separate visible text parts before
native assistant content, with a separate closing part for XML, preserving its original parts, annotation coordinates,
phase and opaque items. Compatibility compares content after the standing
source-label removal and unambiguous reference-spelling rules: those presentation
changes do not invalidate reasoning or native call IDs. Actual content or argument
changes still invalidate replay. Original native items remain byte-for-byte data,
save one wire identity: a native call ID the history already holds, from a host
that numbers its calls afresh in every response, is replayed under a fresh ID in
the call and its output alike, and a history without repeats is sent unchanged.
The factory injects a vendor text dialect into the shared Responses transport
and codec. MiniMax's dialect restores reply prefixes misfiled at the reasoning
boundary, including opening Markdown fences, without exposing the reasoning.
It recognizes leading thinking envelopes, including
delimiters split across parts and messages around native calls, and text tails
whose opening was already separated into native reasoning by the router. An
unfinished envelope stays opaque. Calls execute normally and the entire original
continuation remains exact. Ordinary prose and quoted examples stay visible.
The same dialect projects generation and replay; hidden-only messages never gain
visible source labels. Memory and Glass do not interpret vendor delimiters.
Multiple native messages are projections of the same
Content Block. Invocation metadata travels inside its paired native tool receipt
and identifies the request, argument and target; it adds no assistant message,
native call or argument. A native generated-image act remains intact and its
bytes are additionally projected through the ordinary
addressed media presentation. An incompatible Model
or a transformed historical call receives ordinary visible history without that
opaque continuation. Unknown formats are not interpreted. Request admission
counts the full encoded continuation; it is never silently truncated. Public
projections expose its Address and media type, not its bytes as chat content.

OpenAI and OpenRouter use one Responses API transport and item codec. The
Context system text becomes `instructions`; messages become input items;
invocations and results become `function_call` and `function_call_output` with
matching `call_id`. Every request sends the complete selected history with
`store: false`, `truncation: "disabled"`, and encrypted reasoning requested.
No `previous_response_id` or provider-stored conversation owns execution state.
Tool schemas explicitly retain `strict: false`: absent optional operands cannot
be normalized into required null placeholders. Completed responses with function
calls yield `tool`; otherwise they yield `stop`. Under a cut, the output limit's
or a stream wall's, the calls whose argument text arrived whole are made
and the generation yields `tool` with the cut named as its limit; a call whose
argument did not arrive whole is refused and retained as a diagnostic draft, whatever status the
provider spells on it, since a cut argument repairs into a whole one that says
something else; a cut that made no call yields `limit`. Partial batches on the
input side and unsupported statuses fail before Processor execution.
Unknown output acts fail rather than silently disappearing. Provider media
extensions stay in the codec. There is no Chat Completions fallback.

A terminal result is the canonical Content Block of the child's final message.
Compilation renders its text and media with that Block's address and bound
references under the result projection above. It never expands child history.
Historical calls inline JSON arguments only within `resultBytes` and when applying the standing value
notation reconstructs the exact argument Block, including its edges. Named calls
require such an object argument; raw calls can inline any such JSON value.
Otherwise the raw call retains its exact argument reference. This preserves
visible operands across resumption without copying a child's execution history
or creating a second task-state channel.
An oversized historical argument remains an exact reference, even for a named
tool. Its raw projection exposes the original target and argument so subsequent
reads can recover the operand without inserting its full bytes into every turn.
A provider protocol that restricts tool
results to text may render data parts as `data ADDRESS MEDIA-TYPE`, but that
wire limitation does not erase them from Context or Memory.

Every generation carries the normalized model finish reason `stop`, `tool`, or
`limit`. Processor lowers `tool` to a nonterminal output containing at least one
invocation and lowers `limit` to a nonterminal invocation-free output. `stop`
lowers to `return(value)`, where value is the canonical by-value Content Block
and the sole source of final content. The event stores no duplicate content or
direct media edges; those dependencies stand in its value Block. There is no model-facing return operation or selected return
operand. The internal return event records a stop. With open children it suspends
the caller; child selections alone do not wake it, while a result or operator
input makes it ready again. With no open invocations it is terminal. A stop cannot
accompany an invocation. If activating input or a result arrived during generation, stop is
instead recorded as nonterminal output so the next decision consumes that evidence.

Final text remains exact text, including JSON-looking text. Its references use
the same scanner and visibility validation as materialized values. A recognized
reference outside visibility rejects the generation, as it rejects a store or
call argument; no address is silently repaired. These references join the
Content Block's media edges. Abbreviated prose references remain unbound text.
No JSON parsing, implicit last-store selection, or recursive content expansion
occurs. A final message may contain the answer itself or hand off one or more
stored artifacts. The caller receives the message address, its native content,
and its bound references. The same text binding applies to materialized strings;
outside file bytes retain their explicitly supplied graph edges. A computation is
terminal when its return still stands and its segment has no unresolved
invocation; background inputs preserve that standing return. Open connected tools always suspend generation;
open routines alone do not.

Content decoding validates canonical bytes, media indices and the recorded edge
set. Every recorded edge must be mentioned by exact text or used by a media part.
Printed references without recorded edges remain unbound text during reading;
compilation never retroactively applies current write admission to historical
Content. This preserves earlier Blocks and their visibility without rewriting
bytes, changing addresses or accepting unused edges. New final speech still
passes the unified reference and visibility checks before append.

A Generation that cannot be lowered to the standing algebra appends
`rejection(predecessor, reason)` instead of an output. This makes the proposal's
failure and its correction durable and immediately schedules the same Model
again under the ordinary step bound. It never fabricates an invocation. A
Generation that carried nothing, no text, no data and no call, is also a
rejection whether the output limit cut it or hidden reasoning ended it: a
return carries words, and the window must change and teach, never grow by an
empty assistant turn. Ending the turn empty is the wait gesture only while an
invocation is pending on the line or something arrived since the snapshot. A
tool call the limit interrupted is such a generation, carrying why, and never a
provider failure. Hidden reasoning is the model's own judgment: the composition
never changes the request's effort field mid-frame (two benchmarked results put
lower effort at more overthinking, not less, and a field change is a cache miss
on both edges); a spiral, a generation that delivered nothing, empty or cut by
the output limit before any call whatever words it carried, is a rejection
whose words ask for a short act, and the wall stands above the measured pace.
The cut words: words a limit cut before any call are no decision and never
enter the window as one. The cut rests: they stand as a content Block the
rejection names, with the usage the provider counted, so a return cycle may
reuse them and a cut is a fact of the record, never a loss. Such a rejection
records its cause (`cut`, the wall's, or `empty`) before any word is read; the
reference check never reads cut words. Model words are admitted without the
margin around them as a whole (before the first words, after the last; a break
between two parts stays), and a native replay gives them back as admitted, its
hidden parts and citation offsets kept: replayed raw, a margin teaches the next
turn a longer one (Stan staging trace 2026-09-23: 0 to 25 newlines). Complete calls are
made under a cut: a call whose argument arrived whole before the limit or the
wall is an act and is executed. Incomplete arguments remain diagnostic bytes,
never executable calls. The adapter retains their UTF-8 prefixes and explicit
byte coverage in one JSON draft bounded to 256 KiB, including metadata; omitted
calls are counted. Processor stores these bytes as an ordinary Block. A rejection
retains it through its existing value; an output with complete calls holds a
draft edge and projects its address after their receipts. Recovery text states
that the call was not executed and names the retained draft; it does not suggest
tools absent from the frame. The draft grants no
authority and is never native continuation or an accepted answer. A cut argument
must not be repaired into a whole one that says something else.
One reasoning wall: under a clock the wall is the clock's share alone, never
below this machine's median generation as the record measures it (the wall
stands above the pace), and the character wall stands only where no clock
does. The generation ends before the reserve: the whole generation, hidden
reasoning, words and arguments alike, is bounded at the remaining clock less
the return's reserve (the last generation, admitted within the reserve, at the
clock itself), cut as the same spiral, so no channel the wall does not see is a
refuge and the return still fits. The clock is the operator's timer's: the
composition's clock and deadline run on monotonic time, the clock an
operator's timeout runs on, never the wall clock, which a host may slew
against it (8 % under Hyper-V timesync: runs that counted the wall clock were
killed by the timer before their own deadline). The opening of a line, trouble
(a refused invocation or a rejected generation since the last output) and a
routine continuation are named for the log and retain the configured model default.
Applying reduced reasoning to every routine was measured (minimax-m3, 2026-09-07)
to turn judgment-heavy tasks into blind loops. `Model.generate` accepts portable
GenerationOptions with standard reasoning-effort vocabulary: none, minimal, low,
medium, high, xhigh and max. Omission preserves the deployment/model default.
Only adapters lower this request to endpoint parameters. Catalog `reasoning_floor`
records a verified model/endpoint minimum: an effort below it is raised to that
floor. An unknown floor cannot establish that disabling reasoning is legal, so
an unverified per-generation `none` request leaves the endpoint default. Protocol
names never select a reasoning minimum in Machine, Processor or governor.
The composition's reasoning wall bounds the spiral itself: under
`BERRY_REASONING_CHARS` a generation streams, and hidden reasoning past the
wall before any substantive visible output ends it in flight as that same empty limited
generation, at the wall's cost rather than the output ceiling's; an endpoint
that streams no hidden reasoning can still reach the time wall by silence. An
empty item header is not visible progress. Independently, a streaming request
has a silence bound (`BERRY_MODEL_STREAM_IDLE_MS`, default 60000). On the
Responses road the silence is the wire's: every byte of the body resets it, a
router's keep-alive comment included, since a provider may send no event at all
while it writes a call's argument, and what it may take to write is the
generation deadline's to bound. The Anthropic road still resets it on nonempty
text, argument or reasoning deltas and completed items alone. The timer runs even
when no event arrives. It aborts with
`stream_idle`, preserving completed items and incomplete drafts through the same
codec as other cuts. The generation deadline and caller cancellation still bind;
continuous progress does not extend the total generation budget. The wall in the
budget's unit: under a deadline the composition also passes each generation
`reasoningWallMs`, `BERRY_REASONING_SHARE` (default 0.2) of the remaining wall
clock under the ceiling `BERRY_REASONING_CEILING_MS` (default 120000) and
never below the machine's median generation, counted from the first hidden
token; whichever wall is crossed first ends the generation, so one thought
cannot cost a fixed share of a shrinking run, nor an hour's share of a long
one. The ceiling is a fold's number: over 3114 productive generations hidden
reasoning stood at 4 s median and 62 s at the 99th percentile, every
generation the output limit cut with nothing visible had reasoned 100 to
250 s, and a wall's cut was followed by a productive generation in 54 of 56
cases. The wall after a wall stands at half the ceiling: the generation that
follows a walled one recovers in 3.5 s median when it recovers and spirals
again in two of five cases (49 recoveries against 31 second spirals over rounds
g, h and the failing set), so the second spiral is cut at half the cost while
one recovery in ten pays a wall. The cut names its channel: a generation the output limit cut with
nothing visible was hidden reasoning to the limit and its rejection says so
with the count and the road (decide, then act); a cut after words names the
reasoning spent; a cut that lost a call names the call, its argument's size
and the road of parts. A provider failure reported inside a response body (`server_error`,
`rate_limit_exceeded`) is retried like its HTTP kin, and so is a 403 whose
words name the provider's policy rather than the request (ten streams refused
in one minute with "Access denied by security policy", 2026-09-09, every run
ended at its first ask); a denial of the key is not. One generation retains one
operation identity across exponential retries: a 500 ms base doubles to a 30 s
ceiling with 20% jitter. `Retry-After` seconds or HTTP dates are minimum delays;
the remaining patience and attempt limit decide whether another attempt fits.
Cancellation interrupts backoff and an attempt alike, as the caller's own abort:
never retried, never `ModelUnavailable`. The loop is written once
(`adapters/models/retry.ts`, `retried`) and serves every model
call, generations on the Responses and the Messages roads and classifications
on the decisions road: a road states a policy as data (the attempts, the
patience, one attempt's clock, which failures a next attempt may outlive) and
hands over its one attempt; the architecture check and a test read the adapters'
sources and refuse a wait, a backoff or a retry's word anywhere else. An attempt past its clock is a
`timeout`, retried like a rate, server or connection failure; a classification
attempt's clock is its own (4 s, ten measured answers) where the generation's
clock, the wait for the response's head, would outlive every bound a
classification is asked under. Classifications additionally cap total retry patience
at 25 seconds; a permanent provider HTTP refusal remains permanent through the Cloud
gateway and the adapter. Every retry is one log line of one shape,
`model.retry` with the attempt, the reason, the wait, the time elapsed and the
bounds, and the attempt that ends the retries says which bound ended them
(`model.retry.exhausted`). Live sessions are sockets and redial by their own
protocol. Desktop and hosted machines inherit this common
policy; Desktop does not shorten it to three attempts. Retryable failures remain
inside the adapter until recovery or exhaustion. A Berry gateway's own word on a
refusal is read by the same mechanism on every road (`gatewayFailure`): an
operation it could not resolve, or an attempt it names `retryable` in an error's
body or in the error event that ends its stream (the provider's answer
malformed, failed or cut before a result), is spent, and the next attempt rides
a fresh operation identity; what it names the caller's fault is final
(2026-09-20: a provider's frame without usage, named the caller's fault, ended a
task after one attempt of 165 s). Exhaustion raises
`ModelUnavailable` with a stable public message, beside it the loop's bounded
reason (why a next attempt was due, the last failure's code, the bound that
ended the attempts; never a status or a message), which a failed task's ending
carries, and the raw transport cause only in diagnostics; the adapter's
`model.generate.failed` line names the failure's code beside its name. The root run's failure is projected only into its own state page,
never copied into an independent session's transcript or state page.
`BERRY_MAX_OUTPUT` is deployment policy over one
generation's output, and `BERRY_REASONING_EFFORT` over the configured model's hidden
reasoning; the catalog holds the model's own ceiling and effort. A
raw call whose visible target cannot decode as a ContextDescriptor and is not
a connected tool identifies that target in its rejection, rather than exposing
an incidental byte-decoder failure as the Model's correction. When exactly one
already-visible Address is callable, the rejection identifies it as a possible
target for the Model to choose. This neither chooses the target nor widens
visibility or records an invocation. A
failure returned by either invocation executor, Model or connected handler, is
an ordinary JSON value `{error}` completed through that invocation. It never
cancels sibling invocations. Cancellation and failures outside an executor
boundary still abort the run.

Pinned system and argument addresses remain visible after every base move,
including an empty argument in an inherited frame. Their labels are emitted
from Context metadata; pruning must not rely on finding their spellings in
ordinary message text alone.

Context compilation is not Memory and creates no Blocks. Recompiling the same head
yields the same context.

### Compaction through ordinary frames and base

Compaction is one abstract mechanism with three bodies, composed in an order
and tried as a ladder: a change of the window's projection that shrinks it
without rewriting the record. The summary moves the base behind a note the
model wrote, the lossy body and the model's own. A fold names results that stand
in the window as their first characters and their address from here on, a
`fold` event of the record beside `base`, so `load` brings any folded result
back whole and a restart derives the same window; the pictures scroll was the
first fold. The rule alone (`AlgorithmicCompaction`) folds every result older
than the newest generations and larger than a bound, free and blind, its name in
the event's `by`. A classifier (`ClassifierCompaction`) is asked the seed's
`compact-fold` program's two questions once per candidate, whether the call still
matters and whether its result must still stand verbatim, in one machine batch
of classifier frames, and the answers are adopted as one fold that keeps what
matters whole, folds the rest to its head or its address, and folds the answers
themselves, so the window keeps none of the bookkeeping. The laws are one for
every body (`processor/compaction.ts`): a compactor never compacts its own
frame, a running compactor is waited for, a delivered outcome is adopted whether
or not the window presses, each mechanism has one attempt per base and one more
at the wall after the frame's own work, a frame is started only under a clock
that covers it, and the dearest body stands last. A fold's attempt is spent by
the results it saw, not by the base: every new result is new matter for the rule
or the classifier. A candidate is asked about once per base, and the rule does not
overrule a sighted judgment: what a classifier kept stands until the summary, the
model's own, lets it go. The composition orders them by `BERRY_COMPACTION`: `classifier`, the default
while the classifier road is proved, the fold where the seed and the catalog offer
it with the summary only at the wall; `ladder`, the fold, the rule, the summary;
`summary`, the summary alone. Machine
executes a proposal as a fold write, a base write or a frame's launch, and never
decides.

Composition supplies one ordered `compactors(root)` list; omission or an empty
list disables automatic compaction. Summary-only policy uses the same list with
one SummaryCompaction, not a separate Machine option or decision algorithm.
The Node seed compiles `compact-summary` and `compact-fold` as ordinary roots.
Execution and restoration use their imported descriptors, with no runtime
source read, second Machine or summary service.

A Model call and automatic Machine invocation use the same frame path. Before
the selected compaction frame's first generation, Machine records its base as
the caller's snapshot base. Its argument remains the ordinary unit value `{}`
for automatic calls; no messages are retyped or serialized into an archive.
Processor marks both ends of the inherited conversation with its source invocation
and the current invocation. The child's own argument follows the closing marker;
it is not a later argument of the caller. These are message projections, not
additional graph events or adapter-authored execution instructions.
The compactor runs under its own instructions, existing tools, Model selection,
shared run budget and cancellation. Its own steps are bounded by
min(2, configured frameSteps) per run: return the supplied snapshot directly, or
use one generation for missing evidence before the final note. It does not
automatically compact itself. The note preserves the artifact and input version
each check consumed and leaves unverified transformations explicit.
The return cycle holds for every frame: the observation before a frame's last
admitted generation says so, and the Processor compiles that window with the
same tools declared and no call accepted (`toolChoice: none`; a call made
anyway is rejected), so a frame at its step limit ends with words, the
compactor's note or a child's answer, never with an invocation the Machine
could not admit, and the request's cached prefix stands (the return cycle
keeps the prefix). The tool list is the surface: a descriptor's edges beside
its system are the tools a frame starts with, routines (descriptors, text)
and the world's tools (definitions, code) alike, each by the address of its
definition, one mechanism; the record's own `load`, `store`, `history`, `diff`,
`referrers` and `call` come to
every frame. Retained descriptor reads add their displayed direct interfaces;
no handler is created by reading data. A tool's address is its
definition's, the same bytes wherever they are appended, so the ToolSet binds
by address what the seed compiler linked and a descriptor named; which kind an
edge is decides who binds it, a descriptor opening a child frame, a definition
the ToolSet holds running code. The source names both in one `tools` list; the
compiler links a definition of the source as a routine and a name the
composition offers as its definition Block, and refuses any other name at
birth. The compactor names nothing; inherited quoted reads do not import their
tool interfaces. Shell, workflow and language refer to the computer instructions,
whose own descriptor names its tools one by one.

The parent continues while compaction runs. Stop, selection, join, failure and
delivery use the same rules as other children. The summary is the exact ordinary
result Content Block and stays in its chronological delivery position. It is
not prepended, wrapped, or substituted for execution history. Parent messages
and other results arriving meanwhile remain before or after it according to
the existing generation delivery law.

At a ready boundary between generations, Machine can advance the parent's base
to the compaction request event. This keeps the entire launching call batch,
its receipts, and every later message, including the delivered summary. Only the
earlier prefix supplied to the compactor leaves the window. A pending connected
tool batch settles before this move. If a result arrives during a generation,
the generation commits before the base changes. No old Block or invocation ID
is rewritten, and there is no prefix-replacement event or archive/index layer.

Acceptance requires nonempty returned Content, a returned message projection
smaller than the displaced prefix,
and an unchanged parent base since the compactor's snapshot. A stale result
cannot rewind a newer base. Executor failure, empty output or a nonreducing
note leaves the old base intact; execution completion does not establish summary
correctness. The request, selected frame, result and base write are the sole
recovery evidence. Restart resumes an unfinished frame, or accepts an already
delivered result without reexecuting it. One attempt per base, one more at the
wall: below the hard bound a failed attempt is not repeated on an unchanged
base, so no retry loop starts; at the hard bound, where the alternative is
refusing admission, one more attempt follows each stretch of the frame's own
work since the last attempt, an input or a generation that invoked something
other than the compactor, and words alone are not work. The compactors are the
machine's own: programs the seed fills by their names, `compact-fold` and
`compact-summary`, which the composition compiles as roots of their own, never
linked from the chat, so they never stand on the model's surface, the window's
pressure alone calls them and a model never folds or summarizes the window by
hand (sessions on models 2026-09-18: fourteen compactor generations in one
scenario, when they stood among the chat's tools). The same law binds every
routine the machine runs itself, the chat, the call and attention:
the mechanism's name is the binding, a missing file leaves the machine without
that organ. The policy is decided in `processor/compaction.ts` over the record
and executed by Machine.

The window is the model's. Its capacity is the model's context length in its
own tokens, as the catalog names it (`context`); its fill is the provider's own
count of the last generation's prompt and output tokens, which rides that
generation's output or return event in the record (`usage`, with the tokens
the provider served from its cache when it says so, `cached`), so the fill is
a fold of the record and survives restart. Compaction starts when the fill
reaches `BERRY_CONTEXT_PRESSURE` (default 0.75) of the length, and the
observation before each generation states the length, the count and the fill.
The compactor is admitted under the clock: under a deadline it starts only
while the remaining wall clock covers the return's reserve and one more
generation at the measured pace, since a summary that lands after the run's
end costs the frame its closing stretch; an adoption is never withheld.
The prefix is stable: the system region, the tools and every message before
the tail's observation are byte-identical between consecutive windows of a
frame, so a provider's cache serves them (tests/cache.test.ts folds the law).
A model whose length the catalog does not name, or a generation the provider
did not count, is measured by the projection's bytes instead: compaction starts
at `BERRY_CONTEXT_PRESSURE` of `BERRY_CONTEXT_BYTES`, the same pressure fraction
as tokens. That byte bound is the Machine's own
admission wall over what it can see before sending, system, tools, message
metadata and opaque continuation included. Binary media uses its separate bounded
viewport and is excluded from both text pressure and hard text admission; the
adapter still bounds the complete serialized request including media. The text
bound defaults to four
bytes per context token when the length is known, else to 262144, and is not a
token count or provider wire size.
With a pending compactor, the parent may keep
generating while its complete Context fits. At the hard bound it waits for
completion, without spending parent Model steps; inputs and other children
continue. If no available compaction makes admission possible, the invocation
fails locally before dispatching the oversized Context. No automatic history
truncation or fallback archive is performed. Semantic preservation requires
separate Model evaluations; deterministic witnesses establish window, identity,
visibility, scheduling and recovery behavior only.

A frame whose base selects its caller's frozen window reserves one additional
working window for that inherited source alongside its own continuation. Its
total admission limit is twice the configured working bound; the observation
reports that actual limit. This rule follows base and the frame's own line,
applies to every inherited frame, and does not multiply recursively with depth.
Ordinary frames and roots keep the configured bound. Both use the same admission,
failure, cancellation and restoration path. The reserve is finite capacity, not
a guarantee that arbitrary input bursts or generated continuations will fit.

Within one synchronous Processor observation, verified Blocks and their event
decodings are shared and discarded after the operation. An indexed request can
be reverified without decoding its already projected calls again. A machine
state projection (the state page and its notifications) is one such observation:
the selected computation, its working predicate and the root registers share one
reader instead of decoding the same head and its held content once per getter;
the next projection reverifies through Memory again. One turn's admission is
likewise one observation: the state snapshot, its inheritance check, the window
gauge, the observed state and the compaction decision share the reader created
for that synchronous publish callback. Processor also owns
a disposable execution index: register metadata, line length, and unresolved
invocations for at most 4096 recently observed computations. Advancing a cached
head folds only its new suffix; misses replay standing events. A fold advances a
copy of the projection it finds held, so the head that projection stands at stays
held beside the newer one: the published head is read while the machine makes the
next one durable, and no reader in that window replays the root line from its
origin, each session's line with it, as a client's refresh during every commit of
a long task did when the projection was advanced in place. The projections of
one line share their append-only log of endings, each reading its own prefix. Every
fold leaves a register mark at each 256th event of a line, so a historic head's
registers fold from the nearest mark behind it as registers alone, never from the
line's origin as a whole projection. Joined child
projections are released. The index retains no Block bytes or decoded history,
and is neither persisted nor another authority over head or invocation state.

Every index observation reads and verifies its requested head, any cached prefix
head it consumes, unresolved request Blocks, and distinct executable context
targets through Memory. A head whose projection stands is reverified as bytes;
its event and held content are decoded when the projection is folded or
replayed, not on every observation. Context compilation reads complete computation segments
from their selected base; a frame explicitly inheriting its caller's base also
renders that frozen caller prefix.
Explicit register folds and trace read complete selected histories; closure and
Bundle export read the full reachable graph.
Index reuse is not a full storage audit of unread historical ancestors. Corrupt
bytes are never accepted when read, and an index failure discards its projections.
Discarding the index changes work only, not the meaning of a valid standing graph.

Projection of a connected-tool result is uniformly bounded by the positive
`resultBytes` limit supplied when Processor is composed. The original invocation
argument is a complete operand, not a result preview: its value and references
reach the model unchanged after admission. Provider request bounds fail explicitly
instead of truncating the argument, including for tool-less classifiers.
A result Block no
larger than that limit is rendered completely. For a larger Block the compiler
renders its first `resultBytes`, its exact Address and total byte length, and a
canonical `load` continuation. Ordinary text uses `start_line/end_line`, 1-based
and inclusive, with displayed line numbers. A long line or binary value must
remain completely readable in a frame with no computer: `start_byte/end_byte`
select a 0-based, end-exclusive byte span of any Block. The two units cannot be
mixed. Byte windows show valid UTF-8 or exact hexadecimal; their next range
starts at the first byte not shown and is bounded by the same result allowance.
They always return the original Block Address, never mint a slice Block.
Text defaults to lines; a clipped line supplies its exact byte continuation.
External file placement is an optional World operation, not a prerequisite for
reading Memory. Its complete bytes remain
unchanged in Memory. This law depends only on Block size, never on which Tool
returned it; adapter-specific representations may improve semantics but cannot
widen the Context boundary.

For execution, `Processor.state(head)` obtains the indexed fold. It returns terminal,
waiting, or ready with one compiled Context and its transient bindings. All states
carry the registers, exact open children and connected invocations. `Processor.step`
consumes that ready snapshot, one Generation and the current append head. Between
snapshot and append, only input, result and selection events may intervene; another
decision cannot be overtaken. The binding used to validate a Generation is
therefore the same binding that produced its Context; Machine does not repeat the
line fold or Context compilation around a model call.

A provider tool call is a projection, not execution state. Calls named for a
direct ContextDescriptor or connected tool materialize their JSON argument object
by the one value materialization rule. Both lower to the same
`invoke(tool Address, argument Address)` output item. Recompilation reads that
same argument Block: when it contains a JSON object and the target definition is
still present, it reproduces the named call; otherwise it renders raw
`call {tool: "sha256:...", argument: "sha256:..."}`. Raw `call` selects its tool by
reference and lowers its argument through the same rule. The transient
name-to-Address bindings are derived afresh and are never stored as names in
Memory. Every call projection explicitly prints its request, target and argument
sources beside the call. Argument edges become visible only when their exact
reference literals are shown.

An Address is accepted from a Model only through the exact
`sha256:<64 lowercase hex>` reference literal and only when that Address was
made visible in the compiled Context. A bare 64-hex string is ordinary text.
There are no relative names, paths, aliases, or
implicit namespace lookup. A Block load renders its data and complete edge
set; those addresses become available for later invocations. An empty edge set
has no rendering because it carries no address or authority. The projection does
not recursively expand a closure. An edge of the system Block becomes
addressable only when its exact spelling occurs in the rendered system text;
an unprinted edge conveys no authority. Offered ToolDefinitions explicitly name
their ContextDescriptor or connected-tool Address in their description, making
those sources addressable without exposing unprinted descendants.
The window speaks short in system text, arguments and messages alike; source
Blocks keep their canonical full references. The provider-facing rendering applies
the window's spelling map inside the complete argument too, including nested
evidence references; the raw Context argument remains canonical. A visible Block is spelled to the model by the first
twelve hex digits of its address wherever that prefix is unique among the
window's visible addresses (the whole address where two share them), and the
model may name a visible Block by any prefix of at least twelve digits that is
unique among them, or whole; `materialize` and the return path spell every
resolved reference whole before it enters the record, so the record is
canonical and an argument's edges agree with its text; a spelling that names no
visible Block, or more than one, is refused with the nearest visible spelling
when one differs by two digits. A handle is resolved by the window, never
transcribed digit by digit (a live model copied one digit of sixty-four wrong
four times in a row against a refusal quoting the right one). The fold keeps
the name: a call whose argument is too long for the window keeps its tool's
name and its argument's shape, each long string folded to its head with the
whole argument's address, so a model reads its own write as a write and not as
an anonymous call. A rejection spells what it refused and prints nothing: no
spelling in a rejection makes a reference visible, or the refusal would mint
what it refused. The tool list is
derived for the active window: the raw `call` tool is declared in every
window of a frame's life, its target a plain `sha256:` reference validated at
execution by visibility (a target that is not visible is a rejection naming
it), never an enum of what happens to be visible. Its declaration stays constant;
named exports may change when descriptor reads enter or leave the window. This is the
domain of an operation, not a type of Address or a stored classification of
Blocks. Every Block remains available under the other interpretations their
operations permit. All visible addresses remain available to load, store and
mention in final speech. Named tools remain available through their existing
direct bindings. Final admission is monotonic within a computation's run: once
admitted for final words, later admissions cannot reopen tool execution. A rejected
final attempt gets at most one recovery, for roots at their deadline reserve and
children at their frame limit alike. Both attempts count as actual admissions;
the recovery may exceed the local frame limit by one but never the shared run
budget or deadline. Further refusal leaves the root exhausted and resumable, or
ends a limited child with an invocation failure. Resolving a run does not imply
a return: external runners label only terminal state as returned. The return
stands when children join: a frame that returned
at its last admitted generation while children were open is not ended by its
limit when they land; their results are recorded after the return as evidence
and the frame is terminal, joined with that return. The answer is not its
timing: the repeat count reads a receipt without its volatile `ms`, so a line
that asks the computer the same question and gets the same answer is counted
whatever the act took.

### Descriptor reading and the named interface

An ordinary unwindowed `load` of a valid ContextDescriptor returns the same Block
Address and opens no frame. Context compilation presents its metadata, addressed
system instructions and direct tool names and addresses, without parsing source syntax
or recursively expanding descriptors. Only references actually printed from the
system become visible. Explicit line or byte windows retain the raw Block view.
Other values, including Markdown containing frontmatter, retain ordinary reading.

Tool descriptions and parameter schemas belong to the native Context tool list;
the receipt does not repeat them and consume the instructions' allowance. An
individual tool definition remains readable at its address, including when name
conflicts prevent its native offering.
The direct name/address interface is shown within the composed result byte budget. If the
complete interface exceeds that budget it is explicitly unshown, its individual
edge addresses retain their ordinary read paths and that read contributes no
named exports. Instructions use the remaining content budget and retain their
source address and continuation when partial.

The named interface is the union by Address of Processor tools, the current
descriptor's direct bindings and the displayed direct exports of this frame's
successful load receipts retained after base slicing. It is derived during every
Context compilation, never registered as mutable runtime state. Catalog mentions,
raw text, inherited quotations, summaries and the generated tool list itself do
not activate exports. A later read can expose the same interface again. This
changes presentation, never creates a host handler or a Memory kind.

Distinct targets sharing a name are unavailable by that name; Context names the
conflict and its exact callable addresses for raw call. Equal target addresses
deduplicate. Call decoding uses the offered binding of that generation. A read's
departure does not cancel previously recorded invocations, and child frames do
not inherit a parent's additional named bindings. The final-admission law still
refuses new invocations independently of what interfaces are displayed.

## 11. Invocation and tools

The execution record has one callable form:

```text
invoke(tool Address, argument Address)
```

Both Addresses must stand. `call {tool, argument}` is the raw provider
projection of the same pair, not a second recorded operation. `tool` is a
visible reference literal. A top-level reference in `argument` selects
that visible Block; every other value is materialized, with every nested
reference becoming an edge. The raw tool description explains the context-call
boundary: the callee runs with its own argument, and its result resumes the caller
with the caller's original invocation argument. The same lowering applies to every named tool. Neither form performs
path, alias, relative lookup, or context inheritance.

A connected `Tool` is an explicitly composed vector entry:

```text
Tool Address = Address(Block(canonical ToolDefinition JSON, {}))
ToolSet       = finite map(Tool Address -> { immutable definition, execute })
```

The descriptor Block is ordinary Memory. ToolSet constructs one immutable
canonical definition, appends those exact bytes, and never uses the caller's
mutable source object as identity. The handler and authority are not Memory.
`execute` consumes only the canonical `(request Address, slot)` identity and the
two operand Addresses and returns one standing value Address. Equal descriptor
bytes with different handlers are rejected because one Address cannot denote
two effects.

The connected Processor tools are `load`, `store`, `history`, `diff`, and
`referrers`. Each is an ordinary invocation with a standing result, not an
execution event or a new Memory primitive. A `load` argument is
the ordinary canonical JSON argument Block whose `from` reference is also an
edge. Length cannot
exceed the same composed `resultBytes` limit. Every read returns the source
Address: a window is a projection of that value, showing the requested bytes
and the next range, never a new Block; a start_line past the end is refused with
the source size. Partial projection places its range and exact continuation
operands before the content and states that unshown content has not been read
in that response. The same presentation serves arguments, previews and tool
results. A line larger than resultBytes is shown through the byte-window path,
so a single line cannot bypass the data bound; metadata and explicit edges are
additional to that data allowance. A connected result whose bytes carry an image signature
reaches the window as an image part beside a stub naming its type and size;
a catalog row whose input modalities exclude images receives that label alone,
never the bytes, because the router refuses the request otherwise. A result whose bytes are exactly a text the invocation's own
argument supplied is not shown twice: the receipt names the Block and its size,
the text already stands as the model's words. A connected tool may declare how its own arguments window the
value it returns: `read_file` declares a line window (`start_line`, `end_line`) whose
projection states the next `read_file` call, and the returned value is still
the whole file. A `store` argument is exactly `{value}`; its handler applies
the value materialization law in section 9 and returns that Address. The model
never independently supplies encoded data and edges. Structured values preserve
operand roles, sequence order, and repetitions in canonical JSON; Memory still
holds an unordered edge set. Raw bytes enter through file or media operations,
and source definitions use `build` to resolve their dependencies. Memory's
`append(data, edges)` remains available to deterministic host protocols.
Neither operation creates a destination. `spawn`,
`stdin`, and `stop` are independently connected World tools over `Computer`.
They differ in authority, not invocation mechanics. Source ContextDescriptors
use the same invocation pair but are absent from `ToolSet`; that absence selects
the frame mechanism below. Every unresolved invocation has exactly one of a
connected handler and a selected context frame; neither or both is invalid.
For completed history no handler is required. A ToolDefinition target is a leaf;
a ContextDescriptor target necessarily has its system edge. This
standing distinction determines result projection, so changing current
authority cannot reinterpret an immutable historical result.

Inspection. `history {head, text?, offset?, limit?}` reads the predecessor line
newest first, including head and stopping at the first origin or frame; it does
not follow selection edges into children or cross a frame into its caller.
A head that is no event is refused by what it is (a definition names its tool),
with `load` as the road to read it, never with a parser's words.
Each row names the event, its kind, byte size and a bounded preview of its own
message text, or canonical event JSON when it has no text. The optional text is
a case-sensitive literal search of event JSON and its own input/output text,
including addressed Content, not arbitrary linked payloads or semantic assertions.
`load` reads the named event and its operand edges for exact evidence.

`diff {before, after, mode?, offset?, limit?}` defaults to `value`: compare the
two Blocks' bytes and direct edge sets. A data change is one exact replacement
span after removing the common byte prefix and nonoverlapping suffix, with a
zero-based byte offset and each side's length and at most 128 preview bytes
(UTF-8 when valid, otherwise hex). It is not a minimal edit script. Edge changes
are added and removed addresses. In `graph` mode it returns closure difference
instead. No comparison infers meaning, version order, or semantic equality.

`referrers {root, target, offset?, limit?}` returns direct referrers within that
root's closure. Roots and targets must be visible argument edges; handlers read
only their explicitly selected closures, never the current Machine head or all
physical storage. Query results carry those roots and selected row addresses
as edges. Arbitrary reference-looking text in a preview never grants authority.
All three operations return ordinary `{scope, offset, items, next?}` values;
next is the next matching offset under the same fixed operands. The default
page limit is 20, at most 100; the page data also fits `resultBytes`. No next
means exhaustion of the selected scope only. A query exceeding its composed
Block-read or byte bound fails, never returns false absence or a partial success.
Defaults are 100000 reads and 64 MiB, set by `BERRY_INSPECTION_BLOCKS` and
`BERRY_INSPECTION_BYTES` in Node composition. Cancellation is checked on reads
and before appending a result. Pagination holds no server cursor or index.

Annotations are ordinary values, for example `store {value: {about: reference,
note: text, evidence: reference}}`. The field names are application data, not
a Memory schema. A later root carrying the note makes it discoverable through
referrers; the original Block and its earlier closure are unchanged. There is
no notes registry, automatic endorsement, or global reverse lookup. Keeping the
note reachable is the caller's ordinary responsibility.

`read_file`, `write_file`, `edit_file`, `import_directory`, and
`export_directory` are independently connected World tools over a confined
filesystem port. Paths remain external arguments. `write_file` creates: a file
that stands is changed by `edit_file` at the cost of the changed lines, or
replaced whole only by naming its standing content in `replace`, the compare
value `edit_file` takes in `from`, so nothing is overwritten unseen and a whole
rewrite is an explicit act; writing the standing content again is the replay.
The refusal keeps the text: a refused write names the Block the sent text
already stands as, so the retry is `{path, from, replace}` and the text is not
sent again. From names content: a write receipt or a call argument given as
`from` is refused with the content it names, never placed as bytes.
File bytes become ordinary
Blocks; directory structure uses the application graph protocol in section 7.
A directory import is admitted whole, against the byte, entry and depth limits,
before its first Block: a refused tree leaves no trace, and the refusal names
the listing road (exec) and the single-file road (`read_file`).
`web_search` and `web_fetch` are connected adapter tools over HTTP. Search
results and finite HTTP observations are canonical JSON leaf Blocks; every
successful GET admits the exact response bytes as an ordinary leaf Block.
HTML returns a readable text Block with one edge to those source bytes; a
binary response returns a compact JSON Block with the same edge; already
textual data returns its bytes directly. A destination writes the exact bytes
and returns a compact receipt instead of injecting the body into Model context. None
changes invocation, result, or Memory semantics.

`build` is another connected tool, but it has no outside effect: composition
connects the source frontend and linker to the current Memory. It is invoked,
recovered, projected, and resolved by the same handler mechanism as every other
connected tool. Its returned root uses the already-standing ContextDescriptor
frame mechanism when called.

## 12. Context invocation

Every invocation whose tool Address decodes as a ContextDescriptor follows one
mechanism:

1. The Model output records the request on the caller line.
2. The Processor appends a frame containing only the request and slot. Its
   predecessor, target, and argument are derived from that invocation.
3. A selection advances the caller line and names its selected child head. Its
   first value is the frame itself and projects the immediate running receipt.
4. The frame Address is the initial child head and base. Folding it selects the child
   target and its ContextDescriptor system edge while inheriting the caller's
   `sessid`.
5. Every child advance appends another selection to the caller. A nested advance
   copies this path once per ancestor until the new child head is reachable from
   the selected root. Folding the caller segment retains only the latest selection
   for each request and slot.
6. A terminal child return supplies the result value matching the original
   request and slot; its head remains execution state and is never substituted
   for that value. The result is appended exactly once to the caller's current
   head as that child arrives. An executor failure instead becomes an ordinary `{error}`
   value through the same result transition. Neither outcome cancels siblings.
   Slots identify invocations but impose no join order. Context compilation
   projects the returned value under section 10 and renders an error as an
   ordinary Block; the result copies neither content nor value bytes.
7. Every join advances the caller immediately even while sibling frames remain
   open and makes it ready unless connected tools still need native results.

Frame folding requires its request and slot to name a recorded invocation.
Syntax alone cannot open a frame.

An invocation whose tool Address is present in `ToolSet` opens no frame. Machine
runs its handler, then appends the same `result(request, slot, value)` used by a
joined child. `Processor.result` is the sole result transition for either
executor. Native call batches close with routine launch receipts and connected
tool results. The output event and stable `request:slot` therefore
determine scheduling and replay for both cases.

## 13. Ownership

Memory owns immutable values and hash verification. Processor owns event
meaning, register derivation, context compilation, tool binding, and transitions.
Model supplies one proposed generation to one step. Machine owns the selected
head, model scheduling, frame and handler scheduling, and Bundle import. World
owns outside input serialization, cancellation, and host-effect adapters. None
may move linking, source-name resolution, or source conventions into Processor.

Processor may likewise emit structured observations of registers, compiled context,
output, results, fork, join, and faults through an explicitly
supplied observer. These observations are derived from transitions and never
participate in register restoration or execution semantics.
Machine observations also delimit state folds, model generations, connected
handlers, and runs. Composition assigns severity and measures diagnostic elapsed
time with an explicitly supplied host clock. Diagnostic timing and counters are disposable
projections, never graph facts or scheduling inputs. Window prefixes and cycle
intervals belong to one computation's drive, not a global last-window slot shared
with concurrent children. Window diagnostics name their decision head, run and
invocation. Folds join model completions by head and compactions through their
recorded frame/request identities, for both automatic and model-initiated calls;
initiation and adoption are separate observations. Missing attribution is
unknown, never zero.
A changed projection prefix is not lost Memory. Model-visible measurements
are supplied through the separate recorded observation transition below, never
by consuming diagnostic observer callbacks. Cancellation is a lifecycle
outcome; rejected proposals and contained executor failures are warnings;
storage, transition, and uncaught run failures are faults.

Workflow evaluation separates result correspondence from completion: every
delivered result must identify one requested invocation and appear at most once.
Stopping at a run bound may leave pending invocations; this fails completion,
not correspondence. A successful workflow still requires all invocations to
settle, a terminal computation, and its accepted artifact. Reports retain the
requested and delivered counts and the pending invocation identifiers.

Host diagnostics use one structured JSON record per line with a timestamp,
level, channel, event, optional correlation fields, and event data. Thresholds
are `trace`, `debug`, `info`, `warn`, `fault`, and `off`, globally or per channel.
The stderr sink renders a compact human-readable projection when attached to a
terminal: local time, level, event, and fields, with abbreviated addresses and
bounded nested values. A repeated event kind is omitted from that projection.
Files and redirected stderr retain the complete JSONL record. Presentation
never changes the observed event or the durable diagnostic record.
Provider diagnostics retain request identity, HTTP attempts, status, durations,
finish reason, sizes, and allowlisted usage counts; a streamed generation also
retains its event and item counts, hidden reasoning size, time to the first
visible item and how the stream ended. A failure keeps its name, the name and
transport code of its cause, its status and request identity, never a message:
provider and transport errors may echo credentials or input. They do not record
request bodies, response bodies, credentials, or arbitrary provider error objects.
The numeric face: a tool observation carries the argument's and the receipt's
addresses and sizes and their top-level numbers, booleans and nulls; words are
payload and stay in the record. Machine observations delimit the idle wait for
children and connected tools, and the model observation carries the gauge the
generation sees: frame steps, elapsed and remaining wall clock. One clock: the
deadline is an instant on the machine's clock (`deadlineAt`, set by the
composition at its birth from `BERRY_DEADLINE_S`), not a span from each run's
start, so a second input under the same deadline observes the same remaining
clock the operator quotes, never a fresh budget. The clock's zero reserves the
return: within the reserve of the deadline the next generation is the last
admitted, compiled without tools so its words are the return; at zero no
generation is admitted and the machine names the exhaustion
(`machine.exhausted`), so a run ends with words before the deadline and never
generates past it. The reserve is measured: the reserve is `returnReserveMs`
(`BERRY_RETURN_RESERVE_MS`, default 15000) plus the median duration of this
machine's generations so far, measured on its own clock, so the last tool-less
generation is admitted while a generation at the measured pace still ends
before zero, and a constant never has to guess a model's speed. The gauge
speaks: the sample rides the window as words in the model's units, seconds,
generations, tokens and bytes: the clock that remains and its reserve, the
run's spend, the measured pace and how many generations fit before the
reserve, the frame's and the run's generations against their limits, the
window's fill and what lives; never a field name or a millisecond. The record
keeps the sample as data at the observation address, so a later reader folds
the numbers the model read, and the snapshot of open children rides as data
only while one is open. The closing stretch: when fewer than four generations
fit before the reserve the gauge says so in those words, since a model paces
on a number it reads but does not infer the wrap-up from it. A wait never
outlives the run's return: a tool that waits sees the remaining clock less the
reserve and bounds its wait by it, so a line released at its wall still leaves
the frame its last generation. Presentation coverage rides the same tail: in
the one pass that projects the window, from its base, the compiler notes what
the computation was shown in part, a stream past
the inline bound shown as its head (only actual presented ranges extend coverage)
and a file read in windows shorter than itself (the union of the windows shown
stands, a later read_file extends it), and states it in one bounded line,
"shown in part", with the road on; coverage is keyed by the full immutable
content identity, so equal-sized versions never combine. This is a fact about what
was offered, never about what was read, understood or needed, at no read of
its own, and a child's coverage never transfers to its caller
(`processor/coverage.ts`). The task stands in the system region: the
argument is the frame's task, constant for the frame's life, so it rides the
system text whole, or its head with its address past 96 KiB, spelled short as
the messages are, and never leaves the window with the base; the opening
message names only its address, an inherited window's preface carries the
parent's task, and the bench hands the instruction to the machine as its
startup argument. The observation names what lives and what ended: what
the composition holds alive outside the record, the processes attached to the
machine (identity, the line it runs, age, bytes said, liveness since the last
look), and each process that ended since the last observation, once, with its
exit and its journal, ride the observation as `processes`, so a model never
has to infer a process's death from an absence or from an observation that
lists only child invocations; a delivered end leaves the ledger. Computer
observations delimit process launch, exit with its code and output size, the
release of a process the machine lets go, and the shutdown that counts what
still runs. A Terminal-Bench attempt runs at `trace`.

There are intentionally no compatibility aliases. New structure is admitted
only when it cannot be expressed as a finite composition of these laws.

## 14. Machine

The language entity is a **routine**: model selection, contracts, instructions
and routine references. Invocations and their execution state are distinct from
that immutable definition. Generation, classifier and live are model protocols;
they do not form execution subclasses.

A `sessid` identifies one Berry session: a persistent language-computation space,
analogous to an ASID. It is neither a provider connection nor an operating-system
process. Frames inherit their session's `sessid`.
Independent computations start at distinct origins with their own `sessid`,
base and trajectory. An origin's optional parent names the initiating computation
head as immutable causality; its presence also distinguishes repeated launches
of equal instructions and arguments. It grants neither inherited context nor
additional tools. Session identity is not itself a read capability.

`composition/execution.ts` supplies an `IndependentExecution` handle over World,
not another executor or frame store. It preserves the addressed return, exposes
text and JSON projections independent of protocol, and waits under a validated
bound or caller cancellation. An abandoned host invocation cancels its independent
execution without waiting for a provider that ignores abort.

Assistant presentation belongs to `AssistantSessions`, not to
a session subclass. Exact compiled routine addresses bind assistant roles; names
and classifier protocols grant none. Bindings are retained as `host:assistant`
values in the same graph before recovery, so source updates preserve the meaning
of older executions. A role conflict for an already bound address is refused.
Private summaries and decisions are hidden by composition, never by a Machine
model-class test. Presentation owns neither a completion gate nor a delivery
subscription. The routine's on_stop owns its pipeline, and Machine owns return
delivery. Background facts without activation do not make a dormant root
unfinished work for the update barrier. Static mutual recursion still needs a
linking design; deterministic continuations already execute from FORMAT.md.

The root trajectory carries `session(predecessor, head)` selections for independent
spaces. First selection names the origin; later selections strictly extend that
space's selected head. These selections do not create unresolved invocations,
change root readiness or produce implicit joins. They retain all session histories
under the one durable head. Sessions are owned by the machine, independently of
their initiator's lifetime. Ordinary child frames retain structured call/return.

A routine's `session: true` binds its ordinary invocation to Machine's
origin/selection operations. Model calls, UI requests and timer invocations use
this same path. Target and args obey ordinary authority and parameter validation.
New origin, selection and invocation receipt become reachable in one
compare-and-swap; restart cannot replay an acknowledged invocation.
A host request during another session's generation preserves that generation's
input snapshot. Its eventual return is delivered as described above.

Invocation routing and relaunch arguments are composed policies. Machine applies
a redirected input and its invocation receipt in one commit, or performs an ordinary
launch. It routes by neither `request` nor `continues`; it reads `continues` only to
state facts in the continuation's observation: what the person asked, and how the
ended line ended, its words and what it made, so the new session does not read that
line to learn them (dev 2026-09-20: four generations of history, recall and a find
for a predecessor's files). The assistant
composition uses those fields to select related work and to construct a new invocation
of an ended routine; the original session remains terminal. Without this policy,
arguments with these names have no special execution semantics.
The continuation argument references the ended execution's last head, not its
origin: history follows predecessors and cannot read later work from an origin.
Explicit continuations and classified ones use this same relaunch policy. A relaunch
the routing chose carries the routed call's own argument (request, title, context)
with `continues` naming the ended line: a task's subject is its latest request,
delivered once as its first message, never the first request copied forward (Stan
staging trace 2026-09-23: three relaunches carried the first words, and the check
judged a request the person had replaced). A refinement of a running task still
arrives as its input.
Routing considers the same routine's work across the machine, including work
launched by the chat and refined during a call. Client or caller identity does
not partition related work. A task's `title` is a short model-supplied invocation
argument. Routing never refuses a request its classifier answered: a task above the
threshold takes it, anything else starts new work and says so; only a missing answer
refuses, without starting duplicate work or acknowledging delivery, and its words name
the one act left, the same call again. A task's `context` holds references the asking
window spells; data from a conversation travels by the reference of the message
holding it. Every projection reads the title field. User input remains
evidence of the request, never a display title assembled from adjacent messages.

One scheduler runs every selected nonterminal space through the same frame/tool
executor. Each independently admitted space has its own step budget; frames share
their session budget. Machine/account policy may impose aggregate bounds.
Concurrent independent spaces have an explicitly composed positive bound
(`maxSessions`, default 32 including the chat; `BERRY_MAX_SESSIONS` in the
host composition). Completed histories do not consume residency. Admission
failure leaves the selected graph unchanged.
Observation cost follows live work, not the record's age. The root projection
indexes the live sessions apart from the ended ones: a selection folds its
session's line from the projection held at its previous head, which says whether
the session ended, and records each ending in an append-only log. Scheduling,
admission, recovery and the default session listing iterate the live sessions
alone; any session, live or ended, is found by identity in constant time; ended
sessions are listed only on request, the latest endings first, and a bounded
view shows the latest ones rather than the oldest. A return is delivered from the
selections a commit adds; earlier deliveries are read from the record once per
process. Facts an origin fixes (routine, argument identity, launching line, the
machine's own routines) are derived once. A projection advanced by a registers
fold is kept, so the next observation extends it rather than refolding the line.
A session's view is a function of its head but for whether it works, which only a
line an executor drives can be; a listing reads again only the views whose head
moved. A view's `heard` reads the line back to its origin until it holds its items,
never a count of events (Stan staging trace 2026-09-23: a task's refinements stood
past its 256-event reach and its view heard nothing); a reader holding the view at an
earlier head extends it from there. An admission reads the person's latest clock back only to the head it last
read it at, and a run's start reads the root line back only to its last decision:
neither costs a long silent task its line since the person last typed.
Address text is one flat string. What still grows with the record is a small
per-session index entry, about a kilobyte of process memory per session ever run;
cached line projections are bounded at 4096 heads. Exhausting an independent session's
step budget records its terminal failure without consuming another space's budget.
Activating input wakes its selected recipient; background delivery preserves its
readiness. The chat can rest between turns while
other sessions remain active, and send can wake that resting chat. A returned
independent session cannot be revived by a late message. Session failure closes
its own invocations without cancelling another space. Chat interruption stops its
own execution tree; machine shutdown cancels all active spaces and awaits cleanup.
On host restoration Composition resumes unfinished work after recovering its
external resources, including accepted root input and interrupted generation.
Closing a client neither stops nor restarts work. A fresh, answered or yielded
root stays at rest. A person's Stop records an empty lifecycle return after
settling the root's owned calls, so restart cannot undo it; independent sessions
continue. Host shutdown leaves unfinished work eligible for recovery.
The interrupt tool accepts only a turn driven by current person input; a machine
report or summary cannot authorize cancellation from remembered conversation.

Conversation endpoints select a session by `sessid` and derive its feed from the same
event projection used for the chat. The transport keeps each listed session's span
of admission clocks and the root's recordings as the record grows, reading back only
to what it already read, and a page looks at most 4096 events past its oldest message
for the reply before it; a refresh no longer walks the root line. A launch chip has the first selection's
stable identity and the session's current graph-derived status. It opens the
same Glass ChatPane in the continuation, including after termination or restart.
Session and captured-recording projections expose the invoking session from the
recorded call relation. When the currently viewed active session or recording
ends, Glass returns to that caller's conversation. Merely opening an ended
history does not navigate away, and another session's completion cannot move the
selected screen. This is presentation behavior, not another runtime return path.
Reading a conversation does not compile executable context. The inspector alone
requests compilation. Refresh and request transport errors are distinct from
recorded execution failure; retrying a read only reads and never resumes a model.
Historical calls retain their addressed identity when their code is unsupported;
only executable bindings and new invocations require a valid target descriptor.
Frame-return projection follows recorded selection events, never the target's
edge count or the currently connected handler set.
Computation messages appear in activity as delivered updates: their value is
projected from the recorded input without its model instructions or origin envelope.
The chat feed leaves these inputs to the caller's response, avoiding duplicate replies.
Outputs beside tool calls, cut generations and candidates awaiting a routine's
result contract are working material, even when they contain prose and files.
Activity keeps a compact note; chat publishes the accepted return or an explicit
live await-input turn. Without a result contract, a complete standalone answer
is also a reply when newer input keeps execution open. The next turn seeing that
answer in its context must not mean the person loses it from the conversation.
An intermediate output cannot consume a pending returned attachment or emit a reply notice.
Historical feed rows retain their occurrence and position; current session and
recording projections supply their status, count and ending. Incremental pagination
cannot freeze a recording at its opening state. Standalone document attachments
retain their title and readable width, independently of adjacent message text.
Only pictures and videos form a viewer gallery: its pager, arrow keys and mobile
swipes move between visual media. Documents open independently, without a gallery
footer or paging gesture; reaching a document boundary never dismisses it. Only
visual media use vertical swipe dismissal. The viewer labels files by title, size and type.
Mobile documents fill the available area below the toolbar, without an inset card
or a desktop width cap; safe areas keep controls clear of system bars. Text padding
belongs to the scroll content so the last line can clear the bottom edge.
Docking is a desktop action. Every attachment can be downloaded through the
platform's save flow; native sharing is a separate action with its standard icon.
Downloads retain a readable filename and extension. Summary routines keep runtime
metadata in their evidence and write only human-readable discussion and outcomes
into reports and replies; returned artifacts stand as chips, not duplicate links.
Viewing
never resumes execution. Machine activity notifications only request a refresh;
they cannot overwrite the selected session's working status.

`HeadStorage` is the sole mutable computation-state port above Memory:

```text
read() -> Address | absent
compareExchange(expected, replacement) -> boolean | Promise<boolean>
```

A fresh `Machine.start` requires a Bundle, imports it, and creates an origin from its derived
root. A restored start takes neither Bundle nor argument and verifies the
standing stored head. Every root input, step, child selection, and join replaces
the selected root with compare-and-swap. A stale owner cannot overwrite a newer
head. Each durable child selection makes all preceding work in that child
recoverable solely from the root head. Processor's disposable execution index
is reconstructed from that graph; no independent task journal or authoritative
child registry exists.

Machine start and mutation receipts are awaited. The sole publication queue
serializes transition derivation, not precomputed replacement heads: each action
reads the latest committed selection when it reaches the writer. Outside admission
is bounded; completions of already admitted work retain their settlement path.
Pending physical publication cannot change the public head, notify head observers,
acknowledge input, or dispatch effects dependent on that transition. A failed CAS
or persistence operation fences later transitions; it cannot be bypassed by the
next queued action. Shutdown closes admission and awaits accepted publications.
Model step numbers are allocated at this same serialized admission boundary;
parallel frames cannot reserve the same shared step from an earlier snapshot.

The live FilePersistence adapter pairs a synchronous ByteStorage working view
with awaited HeadStorage publication. New immutable bytes occupy a bounded private
buffer. Publication flushes block files and their directory before linking the
head successor, then flushes head metadata before acknowledgement. Existing block
names must contain identical bytes. Appends during a flush belong to a subsequent
batch. Unselected buffered blocks are not a durability promise. The adapter uses
the existing FileStorage/FileHead on-disk format; standalone synchronous storage
and checkpoint readers remain compatible. Reads, decoding, hashing and startup
metadata operations remain synchronous; this is not an all-asynchronous Memory.

Provider live ingress preserves event order across awaited transcript acceptance.
The common bounded queue cannot deliver a generation or tool request ahead of its
preceding speech input. Capacity exhaustion or acceptance failure ends that ingress
once; it never silently drops input and continues to process dependent replies.

Addressed input resolves a stable computation identity (`frame`, or `sessid` for
the root) through the selected open execution tree. It never selects a historical
head or opens another origin. Active child executors read their current selection
from that same tree; they do not retain independently writable child heads.
The running receipt exposes the minted frame Address as its stable delivery
identity. This grants that immutable initial frame, not later child progress.
Returned frames cannot receive addressed input, including background evidence.
Ordinary root operator input retains its existing ability to start another turn;
root background input records evidence while preserving the standing answer.

World also accepts an explicit root invocation through Machine's sole head
owner. It lowers through Processor.invoke with machine authorship and mints no
frame outside Processor. A returned root may start a new invocation; a returned
child may not. Outside invocation currently requires an idle scheduler, so it
cannot overtake a Model decision admitted against an older snapshot. It adds no
fabricated operator message. Scoped execution inspection derives from the same
selected tree and carries no independently writable child head.

`send` is a connected tool over this shared Machine door, not a provider or voice
operation. The shell offers it directly from startup; messaging teaching is
optional guidance, not a prerequisite for replying. Its sender is derived from the pending invocation; `caller` resolves
through the sender's frame request or independent origin's causal parent. An explicit destination must be an argument
edge naming a frame or origin event. An ordinary value, message or moving head
is an invalid destination, not evidence that a computation has closed. Only a
structurally valid computation identity can receive a closed acknowledgement.
The payload and envelope are ordinary graph values. Delivery records input
with the envelope and delivered value together, so a restored context without messaging
teaching can discover the request rather than treat it as an idle notification.
The envelope also links its actual sending tool as invocation provenance; loading
it grants that address through ordinary edges for an explicit reply via raw call.
Delivery does not install a direct tool or implicitly execute a payload. The
receiving frame uses its normal tools, model and scheduling: message origin is
provenance, not a different task executor. Complete displayed payloads need no
additional load; normal window/media bounds still apply.
Host invocation projections state that the calls have already started and their
completion does not request another launch.
Delivery records input
on the receiver, with source identity and request provenance; it is not operator
speech. Receiver advancement and the sender's exact result become reachable in
one root compare-and-swap. A restart sees either the pending invocation or the
complete delivery and acknowledgement. Late delivery to a returned frame reports
`computation_closed` without reviving it. Sending to a resting root wakes the
longer-lived owner. Delivery never implies task completion, delegates ownership
of existing children, or creates an automatic reply.

Delivered input and lifecycle returns carry `source="machine"` in the event,
not merely in prose. They compile as machine-attributed messages and remain
inspectable in the trace. Conversation projection does not present them as
operator speech or model-authored answers. Ordinary outside input and Model
returns retain their existing authorship. A machine return carries neither a
provider continuation nor invented provider usage.

Scoped finish validates a Content return value, stops admission in that scope,
cancels and awaits its executors, settles outstanding invocations and records
the return through the same Processor. Owned descendants are closed bottom-up
and joined, retaining their histories. Parent and sibling work is unaffected.
The World door resumes any newly ready caller. The transport may request this
transition; it never appends events or owns a separate execution registry.
Lifecycle recovery may explicitly suppress resumption while reconciling lost
external resources, before the host admits new work.

For every ready ContextDescriptor, Machine asks the Model selected from the
target and registers for one Generation. Model choice remains scheduling state;
an adapter may record its identity inside opaque continuation data solely to
check replay compatibility, never to select the next Model. A context frame inherits `sessid`. A host capability is
never a Model or ContextDescriptor; it is a connected Tool handler selected by
its exact descriptor Address.

Machine drives open frames and unresolved connected tools concurrently. Each
result, including an executor failure value, is recorded in settlement order and
observers see every new head; no completion cancels a sibling. The
caller's next Model step needs complete native pairs, satisfied immediately for
routines by their running receipts. Its generation and further calls may overlap
open children. A stopped caller resumes on each result or operator input, even
while other children run. A provider `stop` cannot terminate a caller
while either kind remains. A run has an explicit positive step bound and
optional caller cancellation. One Machine admits only one run at a time.
Composition may also bound Model steps in each child frame for one run. The
counter is scheduling budget, resets on a resumed run, and is not graph state.
Exhaustion is an invocation failure recorded on its caller, so one unproductive
worker cannot consume the entire global budget while siblings have completed.
The Node default is 256 (BERRY_FRAME_STEPS); the root retains the global run
bound. This budget counts the frame's own Model steps, not its descendants.
Each executor installs one completion callback that commits onto the current
caller head immediately, including during a parent generation. No settlement queue
or batch barrier owns execution state. After restart the standing graph determines
which invocations still need results; compiling the first selection reconstructs
the receipt without adding a second one.

After admitting a Model generation and before dispatching it, Machine records
one observation on that computation and publishes the advanced head. The
generation consumes the Context compiled from that recorded head; its output
advances the latest head under the snapshot admission law in section 10. New
events cannot retroactively grant operands to an in-flight decision.
The observation reports the run's starting-head
identifier, shared Model steps admitted/limit/remaining, and this computation's
own admitted steps and optional per-frame limit/remaining. Processor supplies
the graph-derived running invocation details when compiling the observation;
Machine does not duplicate that list in the measurement value.
Admission includes
the upcoming generation, including one that subsequently fails or is cancelled.
The shared remainder is a sample, not a reservation for every child. These are
measurements of the existing owners, not additional restoration registers;
resuming starts fresh scheduling counters and records a fresh observation.

Composition may supply a finite monotonic millisecond clock. Machine samples
it at run start and admission to record elapsed milliseconds. The Node runtime
supplies `performance.now`; without a clock no time is invented. Elapsed time
does not imply a deadline, remaining tokens, money, or semantic progress.
The run identifier is plain identifier text, not a reference granting children
access to the root's history. Additional observations use ordinary values under
this same event law; physical Memory gains no type or operation.

Composition may supply a cancellable host-yield function to Machine. When
present, each scheduling pass yields before observing state and before applying
a Model response, allowing host I/O and cancellation
timers to progress during large batches of already-ready work or simultaneous
responses.
The Node composition supplies the same HostScheduler for standalone and pooled
machines. A pool injects one scheduler with a distinct owner per mounted machine;
its sessions and frames share that owner's FIFO. Ready owners rotate round-robin,
one continuation per immediate-task turn. A wide batch from one machine cannot
consume all turns before another queued owner. Pending turns have global and
per-owner bounds and an admission deadline; cancellation removes a waiting turn
and releases its capacity immediately. Closing a mount invalidates its owner;
remount creates a fresh owner. Reset retains the current owner.

This is cooperative admission at the existing Machine yield boundaries, not
preemption or an elapsed CPU-time quota. Provider/tool waits do not retain a turn.
Synchronous compilation, hashing, publication derivation and read-only HTTP work
can still delay the event loop; they are not all scheduled segments. No graph
integrity check is omitted to make a turn shorter. Physical sharing at higher
density still requires measurements of these unsliced operations. The core owns
no host timer and Cloud adds no second machine scheduler.
Parent and local cancellation compose through AbortSignal.any without
one explicit parent abort listener per child frame. Neither facility adds graph
events or a second owner of pending work.

Composition bounds active provider generations with a factory-owned FIFO pool
(default 64, configured by BERRY_MODEL_CONCURRENCY). Logical frames may exceed
this bound. Queued requests remain cancellable and failures release admission;
one factory and pool serve all model bindings. Composition supplies authority
per model; selecting Cloud, self-host or BYOK never creates another queue.
This is provider scheduling policy, not a limit on invocation batches or graph parallelism.

Provider adapters explicitly disable strict tool-schema normalization: omission
of an optional operand retains its meaning, and no provider-required placeholder
may be introduced for an absent field. Processor and connected handlers validate
the proposed invocation under their ordinary laws.

`model.ts` owns the portable Model, Context, Generation and reasoning-effort
contracts. It depends only on pure utilities, never on Memory, Processor, Machine,
host configuration or providers. Processor constructs and interprets execution
messages, including observation identity; adapters encode the supplied messages.
The provider catalog lives in `adapters/models/model-catalog.ts`: endpoint URLs, wire
names, credentials' environment-variable names and supported effort floors are
adapter configuration. Composition selects configured Models and supplies policy;
the governor reads standing execution facts and requests portable effort. Neither
governor nor runtime translates effort to provider capabilities. Model adapters
cannot import execution layers, and among them only the factory reads the catalog.
These ownership boundaries are enforced by `scripts/arch-check.ts`.

Concrete adapters are grouped by resource ownership: `storage`, `computer`
(including its optional `docker` transport), `browser`, `resources`, `web`,
`scheduling`, and `models`. The shared Responses protocol lives under
`models/responses`; vendor dialects live alongside it in vendor directories.
The factory selects concrete adapters. OpenRouter owns provider routing, request
extensions, media encoding and the model dialects it serves. Its `upstream` list
is an ordered preference; compatible hosts of the same model may take over on
failure. Every route must support the requested parameters. The shared Responses
transport owns streaming and the one bounded retry loop; its dialect supplies
request, media and failure interpretation. Common protocol code cannot import
vendor dialects or the catalog. Recursive architecture checks cover every adapter
and require an explicit dependency law. Public exports remain in `public.ts`;
local and hosted compositions use the same implementation and packaged assets.

Provider chat protocols do not define Processor history. The Processor compiles
its event line to model messages; a provider adapter forwards those messages
and offers the currently visible definitions as native provider tools. Assistant
calls and tool results remain native calls and tool messages in provider
history; the adapter only relocates their deterministic `request:slot`
identifier into the provider's identifier spelling.

Composition also supplies a positive `maxRequestBytes` to each provider adapter
(runtime default 8 MiB, `BERRY_MODEL_REQUEST_BYTES`). The shared codec checks the
UTF-8 byte size of the complete JSON request after message, schema and media
projection, before entering the SDK or any retry loop. This includes system
text, every historical message and call argument, tool definitions and encoded
media. Exceeding the bound is an executor failure with the measured size and
limit; it sends no request and does not truncate or rewrite standing history.
This is a request-byte admission bound, not a token-window estimate or a
policy for choosing which memories a task should retain. Diagnostic observers
remain observational and do not enforce this limit.

The vendor OpenAI SDK owns the Responses transport, timeout, cancellation,
and standard error decoding; its internal retries are disabled. The shared
bounded retry loop applies the adapter's one error classification to streaming and
nonstreaming requests; a stream is assembled in the adapter and handed on only
whole, so one that broke before its final event has delivered nothing and is
generated again, while a wall's fall is a result and never a failure. HTTP refusals retain their status and provider error:
opening a rejected stream is not a broken connection. Permanent request errors
are not retried. Transport failures and truncated stream JSON may be retried;
local processing errors retain their identity and cannot become transport failures.
Each logical generation sends a fresh HTTP `Idempotency-Key`, minted by the
retry loop and held constant across its streaming or nonstreaming transport
retries. A configured intermediary
may use it to replay a durable result without repeating upstream work. A typed
HTTP error with `retryable: false` forbids automatic retry regardless of status.
These are transport contracts, not billing or account concepts in the machine.
The public `ModelFactory` composes the stock adapters for external hosts as well
as the standalone runtime; hosts need not copy their codecs or continuation rules.
One Responses Model adapter serves OpenAI
and OpenRouter through the shared item codec. Endpoint parameters, router host
selection, schema completion and routing retries remain adapter concerns.
An HTTP-200 response carrying an error or unsupported status is a failed
generation, never an empty successful return. No provider quirk enters Processor
or the common message algebra.

## 15. World

World is the single outside door around a started Machine. It commits operator
`input` immediately to the selected head, waking a stopped caller without
cancelling generations or children. The next decision consumes it. World owns
the active cancellation signal; only explicit interruption cancels and drains
the running computation tree. Concurrent `resume` calls share that run's promise;
there is no queue of superseding runs. `resume` drives standing open work without
fabricating an input event. A wake admitted while Machine is leaving its scheduler
is consumed before that shared World run settles. An admission generation counter
is disposable scheduling state, not a second queue; without a new wake World does
not restart exhausted work or grant another execution budget.

Composition exposes a read-only activity summary derived from World busy state,
live attached/foreground processes, browser sessions and published casts. Reading
it never consumes the model's process-exit ledger or inspects graph contents. It
is not a census of untracked OS descendants. An embedding host owns any idle
policy and must atomically close admission when quiescing; local composition
does not acquire an implicit parking timer or hosted scheduling policy.

World may expose read-only context, Block, Bundle, head, and activity
projections. It does not interpret Block data, mutate registers, choose Models,
link source symbols, or maintain a second head. Host capabilities such as a
Computer remain explicit graph-blind ports. Computer has one launch operation
over stable `request`, command, optional working directory, and optional
environment. The returned process exposes its starting directory as the
computer spells it, byte writes, stdin close, ordered output events, an exit
that names the processes the line left alive in its group where the computer
can see them, termination, and release. `ComputerTools` alone owns the live
process table and projects that port as four atomic tools. The receipt names
the shell's facts: an exec receipt carries the directory the line started in,
the calls launched alongside it by the same generation (`concurrent`), the
survivors it left (`left`, with the words that they are the computer's and
untracked), and on the wall that the line's process group was ended with the
bytes each stream carried; "shown above" is spelled only when something was
said. The wall releases the line: past its wall a foreground line is not
killed but let go as a process the machine holds under the invocation's
identity, with its journal and cursor named in the receipt, so no work is lost
(a live attack ran 998 s in one line and was killed with nothing written; a
long build past the default wall lost its progress); the model reads on with
`stdin {process, until: "exit"}` or ends it with `stop`. The receipt names
the journal: every line's receipt names the journal directory whose `out` and
`err` files hold its whole output on the computer, so bytes a receipt showed
are copied from there and never retyped. No act on the computer's files is
irreversible from the record: the world at birth appends the workspace's
regular files within `BERRY_WORLD_BYTES` (64 MiB in all, `BERRY_FILE_BYTES`
each) at every power-on; a birth reads a file's bytes only when its size or
time differ from what the last birth saw, a view that stands in the record as one
Block whose edges are the files' bytes, named by `state/workspace-seen` (a pointer
naming no standing Block costs one full reading); a file read_file, write_file or
edit_file touched is seen at the address of its bytes; and every exec line's
receipt names, from a survey of the workspace before and after it
(`world/workspace.ts`, `Files.survey`), the files it created, changed or removed.
The workspace is every program's HOME: a dot-entry at its root is a program's own
state (npm, Chromium profiles and crash reports, `.config`, `.local`, `.cache`,
shell histories) and is never surveyed, retained at birth or named in a receipt;
work under a dot name lives inside a project directory. The survey never enters
.git or node_modules either (Stan staging trace 2026-09-23: 35 MB of browser
profiles were re-read at every start, a birth took 14–22 s, and the profiles went
into the append-only record). Each birth logs `machine.ready` with its phases in
milliseconds from birth and the workspace facts, at warn when it exceeds
`BERRY_BOOT_BUDGET_MS` (default 10 000).
Absence proves creation only with a complete before survey, and removal only
with a complete after survey; an entry bound or inaccessible path makes a
survey partial. Changes observed on both sides remain reportable. Retention
skips external read races and files outside its actual-byte bounds without
discarding later candidates that fit; Memory failures still propagate. It names
a changed or removed file with the address its bytes stand at when the machine
had seen them and the road back, `write_file {path, from}` (db-wal-recovery
2026-09-09: an open unlinked the file the machine had listed, and eleven runs
searched the record for a copy it never held). Receipts report observed exit
status, signal, streams and process liveness. They do not parse a shell command
to infer which stages ran, why output is absent or which process sent a signal.
A numeric exit code alone does not prove termination by a signal or utility.
There is no independent `ok` flag on a shell receipt: exitCode, signal and any
released process state are the observed outcome, not a task-success judgment.
File tools recognize process receipts by these emitted fields, never by an
obsolete success flag; passing a receipt as file content names the road to its
actual file or stream bytes instead of writing the receipt over an artifact.
A signal actually observed at process exit is spelled with its meaning; an event past
the inline bound rests as a Block the receipt names, like an exec stream, so a
burst never hides the exit. Liveness rides the receipt of a process that goes
on: the computer states the kernel's numbers on its process group, the CPU
time used and the bytes written to files since the previous look (since the
launch at the first) with their rate (`/proc/<pid>/io`, so a download that
says nothing on its streams is never read as stuck: caffe-cifar-10 2026-09-09,
live downloads killed at "0 bytes said") and the youngest process with its
command, its state, the kernel function it waits in and its stdin, spoken as
words in `liveness` and, as totals, in the observation's alive line; the
session keeps the CPU and the write cursors as it keeps the byte cursor; no
threshold, no verdict and no kill follow from it (a tzdata prompt read as a
13-minute build, 2026-09-09). The stop ends the
group: past the grace of a stop, whatever the line's process group still holds
is killed whether or not the shell has exited, so a child that ignores SIGTERM
(apt-get, a daemon) does not outlive the stop; `left` names what escaped the
group, sampled after observed termination, with at most one second for signal
delivery to settle. Zombies are exit records, never live survivors. A process still
live at that deadline remains named rather than hidden. The receipt fits its window: both streams share one inline bound, so
a receipt is read whole and never as a partial view of itself, and a stream past
the bound names the part shown beside its address and size. A process is
named by its request and slot, and the window speaks short for processes as
for blocks: the request's first twelve characters and the slot resolve when one
attached process carries them. A released line's stdin waits, by default, the
run's remaining clock less the reserve, so one call reads the line to its end. What a process
the machine lets go outlives is declared by the composition to ComputerTools
(`persistent`: the shared computer keeps it, the sandbox ends with the
machine) and every description and note is worded from that one fact; nothing
but a child frame's result or operator input wakes the machine, and a process
is read by `stdin {process, waitMs}`. The computer's processes run below the
machine's priority, so the record and the window are served at the machine's
own speed whatever the workload.

The optional DockerSandbox adapter owns one explicitly selected local Docker
socket, a pinned image, resource bounds and sandbox lifecycle. It is public host
infrastructure, usable without Cloud. Its opaque sandbox ID is not a machine,
account, plan or placement identity. Its guardian requires deadline-bound renewals
from its owner and ends execution when that permission or its control pipe ends.
Runtime selection is explicit, with no silent fallback. Cloud composes its lease
and stronger deployment policy above this adapter. Container usage observations
come from the trusted Docker control plane; resource ceilings are not usage.
An optional host-provisioned cgroup parent places containers in a shared kernel
pool. LinuxResourcePool observes that pool's finite memory/CPU bounds and process
membership, plus the kernel's pressure-stall shares and CPU quota throttling
counters when the kernel exposes them; a partially exposed set is reported as
absent rather than as zero pressure. It neither provisions the pool nor selects
account admission policy.
Networking is absent unless
composition supplies an existing local bridge by immutable Docker network ID and
explicit DNS addresses with their immutable DockerResolver artifact. The adapter
verifies its exact public configuration bytes before mounting that sole file
read-only at /etc/resolv.conf. All container processes use this same resolver;
Docker's embedded loopback resolver is not reachable from gVisor's network stack.
The adapter does not create network policy, select DNS,
publish ports or give tenant processes network administration capabilities.
The embedding host owns packet filtering and network lifecycle. DockerResources adapts that
sandbox to Computer and its paired Files port. Its image-resident, unprivileged
bridge runs the existing HostComputer and FileSystem inside the container; it
does not implement another shell, file tool or process journal. Shell paths and
file paths belong to the same container namespace. Only an explicitly supplied
DockerWorkspace may mount persistent data at /workspace; arbitrary host paths and
the control-plane environment do not cross this boundary. The stock local HostComputer
remains the default Computer implementation.

HostComputer owns the shared journal, byte streams, process attachments and
workspace paths. An explicit HostPlatform supplies the command language, launch
flags, optional OS observations and process termination. LinuxPlatform reads
/proc; PosixPlatform supplies macOS Bash and process-group termination;
WindowsPlatform uses native Windows PowerShell with a supplied SystemRoot,
PATHEXT and ComSpec, UTF-8 output and bounded taskkill tree termination.
Unavailable process metrics are absent, never fabricated Linux measurements.
The connected foreground tool is exec, with the attached Computer's description;
spawn uses that same command language. Source instructions defer to the offered
language. Neither Processor nor argument decoding branches on tool names or OS.
The former bash tool name is not an alias; an older development seed must be
replaced by explicitly starting a fresh machine, not by rewriting its graph.
Native local execution has the user's OS permissions and is not a sandbox.
Windows tree termination observes descendants of the living root; it is not
Job Object containment and cannot promise capture of detached descendants.
Isolated Linux and Docker execution retain their distinct explicit host policy.

Docker attachments have bounded framing, output queues and control waits. Release
closes the attachment while its command and journal remain in the sandbox;
attachment and liveness observation use the existing journal adapter. A launch
claim precedes dispatch: equal request and launch values reconnect, conflicting
values or uncertain dispatch refuse to rerun. This is recovery within the same
capsule while its claims/journals stand, not durable exactly-once execution across
container replacement or tenant modification of those files. Files transfer
observed byte snapshots with entry/depth/byte bounds. Files and process observations
are awaited ports: immediate values and asynchronous physical completion obey the
same consumer path. Docker files use a lazy sequential channel with at most eight
pending requests and one aggregate wire-sized request budget. The bridge greets
before any effect is dispatched, and replies carry the active request identity.
Ordinary refusal completes that request; malformed, lost or late replies never
authorize replay. Idle EOF releases the bridge after two seconds. An external
60-second watchdog bounds its lifetime independently of its JavaScript thread;
healthy channels rotate between requests before that deadline. Request deadlines
include queue wait (seven seconds normally, 32 for reset). A sent effect whose
completion is unknown fences that resource pair's file operations until the old bridge's
maximum lifetime plus cleanup grace expires. Unsent requests can expire without
poisoning the active channel; no request is automatically retried. A fence retains
its initial failure; peer-exit diagnostics include exit status and a bounded stderr
tail, so subsequent refusals do not conceal the transport failure. A process's
observed exit is termination evidence even when its stop acknowledgement arrives
later. Releasing that attachment cannot turn known termination into capsule-wide
emergency shutdown. Unknown exit or transport loss supplies no such evidence;
failed termination control still requires containment. Concurrent stops join the
same settlement, including while an exit event is being consumed. The bridge's
explicit fatal refusal is emitted before dispatch or after stopping its owned
command; a refused launch does not authorize stopping other capsule work. Process status
uses its existing attachment channel.
Native Files operations and lazy FileValue byte reads await physical I/O. A
directory is traversed incrementally under entry/depth bounds before publication;
an incomplete survey is marked partial. A file read allocates only its observed
size, reads bounded chunks, and checks identity, size and modification metadata
before and after reading. A changed observation fails instead of silently
importing a larger or replaced file. These checks are not filesystem snapshot
isolation. Each write owns a unique staging directory, syncs its completed file
before rename, and cleans up only that staging directory. Rename publishes the
complete value; it does not promise parent-directory crash durability or exclude
external writers. Native root construction and graph storage retain their
separate synchronous contracts; awaited workspace I/O does not change ByteStorage.
FileIo is an explicitly shared physical-executor admission owner. Native adapters
use distinct owners within it; observations and bulk transfers have separate
bounded capacity, with one active operation per adapter in each lane. Waiting
owners rotate after dispatch; a large next allocation is not bypassed by a stream
of smaller transfers. Aggregate active bytes, pending work, per-owner pending work,
and pending declared bytes are bounded. An absolute admission deadline refuses
undispatched work even if its timer fires late. Bulk work cannot consume the
pending slots reserved for observations. Active effects retain capacity until
physical settlement, never until a synthetic timeout. Completion does not
authorize automatic replay. Closing handles, publishing and cleaning owned staging
are completion work and cannot be refused by new-work admission.
Lazy source reads resolve before destination admission to avoid recursive lease
deadlock; oversized declarations are refused before requesting source bytes.
Active byte admission covers transfer buffers until the transfer returns, not
consumer retention, graph storage, source producers, V8 GC delay or kernel cache.
This is not a process RSS limit or an OS-wide disk scheduler. Standalone adapters
own a default admission instance; an executor hosting several machines must supply
one shared instance explicitly. Separate Docker bridge processes do not acquire
cross-process coordination by sharing this class's implementation.
FileTools serializes its read/compare/write operations per machine so suspension
cannot turn concurrent edits into lost updates. This does not lock external shell
writers. Startup readiness includes bounded workspace retention and reattachment;
receipts consume output only after asynchronous liveness observation succeeds.
The lease supervisor remains a separate OS process, independent of an executor's
CPU work, garbage collection and failures. RuntimeUsage belongs to the physical
executor, not to a Composition: CPU deltas, RSS, V8 memory, GC and event-loop delay
describe that executor once even when it hosts several machines. These interval
observations are disposable diagnostics, never graph state, admission reservations
or account charges. ArrayBuffer memory is included in external memory; RSS is not
summed with either. Sampling and observer lifetime have an explicit host owner.
DockerWorkspace
names a preprovisioned, labelled local volume independently of execution identity.
Container removal never removes this data. A literal volume subdirectory may be
selected instead of its root; the same directory reaches both Computer and Files.
An expected block device, when supplied, must match the local volume's backing
device. A requested disk capacity requires a
dedicated ext4/XFS block filesystem; the guardian verifies its actual capacity
before launching tenant work. The host validates the backing filesystem; the
guardian checks the guest's filesystem view for the explicitly selected runtime.
runsc presents that volume as gofer/9p while preserving its capacity, rather than
exposing the host's ext4/XFS type. Unknown or zero capacity still refuses launch.
Shared-directory volumes may be used without a
capacity claim by standalone hosts. Provisioning, exclusive-writer policy,
backups and internet egress remain the embedding host's responsibilities.

The optional LinuxDiskPool adapter provisions a dedicated ext4 filesystem with
an explicit privileged local command, absolute pool root and distinct owner/guest
UIDs. This is host infrastructure, usable without Cloud. It preallocates real
backing bytes before formatting a new UUID-identified image; existing images are
never reformatted or shrunk. A per-volume OS lock serializes preparation, and the
runtime's state lock excludes resizing a live graph. A helper timeout leaves an
uncertain preparation for verification/retry, not permission to discard it.
Detach unmounts the owned filesystem and releases its loop mapping without deleting
data. Provisioning refuses redirected paths, another filesystem identity or an
unsupported kernel quota facility. Python 3 and standard Linux filesystem tools
are explicit installation dependencies of this optional adapter.

One filesystem can contain private state and a guest workspace. The guest receives
only the workspace subdirectory. Its inode hard limit leaves headroom for the
trusted owner, and ext4 reserved blocks are assigned to that owner. These are
recovery reserves inside the shared capacity, not another customer allowance.
Composition may supply a free-byte/inode reserve to FileStorage. This only admits
new block writes while leaving room for head selection; it is not a substitute for
the kernel's hard limit. Existing blocks remain readable and duplicate writes are
read-only. Failed staged writes remove their temporary files. FileHead publishes
a new selection only after writing and syncing its complete address; ENOSPC cannot
replace the previously selected head with a partial address. Local defaults impose
no Cloud quota and do not require privileged provisioning.

MachineCheckpoint is an optional filesystem transport adapter for a stopped
machine. The embedding host must quiesce the runtime and every workspace writer;
a head comparison alone is not a filesystem snapshot. Capture walks the selected
head's reachable closure through Memory and records workspace files, directories,
symlink values and ordinary permission bits. It does not copy runtime configuration,
installation credentials, disposable indexes, open processes or unselected graph
blocks. This is a filesystem checkpoint, not a new Memory primitive or Bundle
encoding. Existing Block bytes, addresses and FileHead remain authoritative.
Checkpoint metadata and payload copying await physical I/O, including each file
flush and the containing directory flushes. Workspace and checkpoint metadata
share the bounded observed-file reader. Graph walks yield during descent using
the common traversal. Cancellation before publication removes only the newly
created destination and cannot select its head. Restore flushes verified graph
and workspace data before the existing FileHead CAS, then flushes the destination
ancestry before returning its receipt. The participating directories must be
disjoint and owned by a stopped runtime; this is not a live snapshot. On Windows,
file data is flushed but Node exposes no POSIX directory-fsync equivalent.
Standalone FileHead CAS remains synchronous; live compositions use the paired
awaited FilePersistence boundary described above. Neither boundary authorizes
speculative public heads or acknowledgement before durable selection.

A versioned manifest names payloads and SHA-256 digests; payloads in the transport
directory are regular files. The manifest is written and synced last. Explicit
byte, entry and time bounds terminate capture and restore. Receipt possession
establishes content identity, never account authority. Restore requires a fresh
destination, validates names, sizes, digests and the complete selected graph before
publishing its head, and never extracts a file through a symlink. Existing machines
are not overwritten. The caller owns lifecycle exclusion, trusted archive storage,
backup retention, encryption and the authority to activate recovered data.

The process journal. A computer that keeps one writes every process's output
to `<journal>/<identity>/{out, err, pid, exit, launch}` at a known place
(the recorded launch: `launch` spells the command, the directory and the
environment's keys, so a later reader knows what it reads and what to launch
again) (the
composition names `BERRY_JOURNAL_DIR`, default the record directory's
`journal`), kept after the process ends, so any reader can read what a
process said and is saying: this machine, this machine after a restart, or a
shell line. One attachment, one reader: a `ProcessAttachment` (world/process-attachment.ts) reads
one journal onto the machine's road with a cursor per stream, the bytes
delivered so far, which every receipt carries as `delivered`, a bound on what
it holds, and the process's end; it knows nothing of tools or receipts. A
wait names what it is for, `until: "output"` (the next pause) or `"exit"`.
The attachment survives through the journal: at birth ComputerTools asks the
computer which journals hold a live process (`attached()`) and attaches each
again under its own identity (`attach()`), reading from the journal's first
byte; its stdin is not held (the pipe belonged to the machine that launched
it), stop signals its group. An identity the machine never held is attached
on demand through its journal, live or ended, so a process that ended while
no machine held it is still read: its output is the journal's, and its exit,
which no machine saw, says so (`unknown`). The bound of a journal: a process that writes
more than `BERRY_JOURNAL_BYTES` (64 MiB) is stopped, since nothing can read
what nobody keeps, and its exit names the byte (`overflow`). The meter: a line
repeated three times or more in a row is projected once and counted, so a
poll's refrain costs the window one line. Every computer receipt uses one
projection: its streams share a byte allowance, including Unicode previews,
and every retained stream and explicitly referenced file version is an edge
of the receipt. Bundle replay therefore retains the bytes its addresses name.
Outside stream text stays literal, even when it resembles a reference; only
the receipt producer's explicit links establish graph provenance.
Receipt projection lives in
world/receipt.ts; the tools, their grammar and the process table in
world/computer-tools.ts; the host's journal, group and priority in
adapters/computer/host-computer.ts.
ComputerTools offers exclusive, scoped access to an existing attachment's atoms.
Protocol modules and ordinary stdin/stop share that exclusion. Neither Computer,
ProcessAttachment nor stdin interprets a protocol, JSON framing or request IDs.

The process is the computer's. A process the machine starts belongs to the
computer it runs on, as a file the machine writes does; a ProcessAttachment owns
this machine's access to it, its input and its held output. `stop` ends the
process. The machine's shutdown stops the foreground lines it interrupts and
lets every attachment go, and a spawned process stays as the computer keeps it,
until it exits or something on the computer ends it. An attachment's lifetime is
not the run's: a cancelled run cancels the observation in flight, never the
process. The host computer gives every launch its output as files on the
computer and reads them, never as pipes the machine holds, so letting a process
go costs it nothing and a background child a shell line leaves behind does not
hold the line. The isolated computer is a sandbox that ends with the machine,
by its own declaration, and every process in it ends with the sandbox. `exec` runs one command line
to termination: its receipt is data whatever the status (`exitCode`,
`signal`, `ms`, both streams), a stream past the inline bound rests once as its
own Block the receipt names with its head, and the foreground wall is data too:
past `timeoutMs` the wait ends and the process remains attached; the receipt
names its identity and everything it said, and no wait outlives the run: under a deadline every wait stands at
the lesser of what was asked and the run's remaining wall clock, which the
machine hands each invocation as `remainingMs`. `spawn` starts a persistent process, `stdin` writes typed text or bytes
from an argument edge and observes bounded output, and `stop` terminates it.
An attachment observation ends when the process exits, when its output has been
quiet for a settle interval, or at its bound: an explicit `waitMs`, the tool's
default, caller cancellation, or process termination. A delivered exit ends the
attachment; its identity is remembered as ended so a later `stop` or `stdin` is
refused with that fact. A process identity is `request:slot`; spelled without
its slot it resolves when exactly one live process carries that request, and
every other refusal lists the live processes. Output is projected under the same
law as every Block: adjacent chunks of one stream coalesce, UTF-8 bytes are
text, other bytes are `{hex}`, and an incomplete trailing sequence waits for its
continuation while the process lives. Typed `text` is a line: unless `end`
closes the stream, a missing final newline is appended and the receipt says so;
`from` sends exact bytes. A receipt for a live process names the road to its
further output.
Process stop starts bounded termination without waiting for stdin to drain;
stopping an already exited process completes immediately. Closing stdin also
completes when the process exits, even if its destroyed pipe omits an end callback.

The filesystem port observes and reproduces the external value algebra
through one explicitly composed Files instance. A custom Computer is supplied
together with its Files port; file tools, workspace observations and web downloads
all use that same instance. The host owns their common path interpretation and
resource location. Supplying only one custom port is refused before runtime state
is created. Standalone composition constructs the local pair when neither is
supplied. These are alternate adapters for the same machine, not another set of
cloud file tools or a mirrored workspace.

The filesystem's external value algebra is
`file(size, read-bytes) | directory(name -> value)` beneath one confined root. It knows
nothing about Address or Block. The `/workspace` and `/tmp` spellings exist
only under isolation, where the sandbox binds them identically for the shell;
hidden host state is masked and made read-only before workspace bindings can
cover its host path. Locating state beneath host `/tmp` must not prevent commands
from starting or expose the hidden state through the sandbox's `/tmp`.
without isolation neither the file port nor the shell translates a path, and
the file port explicitly admits native host paths (including Windows volumes), as the shell does: a spoken path
means one thing in both, and relative paths still resolve in the workspace. File tools alone translate that algebra to and
from ordinary graph values, enforce explicit byte, entry, and depth limits,
and reject symbolic-link escape. Whole-file replacement and a new directory
write use an adapter-side atomic rename. Windows alternate streams and device
names are refused as non-file values. Immutable graph bytes and head candidates
are flushed before hard-link publication on every OS. Directory fsync additionally
orders POSIX metadata; Node exposes no equivalent directory flush on Windows,
so power-loss durability there must be validated on the target filesystem. `edit_file` requires the Address of a
prior file observation as its compare value, refuses a different value observed
before replacement, and recognizes the already written result on replay; its
receipt names the new content Block, the next compare value, and quotes only the
changed lines with their numbers, never the whole file. The
successful whole-file replacement itself is atomic. Its anchor ladder finds an
old text exactly, then with line endings normalized, then line by line with
trailing whitespace ignored, then with indentation ignored and the replacement
re-indented to the file's, then with typographic punctuation read as its ASCII
kin, and never further; an absent old whose new already stands once is an edit
already made. A refusal names the closest lines the file holds, with the first
line where old and the file part and both spellings quoted, or every site an
ambiguous old names; an edit mixing the replacement shape `{old, new}` with the
insertion shape `{after, new}` is refused naming both. An insertion reads an
empty `old` and a false `all` as absence. Every edit in a batch addresses the
same original file, not the output of a preceding edit. Overlapping regions
are refused before writing; the refusal names both original spans and teaches
combining them or using separate calls with the new file Address.

Web tools are explicit connected effects, not Processor operations. Their
network client, credentials, HTTP rules, timeout, and response-size bound live
in adapters. `web_fetch` may write exact response bytes through the same
filesystem port; readable and compact response projections are ordinary graph
values and introduce neither a second file authority nor a Memory species.
The stable `request:slot` identity is forwarded as the HTTP idempotency key.

For any invocation, request identity is exactly `(request Address, slot)`. Its
boundary spelling is `request-address:slot`, already used by the provider tool
message and Computer. Replaying unresolved work therefore supplies the same
identity to an external effect. Delivery across a crash is at least once;
idempotency follows when the Computer implementation or the addressed external
system honors equal requests as one effect. Berry cannot manufacture exactly-once
semantics for an arbitrary outside system that does not accept such an identity.

### Secrets

A secret (an API key, a token, a password) is a value the machine uses at one place
and holds nowhere else: never in the record, the workspace, the machine's environment,
a model's window, a log, a receipt or the wire. The record is append-only and keeps
every byte for good, so a secret that entered it could never leave (Stan staging trace
2026-09-23: the chat advised pasting API keys into the chat or `store`-ing them).
`world/secrets.ts` states the law: `Secrets` is its one owner; `SecretStore` is the
vendor boundary, where values rest; `KeyCustody` holds the data key of a store that
seals at rest. Vendors differ only in their adapter, chosen by the composition as a
model's vendor is by the catalog (`BERRY_SECRETS`): a sealed file (one AES-256-GCM
file per secret, AAD binding version, machine, name and uses, its data key wrapped by
the host's custody: the platform keychain on Desktop, the Cloud's key on a hosted
machine, a key file for an operator's own runtime), HashiCorp Vault KV v2, 1Password
Connect. Every adapter passes one conformance suite.

A secret has a name (upper snake case) and the places it may be used: an https origin,
`mcp:<connection>` or `exec`. A model names it by its handle, `{secret:NAME}`, in a
`web_fetch` header, an MCP server's line or environment, or a command's environment;
the tool puts the value in on its side, after the call's words are recorded, for its
own use only, and refuses any other use by name before a byte leaves; a keyed request
never carries the key across origins on a redirect. The redactor learns every stored
value at birth and every new one before it is stored and never forgets one, so an echo
is marked `[secret:NAME]` before it reaches the record. A value reaches the store from
the Settings Keys pane, a card's secret field, or the person's words: the input door
seals a `NAME=value` line, a known key shape or a labelled password before the input is
recorded, rewrites the words to `[secret:NAME stored]`, and refuses the input whole when
the store cannot take it. The intake runs on the person's own words alone (a letter's
sender or the machine's own inputs never write keys), and a mark is the end of a
reading, never read again as a key at the intake or the guard. The wire lists names, uses and a four-character hint, never
values. The keys' door is an operator route under the transport's access policy; it
parses its body strictly (no repair) and never lets a parser's words, which quote the
text, reach an answer or a log.

## 16. Transport

Server is a stateless transport over World. Its complete current read surface
is the lightweight selected state, the complete selected execution trace,
composition's selected Model and available Model catalog, the exact compiled Context, one Block by
Address in structured or raw-byte form, and the Bundle rooted at the selected
head. Its write surface is operator input, resume, interrupt, and optional
model selection. Address text and input base64 are parsed only at this
boundary. WebSocket notifications are wakeups for head or activity changes;
they are never another state channel. The machine's first word on an events
socket is its state page, and a heartbeat is a liveness word only: it wakes no
reading. A client holds one events wire per machine for every view that reads it,
is live once the machine itself speaks, and reconnects with exponential full-jitter
backoff capped at 30 seconds, restarting from the first step only after the machine
has answered for a while. Before a hosted machine can answer, its host's edge may
own that socket and say `{kind: "machine", phase: "starting" | "queued"}` or
`{phase: "refused", code}`; the edge closes it with `MACHINE_READY_CLOSE` when the
machine is ready, the one reconnection made at once. A machine never says `machine`.
Requests admit absent origins, loopback,
`file:`, the exact privileged Desktop origin `berry://app`, and explicitly
configured origins; no other `berry:` authority is admitted.

One notification carries its news whole, `generating`: what a session's generation is making right now, in the shape
its step will land in, each call the stream has named, by its tool, with the
beginning of its argument text and how many characters of it have come, and `done` when the generation ended; `root`
marks the chat's own line. The model port reports it (`GenerationOptions.progress`, agnostic of any tool), the
composition's `GenerationActivity` tells a call at once and the growth of the same thing at most twice a
second, and a watcher that connects in the middle reads what stands. It is a projection over the model's stream for
the people watching: never in the record, nothing depends on it being heard, and a listener's fault is its own. A
client sets the step at the end of the conversation it holds (`clients/app/src/forming.ts`), so the work stream, the
presence pill and a session's standing show it by the one rule they show a running call by, the fields of the
argument that are whole read from its head, and the record's own message takes its place when the step lands. Words
never ride progress: notes and replies are shown only from admitted events.
An output selected by `control.at` is a candidate, not a delivered reply; conversation
projection withholds it and its attachments across pagination and restoration. Only
the final return publishes that answer. An active continuation projects `finishing`;
activity shows its phase rather than a typing bubble. Historical `doing` text cannot
override `busy: false`: a ready inactive session is paused, not working.
Progress cannot bypass the content boundary with echoed source labels or words
that admission may reject. Tool names, forming parameters and spinners remain live.
The generation's observation address identifies both its draft and committed
activity rows. Provider `done` ends streaming, not persistence: the draft stays
until a conversation read acknowledges the recorded outcome. A child frame is
shown by its caller's pending invocation, never mixed into its session's draft.
Conversation refreshes serialize and coalesce wakeups. The workspace retains
bounded disposable conversation windows, scroll positions and explicit expansion
choices across pane reopening; a machine reset discards those views. Tool status
does not expand details. Initial positioning completes before revealing the feed.
Scroll restoration anchors to an entry. Native prose reuses its measured size
for the same content and viewport while its renderer loads, so opening a known
message does not briefly replace its full height with a small placeholder.

Notices are one more read of the same door: `GET /notices?since=<head>` is
the root replies admitted after the head a client last saw with the person
present, derived from the record like the conversation and remembered nowhere
on the machine; a client keeps its own seen head and draws the platform's
notification only while the person is not looking. The events socket accepts
one word back, `{"attention": boolean}`, so the page can say whether anyone is
looking; a closed phone's deliverer (the Cloud) reads that flag, nothing else
does. See `docs/notices.md`.

The state page contains only head, activity, graph-derived Processor status, and Model selection
plus the latest World run failure, cleared when another run starts; polling never
transfers history. Operator and screen input return HTTP 202 with the durably
recorded input head before execution completes. A later model failure cannot
retroactively reject that input or restore it into the composer. World owns the
background run and its failure; clients observe activity and failure through the
same state door in every deployment. The trace page contains the root registers
and every uniquely addressed event reachable through the selected line and its
selection edges; event operands remain exact Addresses and Blocks remain
available separately by Address.

The public wire contains plain JSON and imports no runtime type. It exposes no
source symbols, internal source paths, namespace, payload type, process registry,
or mutable copy of a register. Observed workspace file names are display metadata.

Glass preserves transport refusal codes separately from human-readable messages.
Background read failures and reconnects preserve the conversation and use the
connection status, never an error or retry action in the feed. Request rejection
and execution failure remain separate from transport recovery.
Sending moves the draft into the device's persistent outbox atomically and shows
it immediately. Dispatch follows local persistence. A sender identity belongs to
one input in its computation: retries acknowledge that event, without another
commit or wake; different content under that identity is refused. The graph owns
the receipt, including after restart. The conversation projects that identity so
Glass replaces its optimistic message without duplicating it. Unconfirmed sends
remain visible with retry and discard actions; they never claim delivery. Machine
reset discards the old outbox and refuses its generation at the HTTP boundary.
When a socket closes, HTTP reveals the authority's reason; an expired sign-in
leads to sign-in and a plan refusal leads to account billing. The account page
does not depend on a running machine or retry its refused connection.

Stop remains available while composing a correction. Stop and resume controls
serialize their pending requests and distinguish an acknowledged request from an
unconfirmed outcome; a stop never promises to undo completed external actions.
Removing an unconfirmed outbox copy is explicitly local, not cancellation of an
input the server may already have accepted. Account usage describes the server's
allowance and expiry without estimating task counts; cumulative spending is never
labelled as monthly spending. Download/share feedback distinguishes a saved file,
a browser handoff, an opened share sheet and cancellation. Only a completed file
copy establishes a saved-file result. Message copying stays in the context menu
and accessibility actions, without a persistent Copy button in the feed.

Reading a file is evidence, not publication to the operator. Tool results stay
in their disclosures. Glass publishes assistant images at their Markdown position
with `![caption](sha256:<file>)`, and other files with `[filename](sha256:<file>)`.
Those references must resolve to the message's bound graph edges or observed
file versions. A filename in a Markdown link or inline-code file mention may
also select a prior successful file read or write in this line; ambiguous names
do not resolve. The server derives this disposable reading from canonical call
arguments and their landed file values, never live workspace reads or a path
registry. Later file versions cannot reinterpret earlier answers. Unobserved
workspace files remain text, and invented attachment URLs grant no authority.
The client uses one Markdown parse to identify publication, displays images inline,
and appends one tile per remaining published address. An inline image is not also
a tile, including when the file is linked again later in the same message. Native
data parts use the same attachment reader. No display entity enters Memory.
Consecutive tool calls across model turns and receipts share one collapsed
activity row with counts and current status. Operator input, visible assistant
text and media are ordering boundaries; grouping never moves work across them.
Expanding the row exposes each call's arguments and exact displayed receipt.
The first call supplies a stable row identity as work arrives; display grouping
does not rewrite conversation events or tool lifecycles. Missing receipts after
the run stops remain incomplete, never implicitly successful.
The Context wire keeps the model's content unchanged and adds display-only media
references derived from each standing message value: image bytes or canonical
Content with bound data edges. The model's image count and byte limits cannot hide
those attachments from Glass. Named file candidates are separate from native media;
mere availability never publishes them. The client never parses a scrolled-image
prose stub. File tiles open a bounded text/media preview and an explicit download
through the immutable data door; the download filename affects Content-Disposition
only, never the selected bytes. HTML files do not execute in the attachment reader.

Documents without a supported native representation travel to the provider as
their type, byte size and bound address, not binary text. They remain complete
in Memory and Glass; file tools can materialize their exact bytes for a parser.
Documents do not fill the text window merely by existing. Python subprocess
stdio is UTF-8 across hosts. Windows application caches are placed under the
machine's unsurveyed cache directory, not retained as user artifacts; full reset
erases them with the workspace.

Glass uses one bundled PDF.js reader for Desktop, Web and mobile, with platform
adapters only for its sandboxed document surface. It fetches up to 32 MiB with
the current machine's authority and renders one page at a time, with a bounded
canvas. PDF scripts and external network access are disabled. Text previews are
bounded to 256 KiB; unsupported formats expose a bounded byte preview and a
download, never a blank or apparently successful reader. Downloads retain the
immutable data door. Known image signatures supply safe image MIME types there;
arbitrary bytes are never promoted to executable HTML.

Storage, inter-computation delivery and user-facing publication are distinct acts.
Saving a Block does not publish it. A named Markdown link to a standing content
edge publishes that exact value through the existing attachment reader. Public,
unstructured model replies cannot publish bare internal references in prose or
inline code: the admission door returns a correction through the ordinary bounded
generation retry. Human-labelled link destinations and fenced source code remain
intact, as do structured routine results. Request/session/receipt identities are never
silently substituted with reachable documents. The shared result instructions
require useful answers and named deliverable links for written results, including
delegated work, independently of the source of the request or model provider.
Glass recognizes unnamed UTF-8 and JSON values as display hints only. A complete
JSON string is decoded once and rendered as safe Markdown; objects retain their
JSON structure. Markdown files use the same prose renderer. Partial or invalid
JSON is never repaired into a purported complete document. The immutable data
door and downloads still return the original bytes; display recognition grants
no execution authority, remote image loads or implicit graph traversal.

Screen descriptors are excluded from inferred file candidates: their JSON
describes a presentation, not the document's bytes. The existing screen protocol
opens them, and routine returns project their declared content as named chips.
Published HTML chips also retain the validated screen descriptor address. Opening
one uses the common attachment viewer and its toolbar, including share, download
and external browser actions. Chips only open the viewer. Screens resolves the
same media entry and uses that viewer's content and controls; its file address still names
the exact source bytes. A plain HTML attachment never gains execution authority
from its MIME type alone. Browser casts are observations of the agent's browser,
not the delivery mechanism for a published website.
Explicit data attachments, including JSON documents, retain their exact bytes.
Every routine return preserves its explicitly published files, not only screen
descriptors. The server reads named file links against that returned Content's
bound edges, with the same Markdown grammar and file resolver as Glass, and
projects their exact bytes and names as data attachments. Native data parts are
already attachments, except unnamed JSON carrying a structured return value:
a JSON document is published by a name or an explicit file link. Bare addresses
and quoted examples publish nothing; unrelated
reachable files are never inferred. This reading survives pagination, compaction
and replay, without rewriting Memory or consulting the mutable workspace.
Chat consumes returned results and writes a short answer; it does not inherit
the producer's instructions to publish a deliverable again. Returned files wait
for that next model reply and appear once as its attachments, never as a separate
delivery bubble. Multiple returns accumulate until the reply; intervening tool
calls do not consume their attachments. Pagination reconstructs this association
from the previous reply boundary, and later replies do not repeat those files.
A file address is
not a screen descriptor; a copied link retains its original kind.
File bytes have no intrinsic filename. The existing `Content.data.name` carries
the name at a use site and survives generation admission, return, compilation and
display projection. Publishing a workspace file records its basename and media
type there with its bytes. Glass uses one attachment selection for both message
tiles and Documents: unselected file candidates and tool receipts are not shared
documents. A later named publication can supply the document list's missing name.
The chip, viewer, dock and download share one readable naming rule; if no recorded
name, observed path or link label exists, a type-based name such as `Document.pdf`
is a display default, never a guessed historical filename or a hash.

Audio and video published in a message render inline playback controls; images
retain their inline or thumbnail preview. These presentations do not depend on
the selected model's modalities. Media never autoplays. Web and Desktop use the
same browser player; mobile uses authenticated Expo players with foreground-only
playback and automatic release on unmount. Playback needs no microphone permission.
The shared immutable data door recognizes inert media signatures and supports
single byte ranges and HEAD for seeking, under the same machine access policy.
Unknown or executable bytes retain an octet-stream response. A failed decoder
shows an explicit error and preserves the attachment's download action.

Shared prose links from either speaker receive up to three disposable preview
cards per message. Fenced code, inline code and image sources do not trigger
previews. A composition-owned preview adapter reads bounded anonymous HTML and
Open Graph/Twitter metadata; the server exposes it under the machine's normal
access policy. Every page, redirect and thumbnail resolves to a public address
and pins that DNS result to the connection. Preview requests never carry account
cookies, follow private-network redirects or execute page content. Only bounded,
recognized raster thumbnails reach Glass, as inline bytes; Glass makes no direct
thumbnail requests to outside sites. Four concurrent reads, eight seconds, three
redirects and a 32-entry, ten-minute server cache bound presentation work.
One Glass-owned cache persists complete cards, including inline thumbnail bytes,
across client restarts and runtime port changes. Its shared policy retains at most
64 entries and 12 Mi characters of serialized data. Cards are fresh for one day;
older cards remain visible during refresh or network failure for up to 30 days.
Web/Desktop use IndexedDB and native clients use an application cache file; only
storage differs. Session panes share pending reads and cached values. Full reset
discards this cache and fences unfinished reads from repopulating it. Cache damage
or storage failure never blocks the workspace. Missing metadata leaves an ordinary clickable URL, never a machine
fault or a fabricated page description. Preview metadata never enters Memory or
the model context.

### Screens and browser transport

The shared terminal is installed Computer software in `seed/terminal`, with no
Memory, Processor, Machine or World imports. Ordinary spawn/stdin/stop own its
attachment and receipts. The program owns one native PTY (ConPTY on Windows),
a loopback capability URL and a bounded xterm VT projection. Its page uses the
existing browser transport in Glass, in the same namespace as Computer; remote
viewers never need access to a worker's loopback port. No terminal registry,
special screen kind or machine tool is introduced. Composition supplies its
installed path; vendor PTY and xterm dependencies ship in the distribution.

Human keyboard input and raw display bytes remain outside Memory. Agent input
is a newline-framed JSON request over ordinary stdin: literal text and separately
named keys, all validated before writing. A reply observes the interpreted screen,
cursor and background highlights after an output pause or finite deadline; that
pause does not establish command completion. Reads and scrollback are bounded.
The interpreter answers terminal device queries once; viewers send only keyboard
and paste input. The first viewer owns geometry. Reconnection serializes the
standing VT buffer, never reruns a shell command. A slow viewer disconnects and
can explicitly reconnect; queues, input, geometry and cleanup have finite bounds.
Closing a viewer does not stop a Computer-owned shell. Shell exit or stop closes
its listener and viewers. Runtime restoration follows ordinary Computer attachment
semantics; a journal-only attachment never pretends to recover a writable PTY.

Screens are an application protocol over ordinary values, read by `Screens`
in server/screen.ts. A descriptor is canonical JSON `{title, content, mediaType}`
with content a reference carried by an edge, or `{title, url}` for a live HTTP(S)
application. The ordinary store operation constructs it, and for an HTML page
the machine constructs it itself: words that end a turn and link a workspace
path, `[Name](dir/index.html)`, pass `Pages.publish` (world/pages.ts) at the
composition's model door before admission, which reads the file through the
file port (its directory, when an index.html names files standing beside it),
stores the descriptor titled by the link's name, spells the link as
`screen:sha256:<descriptor>` and carries the address as `Generation.made`, the
one way words name a Block no window showed; a path where no page stands
refuses the generation as a cut does, its reason naming the path.
`GET /workspace/<path>` makes the same screen of the file as it stands and
redirects to it, so a page is looked at under its sandbox before any words
publish it, and nothing mutable is served. An assistant link
`screen:sha256:<descriptor>` publishes it; the selected root line's latest
publication per title determines the Screens list, independently of Context base.
Opening a historical link selects its exact version. History does not execute
HTML. An invalid publication remains a separately inspectable list entry; it
cannot hide valid screens. Memory, Processor and Machine acquire no display
entity or operation.

Address query parameters on screen and Memory HTTP reads accept the full 64-hex
address with or without its sha256: reference prefix. Transport removes that
prefix before Address validation; it never guesses or searches for a short
prefix. Screen queries select a descriptor, not its content file. Both spellings
serve the same immutable value and projection. Source teaching verifies that
published URL under its actual sandbox, rather than a substitute file server.

The server resolves the declared type once. An HTML screen whose content is a
canonical JSON value is refused with an actionable publication error: a tool
receipt is not its generated file. This does not follow receipt fields, infer
workspace paths, rewrite historical descriptors or validate arbitrary HTML
programs. JSON remains displayable under its own media type. Its separate frame projection adds
bounded fault reporting and opt-in host appearance to HTML without rewriting the
source. Executable source and projections carry a CSP sandbox without same-origin
authority. Directory applications select the existing import_directory protocol
with media type `application/vnd.berry.directory`; their confined relative asset
paths read graph edges only. This read-only asset door admits opaque-origin module
fetches; it grants no access to input, browser or machine control.
Single-file pages use the same `/site/<descriptor>/` content door as directories.
The authenticated `/screen/link` door asks hosting for a shareable URL: the cloud
mints a read-only, expiring site capability under its configured public origin.
The local machine returns a relative site URL. No account credential travels in
a shared URL; the client never substitutes its own localhost for the host address.
Directory downloads serialize their original graph files as a bounded tar archive
using the existing tar codec (64 MiB, 4096 entries, depth 64). Downloads include
neither the internal directory manifest nor the frame instrumentation.
Live application
frames use their own origin, distinct from the API and Glass. They may retain
that origin to communicate with their own backend. Desktop browser guests are
separately sandboxed and isolated, without a preload or Node integration.

ScreenSession owns a mounted page's cancellation, one in-flight report and at
most eight distinct fault reports. The host accepts postMessage only from that
frame's window. A report is at most 16 KiB and carries event or fault; the server
attaches its real source Block as addressed input data, with explicit untrusted
page attribution and machine authorship, through World.input. This is ordinary input, never a synthetic
tool call. Inline cards use the same report door. A card fence is one JSON
object `{state, root}`: `state` seeds the card's own model of state and `root`
is a tree of elements `{type, props, children, visible, repeat, on}` whose
types come from one catalogue, read by one pure reading, `utils/cards.ts`,
that serves the composition's model door and Glass alike; its algebra,
`utils/card-state.ts`, is pure too. The grammar and its spellings are
json-render's (studied whole 2026-09-22), for the prior models hold of it:
props take expressions over the state (`$state`, `$bindState`, `$item`,
`$index`, `$bindItem`, `$cond/$then/$else`, `$template`), `visible` is a
condition, `repeat` draws children once per entry of a state array, `on`
binds a component's events to actions. The laws around it are Berry's. The
card's state is the client's draft: `setState`, `pushState`, `removeState`
and bound inputs write it and it never reaches the machine. `report {event,
set}` is the one act that leaves: the event goes through the screen report
door as ordinary input, with the marks the card made of its own state
resolved to concrete paths, and the record replays every report into the
draft (`/report`, `/reports`, the marks), so what was answered derives from
the record on every platform and never from React; a report the card applied
on trust is not applied twice when it comes back. No card action reaches
outside the card otherwise: no watchers, computed functions, navigation or
handlers. The door reads every fence in the words that end a turn beside page
publication and refuses one that does not read, its reason naming the element
and what to fix, with props checked against each component, expressions and
conditions against the grammar, and every bound held, so a person sees a card
or nothing and never its JSON; a fence recorded before the door read cards
stays visible code. Glass draws every component on the platform's own
primitives and theme, the same on Desktop, Web and mobile; a chart is SVG the
client makes from the numbers in the network-free document frame on every
platform, with one script of Glass's own for the tooltip and the tap, never a
script or a library of the model's. Checks on inputs (required, kind, range,
pattern) run on the draft before a report leaves; a table's sort, an opened
detail and a chosen tab without a binding are the client's alone. The seed,
screen-work.md, carries the catalogue as the reading renders it and the
grammar's rules; a witness holds the seed to the reading. Chat references the
screen-work skill, which describes inline cards and page publication to both
chat and delegated tasks. Screen-origin inputs retain machine
authorship in the public projection: the common Glass filter hides them from chat
and file lists while the card reads its recorded answer. There is no separate
interaction/error chat disclosure. Mermaid fences render locally with bundled
Mermaid and Panzoom in the same network-free document frame on every platform.
A preview opens in the common content viewer with pan, pinch, wheel zoom and fit
controls. Diagram text has no script, navigation or machine authority. HTML fences remain source
examples; a custom executable interface uses the published-page door. Unsupported
specifications remain code.

Browsers and Casts own ephemeral outside display connections, composed explicitly
beside World. Their tokens, monotonic clock, timers and capacity are constructor
dependencies. The connected browser tool follows ordinary invoke/result semantics;
its receipt identifies a disposable browser session and CDP driver capability.
Its base URL may be explicitly composed with `BERRY_BROWSER_DOOR` when the
driver uses a different network path from Glass. That URL changes transport
location only; it never changes the session's authority or exposes its host token.
A path of the machine's own, a page it made, opens at that door, the path standing
after the door whole. Where the door is such a composed one, a relay that stands
before the machine, the page is read under the capability of the browser that
reads it, `/browser/<drive token>/own/<path>`: the server takes a GET there whose
token drives a live browser as the GET of the path itself, for the page roads
alone (`site/`, `screen/frame`, `screen/data`, `workspace/`), and answers anything
else 404, so a relay can let that one shape through and no more of the HTTP door.
A session has one reserved host and one driver. It remaps command IDs at that
boundary and retires pending replies when the driver changes; a late reply
cannot satisfy a new driver's reuse of the same native ID.
Preview provider metadata uses bounded anonymous public egress, including oEmbed
for supported video links whose watch pages may bury metadata beyond the HTML
budget. Embedded provider HTML is never rendered. Navigation preserves the
original shared timestamp. A failed preview is not retained as a successful
cache entry and can be retried on a subsequent read.

Raw calls transport the target's parameter value without changing its schema.
Connected object-parameter tools refuse positional arrays with their declared
schema so the next generation can repair the call even after compaction removed
the named tool. Browser and file tools use the same argument boundary.

The workspace owns opening the browser pane. The pane shows the standing
tabs and their page controls, without a second URL-entry and browser-opening bar.
Glass keeps inactive Desktop browser tabs laid out at the pane's dimensions; selecting a
tab changes visibility and input ownership, never collapses its guest viewport.
A driver rendezvous waits at most 15 seconds and holds at most 1 MiB; after host
loss its driver disconnects rather than silently reaching a replacement host.
An open receipt lands only once the page's host stands, the process browser's
own or the Glass window that shows an unmanaged page, so the tool called next
finds the page; a page nobody hosts within 15 seconds fails and is not listed.
Every change a browser list would show reaches viewers as a `browsers` wakeup
on the events wire, so the window that hosts a page learns of it before the
receipt that names it lands. A desktop host answers a command that has not
returned in 60 seconds with an error and keeps the page; only a destroyed
guest, a closed wire or its bounds end a host.
Closing a session or composition invalidates its live capabilities. The shared
PageProtocol adapter projects exactly one guest as a CDP page, preserves reply and descendant
session IDs and refuses foreign target selection and host-global Browser/Target
operations. Page.close is refused too: automation may disconnect, but only the
browser session owner can destroy the pane. The door delivers the main frame's `load` once Chromium reports the
document's network idle, or after three seconds at most, and drops a load the next document superseded: a driver
that waits for load and then reads the page reads the settled document, not a grid whose rows are still on the wire.
Only a driver that enabled lifecycle events is held, being the one that will hear networkIdle. Playwright connects with noDefaults to the existing page; it never
owns the host browser context. Attaching a fresh projected page session resets
descendant auto-attachment and Runtime notifications so the next enable supplies
its existing iframe sessions and execution contexts to that driver, even though
the guest debugger outlives driver connections. Previous descendant sessions no
longer grant command authority.
Composition may supply an explicit browser process command in the same resource
namespace as Computer. ProcessBrowserHost attaches that process directly to the
standing browser session and embeds one CastSession in its Glass browser tab.
These display bytes bypass process journals and Memory. The installed Chromium
host uses the same PageProtocol as Desktop, with Chromium's screenshot operation
instead of Electron's native compositor capture. Its private CDP pipe is never
a public browser-control port. Pipe decoding preserves causal reply/event order:
the full command-reply promise chain drains before later events are forwarded,
including when Chromium coalesces a frame-tree reply and execution-context events
into one read. Browser host sockets cannot replace a composed
process host. MCP remains an ordinary Computer process using the existing drive
capability; neither a viewer token nor account metadata becomes that capability.

The Chromium host creates one page. An explicitly composed profile root retains
browser identity across sessions and machine reset; without that root the profile
is temporary. Popups navigate the owned page and extra page targets are closed.
Closing waits for Chromium to flush profile changes under a terminal bound. Glass owns
geometry; automation cannot override it. Up to eight authenticated viewers can
observe one cast. The first connected viewer owns page geometry until it leaves;
the next inherits it. Other viewers fit the same frame to their pane and map
input through that fit, so concurrent windows never fight over page size.
Only an attached viewer produces periodic
frames, with one capture in flight, a 250 ms interval and bounded output buffers.
An inactive web tab disconnects its viewer while its browser viewport remains
standing. The existing cast Focus arbitrates human input and dispatched CDP
commands, and one ordered viewer WebSocket carries geometry, mouse, keyboard and
frame acknowledgments. Embedded casts are not also listed as Screens.
Captured pixels match the declared viewport, clipped at its current scroll
offset; a headless Chromium window's original surface is not that viewport.
Repeated geometry is inert, and displayed image dimensions cannot influence the
Glass viewport layout. Pending geometry, viewer presence and hover positions
coalesce up to the next discrete input or driver barrier. Keys, clicks and drag
events retain order. Driver commands wait for previously accepted human input;
their capacity is independent of the control queue. A managed open result waits
for host startup or its bounded failure. Connection confirms a live host, not
page content: observations still come from the ordinary browser driver.
Command queues and frames have explicit byte/count limits. Startup and producer
heartbeat leases last at most 15 seconds; a lost parent ends Chromium rather
than leaving an unattended process. Host startup/exit errors remain visible on
the browser projection. Composition shutdown awaits its process attachments.
Desktop maps viewport PNG/JPEG screenshots to its guest's native capture API;
CDP capture can stall on embedded compositor surfaces. Document clip coordinates
are translated through the current scroll and zoom. Capture preserves tab
visibility and rejects regions outside the viewport explicitly; it never silently
returns a partial full-page image or changes page layout to obtain one.
Each command has a 60-second deadline and at
most 32 commands may be outstanding. Real native input temporarily owns browser
control; it is not machine history. The browser-work source owns browser
operation instructions and the direct browser tool edge; screen-work owns
application publication and interaction teaching. Browser automation uses the
pinned Playwright MCP server over a generic stdio client program in seed/mcp.
An MCP connection is an object of the machine. `mcp connect` takes the server's
own shell line, runs it behind the installed client through the Computer base,
which launches, journals and ends the process as it does a spawned one, reads
the server's catalog through the client and records it as a Block, and binds
every declared tool by its own name for as long as the connection stands. A
bound tool is a binding like the machine's own, addressed by its definition;
the record names each call by that address and the catalog by its own, so an
inspector reads the call without the process. A connected name that collides
with a standing one stays unbound and the connection's receipt says so. A frame
offers the tools of every standing connection where it offers the connecting
tool, and never elsewhere; a connection ends with `mcp disconnect`, with its
process, or with the machine's shutdown, and nothing of an ended connection is
offered. Opening a browser connects the pinned server on the page's driver and
closing the page disconnects it; the model starts nothing by hand and frames no
protocol. The world/mcp module aggregates ComputerTools and ProcessAttachment's
write/observe/stop atoms through exclusive access: it assigns the request's
identity, frames the request, waits through output pauses for its matching reply
under one deadline, and never replays an uncertain dispatch. One graph request
shares one effect. Truncated, lost or timed-out responses close that connection
and report an indeterminate outcome. No second process table, event reader,
launch implementation or shell is introduced; foreign names are literal.
Image/audio payloads become ordinary
workspace files. Every call result, including a small one, is saved as complete
JSON with exact text and binary file references; its reply carries the path and
byte count separately from the foreign result. Oversized results project only
a preview. Analysis reads saved bytes instead of having the model transcribe
an observed dataset. These files do not enter Memory until an ordinary file read.
Inline MCP output is limited to 96 KiB, within the enclosing Computer receipt's
inline bound of 512 KiB: nearly every page's snapshot arrives in the reply that
made it, a 200-row grid's does not (measured at 256 KiB, whole grids grew the
window three to four times for no fewer generations); a linked text artifact past
the bound rides by its head, marked with the bytes left, for the file read to
complete, and the model snapshots the element it needs by target. Browser source uses Playwright's native filename option for snapshots
and evaluation results: extraction writes plain JSON directly, without parsing
vendor prose sections or reconstructing data from the model window.
Requests, responses, catalog traversal and shutdown have finite bounds. A timeout
after dispatch is indeterminate and ends the session before queued commands run.
An MCP isError response remains an operation error, not a process crash. No MCP
protocol implementation, skill mechanism or browser process registry enters
Memory, Processor or Machine.

A cast feeder renders its own images; the server relays bytes and never rasterizes.
The feeder must connect within 15 seconds and its disconnection ends the session.
One viewer owns geometry, each dimension within 1..4096; mismatched frames are
refused, never scaled. The relay holds only its newest bounded image and each slow
transport holds at most one replacement. Direct mouse/key input travels to the
feeder outside Memory. One expiring Focus value arbitrates user/model control;
presence only renews an existing user claim. Only acknowledgment of a frame newer
than a guarded mutation establishes presented; available and pending remain
different facts. The API, WebSocket and desktop adapters transport these owners'
answers; they do not own duplicate display registers.

### Recall projection

Recall is a connected tool over a disposable index, not a Processor operation,
memory tier or automatic context injection. Composition owns its lifecycle and
embedding authority. The index consumes a read-only graph projection and head
notifications; it cannot mutate Memory, select a head or call a language model.
The same projection interface admits in-process World reads or the public HTTP
graph door. Domain execution codecs and private storage logs do not enter the
indexer. Source changes trigger a fresh snapshot; retries have host cancellation.

Search and source retrieval are one tool execution. The index proposes ranked
Block addresses and exact UTF-8 chunk spans. The tool reads and verifies the
standing Blocks and returns their source content immediately: whole small Blocks
or relevant passages within a shared result budget. It does not ask the model to
perform a separate load for each match, and never substitutes an index preview
for original bytes. Each returned passage names its address, start/end byte
offsets, total size and completeness; omitted matches are counted. References
identify evidence and allow optional further inspection. Quoted content cannot
grant extra graph edges or become an instruction. This finite tool composition
does not add a new Memory or Processor atom.

The query's coverage boundary is frozen before embedding the query; concurrent
index growth cannot add hits beyond the returned indexed head. An optional root
restricts matching to that Block's reachable closure, replacing legacy linear
record-position cutoffs. Recency, relevance and authority remain distinct. A
recording's occurrence identity uses the admitting head digest as a nonce, not an
edge into the owner's unrelated history, so its snapshot has a local data closure.
Coverage and its scope are explicit; no hits never prove global absence.

The sidecar retains chunk vectors before marking their source Block covered and
advances its head only after closure coverage. Restart resumes that durable
prefix in a stable machine/projector/embedder namespace. Rewinding or replacing
the source invalidates incompatible coverage, including an unfinished first
projection. Whether a new head still reaches the indexed one is read nearest edges
first: the indexed head stands a few edges behind, so a commit costs the index what
it added, never a descent through every session line and payload the new head names.
These files are rebuildable, never the authority for retained facts.
Only bounded decodable text is indexed; media needs retained text or another
explicit projector. Lexical trigram mode is identified as lexical; configured
embedding failures never select another provider or silently change mode. Search
failure cannot block ordinary addressed Memory reads or machine startup.

## 17. Evaluation boundary

Task acceptance is application policy. When a declared continuation resumes generation, the compiled
context states that the candidate was not returned and projects the recorded
branch decisions with their schemas. A completed child call is distinct from a
matched condition; the model need not infer that distinction from numeric scores.
Terminal work derives conditions from the original request and tests the current destination artifact through its required
public use. Altering inputs, defaults or the check changes what is established;
a receipt address adds no evidence beyond its actual observation. Completion
checks seek a counterexample to the least supported condition. A failed or
untested required condition is reported as incomplete. This teaching stands in
one seed definition; runners supply continuation and remaining time, not another
acceptance policy or paths inferred from prose. Artifact facts enter through the
ordinary Computer tools. Benchmark summaries retain the first return and each
continuation's bounds, cost and final head even when the continuation faults;
they do not turn the Model's return into an external success verdict.

The seed's `acceptance` routine reconstructs this contract in an ordinary child
frame. Shell, workflow and language offer it through a read of routine-work. Its argument carries the
original task reference, ordered operator corrections and optional evidence
references; it receives no implicit caller history and no Computer tools.
It reads the original task before candidate claims and returns ordinary JSON
criteria, evidence gaps and a next check. This is advice, not a new verdict type,
Memory operation or completion gate. The caller performs any missing observation
and owns completion. Invocation follows request → fork → join under existing
shared bounds. The seed teaches when to call after extended work or a change of
approach; the scheduler has no special acceptance timer or hidden invocation.

`diagnose`, `counterexample` and `replan` follow the same ordinary routine law.
They answer distinct questions: a failure's competing causes and next experiment,
concrete cases that could falsify a candidate, and a revised route preserving the
original goal. Reading routine-work offers their direct interfaces. Their addressed
inputs grant evidence, their frames have no implicit caller history or Computer,
and their JSON reports carry no verdict authority. The caller selects a relevant
routine and executes its proposed observation or action; neither repeated reviews
nor model-generated explanations substitute for new evidence.
The shared `routine-work` descriptor is referenced by shell, workflow and
language and owns these four direct tool edges. Its text owns selection triggers, addressed handoff, wait discipline and
the caller's duty to execute a report's proposed observation. Routines remain
callable descriptors; the teaching adds no runtime state or scheduler policy.

Task-level evaluations and Terminal-Bench boot the production Composition and
complete seed rooted at shell. Fixtures, workspace, ordinary operator input and
explicit deployment bounds may differ; Models, tool binding, prompt assembly and
scheduling follow the production path. An evaluator must not silently replace
shell with a teaching, remove routines or inject scripted generations and claim
production task performance. Isolated mechanism witnesses remain explicitly
separate. Evaluation artifacts preserve the graph closure identifying the actual
descriptor; focused task evaluations also export its Bundle and initial Context.
Benchmark installation pins one immutable project subtree and takes its runner
from that same archive. Host dependencies require a lockfile equal to the pinned
tree's; reported dependency identity is captured at installation, never inferred
from a later mutable host checkout.

Game acceptance is an application policy in scripts, not Processor termination.
An evaluation return triggers independent verification: snapshot source bytes,
build in a fresh isolated workspace without stale dist, capture the emitted
artifact, and serve only its captured bytes. Observations and acceptance name
that exact artifact. Later writes cannot inherit earlier evidence.

Browser tools own bounded, cancellable sessions. They expose real keyboard input,
all console levels and exceptions, network events, DOM/accessibility snapshots,
actual rendered images and captured audio. Media and full observations stand as
ordinary Blocks; native image/audio Model reviewers consume the bytes and their
findings return through ordinary tool results. Explicit observation limits report
data loss; missing or truncated evidence cannot establish acceptance.

Functional assertions concern input consequences. Rendering is observed drawing
and changed pixels, jumping includes upward motion and landing, pause includes
stationary simulation, and mute includes measured silence. Smoke evidence alone
does not establish full playthrough or visual/musical quality. Completed routes
must be replayed on the independently rebuilt artifact, with identical content
identity, before they can establish progression acceptance.

Independent acceptance observations enter through ordinary input with addressed
evidence. Rejection automatically resumes the computation within shared step, time,
and round bounds. Missing evidence or exhausted bounds yields incomplete;
neither a Model's declaration nor a successful Machine return overrides it.
Session handles are disposable host capabilities and explicitly expire or fail
after process loss; their historical observations remain in the standing graph.
