Service supervision (2026-10-16, user decision): services must recover after any
restart (orderly quit, desktop update, host crash, forced kill, operating system
reboot), otherwise they are not services. A service is desired state kept running
until `machine.service.stop` (Kubernetes `Always`, Erlang permanent): every exit
restarts it as a new incarnation; the attempt at host start is immediate, later
ones wait 1 s doubling to 5 min, reset after 10 min of running, with the next
attempt in the reason. Never two live incarnations: another boot, or a refused
owner listener plus the subject identity the owner recorded (POSIX process group
killed and confirmed; Windows libuv kill-on-close job). Unprovable cases stay
unknown and are checked again. Temporary uses (an MCP connection opened by a call,
realtime media) are never restarted; finite checks use `computer.exec`. `restore`
and the per-service `restart` policy are retired: read and dropped, and a
component's own `restore:false` record stays temporary. Driver identities no
longer hash Tool text (`process-service-v3`, `http-service-v2`); predecessor
identities and pinned Targets are reproduced from retained constructor input, so
installed agents and existing services keep working. Doctrine and primary-source
research: docs/WEB_RUNTIME.md, Supervision doctrine. Witnesses:
tests/service-supervision.test.ts.

Computed agent grants (2026-10-16): an installed agent's grant is computed at each
admission, never captured at preparation: the permissions its preparation pins that
are still bound, plus its optional permissions among the Tools the machine supplies
now (`grant` in `machine/permissions.ts`). Optional permissions are declared content:
a model routine that declares tools lists them in `permissions:` and receives them
whenever the machine supplies them; code and a model routine without declared tools
act within the supplied non-model Tools their preparation was granted. New
preparations no longer capture the Tool inventory; earlier ones keep their exact
constructions. A conversation takes the current grant at the idle boundary where
input arrives, as an ordinary continuation of the same preparation; accepted
segments keep theirs. An agent started under another execution's authority
(schedule, site, Development start, another conversation) receives optional
permissions only within that authority's grants. Model connections are bound by
connection ID: a reopened construction keeps the description it was accepted with,
so catalog refreshes keep preparations and conversations while requests use the
current description. `machine.catalog.read` marks granted-name only for Tools the
reading routine can be offered. This applies the 2026-10-15 decision (installed means
authorized) to grants; History, accepted calls and State are never rewritten.
Preinstalled content still reaches existing machines only through explicit delivery.
Witnesses: `tests/agent-offer.test.ts` and the changed-model case in
`tests/installations.test.ts`.

Startup readiness delivery (2026-10-15): desktop starts its runtime before the
shell window; HTTP and chat publish before component activation; a GET for a channel
that background activation has not yet published joins initialization like its
observation; optional JSON-render and A2UI validators compile on first use; the
native audio identity probe no longer blocks the event loop; shipped component modules
load one per event-loop turn; a per-request tool vocabulary no longer waits for every
catalog; retained machines read their declaration from History. A stale
connection.json whose PID was reused after a Windows reboot no longer blocks startup
(observed on the user's machine). Node's compile cache was measured and rejected: the
first read of fresh cache files cost about 4 s on Windows.
Tool identity: FFmpeg, Gemini Media and Higgsfield no longer hash their own sources;
they declare an implementation version plus the vendor SDK release, like the other
components. Bump it when execution behavior changes. Host opening prepares a selected
agent again with its saved grants and connections when a captured Tool keeps its ID
but changed contract; missing Tools are not retried and History and existing
instances keep their preparations. On the user's machine this re-prepared Video
Studio automatically after installation.
Source 4bfd22a2, packaged with retained UI catalogs: artifact
0d083a5f200eb6e4bb11e4f877abecb9f0f29abd25f04857a629da527fe05319, installed and running
in C:\Berry. The reset/readiness suite passes with seven packaged cases. Earlier
cohorts retain native Node SIGSEGVs (host CPU fault) and one audio probe failure. Private-profile
Windows results: warm composer 7.7-8.0 s to 3.3-6.0 s, 100 messages 8.1-8.4 s to 3.9-4.3 s,
Reset 6.0 s to 1.4-1.7 s. Real profile: chat HTTP 9.45 s to 3.7-4.2 s; History open
(1.6 s), installation records (0.6 s) and Control restore (0.4 s) now dominate.
History prefix and generation 28999 are exact through every installation; only
preparation and selection commits were appended. Usage and secrets are unchanged. No
Reset or inference on the user's machine.

Canonical main desktop delivery (2026-10-14): the installation gap below is closed.
Actual rebuilt artifact 58f28ab602d5f42331e7cfd403585bc07137b0b5e25a7b9c314de073f863e618
is installed in C:\Berry and verified after restart (shell 31472/runtime 14660).
Final rebuild source e6243a3c has the same product bytes as qualified e49764d2 /
capture 4975c4e8. Both typechecks, 592-file architecture, 34 scoped tests, 58 ACP
tests, three installer tests and four packaged Windows cases pass. Two real Grok
cases pass, USD 0.109806 estimated total; no production prompt or Cloud rollout.
Public reviewed component, catalog, grant and source selections retain all 1,027
original values, History prefix 29656, generation 28999 and three public instances.
Final revision 29723 has available idle continuations 29720/29721/29722; models,
limits, native associations, credential custody and exact Usage remain unchanged.
Preparations must follow host permission-ceiling activation; premature failures
remain evidence. The installer recovers committed WAL through the candidate's
ordinary storage owner before its read-only fenced inspection. Preserve this
canonical delivery, its fresh-input continuation contract and concurrent source
changes; do not restore the older retained Tool spellings. Unfinished ACP/feed
and website work is outside this desktop. Cache preparation still costs 205 s in
this cohort; no full-platform or universal native/model-quality pass is claimed.
Evidence: docs/MAIN_DESKTOP_DELIVERY_2026_10_14.md.

Completed work integration (2026-10-14): main b0350734 records 236 existing
completed source/evaluation/documentation files plus one integration suite that
previously remained in the shared working tree. Its tree exactly matches qualified
d03917d0 / capture ee0f8a3b: both typechecks, 592-file architecture, 15 selected
checks and four actual packaged Windows journeys pass. The preceding integration
cohort retains 73 passes and one Node SIGSEGV; its unchanged affected file passes
in the final qualification. No native-stability or full-platform pass is claimed.
Actual rebuilt main artifact 7d31dc2a is qualified in a private profile, not installed:
pre-existing canonical main Tool contracts differ from retained delivery identities.
The compatible f9e86ff2 desktop described below remains installed and running.
All 244 observed concurrent working files were preserved during index-only source
integration; newer client transcript/feed work, active performance/History worktrees
and the ongoing live website journey remain separate. No Cloud rollout or new
model request. Evidence: docs/COMPLETED_WORK_INTEGRATION_2026_10_14.md.

Completion discipline: integrate owned qualified changes into main while retaining
concurrent edits. A private qualification capture is not main integration. For an
authorized installation, complete canonical delivery and verify its running artifact.
Report source, built, installed and running identities separately; an isolated
Windows experiment does not mean the user's application was updated. Preserve
unfinished work rather than staging the entire shared working directory.

Tool category delivery (2026-10-14): actual rebuilt desktop
f9e86ff2ac8ff135d036ad6f78bd6e8ded76df54ca53713e52ad6fba193af59c is
installed and verified running in C:\Berry (main 3928). Final source dead65ce /
capture c1368787 passes both typechecks, architecture, selected checks and two
actual packaged Windows journeys. The former category task qualified f73ad440
but explicitly never installed it; later release lineages omitted its chooser
and catalog projection. Shared categories now reach existing conversations.
Only six manifest entries change from d3d4ff2f, none are removed; all sixteen
intervening startup/runtime repairs are retained byte-for-byte. Exact History
29503 and generation 28999 at installer writer exclusion remain after launch.
The earlier snapshot preceded another session's update and generation change,
so it is not a same-generation preservation baseline. No Reset, source selection,
grant mutation or model request by this task. Original fixture, native observation
and stale-predecessor refusals remain recorded. Preserve this delivery.

User scenario and context delivery (2026-10-14): shared Context now owns
classification preparation as well as generation planning. It factors exact
repeated text losslessly before the selected adapter's unchanged admission check;
every question receives the complete represented state. No semantic summary,
model substitution, larger allowance or partial-state verdict is introduced.
The original 88,217-byte state becomes 59,900 bytes with exact reconstruction.
Native recovery preserves accepted requests; actual Jev accepts the observed
completed work and rejects a required-failure control. Irreducible full input
still refuses before inference. Catalog refreshes also respect their original
connection lifetime, and task guidance batches same-file edits under one version.
The retained website trial generated six images and one video once, reached a
working Russian site, and passed automatic video playback, desktop/mobile layout
and restart observation. Its isolated app was then stopped; do not claim its URL
is currently running. Original failed edit/review calls remain in History.
Final source 639f7d1e / capture d2ff3a69 passes both typechecks, 592-file
architecture, 117 selected tests with one skip and three actual Windows journeys.
Desktop 1b6da4c330ac39c8169e2738719a8ac709efc60e40a2cc783da73aa741963805
is rebuilt, installed in C:\Berry and verified running (desktop 30596/runtime 17228).
Only eight manifest entries differ from concurrent startup delivery 362d5a95;
none are removed. Preserve that combined delivery and independent main drafts.
Reviewed Assistant activation retains instance /execution/28761, all 114 public
permissions and continuation /execution/28766. The current generation 28752 was
already reset externally before this delivery; all its 286 baseline values and
History prefix 28763 remain, now 302 values/revision 28767, six preparations.
All 211 original Targets remain exact; twelve additions equal reviewed package
bindings. Credentials, workspace and exact Usage are unchanged. This task made
no Reset or paid production dispatch. Isolated model trials cost USD 1.702006590
estimated, no outstanding/unknown model charges; media account quota is separate.
Original setup, observer, classifier and native SIGSEGV failures remain evidence;
no clean full-suite or universal model-quality claim. Evidence:
docs/CONTEXT.md and docs/MODEL_ADMISSION.md.

Hosting recovery delivery (2026-10-14): Services owns restore intent and fresh
incarnations; drivers return acquired resources or positive termination evidence.
The recoverable boolean is removed. Computer captures local host/kernel boot
identity before dispatch; missing/same-boot/remote evidence remains uncertain.
Unknown journals never become acquired service handles. Static serving and process
servers share a lifetime-bound HTTP endpoint contract, independently of their UI.
Tunnels remain optional Components; no Cloud/public/LAN ingress is claimed.
Main change a5365b21; final delivery source f2cee66b / capture 18b2701f passes both
typechecks, 590-file architecture, 119 selected checks with one skip and three
actual Windows journeys. Main focused regression passes 51 checks. A separate live
Grok case passes static and process/API authoring, browser actions and persistent
state through restart; two attempts cost USD 0.119286 estimated, none outstanding.
Actual rebuilt desktop 2bafdcfeb18dbadf10dba1a519698df9ae024156a867cbe3f72c496ea96f558b
is installed and verified after restart in C:\Berry (desktop 14616/runtime 31156).
Twelve manifest entries differ from intervening content-storage 3781b07c; none are
removed. Preserve its storage format, concrete Tool names and all concurrent fixes.
Original Cairn rain is explicitly reconciled once with the user-reported reboot,
then resumed as the same service/instance/configuration, incarnation 1. It serves
the unchanged original HTML with HTTP 200 and reattaches after backend shutdown.
No old boot identity or successful prior effect is invented. All 4,173 original
values, History prefix 28740, eleven preparations, 208 Targets, three instances,
105/95/46 permissions, configuration, installations, custody, website files and
exact Usage are preserved; final History 28747 has 4,183 values. No Reset, source
selection or paid production call. Original fixture, live browser-cache, legacy
recovery and observer failures remain evidence. No physical OS reboot, full-suite
or universal model-quality pass is claimed. Architecture/research and remaining
ingress scope: docs/WEB_RUNTIME.md.

Content storage delivery (2026-10-14): History, Memory, bundles and resident
Control outcomes use shared bounded physical pages with unchanged logical hashes.
SQLite schema 2 and bundle v2 replace the old formats; Cloud retains binary pages
under its existing journal owner. Main implementation is dda83c67. Final combined
source 00f2d5fe / capture 38bb14cb passes both typechecks, 589-file architecture,
429 selected checks and eleven actual Windows journeys across retained cohorts.
Rebuilt desktop 3781b07cc69cf5c8d95b1c50233cadf847a2bbe46a5301b153021fa321e17712
is installed and verified after restart in C:\Berry (desktop 9664/runtime 25440).
It preserves the intervening f9c95fcb delivery; 45 manifest entries change, none
are removed. All 4,114 original values, 596 commits, six preparations and three
instance identities remain. Five reviewed preparations retain 114/106/29/14/14
grants, original packages and connections. Explicit fresh states continue the
same instances at 28734/28735/28736, available after restart; History 28718→28740,
4,173 values and eleven preparations. Configuration changes only those reviewed
preparation/version fields; custody, workspace and exact Usage remain unchanged.
No machine Reset, paid production call, legacy reader or remote Cloud rollout.
Growth controls show sharing; the small existing database has fixed page overhead.
Full Reset remains about 7.3 seconds and cold launch about fourteen seconds.
Full regression retains baseline assertion failures and native process crashes;
no clean full-suite, native stability or universal latency claim. Original
qualification, wheel timeout and observer failures remain evidence. Preserve
concurrent source edits and this combined installed lineage. See
docs/CONTENT_STORAGE_REFACTOR_2026_10_13.md.

Full website trace follow-up delivery (2026-10-14): Higgsfield's existing owner
joins indexed batch jobs as well as single receipts, preserving original IDs,
partial failures, recovery and Content/Port delivery. Common MCP projection keeps
verbatim structured documents and removes exact repeated text; the four original
guides lose 69,051 duplicate characters. Assistant guidance selects separately
granted download/export capabilities, omits forbidden fields and avoids redundant
polling and screenshots. Retired browser callbacks respect their original mount;
uncaught renderer logs retain safe asset/position metadata. Native titlebar width,
short taskbar spacing and canonical unavailable-interface disclosure are repaired.
Final source 3eadbea4 / capture 455fa746 passes both typechecks, 586-file
architecture, 111 selected checks and four actual Windows packaged journeys.
Final desktop f9c95fcb1c42529f483137e47e69b4b35568d90b5f38a99579915d86bb2b2e9c
is rebuilt, installed and verified running in C:\Berry (main 28360/runtime 27444).
Exactly eight manifest entries differ from 1df9076f; all other delivered inputs
remain identical. A reviewed Assistant update retains instance /execution/28131
and all 114 grants, continuing at /execution/28717; Builder/Video Studio remain
unchanged. All 4,082 pre-delivery values, five original preparations, original
Targets, credentials and exact Usage remain; six preparations and 4,114 values
are present, History 28711 to 28718. Original trace prefixes are retained too.
No Reset or paid production dispatch. The interrupted qualification across a WSL
boot change and all original failures remain evidence. The user's local website
was already unreachable with its original service marked unknown before delivery
(revision 28710); its exact record remains unchanged and no uncertain process was
replayed. Do not claim that website is running. Original unlocated TypeError cause
is not proven; no full-suite, warning-free or live-media-quality claim. Evidence:
docs/USER_FULL_TRACE_2026_10_13.md. Preserve this delivery.

Generated UI input delivery (2026-10-13): the user's saved selection/text was
refused after an approved source update because input used the first root's
internal grants. Publications now retain their exact inputExecutionId; UIActions
reads that original History ceiling for native/direct/inline/attached UI, and
Control retains current permission checks and receipt-first recovery. Delegated
revisions preserve authority; old publications never gain current grants. Known
local input refusal is failed, not an unknown external result. Native question
budgets use the publishing continuation. Shared radio/checkbox choices wrap and
have visible controls; failed delivery remains visible with the saved answer.
Final source 71b6f07c / capture 39dc5ba6 passes both typechecks, 586-file architecture,
92 scoped tests and four actual Windows desktop journeys. Rebuilt desktop
1df9076fe55bf5d5870db4911277e4a4ff5b3e99adb64753747a040616ecd8e1
is installed and verified running in C:\Berry (main 38280). Seven runtime files
and shell/renderer change; all other c327204c manifest entries are unchanged.
Both instance/continuation IDs, all 2,570 values, History 28122, thirteen
preparations, exact Targets, configuration, credentials and Usage are unchanged.
No source selection, Reset or paid production call. Original failed /28116 and
its saved answer remain; no automatic replay. Original fixture/dependency and
observer failures remain evidence. No full-suite, mobile-hardware or real-media
quality claim. See docs/GEN_UI_ACTIONS_2026_10_13.md. Preserve this delivery.

Ordinary background agents delivery (2026-10-13): existing Schedules owns durable
bounded wake intent; ordinary Agent/Control/Port/State/Notifications own identity,
admission, execution, evidence and explicit communication. History → Scheduled
supports fresh or existing instances, one-shot/repeat, edit, Pause/Resume and
Activity. Reflection and inventory examples are packaged ordinary agents; idle
or unchanged evidence spends no inference. Final source df143df7 / capture
a624279a passes both typechecks, 584-file architecture, 216 scoped tests and four
scenarios including three actual packaged Windows journeys. Actual final desktop
c327204c7d2fbfc98192afc68da14ee6ab3369daffbe7fca2f64cecfa28a2ccf
is rebuilt, installed in C:\Berry and verified running (desktop 41976/runtime 24656).
It preserves delivered 0063268f Tool/MCP/native/UI inputs; 28 manifest entries
change, none are removed. Existing main b44b010f dynamic-grant startup repair is
included after a retained restart refusal. Reviewed Assistant/Builder source
updates preserve 114/106 grants, metadata/connections, both original instance IDs,
all 1,536 original values and eleven preparations; thirteen preparations remain,
History 28023→28033. Credentials and Usage financial fields are unchanged; no Reset
or paid production call. Expanded regression has twenty failures reproduced on
the original predecessor; the one task fixture is corrected and in the final
cohort. No clean full-suite claim. Six isolated Grok requests cost USD 0.019738
estimated, zero pending/unknown/unpriced; local timers require the runtime to run.
Original failures and exact source/build/install/running identities are retained.
Architecture/research: docs/AGENT_SERVICES_2026_10_13.md. Preserve this
combined delivered runtime and concurrent source changes in future deliveries.

MCP completion delivery (2026-10-13): provider-agnostic catalog joining,
MCP Tasks receipt recovery, original Content/Port attachments and Native public
answer ownership are integrated in main (7ae123ab). The final desktop artifact
0cc737279b0de91bd3051917fd7e74255314a621483f325d22683e2bc4d18267 is
rebuilt, installed and verified running in C:\Berry. It preserves the intervening
5f691af9 UI and 6c46c0c4 native-session deliveries. Final captured source 3fdec409
passes both typechecks, 581-file architecture, 30 access/publication checks and
two packaged UI journeys. Unchanged MCP/Native inputs retain 300 passing scoped
checks, packaged MCP/workspace/client journeys and three live Grok cases (direct,
nested grants and negotiated Tasks); media suppliers were controlled. No full-suite
or real media-provider quality claim. Closing shared ConversationAccess retires
transport state while retaining its last confirmed permission receipt; both race
orderings are tested. Canonical desktop delivery launches its updater from the
candidate outside the installation; 18 delivery checks and actual replacement pass.
Reviewed updates preserve the same Assistant instance /execution/27164, all
114/106/29 Assistant/Builder/Video Studio grants, all 3,232 original values, six
preparations, credentials and exact Usage. History advances 27459 to 27471.
The former exact MCP binding's failed segment /execution/27458 remains recorded;
source continuation /execution/27464 restores the original instance without aliases,
Reset or paid dispatch. Original qualification, startup and updater failures remain
recorded. Later unrelated main drafts remain outside
this frozen application; preserve this installed runtime in future deliveries.

Desktop installation I/O repair (2026-10-13): `npm run desktop` stages WSL/UNC
candidates through the existing native Windows evaluation cache and verifies that
local artifact once before stop. A cache hit reads the foreign source manifest
only; cache selection never waives integrity verification. Catalog validation
loads the verified candidate's own runtime/dependencies, not a worktree's Linux
node_modules. Full `inspectDesktop` scans across WSL/Windows now refuse immediately.
Do not restore direct UNC candidate scans or manually copy installer dependencies.
The same artifact edf01578 took 294.252 s to verify on the former path; the canonical
command's final read-only preflight takes 11.304 s, including staging and its
cache-use lease (first probe: 7.534 s). The witness deliberately supplied a mismatched predecessor and refused before stopping
Berry.

Workload policy recheck (2026-10-13): source, installed and running host now match
a20602a1. Unrestricted local Docker run/create retain their live parent and exact
cancellation owner; returning to Guarded reaches the same containers. The owner
reasserts cgroup limits every 100 ms after systemd scope creation and discards old
capacity decisions across mode changes. Frozen nightly spawn/taskset workers
retain the installed Windows dispatch binding without overwriting explicit test
bindings or leaking filtered credentials. Scheduling retains the last accepted
mode on malformed input. Fifty-four Python checks and the three focused Node
tests pass, as do the scoped root typecheck and 572-file architecture check.
Real private Linux/Docker switching takes 81/61 ms and native Windows 54/72/78 ms;
original processes survive, queued/missing-sensor work admits and exact container
cancellation preserves peers. The installed Docker path also passes. At 01:26 UTC
the user's mode is still Unrestricted since 00:30, queue is zero, all four Linux
capacity controls are unlimited, and no old Windows helper is observed. Native
widget/helper sources still match rebuilt f5c13124/05af9afb; no client rebuild is
needed for this Python/Node-only follow-up. No unrelated work was stopped or user
mode toggled. Original fixture/receipt failures remain evidence. This is local
workload qualification, not remote-service control, rewriting frozen scenarios'
own locks, a hard real-time guarantee or a full-platform pass.

Workload modes delivery (2026-10-13): the user-requested Guarded/Unrestricted
switch is installed in the native temperature widget. All current workload owners
read the shared per-user selection live. Unrestricted admits queued work without
sensor/resource checks, removes host capacity ceilings and scheduling waits, and
allows Windows creation without fresh temperature readings. Respect that selection;
do not add a separate telemetry refusal. Cancellation, deadlines, exact ownership
and artifact writer exclusion remain. Installed host dispatch now selects the
qualified Windows helper even for frozen harnesses and their filtered workers;
their original executables and evaluated Berry packages remain unchanged. Exact
qualified host compatibility permits submission during code handover without
waiting for unrelated work to finish; a stale receipt cannot authorize later code.
Actual rebuilt widget f5c13124 is installed and verified running. Source/installed
host a7503739 uses qualified resident aebe6486 until natural retirement; no forced
restart or interruption of another session was used. Both original typechecks,
architecture and 49 selected tests
(including 50 Python checks), 18 compiled widget checks, three native UI cases and
live Linux/Windows switching witnesses pass on the recorded scoped source. Original
failures remain evidence; no full-platform pass or hard real-time guarantee.
The compatibility follow-up passes both typechecks, architecture, 51 Python checks,
focused dispatch/mode tests and an actual packaged desktop journey from frozen
source. Native switching takes 71/119/80 ms in the recorded fixture and preserves
the running child, cancellation, deadlines and missing-sensor admission. One
expanded test cohort has a retained native Node SIGSEGV; the unchanged failed file
passes separately, with no clean aggregate or native-stability claim. At 01:08 UTC
Unrestricted remains selected since 00:30 UTC, queue is zero and all observed
Windows helpers use installed 05af9afb. The user's Berry application was not replaced.

MCP main integration completion (2026-10-13): owned lifecycle/authority refactor
and shared silent-wait guidance are committed and pushed at 1dafa6fc. The model
formatter no longer asks for waiting narration; no UI filter or second lifecycle
owner was added. Final main capture b4bcc079 passes both typechecks, architecture,
55 selected tests and four packaged Windows cases; desktop 8d1e1441 is built.
Delivery preserves the independently shipped native-session/UI source lineage:
final capture 14ea66ed at 4a37a4cd passes both typechecks, architecture, 54 selected
tests and two packaged cases. Its actual rebuilt desktop
82081180f41583a8d072d78d7a407994ca216af027a32480f388e05f00301be4
is installed and verified running (desktop 35788/runtime 18960); exactly two
shared progress files differ from predecessor 5ba1ae75. Do not replace it with
an older main-only runtime. Three reviewed source updates preserve Assistant's
instance execution/26411, now continuing at execution/26817, and 114/106/29 grants.
All 3,808 original values, six original preparations, metadata, connections,
configuration, custody bytes and exact Usage remain. History 26814 becomes 26824;
nine preparations remain. Actual Higgsfield is ready: 156 Tools, original 39 grants.
Final live Grok main/nested trials have six requests and one visible final reply;
the delivery trial has three replies, including two short progress comments. All
have one submission, no schema-wait or receipt-only inference and an attachment.
Six trials cost USD 0.750844 estimated, no pending/unknown Usage; MCP results are
controlled, not real media-generation quality. Original narration failures,
fixture/cache/observer errors and native Node SIGSEGVs remain evidence; no clean
full-platform or native-stability claim. All 208 recorded concurrent working
files were preserved during integration. Source/build/installed/running identities:
docs/MCP_LAYER_AUDIT_2026_10_12.md.

Feed retention delivery (2026-10-12): the virtual feed retains up to 48 recently
inactive rows under their original DOM parent/key, with bounded overscan and hidden
inert rows excluded from measurements. Card 02 previously remounted and collapsed
from 476 to 180 px for five painted frames; the final packaged journey preserves
its document and 476 px height across all 203 frames, and the open demo across 196.
Document pagehide releases exact UI mounts through authenticated keepalive;
128 bounded host mounts and one shared preload IPC listener support retained cards.
Reload closes all twelve old UI sites while preserving publications and drafts.
Final capture 70e9f089 at isolated 23331f1a passes both typechecks, the 578-file
architecture check, 74 selected tests and six actual Windows packaged journeys.
Main fixes are f70c58e1, ea1bc306, 5bea319f and bf606514. Actual final desktop
e323e9009a5895cf70ea8f9ab0353d1294d2556a00375ff2d2f50b5e7047e28e
is rebuilt, installed to C:\Berry and verified running (main 41520), preserving
the intervening 756fd9c6 MCP release. Only Berry.exe, app.asar and ui-host.ts differ.
All 5,468 original values, History revision 26400, preparations, settings, custody,
Usage and calls remain unchanged. A separate fake showcase of all 38 catalog
components uses this same artifact and remains open (main 30696), with no external
model requests. Original failed/interrupted cohorts, ResizeObserver notifications
and accessibility focus warnings remain recorded; no full-platform or warning-free
claim.

MCP layer follow-up completion (2026-10-12): Services owns exclusive lifetime-bound
IO, fresh acquisition and exact incarnation cleanup. MCP refresh does not reconnect;
shutdown releases its exact transport use without a second Services management stop.
Native captures ready permitted operations before inference, including undeclared
provider grants in nested workflows. Owned implementation is integrated in main.
Final source a4478f5d at 64a3a32c passes 169 selected tests, both typechecks and the
576-file architecture check. Four actual Windows cases pass across retained cohorts;
the docked-session fixture correction changes no product. Original failed cohorts,
model quality failures and native Node SIGSEGVs remain; no full-platform or native
stability repair is claimed. Actual Grok Assistant uses six model requests and one
visible answer, versus eleven/eleven originally; the independent nested workflow
passes too. Controlled MCP uses four original public schemas; no real media-quality
claim. Eight trials total USD 1.275418 estimated, no pending/unknown Usage.
Actual rebuilt desktop 756fd9c63ea9e0a5e8d0c30ce59e1349fd8929c153bb0e277c9a434155f00155
is installed and verified running (desktop 38972/runtime 38856). It preserves the
intervening 4b314f0e frontend byte-for-byte; only fifteen runtime files changed.
Do not replace its runtime with an older UI/native-session candidate. Five original
selections were reviewed; Assistant/Builder/Video Studio updated, Codex/Claude
already matched. Both public instance IDs remain, with 114/106 grants and idle
continuations execution/26392 and execution/26396. All 5,331 original values and
28 preparations remain; current preparations 31, History 26387 to 26400. Metadata,
connections, configuration, custody bytes, secret observations and Usage are retained.
Higgsfield reconnects ready with 156 catalog Tools and the original 39 permitted names.
Original unavailable preparation/terminal segments and verifier errors remain.
No Reset, paid production dispatch or protected legacy change. Evidence:
docs/MCP_LAYER_AUDIT_2026_10_12.md.

Crash storage policy (user, 2026-10-12): delete memory dumps; do not compress or
retain them. This supersedes historical instructions below to preserve crash/core
bytes. Keep textual failure reports and analysis. `berry-storage.timer` deletes
recognized Windows WSL dumps and old archives after five minutes, alongside its
existing bounded cache cleanup; no compression path remains. See
`evals/host/README.md`.

Feed visual repair delivery (2026-10-12): inline catalog documents grow with
content and no longer expose a separate root scrollbar (including card 02).
Canonical Media renders SVG as images and fits video to its viewer. Bound form
state is restored through existing catalog drafts; host-queued acknowledgements
survive virtual row disposal without replaying actions or editing publications.
Authored HTML strings declare UTF-8. Known ResizeObserver deferrals have a bounded
client.layout warning category; actual browser exceptions retain error severity.
Final source 2183e981 / capture 4d54be6c passes both typechecks, architecture,
60 selected tests and five actual packaged Windows journeys. All five logs have
zero client.failure / UnknownError; the 255 resize notifications remain visible.
Original qualification-24 SIGSEGV is retained; unchanged-source canonical resume
passes, without a full-platform or native-crash-repair claim. Actual desktop
d94316ca13ecde01ae5c44c50442e89bf9086d5d588a2e6bf66fe414c0878059 is rebuilt,
installed and verified running (desktop 31792), retaining the intervening social
auth release 2f1db8d1. Three reviewed same-package catalog refreshes preserve both
public instance IDs, 106/106/29 grants, connections, configuration and exact Usage.
All 4,739 original History values and 18 preparations remain; revision 26357 has
21 preparations. No Reset or paid inference. Final fake showcase (desktop 35976,
profile BerryDemos/feed-visual-final-2026-10-12) is left open on card 02 using the
same final artifact, with 38 catalog types and 16 publications. The 21-frame final
visual audit, screenshots, original failures and preservation evidence are
recorded.

MCP lifecycle refactor delivery (2026-10-12): component activation now connects
and discovers MCP before agent use. Native Tool catalogs retain original JSON
Schema and admitted workflow authority across nested calls/restart; receipt-only
waits no longer spend model turns. Computer/Services own resident stdio and IO.
The old MCP discovery/token/string-call facade, direct launcher and mcp.http.v1
profile are removed without aliases. MCP is now explicitly package revision 5.
The actual retained v4 descriptor refused candidate replacement; reviewed
disable/replace/enable preserves its configuration/dependencies and original
History. Final capture 50a3b58c at 943abf38 retains the qualified MCP implementation
(416 selected tests, six packaged cases) and final client (16 tests, three cases);
the v5 upgrade passes 70 checks and three packaged cases, both typechecks and
567-file architecture. Actual rebuilt desktop
5ab66f4bba718090d37da97cc9f8ad828bc92d153afda6e373b0df3e1a772f57 is installed
and verified running after final restart (desktop 28308, backend 31620), retaining
the intervening 6f71f79b scrolling release. Five reviewed source updates retain
all metadata/grants/connections; Assistant and Builder retain their instance IDs
and 106 grants each, continuing at execution/26322 and execution/26326. Original
unavailable-binding segments remain. All 4,366 original values, ten preparations,
configuration, secret custody bytes and exact Usage are retained; History advances
26315 to 26336. Higgsfield reconnects ready with 156 catalog Tools and the same
39 permitted names. No paid inference/generation or Reset. Earlier native SIGSEGVs,
fixture/admission/delivery verification failures and pre-existing opaque renderer
UnknownError records remain evidence; no full-platform or native-crash-repair
claim. Concurrent unfinished main permission/UI work remains outside this capture.
See docs/MCP_LIFECYCLE_REFACTOR_2026_10_12.md.

Access and retained-history delivery (2026-10-12): permission continuations append
to the same mounted conversation; Activity reads its original root's full chain.
Superseded JSON-render publications expose their exact captured documents as inert
previews, without rewriting History or restoring action authority. Shared authored
instructions keep reasons stable and reuse existing access cards. Reviewed source
updates accept the selected package with the conversation's unchanged grants and
connections, independently of installation defaults. Final capture 411ed12ad960
passes both typechecks, 566-file architecture, 81 selected tests and the actual
packaged permissions/history and conversation-feed journeys. Desktop artifact
0fb94eac7f264400c96157a707934c9ee4ec1532e357922b04ab39457390138b is rebuilt,
installed and verified running (desktop 3256, runtime 20344). Three exact authored
package updates preserve public metadata and defaults; the original Assistant
instance /execution/25536 continues at /execution/25751 with all 106 grants,
while its default retains 105. All 2,446 original values, six preparations,
232 Targets and 21 completed trace calls remain; History advances 25747 to 25758.
Secret custody and Usage are unchanged. No Reset or paid inference occurred.
Original fixture/typecheck failures, the initial source-update 409 and startup
connection refusal remain evidence. Pre-existing opaque renderer UnknownError
records remain a diagnostic limitation; no clean full-suite or live-model-quality
claim.

User trace document retention (2026-10-12): the Higgsfield question failed after
all four calls completed because a late-supplied UI guide was readable but absent
from retained native captures. Preparation now retains its exact document closure.
Control logs step.admission warnings with phase, execution/root/Target, revision
and typed missing value identity at the ordinary info threshold, without payloads.
The original fourteen correlated records isolated the local failure but lacked
that cause. Final capture c6525428 passes both typechecks, 566-file architecture,
155 tests across thirteen selected files and all three actual packaged journeys.
Desktop e99d5d9c000ae9cebf20583ef42a43c68734f23323250386b23359d74229d35a
is rebuilt, installed and verified running, retaining workflow 4061849d and its
UI/Cloud/logging inputs. Only four runtime files plus shell/app.asar differ.
All 1,832 values, ten preparations, generation 25475, History 25525, settings,
secrets, grants and Usage are unchanged. Original instance execution/25484 keeps
its already-updated execution/25512 and available current catalogs. The original
failed preparation and missing old guide remain evidence; this task made no
source selection, Reset or paid call. Original fixture failures, superseded build
and stopped slow UNC verifier remain recorded. Canonical delivery used the same
qualified Windows-local artifact and normal launch environment. No full-platform
or live-provider quality claim. See docs/LOGGING.md.

Workflow authority completion (2026-10-12): granted external Tools are inherited
automatically throughout native model/code workflows and imported routines. One
captured reader serves the import closure; actual Control caller authority gates
discovery and execution. Optional allow arrays only narrow descendants. Authored
load_tool declarations and allow: granted opt-ins are removed and rejected, with
no legacy compiler, Target alias or History conversion. Async Tool recovery keeps
the original caller snapshot; cancellation/deadline is checked after historical
authority reads and before effects. Final source 733ff717 / capture 582fa4dd passes
both typechecks, the 566-file architecture check and 338 tests across 38 selected
files. Four actual packaged scenarios pass across retained cohorts. The original
permissions fixture error remains; a fixture-only correction passes four focused
checks, root typecheck and the same-artifact desktop journey. No clean aggregate
qualification or full-platform pass is claimed.
Desktop 4061849d4df7c69600fe87ed77aa5f93e06c31f519cd858acab5fb15badec620
is rebuilt, installed and verified after restart. Exactly nineteen owned runtime
files change from 40e77b47; all other manifest entries, including shell/renderer,
Cloud and logging inputs, are identical. Five reviewed source updates preserve
105/106/29/14/14 grants and connections for Assistant, Builder, Video Studio,
Claude and Codex. All five are available after restart. The latest generation
25475, original instance execution/25484, all 1,323 original values and five
preparations remain; History advances from 25509 to 25525 and ten preparations.
Secret observations, sealed-key/vault fingerprints and Usage are unchanged.
An external Reset preceded delivery; no earlier generation was restored. Normal
Windows launch environment is retained. Independent unfinished document-retention
and step-admission diagnostics in main are preserved outside this capture. No paid
inference or arbitrary-provider media-workflow support is claimed.

Responsive Tool grants delivery (2026-10-12): the shared conversation chooser
uses the existing wide Dialog; canonical PermissionList lays out one, two or
three columns from its actual containing width. Narrow panes retain one column.
Search, selection, details and scrolling still have one shared implementation.
Captured source b20f02bc passes both typechecks, 566-file architecture, fourteen
focused tests and all three packaged chat-layout journeys, including measured
1180/820/390 px layouts and persistent choices through both entry points.
Actual desktop 40e77b471893bec5cb0cf39fa6ba5c9a8a1a2be4b58fc9872d3205d371e64493
is rebuilt, installed and verified running. The intervening Cloud delivery
3e82b561 and previous logging are retained byte-for-byte; only shell/app.asar
and npm's regenerated hidden Cloud-client lock receipt differ. All thirteen
preparations, configuration, secret observations and Usage remain; History is
25475 before and after delivery. Original npm-ci SIGSEGV evidence is retained;
canonical resume reused passed checks. The first UI-only candidate also passed,
then was superseded to include the delivered Cloud changes. No full-platform,
paid-model or hardware-repair claim.

Desktop evaluation concurrency (2026-10-12): independent desktop experiments,
qualifications and development checks no longer reserve windows-desktop or
eval-laptop implicitly. Nightly admission reserves its prepared campaign alone.
Each desktop experiment holds a unique cache-use lease, preserving cache retention
without excluding other applications. Keep explicit resource leases for genuinely
shared devices/accounts, cache writer exclusion and the existing CPU workload
guard; do not restore blanket desktop/laptop queues for isolated tests.
Frozen source a0c76fae passes both typechecks, the 566-file architecture check and
sixty selected tests, including overlapping ownership and independent cancellation.
Two actual Windows experiments on f44d22d5 pass with 43.397 seconds of overlap
while another owner holds the legacy desktop mutex. Final rebuilt 62029863 passes
two packaged journeys; it is a verified evaluation artifact, not a user install.
The independently delivered shared chooser f44d22d5 is still installed and verified
running. The original Enter-input fixture failure and initial snapshot failure
remain evidence. Concurrent diagnostics/product drafts are preserved outside this
capture; no full-platform pass is claimed. See
scripts/evaluation-concurrency.ts for the maintained native witness.

Shared Tool chooser delivery (2026-10-12): cards show only contextual suggested
Tools; All tools and the agent menu open one workspace-owned
ConversationAccessHost, reusing ConversationAccessView and PermissionList.
No second full list, search or permission owner lives in a card. Navigation
revalidates the original publication and machine generation and grants nothing.
Final desktop f44d22d59c8cf4ce91cfb63382e749b8fd45fe33aed7c27c6f0b3f7108abb516
is rebuilt, installed and verified running, preserving logging release 2326964d.
Captured source 85df38cb passes both typechecks, 566-file architecture, fourteen
focused checks and three packaged permissions/feed/client UX journeys. A final
fixture-only capture ce303d5b passes the permissions journey with visible light
and dark cards, shared search, scroll and retained choices. The original blank
theme snapshot and parallel Enter-input failure remain evidence; the fixture
now waits for visible controls and clicks the enabled Send button once.
The user's no-queue instruction authorized an isolated parallel Windows trial;
the peer lease and workload guard remained intact. Actual delivery preserved all
thirteen preparations, configuration, secret observations and Usage; History
advanced from 25474 to 25475. The original Higgsfield document is unchanged and
uses the new card/chooser bridge. Completion observation at 04:03 UTC confirms
the same installed artifact and running shell/backend. No full-suite or live
model quality claim.

Platform logging delivery (2026-10-12): portable structured metadata logging now
covers Control, History, models/Usage, components/services/schedules, HTTP,
renderer and desktop lifecycle. Bounded queues/rotation, loss counters, monotonic
durations, process samples and cumulative operation analysis share one contract;
Cloud consumes its pinned @berry/logging archive. Protected legacy was read only.
Final captured source ed0e6e4f at f6ca16c3 passes both typechecks, 566-file
architecture, 190 selected tests and three actual packaged/overhead scenarios.
Additional full regression: 2,124 passed, twelve skipped, one harness trace-tail
fixture failure; the corrected complete-line reader passes all twenty file tests.
Original full failure and earlier Node SIGSEGV remain; no clean full-suite claim.
Desktop 2326964db5243286400bd48a1f1bd9ace4bda5760083bc5c627dff9e62025f47 is
built, installed and verified running, preserving all sixteen 8bf21a82 UI inputs
and its authority repair. Native npm's modified PATH initially changed Docker's
environment-derived driver identity and failed two idle conversations. Normal
Windows launch restored ALL original preparations/Tools; ordinary same-instance
continuations retain their 95/96 grants and survive restart. No source update,
selection, alias, Reset or paid dispatch occurred. Original failed segments remain.
History prefix 25460, ten preparations, settings, secret custody and Usage are
retained; final revision 25465. Preserve the normal application launch environment
when delivering through native npm. Later independent access-card edits remain
outside this frozen application; do not replace its logging/runtime with an older
UI candidate. Cloud 1ff70010 is integrated after 482 passes/two skips; local dev
profile retained. Docker image build was guard-refused, not bypassed or qualified;
no remote Cloud rollout. Evidence: docs/LOGGING.md /
LOGGING_RESEARCH_2026_10_12.md.

Chat layout and compact access delivery (2026-10-12): final artifact
8bf21a82e047aa049e6b8f65cd35ec8d73c4c01ac0e79ba5cff8b5733f01f8c1
is rebuilt, installed and verified running, retaining the intervening dd8ed18c
authority release. This corrects the earlier b8167f52 width decision: the feed
again has a centered 760 px column; assistant bubbles fit content up to 80% of
its usable width, and conversation cards share their left edge. Tool dialogs and
expanded choices scroll. Access cards show a short reason and independent explicit
allow/revoke controls for suggested Tools; other Tools and details stay collapsed.
The existing Higgsfield card measures 520 by 146 px. A standalone AgentPermissions
publication with no authored state/events/visibility/children and an identical
component descriptor uses the installed access presentation after its original
catalog validates it. Authored apps and inert previews remain captured; missing
catalogs still refuse. The installed original card was checked: its document is
unchanged and its presentation uses the new client. Source capture 8f58b0a09419
passes both typechecks, the 561-file architecture check, 20 focused tests and all
three packaged permissions/feed/client UX journeys. All ten preparations,
configuration and secret observations are retained; History advances normally
from 25459 to 25460. Original fixture/setup failures remain evidence, not passes.
No full-suite pass or isolated thermal qualification is claimed by this UI
correction.

Composition authority refactor completion (2026-10-12): explicit native Tool
pools and admitted caller/broker authority now share their existing owners.
HTTP/process recipient admission captures authority before effects; exact Mail
variants share one owner; selected/applied/current permission scope uses one
presenter. Removed bare load_tool programs are explicitly unavailable rather than
crashing profile restoration. No legacy compiler, Target alias, grant widening or
History rewrite was introduced. The real predecessor fixture and original user
History restoration pass. Final capture d9078e14 (isolated commit be810aec)
passes both typechecks, 561-file architecture, 267 selected checks, seven Windows
desktop journeys and full check: 2,295 passes, twelve skips, zero failures or
cancellations. Final desktop dd8ed18c2c65fac0aefc48fdaa9e1d132b732dc8658aba9d91d61e430f021dd8
is built, installed and verified running. It preserves installed settings/feed
b8167f52; later unfinished logging/UI drafts remain in main, outside this capture.
Five explicit source updates retain all original package metadata, permissions
and connections; two existing conversations keep their instance IDs. All 2,077
original values and five preparations remain; History records updates from 25440
to 25459. Sealed-key/vault digests and exact Usage observations are unchanged.
An initial WSL component activation failure required a successful isolated probe
and explicit reopen before Claude/Codex updates; original failed/interrupted
checks remain evidence, not passing retries. No paid inference, private Cloud,
protected legacy tree or workload-policy change. See
docs/COMPOSITION_AUTHORITY_REFACTOR_2026_10_12.md.

Settings and feed delivery (2026-10-12): final artifact
b8167f52caef1527f5e389f3c1c67d07e21dc3f644348114825987d0e6278302
is rebuilt, installed and verified running. Assistant bubbles fit content up to
80% of the feed content width, without the former 640 px / 760 px column caps.
The final packaged feed and client UX journeys and client typecheck pass. The
preceding four packaged settings/permissions journeys cover the unchanged UI.
Only Berry.exe and app.asar differ from the stable 05b2d9da artifact; its compatible
runtime, captured catalogs and original user preparations are retained. Concurrent
core work remains in main.

Desktop live-profile compatibility finding (2026-10-12): the settings redesign
combined artifact 98cb9c4bd819e09229262173a0c6ee504588e16625d222d5122ce568c08e9b6e
passed its controlled desktop scenarios and runtime-inspection-v1, but the actual
saved profile failed startup: `load_tool requires an explicit allow list or
allow: granted`. This comes from the concurrent authority change, not the UI.
The previous runtime with the final redesigned UI is artifact
05b2d9da272172b5638f21de9e4fc01d0c54c9691baaaa9fdc59e1bf9e52172d.
Original preparations and program bytes must remain intact; source core changes
remain in main. Live-profile restoration needs qualification before that core
can be delivered again. Running-app replacement remains authorized.

Verification cost and desktop scope (user, 2026-10-14): use the affected test files
or a maintained suite during development. Bare `npm test` and `npm run check`
must not dispatch the whole platform; full regression requires explicit `--all`
(`eval qualify --check full` remains explicit release-wide scope). Inspect
`npm run check -- --plan --suite <suite.json>` before expensive work. Do not repeat
successful unchanged checks or builds merely because a new task/capture started.
Use `eval plan/qualify --cases <comma-separated-scenario-paths>` to select affected
journeys before build admission; API-only selections do not require desktop.
Static check logs and build outputs may be reused only with matching inputs and
verified content. Behavioral tests still execute when selected; use `eval resume`
for an unchanged interrupted qualification. A scoped pass is not a full-suite pass.

Desktop builds/journeys are required for affected packaged-client behavior or an
authorized application delivery, not for every runtime, test, evaluator or docs
edit. This supersedes broader automatic rebuild requirements below: choose the
narrowest boundary that proves the change. A retained exact build is valid when
its actual inputs and outputs are unchanged. Delivery must still verify the final
source/build/installed/running identities and preserve concurrent fixes and data.

Create new task worktrees from current main after shared harness changes are
integrated. Working-tree-only edits in another checkout are not inherited. Existing
tasks may merge the harness commit before their next capture; never patch a frozen
qualification source or silently upgrade its evaluator while resuming it.

Desktop replacement authorization (user, 2026-10-12): the user explicitly permits
stopping and replacing their running Berry application for an authorized update,
including interruption of active agent work. Do not require an idle runtime,
manual application exit or another confirmation. This supersedes older
active-work/quiescence and refuse-running-delivery instructions below and in
project/worktree instructions. Stop only the target Berry installation and its
owned runtime, wait for exit, retain writer exclusion while replacing files,
then restart and verify the installed/running artifact. Preserve user profiles,
History, configuration, credentials and concurrent source/delivered fixes;
interruption permission never authorizes deleting data or stopping unrelated
builds, evaluations or applications. Mandatory final desktop rebuild and the
existing workload guard remain required.

# AGENTS.md

Grok release completion (2026-10-12): model roles are authored once in
assemblies/assistant/machine.yaml. Generation selects Grok 4.7, classification Jev,
and restricted Video Studio tool selection retains the approved Luna exception.
The nominated hosted canary is recovered: explicitly re-prepare its ORIGINAL
agent content, then review/select/continue through the public owners. Do not
substitute a newer package with changed public metadata. All 798 original values
and the financial fingerprint remain; original terminal execution/43 is retained,
instance execution/34 now has segment execution/90. Corrected hosted dc2fe6cf…
and shared web 931b320f… use qualified source aea15f89. The failed transition has
an explicit resolution receipt and no pending marker; future hosted machines use
that artifact. Other machines retain their pinned releases. Twenty focused and
45 account/release checks pass, plus public browser acceptance. Original failures
remain recorded. The later settings desktop
83e5655f… preserves runtime repair 71d14550… and was not replaced by Cloud recovery.
Changing EXPO_PUBLIC variables with a reused Metro cache required a separate
private TMPDIR/clean export; never delete another session's shared cache.

Desktop replacement completion (2026-10-12): the delivery entrypoint now stops
only the target installation's processes automatically, replaces files under the
existing candidate/SQLite checks, and restarts Berry. Observation no longer
requires idle work for replacement. The Windows stop witness preserves a neighboring
application; 28 focused checks and all three final settings desktop scenarios pass.
Combined settings artifact 83e5655f8026946470790ea397c74a2b339645b700dc66208f176f919509492b
was rebuilt, installed and verified running, retaining the intervening startup
repair. Original History revision 25309, ten preparations, configuration, secret
observations and Usage were retained. The slow WSL inspection attempt was stopped
without replacing files; canonical delivery completed from the identical verified
Windows-local package. No full-suite pass is claimed.

Verification scope (2026-10-12): maintained `eval qualify` suites declare their
test files and run those with both typechecks, architecture and packaged journeys.
Read `eval plan` before qualification. A suite pass is scoped, never a full-platform
pass. Missing suite tests refuse qualification instead of silently running the
whole platform. Use `--check full` only for a named cross-platform regression
requirement; record that reason before dispatch. Packaging or delivery alone does
not require it. That additional run follows the journeys so broken setup fails
early and runs only the remaining files; selected files are not repeated. Both
stages share npm test's inventory and report their files. Qualification refuses
test sharding. `npm run check -- --all` explicitly selects the full suite.
Do not start repeated full checks while fixing fixtures. Keep unrelated hosted
migrations outside a model/configuration task. Resume only unchanged captured
sources; original failures and native crashes remain evidence, not passing retries.
Build/process changes are qualified:
71 selected tests (including the 36-check Python host witness), both typechecks,
architecture and two actual packaged Windows journeys pass. The qualification
excludes concurrent unfinished product drafts and does not install C:\Berry.
Nested captures resolve dependency links directly; build locks belong to output
trees, not the shared receipt cache. No native Node/WSL crash repair is claimed.

Gen UI trace repair (2026-10-12): the Builder response patched catalogId and
catalogVersion into an inline spec; the parser correctly refused those two paths,
but the client displayed its raw JSON fallback. Shared authored UI instructions
now prefer validated show_ui publication for requested controls and distinguish
its document envelope from inline patches. One shared fence reader excludes quoted
examples. Refused inline UI preserves prose, collapses diagnostics and retries only
the projection, without inference or effects. Twenty focused tests and browser/native
malformed-response, corrected-card, grant/revoke and reload journeys pass. Equivalent
combined source passed the full check: 2,284 tests, twelve skips. Original interrupted
checks, GPU failures and a credential-contaminated configuration fixture remain
evidence; the fixture now explicitly excludes provider credentials. Five packaged
acceptance cases pass across retained cohorts. Actual final-task desktop
91dc2ca225d8091f2e8b208b3c2d2ca9cf16744c9a15e5c52af1e4c220696997 was rebuilt,
installed and verified running from source b699b69e. The first combined restart
exposed changed Development Tool contracts: two idle old preparations refused and
their executions recorded unavailable-binding failures. Record compatibility alone
did not prove operational availability. Ordinary reviewed source updates restored
the SAME Builder and Assistant instances with 104/103 original grants, all 2,061
original values, twenty Calls and 29 Port records retained. No aliases, Reset, paid
dispatch or Usage change occurred. desktop-select accepts a retained unavailable
predecessor only for an otherwise checked explicit source update and preserves its
connections. Old preparations remain exact evidence. Later independent build-entrypoint
cleanup is preserved outside this frozen application qualification. Controlled model
output proves UI mechanics, not live generation quality.

CPU-only thermal control (user, 2026-10-12): GPU temperature is telemetry only.
It must never stop work, close admission or reduce capacity. Remove the former
78 C GPU trigger from both Linux and Windows; do not restore it from historical
policy descriptions below. The only thermal threshold is CPU strictly above
105 C: reduce CPU allowance and continue the original work; at or below 105 C
remove that thermal cap. CPU sensor availability, resource limits, cancellation
and operation deadlines remain separate. Revision 11 removes gpuStopC from
the canonical policy; executable updates take effect on normal host retirement,
without stopping accepted work to activate them.
Installed policy SHA-256 16c6deb12746532904a84ea5efa6da9edb055dd5c4e22ffb04873429ead2081b
was observed in running host session 725b5cf685a14a71964004d991988ef3 with
implementation e2c0af532ff15d0e0abe77e139b3ca3b0c9043b7322bf2e239daf3323690ec50.
The Windows helper 7e3f3fbfb0441d95d4245e8de07236bc7278c9285d09e98e559af1ca646f980b
passes ten bounded lifetime/temperature cases; 35 Python checks pass. The rebuilt
temperature widget 632fb91d1cd282bc0f45c5ef43ba2a311c1715a948156bc08364d93435219b9c
is installed and verified running with the same policy; 13 model, seven collector
and three window checks pass. C:\Berry was not changed. The original revision-10
host did cancel peer jobs and controlled tests at GPU 78 C before retirement;
those failures are retained, not certified as uninterrupted work or erased.
Frozen source 86009d6818f44cc635a21fbb0c49a8ebcd5f9df8c491045298d8884f0c4b2f43
matches all ten task files and passes both typechecks and the 555-file architecture
check. Its full check received SIGSEGV in tests/evaluation-nightly.test.ts; only
this qualification was then stopped through its verified owner, without retry.
No full-suite pass or smoke-scenario pass is claimed.

Build entrypoints are canonical: use root `ui:build`, `client:build` and
`desktop:build`. Desktop-package `build:win`/`build:mac`/`build:linux` and app-package
`export:web` scripts were removed. UI's build.mjs itself owns the guard and cache;
the extra scripts/ui-build.ts wrapper was deleted. Do not recreate alternate
packaging/export scripts or call packagers directly to bypass these owners.

Local build/qualification workflow (2026-10-12): use the shared `ui:build`,
`client:build`, `desktop:build` and `eval qualify` paths. They verify content and
reuse unchanged stage outputs. UI generation precedes sealed-source checks.
Use `npm run eval -- resume <qualification-directory>` to continue unchanged
captured code; passing check/build/controlled-case receipts are retained, and
original failures are not overwritten. New source requires new qualification;
never mutate a capture to repair its identity. Stabilize code and fixtures before
one final qualification at the selected scope. Follow Verification scope above;
there is no unconditional final full-platform check. Do not add separate full
scans of C:\Berry: runtime retention
reads only its two verified native inputs. Read `evals/README.md` for commands and
limits; use compact status plus the relevant failing log. Existing local workload,
actual desktop rebuild/delivery, active-work preservation and live-model acceptance
rules still apply. A build cache hit is not new test evidence or an installation.
The full check passed 2,284 tests (12 skips); both packaged scenarios passed.
The repeated four-stage desktop build took 4.091 s with identical artifact;
unchanged qualification continuation took 5.645 s without new check/build/trials.
No user app was installed.

Routing delivery qualification (2026-10-12): paged discovery compares the full
permitted work/agent catalog through one authored classifier and Communication
delivery path. Current work evidence takes precedence over mistaken conversational
claims; changed attachments do not create a separate project. Original exact
receipts prevent duplicate classification/delivery on model Tool re-entry.
Final source passed 29 real Assistant/AB/VS/Codex/Claude cases, including eight
image/document/binary cases and restart; thirty ten-agent routing outcomes passed
with ten overlapping independent workers. The first new ten-agent cohort retained
a verifier error for a conservatively covered unknown charge; no receipt was erased.
Six controlled packaged scenarios and three live Windows UI requests pass across
the recorded final cohorts. Earlier product, fixture, network, build and delivery
failures remain retained. The frozen release's full check passed 2,239 tests with
twelve skips; final instruction changes passed focused and live checks.
Artifact d692b2c2c7c3bd1e7e423644c6212732950d869d71707dc687345fb501ae50ee
was rebuilt, installed to C:\Berry and verified running. The current Assistant
received an explicit reviewed source continuation: the same instance, all 103
permissions, prior calls/input/Port records, all 217 prior Targets and seven
preparations were preserved; Usage is identical across source activation.
Normal Quit appended only one services State record; no accepted Control work
was interrupted. The isolated release preserves the installed predecessor and
the ACP terminal correction; concurrent canonical-format work below is separate.
Paid budget authorization is USD 100; retained aggregate exposure including old
uncertainty holds is USD 8.390258006, not an invoice. Native quotas remain separate.

Canonical package and machine source format (2026-10-12): package.yaml declares
kind/name/version directly. An agent adds title/description/entry and has no agents
map, package wrapper or extra authored ID; libraries export reusable definitions.
machine.yaml selects packages in one name-keyed map with explicit version and
optional source/config. Active sources, examples, authoring guides and readers use
this form; older YAML is rejected without aliases or conversion. Accepted package
roots, execution origins, History and grants retain their existing records. This
supersedes the dated source-language examples below, not their historical evidence.
Full guarded check: 2,268 passed, twelve skipped, zero failed; both typechecks and
553-file architecture check pass. Actual Windows artifact
b1b104bf8c5056ed43aef2bf7b375921788b0419ac0afec7ab95a5a339a27870 passes the
package-manifest, machine-configuration and desktop-smoke packaged journeys.
The original qualifier refused two regenerated UI files after its successful
check/build; that report remains unchanged. Checked and built catalog identities
match, all other captured files match, and separate final integrity verifies 1,967
captured files plus 734 packaged host files. Effective built source is
75e5db94b023365beead9dc22ddcce6db8807f2a58257602990c0e1707266150; original capture
46cd646dc45c9e3f10dd769421ab076284dda0bc3be9262fea394586489e906c at ae4e69fa.
Earlier assertion failures, GPU cancellations and the original native SIGSEGV
remain evidence. Later independent routing/Builder/model/protocol/evaluator work
is preserved and outside this candidate. No user installation, runtime stop,
State mutation or paid inference was performed. Source/build/isolated-running
verification is not installed-app readiness.

Ten-agent routing stress (2026-10-11, quality FAILED): twenty new live-classifier
cases cover ten distinct public code-worker agents with different tasks and
retained histories. All ten original work calls overlapped; controlled cancellation
preserved nine peers. Initial routing passed 8/10, amendments 3/10: five duplicate
tasks were created and two amendments asked for clarification. The shipped route
trims both agents and work to eight. Two further duplicate starts accepted the
classifier's inconsistent operation=start plus matching candidate_8. Exact literal
execution delivery also returned continue with work=none. These are observed
failures, not production qualification. Caller and workers are controlled; only
the shipped router and Jev classifier are live. This does not qualify Assistant
handoff generation, AB/VS, native Codex/Claude or desktop rendering. Twenty provider
calls cost an estimated USD 0.002646630; closed Usage has no pending/unknown work.
Both typechecks and the 523-file architecture check passed; final shared qualification
was GPU-cancelled (125), remains incomplete and was not replayed. The isolated
subject uses installed source b78f0e7e; a concurrent task delivered artifact 9891d305.
Its route/choice/Communication readers match, but Agents and Control differ; do not
claim the entire newer artifact was tested. No product/client source, user runtime
or desktop distribution was changed by this task. Maintained scenarios/analysis:
evals/scenarios/routing-team.ts and evals/analysis/routing-team.ts.

Permissions and duplex Gen UI audit (2026-10-11): ConversationPermissions owns
the existing per-instance State selection and common Control input barrier;
machine preparation authority reads the current State ceiling without reopening.
Accepted calls retain their original grants. ConversationAccess is the shared
disposable read/select client for static controls and inline AgentPermissions;
ui-catalog-actions isolates application bindings from generic Surface rendering.
UIHost/Surfaces retain generic publication/action ownership. inspect_ui reads
their original records; input delivery preserves authenticated Port provenance.
Shared authored instructions cover Assistant, Builder and Video Studio.
The final captured source d997e46fee460fd6f18e56426e483679683ba0618428cfeee9a1c5ad71244b19
passes both typechecks, the 532-file dependency check and the full guarded suite:
2,236 passed, twelve skipped, zero failed. All three packaged controlled journeys
and 31 live case checks across Luna permissions/duplex and Opus duplex pass.
Haiku remains unqualified for requested form/replacement semantics; original
network, actionability, thermal and native-runtime failures remain recorded.
Artifact 9891d305b4673031187ee422e8ab719740cd4f760dd5401af49f423677a8e4cb
was built, installed to C:\Berry and verified running (main 19824/backend 34400).
Normal Quit and offline writer exclusion preserved all 206 original Targets,
five preparations and History. Three ordinary package/preparation selections and
two reviewed same-instance continuations activate the fixed instructions. Only
UI capabilities were added; Higgsfield grants, model connections, Claude/Codex
selections, secrets and Usage were preserved. Current-name Tool discovery is not
the inventory of exact retained preparation bindings. See
docs/GEN_UI_ARCHITECTURE_2026_10_11.md.

Workspace feed and window chrome (2026-10-11, delivery pending): the workspace
header is removed; one native window bar owns the focused agent title, circular
agent menu and actions. Settings/Close agent live in the menu; the auxiliary
toggle floats at the right. Public manifests optionally declare welcome.text and
welcome.suggestions; undeclared suggestions are absent. The feed uses measured
virtual rows, semantic bookmarks, directional reading intent and themed diagram
documents. Hidden panes retain the last nonzero dock width. Combined captured
source ae7266377920dfbdfccad7c3892d98cb3ea5b10c5f645942129df32de89b70b4
passes both typechecks, the 523-file architecture check and 2,226 tests with twelve
skips. Actual Windows artifact
6d755d6aa76639c210cd48c20d14f588f7d14d9c98a2be626f25af8e220d9514
passes client-ux, agent-workspace and conversation-feed packaged journeys,
including every-frame restoration and dock width; all 1,885 captured source files
and full artifact integrity were checked. The original feed trial incorrectly
required an artificial end position during late diagram bookmark restoration;
the unchanged directional assertions now run on settled prose before the separate
asynchronous diagram checks. Its original failure, browser reproduction and
passing browser/native evidence remain retained. The original Escape deadline
also remains; the maintained journey uses native Electron input and verifies
closure and restored focus. Earlier full-check SIGSEGVs remain unresolved evidence
in qualification-11/native-crashes.json, not replaced by the passing combined run.
No user runtime was stopped or installed by this task. Installed artifact 3741cf7d
still predates these final changes. Later concurrent Gen UI/account changes require
qualified combined delivery; these results do not certify that later candidate.
Source/build verification is not installed-app readiness.

Native SIGSEGV investigation (2026-10-11, unresolved): the original packages test
core and an independent Python/libc core report a fault address differing from
the instruction's valid writable address by XOR 0x40000000000 (bit 42). Node's
original signal was recovered from a Linux signal frame matching all 17 general
registers; its terminal SI_TKILL is the built-in re-raise, not the original fault.
Official Node archive/binary hashes match. The user reports stock CPU/RAM settings.
Evidence points below application logic but does not establish hardware versus
firmware/WSL/Hyper-V, or a repair. Do not replace this failure with a passing retry,
claim that changing Node fixes it, or restart accepted work to investigate.
Maintained bounded witnesses and interpretation: evals/host/NATIVE_RUNTIME.md.
The user explicitly requires continuation without reboot for now; do not schedule
offline diagnostics, restart WSL/Windows or activate a different kernel implicitly.

Assistant permission-card activation (2026-10-11): the installed 18:20 conversation
still captured old instructions and an old show_ui catalog. Native ModelRoutine
now explicitly supports reviewed authored-source continuation; it refreshes cached
instructions while preserving the original public instance, Context, calls and
grants. CodeRoutine does not gain arbitrary source migration. Welcome presentation
metadata does not define conversation identity. Per-conversation permission choices
remain scoped to their captured program and cannot revert an explicit source update.
Commits 8f652208 and dbe1abc5 are included in frozen source b78f0e7e088418818a388c28f60ab8d5b5f1901f05e4124b9b854a8450ab9566.
Actual desktop 3741cf7dd45fd672f4dc027a6851d1704bf96f7d15eb246017316ac2144a45a3
was built, installed to C:\Berry and verified running. Original instance /execution/19484
now uses preparation a8c4b561b6ef012ce00c82f76dde74f2eaa040fc25b7fe619d7eb4698c507bb9
through continuation /execution/19560. All 1,544 original History values, five prior
preparations, credentials and Usage totals were retained; Higgsfield remains ungranted.
Seven final focused tests, both typechecks, architecture and the controlled packaged
permission journey pass. The full check failed the unrelated ACP large-report deadline
and was stopped; no green full suite or live model/provider quality is claimed.
The initial installation refused replacement after Berry reopened; no force-stop or
rollback occurred. Both normal Quits used immediate global Control/Usage idle checks.
Repeated PowerShell windows came from the interactive telemetry task; its action is
now hidden, verified over 45 seconds with zero visible collector windows. Hidden
launcher source is installed; an existing workload host was not restarted and loads
code only on normal retirement. Original failures and identities remain recorded.

Testing process (2026-10-11): use maintained `evals/` and `scripts/` owners for
active automation, not new
task-specific build, verification or lifecycle programs. Do not erase historical
scripts or failures. Use targeted tests during edits, then the shared
`npm run eval -- qualify <suite.json>` path for final source/check/build/scenario
qualification. Add the change's real acceptance cases; the supplied smoke suite
does not certify every feature. Reassess retained evidence when only grading
changes. Controlled testing must not quit the user's installed Berry or dispatch
paid inference. Preserve the existing workload guard and explicit delivery rules.
Resolve installed component selectors through the distribution catalog in
programmatic evaluation setup; never derive a package suffix from an internal
component revision. Stop an experiment on evaluator errors before attempting
further repetitions, retaining the original failed trial.
See evals/README.md and evals/RESEARCH.md for commands, research and limits.

Agent Builder trace follow-up (2026-10-11): shared workspace navigation retains
visited interface documents under existing Views ownership; closing, Reset and
disconnect release them. No second Client, agent state or UI protocol was added.
Builder review now shows phase, result and independent checks; normal conversation
owns feedback and Activity owns details. Standard AG-UI pagination keeps its root
cursor and reads bounded groups of eight commits. Generic agent management can
review permission changes through existing preparations/selections, preserving
accepted conversations. Original trace editing/stale-reference errors recovered;
instructions now require exact edit text/fresh snapshots and correct Tools and
permission directions. Both typechecks, architecture and fifty focused tests pass;
browser/workspace journeys and the actual packaged Windows journey pass, including
same-document switching, closing and permission removal/addition. Final source
snapshot f7ec119c57ee8cd2a247c383c582887210666c42e29095a8a9fcf2c5a0af6ab6
at e1afb2d7 contains 882 matching production and 692 packaged host files. Artifact
e7cf9d8aef1f71b1477c08b53f51c80aae661b053a81970a3982b57056a50090 is built,
installed and verified running in C:\Berry. Authorized normal Quit followed an
empty global Control/Usage check. Both conversations, 189 Targets, five preparations,
grants, configuration, Usage totals and the restored AFTERGLOW service passed
preservation checks. New Builder selection used identical permissions and no
inference. A subsequent external Reset created generation 17745; the user's new
site development is running with the simplified UI and must not be interrupted.
Later independent e47afe0b changes remain on main and are outside this artifact;
do not replace this delivered task with an older candidate. Earlier failed checks
and the intentionally superseded build remain evidence; no full-suite pass or
elimination of model errors is claimed.

Agent Builder review delivery (2026-10-11): the Builder package now owns an
instance-scoped Development review interface for stages, exact candidates,
independent requirement observations, evidence, recorded calls and feedback to
the same conversation. Generic `events: ag-ui` uses the existing hosted interface
bridge and standard AG-UI events; no Builder-specific platform owner or new
evaluation loop was added. Final source snapshot eb3cbf220effdae47ef66d7bdda1531fa0697b4a0b03795a69eed87d1bfffe62
matches 882 captured production and 693 packaged host files. Actual desktop
artifact 16d527fd48f8490f6832c27f321c375192cc616ee2b780b9008de324fc2518e8
was rebuilt, installed to C:\Berry and verified running; its packaged two-candidate
review journey passes. Both typechecks, architecture, 34 focused checks, ten final
protocol checks and three Web transition checks pass. The full root suite is
not qualified: original native faults/timing failures and GPU-guard cancellation
remain evidence. User explicitly authorized normal Quit for this delivery.
Web revision 4 corrects the changed public descriptor and was explicitly selected
without granting upload_file. Delivery restoration FAILED for two idle original
conversations: their captured Tool readers refused changed FFmpeg/Windows Audio
implementations. The structural compatibility receipt did not qualify restoration.
Before the repair could mutate state, an intervening Reset changed generation
16536 to 16696 and removed those conversations; this task did not invoke Reset
and its initiator is not established. Do not claim their outcomes, transcripts or
Usage remained unchanged or were recovered. Ordinary reviewed preparations then
restored all selected agents with their original code and permissions; Builder
was subsequently selected with its new UI and the same permissions. The opened
empty Builder instance ends in /execution/16713. No paid inference, Target alias,
History rewrite or automatic rollback was performed.

Architecture-audit verification authorization (user, 2026-10-11): the user now
explicitly requires necessary tests to run automatically without permission
questions, including further attempts after interrupted checks in this task.
This supersedes the task's earlier one-run approval limits. Continue using the
existing workload guard and preserve interrupted evidence, installed limits,
accepted peer work and the user's runtime. It does not authorize bypassing the
guard, paid operations or replacing the user's app.

Disk maintenance (2026-10-11): C: reached zero free bytes, causing the sensor
collector's WriteAllText IOException and missing temperatures in the still-live
widget. Verified disposable Windows evaluation caches, unused downloadable Docker
benchmark images, old immutable Berry image tags, Docker build cache and uv cache
were removed; reports, core dumps, sources, profiles, volumes and installed Berry
were preserved. `evals/host/limits.json` now also owns storage retention. Schema
revision 9 leaves the eight-CPU/105 C workload behavior unchanged and waits for
old owners to retire normally. The installed `berry-storage.timer` runs bounded
hourly maintenance; Windows preparation shares a kernel cache lock and refreshes
last-use time. Evaluation leases/active processes protect caches. See the host
README. Linux deletion and online TRIM do
not themselves shrink this non-sparse WSL VHD; the prepared Windows compaction
shortcut refuses a running Ubuntu and never stops accepted work automatically.
No desktop-client sources or installed Berry distribution changed in this task.

Research-driven ownership refactor (2026-10-11): primary-source research of
Windows, macOS, Linux, Kubernetes and Unreal is retained in
`docs/PLATFORM_ARCHITECTURE_RESEARCH_2026_10_11.md`: 39 primary references, eleven
pinned implementation samples, all 30 alignment areas and A01–A32 with explicit
source/acceptance limits. Audit commit7353eb44 corrects registration identity,
service construction/release, restoration input capture, actual Tool dispatch
lifetime and canonical client input receipts. Only private ServiceUse was added;
production +188/-84, tests +443/-15 including later deterministic fixture repairs.
The independent client resume/send loop is removed. No implementation generation,
public manager, accepted-history rewrite or widened grant was introduced.
Final frozen source7da06ece equals main5d3a90a1 and includes concurrent Gen UI,
Reset and account-refresh fixes. Complete guarded `npm run check` passes both
typechecks, the 513-file architecture check and 2,097 tests with twelve skips,
zero failures and zero cancellations. This run used one test worker. Earlier
fixture/setup failures, host IO errors and GPU/sensor interruptions remain in
evidence; the user explicitly authorized automatic necessary verification.
Actual final-source desktop artifact
f60f14548b61d47b13eff7cd90f73c1d7277bc14d8a0a8bae6a3507f06e6a508
has matching 871 captured production and 679 packaged host files and full
integrity verification. Its three controlled packaged journeys pass: message/
two-window/download smoke, OAuth/restart/Reset/disconnect, and Gen UI work.
Original trial reports, identities and final desktop screenshots were inspected.
Later independent main changes through70932161 are preserved; these frozen-source
results do not qualify their accounting/account-recovery changes. All eight
production paths changed by this audit still exactly match that main revision. No paid inference, Cloud implementation,
user installation, runtime restart or workload-policy change was performed by
this audit. Source/build/isolated-running evidence is not installed-app readiness.
Finite shared temperature evidence does not establish
isolated heat attribution, hardware safety or a BSOD repair.

Mandatory desktop completion rule (user, 2026-10-10): if a task changes the
desktop client, ALWAYS rebuild the actual desktop distribution from its final
sources before declaring completion. This includes shared clients/app UI,
clients/shared, ui-kit, generated renderer catalogs/assets, clients/desktop,
and packaged runtime integration affecting desktop behavior. A client:build
browser export, tests, typechecks, commits or an earlier staged candidate do not
complete a desktop task. Relevant changes after packaging require a new build.
Verify the rebuilt packaged app and retain its source/artifact identity. For a
task making the user's installed Berry ready to test, finish the authorized
delivery and verify that the running artifact matches; source/build/installed/
running versions are distinct facts. Never claim readiness while C:\Berry runs
the predecessor. Do not ask whether to perform an already required rebuild.
Use the existing guarded desktop build/delivery path, preserve exact resources
and user state, and include concurrent fixes in a qualified combined release.
An external build/delivery blocker leaves the task unfinished; name the
remaining step explicitly. A running Berry is not a blocker: stop it under the
2026-10-12 authorization above. Preserve user data and writer exclusion. Only
an explicit user instruction deferring the build suspends this completion gate.
See docs/CLIENTS.md, Mandatory desktop completion gate.

Eight-CPU capacity update (2026-10-11): the user explicitly raised the aggregate
WSL ceiling from four to eight CPUs. Only cpu.maximum changed in the shared
limits.json; the revision-8 implementation and 105 C boundary are unchanged.
The current host loaded policy SHA-256
975b5c37416e8176238ec6463d1b5a8df4c06f9fe367b02547ac153656f8655b
without restarting its process or accepted work. Growth remains 0.5 CPU per ten
seconds subject to the existing resource-pressure checks; eight is the ceiling,
not a fixed reservation or evidence of sustained eight-CPU thermal stability.
All 23 focused checks pass. Numeric configuration reload required no desktop or
widget source change.

Shared workload policy and 105 C correction (2026-10-11): all numeric host
policy parameters now live in evals/host/limits.json; installed Linux and Windows
copies have recorded SHA-256 identities. Revision 8 allows every valid fresh CPU
reading through 105 C inclusive with identical admission and capacity behavior.
Strictly above 105 C it temporarily caps Linux at 0.25 CPU and the Windows private
job at 25% of its shared budget, without cancelling work. Returning to 105 C
removes that thermal cap immediately; independent memory/IO pressure, GPU policy,
sensor freshness and explicit cancellation still apply. Aggregate Linux capacity
starts at two CPUs and can grow to four. These user-selected settings do not
establish a stable hardware boundary or BSOD repair. Do not raise physical load
merely to find that boundary. Numeric parameter updates reload in the existing
owners; code/schema updates preserve accepted work and wait for normal retirement.
The old revision-6 queue drained without a forced restart, and revision 8 was
observed running. Twenty-three Python checks, fourteen Linux/Windows trace cases,
thirteen compiled widget/model checks, seven collector checks and three Windows
window scenarios pass. An update initially exposed a missing-field exception in
the older running widget; its original failure is retained. The shared reader now
retains accepted settings for InvalidDataException and malformed updates. The
actual final widget was rebuilt, installed and verified running with SHA-256
fddf4b694d654db54dbd9678ffb208547c9d9661bcc42451f394edde547eb306.
This task did not rebuild or replace C:\Berry; unrelated desktop work is separate.

Thermal continuation correction (2026-10-10): the user explicitly chose to reduce
load and continue admitted work rather than cancel it for CPU heat. Revision 6
replaces the 103 C immediate and strictly-above-100 C/15-second cancellations with
critical CPU backoff: 0.25 aggregate Linux CPU and a private Windows evaluation
cap of 25% of its shared one-CPU parent. Restore capacity after observed cooling;
never replay the original operation as a thermal response. Thermal admission is
serial, not closed: an idle warm host can start one queued job instead of keeping
the queue blocked until a cold baseline. Existing peers keep their place. Sensor
freshness, the independent GPU limit, explicit cancellation and operation
deadlines remain separate.
Do not confuse a source update with activation in an older running host, and do
not terminate existing jobs or discard its accepted queue to activate a policy.
Earlier dated cancellation records below describe their original policies.

Windows temperature widget (2026-10-10): the user chose a compact always-on-top
window with current CPU/GPU and a rolling 30-minute chart. The standalone native
utility lives in evals/host/widget; it does not change C:\Berry. Final executable
SHA-256 8441199032af22eb3ff2787b2674fbca2c4050bc50c2e974d7a29e0221d07f74
was built, installed under LocalAppData\Programs\BerryTemperature and verified
running with the same identity; Desktop/Start Menu shortcuts are Температура
Berry. Nine model checks, seven collector checks and three actual Windows window
scenarios pass. Six independent real sensor samples and subsequent collector
exit qualify widget-only collection. An explicitly open window/tray process may
hold the existing sensor task alive using a timestamped PID/start-time lease;
without a host or widget it stops. There is no boot/autostart trigger. Unknown or
stale values stay missing; the cache is bounded to 30 minutes and sensor journals
retain the existing seven-day/64 MiB budget. The elevated collector source was
updated without restarting the active task; its next invocation loads the update.
The original installer/check failures remain recorded. See the widget README for
source/build/delivery identities, lifecycle and controls. This utility does not
qualify BSOD repair.

Explicit ownership and current-form audit (2026-10-10): opening must not infer
public agents from technical entries, rewrite pinned assembly source, replace
selections, select custody from ciphertext, bind observed store items or rename
references. Secrets owns its namespace in State; explicit configuration and the
original credential-import intent own mutations. Development and delegated host
Tools reconstruct retained constructor inputs only, without guessing from current
suppliers or earlier permission ceilings. Surfaces has one partitioned State
form; Communication one current subscription schema; Hosting no predecessor
implementation list; Recall one retained source/vector-reference reader.
Obsolete stored forms remain evidence and refuse operations; they are neither
converted nor aliased. Current content/schema identities and exact grant variants
remain intact. Source gates pass 69 and 72 focused tests plus 11 Recall tests;
ten counterexamples fail on predecessor sources. Integration over f5e0c5bc passes
both typechecks, the 511-file architecture check and 24 tests. Original setup and
fixture failures are retained. Source commit 304d8328 equals the qualified merged
tree; unrelated dirty work remains separate.
The earlier thermally cancelled full suite was not replayed and remains unqualified.
No live runtime, Cloud implementation, deployment or paid inference was changed.

Utility and representation drift audit (2026-10-10): use `utils/utf8.ts` for
allocation-free UTF-8 length and `utils/html.ts` for JSON embedded in HTML script
elements. Canonical JSON stays in machine/memory; UIOutbox consumes that codec
through the public protocol, refusing sparse arrays, hidden fields and accessors
before retention or dispatch. UI still owns its narrower depth/size allowances.
MediaType owns MIME interpretation across HTTP, provider downloads, web reading,
event streams and client previews. Retain original MIME parameters with original
bytes; response owners retain their allowed formats and cancellation duties.
Finite ICE gathering lives in adapters/webrtc/gathering.ts, shared by the two
existing protocol owners; it is not a pure utility. No compatibility generation
was added. The 150 focused checks, nine separate embedding/boundary checks, both
typechecks and 512-file architecture check pass. Eight strengthened negative
controls fail on the predecessor. Initial fixture/setup failures are retained.
No live runtime, Cloud implementation or paid operation was exercised. The prior
thermally cancelled full check was not replayed. Automatic historical agent and
credential conversions remain a separate open audit gate. See the entity audit
follow-up.

Architecture refactor correction (2026-10-10): the user requires one canonical
implementation while developing the platform from scratch. Refactor in place and
remove superseded implementation forms; do not create v2/v3 files, parallel
release classes or compatibility layers for audit changes. This supersedes older
instructions to retain such code paths. It does not authorize erasing user data,
rewriting accepted History or restarting active user work. The platform-first
entity/OOP audit excludes Cloud and the protected legacy tree.

Entity ownership audit (2026-10-10): State views synchronize disposable indexes
from their common History before reads and transaction-scoped CAS. Computer
consumers borrow one owned ProcessResource through ComponentContext; the empty
ComputerComponent parent is removed. MCP, Web, Retained Files and Higgsfield have
one current component class; superseded package entries, reader alternatives,
native-format generations and automatic component-selection migrations are
removed. Never alias a removed Target or silently replace a saved selection.
Live component admission validates roles before reservation, releases failed
provisional owners/names and joins activation before host release. Desktop
delivery now refuses a running distribution instead of forcibly terminating it.
The 93 focused checks pass. Both typechecks and the 508-file architecture check
pass; the full check was thermally cancelled (exit 125) after 340 completed
top-level checks. It is not a green full suite and must not be automatically
replayed. The eight corrected baseline counterexamples and all setup/refactor
failures remain retained. No user runtime action or Cloud work was performed.
On the merged source both typechecks and the 510-file architecture check pass.
The integration run passed 30 of 32 checks; its two obsolete expectations were
corrected to distinguish a missing resource's explicit refusal from unavailable
program code. Both corrected checks and the offline desktop writer-exclusion
witness pass. The original failing run remains in the qualification evidence.
See docs/ENTITY_ARCHITECTURE_AUDIT_2026_10_10.md.

Captured UI catalogs (2026-10-10): the canonical json-render validator, parser
and renderer now consume immutable catalog artifacts. UIHost owns current and
retained selections in its existing lifecycle. HostComponents reconstructs only
whole exact show_ui Targets found in retained preparations; current-name lookup
keeps the current catalog. Publications and model output, including inert
previews, select their original renderer. Missing artifacts and different stream
implementations refuse; no aliases, History rewrites or remote renderer loading.
Desktop builds carry installed catalog resources and prebuilt delivery refuses
catalog loss. For separate packaging use BERRY_UI_CATALOG_SOURCE pointing at the
verified predecessor's adapters/json-render/dist. See that adapter's README.
The frozen task source passes both typechecks, the 512-file architecture check,
sixty focused checks and the chronological browser journey. Windows passes 69
checks and the packaged UI journey. The actual HostComponents upgrade reproduces
the original full show_ui Target and publishes again from the retained preparation
after reopening. Integration passes both typechecks, architecture and 23 tests.
The first packaged UI attempt stopped before a trial on missing snapshot Git
metadata; its original failure remains retained. The corrected remaining journey
passes with one recipient start, one settled notice and zero model calls.
The user confirmed Reset is being repaired in another task. The isolated candidate
fe45b82dc66a1a56eb88b874164ce68d7c3052c676ba4a73b350f6104fdc5a82 predates that
repair: qualify a combined release rather than replacing intervening work with it.
Existing conversations retain accepted instructions. New assistant instructions
require an explicitly selected new preparation and a new conversation. The bounded
shared-host journal contains 949 samples at 70–102 C with baseline/cooldown and
concurrent workload evidence; this is not isolated heat attribution or sustained
thermal qualification. This task has not changed or restarted the user's runtime.

Gen UI reference correction (2026-10-10): ReferenceChip belongs to the installed
json-render catalog. Model spec output and explicit show_ui publication follow
the same UIHost/Surfaces/ConversationFeed path, at the output's chronological
position. Native attachment chips share its visual implementation. The separate
WorkReferences strip, polling and call-to-instance API projection are removed;
the preceding workspace artifact does not qualify the corrected presentation.
Opening checks the current machine generation and public instance and uses the
shared workspace/file viewer; it never starts or sends work. Authored chip labels
are message observations, not another live status owner. Literal Content refs
remain data. Desktop file preview permits reading its local blob URLs.
The frozen source passes both typechecks, the 510-file architecture check, sixty
focused checks and the chronological workspace/file browser journey. The isolated
Windows candidate passes 63 checks and the packaged UI journey. Integration with
the subsequent utility refactor passes both typechecks and 65 focused checks.
Delivery is not qualified: the new exact show_ui Target differs for retained Assistant
and Claude Code preparations. Do not alias those Targets or silently replace
their accepted programs. The user runtime has not been stopped or updated by
this correction.

Delegated agent workspace (2026-10-10): Agents projects Communication's original
public message openings alongside launcher/Development opens. Authenticated call
observations expose instanceId only from original opening/input receipts and exact
sender provenance; prose, Tool names and receipt-shaped JSON cannot invent a link.
AgentWorkspace is shared by the main taskbar selection and agent dock, and
ReferenceChip serves retained files and admitted work. Existing Views owns dock
placement and view-scoped Client drafts remain independent; opening never starts
or replays work. Observations optionally waits for Control idle/terminal, freezes
the latest matching output before delivery and retains all intermediate Port
records. Assistant routing uses this settled mode. The complete predecessor
subscribe_execution Target is retained from captured communication-v1 constructor
inputs; no aliases or routing/work registry were introduced. Read Clients and
Messaging for these ownership contracts.
The final local root check passed 1,973 tests with twelve skips, both typechecks
and the 511-file architecture check; the final client typecheck, 25 focused checks,
shared workspace browser journey and existing instance-interface journey passed.
Earlier compiler/fixture/cycle failures remain retained. Controlled fixtures use
no paid inference. Original History showed a 19.029-second first acknowledgment,
including a 9.482-second post-routing model call, and an 8.471-second queue wait
for the first development generation. This does not measure a new live speedup.
No Windows artifact was delivered by this task; accepted conversations retain
their original code/subscriptions.
The separate earlier active-work delivery interruption remains in the audit below.

Platform architecture audit (2026-10-10): checkpoint `59caa7ab`; refactor
`3320863f` unifies recipient visibility with original preparation authority,
captures admission values and service methods, closes failed Component/model
credential lifetimes, and retains one immutable source read per path. The full
isolated root check passed 1,962 tests with twelve skips, both typechecks and the
507-file architecture check; 53 focused, 66 merged-root and 96 Windows checks
passed across the recorded cohorts. Earlier failures remain evidence. Cloud and
protected legacy implementations were excluded. Read
`docs/ARCHITECTURE_AUDIT_2026_10_10.md` and the existing domain contracts.
Candidate `2eab9ae3d90f8fe23c2fcba12345f26064a4d42684aa05a31d09b865f32e0cdc`
passed the isolated packaged OAuth/conversation/restart/Reset journey and was
installed to `C:\Berry`, retaining the intervening delivery. Live idle preservation
FAILED: the task observer mistook two idle visible instances for all Control work;
a detached Agent Builder development was active. Delivery and the attempted
rollback stop interrupted two model attempts, recorded with unknown charges.
The rollback stop refused; no rollback installation occurred. The candidate
remains installed and original work continued. All 183 original full Targets,
five preparations, 28 models, original History, configuration and grants were
retained; Usage changed and must never be reported unchanged. Do not interrupt
that work again merely to repeat preservation checks. Before future delivery,
inspect existing global Control calls and Usage outstanding work, not only visible
instances; observation failure does not authorize an automatic rollback restart.
The conservative task guard now refuses the original snapshot. Atomic runtime
admission handoff remains an open gate in Updates, not a new registry/manager.

Attachment routing corrections (2026-10-10): Retained Files revision 2 adds the
separately granted `inspect_file` operation over existing scoped Content, with
bounded strict UTF-8/hex reads and distinct retained-file/range digests. Revision
1 and its three original Targets remain exact. AB/VS use this reader; AB's
presentation instructions allow requested user checksums and identifiers.
`get_context({recent:3})` keeps original current input and routing provenance,
projects historical media as text evidence, and omits Tool payloads; delivery
still uses the unchanged original. Exact predecessor context readers remain
available to retained preparations. JavaScript queue/startup waiting is separate
from the existing compute limit. Native reserves mandatory template/configuration
reads and final inference before admitting proposed Tools. No alternate routing
registry, model-name policy or automatic retry was introduced.
The final local check passed 1,925 tests with twelve skips, both typechecks and
the 504-file architecture check; an isolated Windows source witness passed 33
checks. Printed-image/file cases passed twice per AB, VS, Codex and Claude Code
across the final recipient cohorts, including continuation after restart. Native
Codex/Claude also passed the original pixel-font cases. Earlier Luna/Sol pixel
OCR errors, a spending refusal, intermediate fixture failures and AB's checksum
refusal remain retained; ordinary printed-text success does not repair arbitrary
model recognition. The original full check had three failures before correction.
This is source qualification, not a new Windows delivery or
macOS qualification. Saved selections/grants and existing conversations were not
changed; new file consumers require ordinary component/grant/preparation updates.

Resource discovery completion (2026-10-10): `get_machine` version 4 projects
configured components, public connection observations and searchable/paged
resource and Tool lists from their existing owners. Optional component `observe`
reads do not connect, probe, refresh credentials or grant use. Keep the compact
4 KiB summary and request details on demand; no second inventory or permission
store. Assistant, Agent Builder and Video Studio share `machine_environment`;
ACP conversation version 8 offers the same captured Tool. Exact accepted reader
versions 2/3 and older conversations remain intact. Read Templates and Components.
Candidate `0af63d0d6dd40e2d2e6e88a340db1c0f92802a460357201722d02c1089f6a4a6`
passed 82 focused checks and the packaged OAuth/conversation journey through
login, restart, Reset and disconnect. It was delivered to `C:\Berry`; subsequent
ordinary selection updated Assistant, Agent Builder and Video Studio with only
their reader grant, preserving ten prior preparations, four conversations,
native configuration and Usage. The intervening Claude version-8 selection was
retained. Higgsfield's saved authorization is observed as ready; its transport
remains configured, not probed. The full root check passed both typechecks and
the 504-file architecture check, then the host cancelled it at sustained critical
temperature after 338 completed top-level tests. It is not a green full suite and
was not automatically replayed. Original evidence-redaction and delivery-checker
failures, rollback, successful qualification and preservation receipts remain
recorded. No paid generation or Cloud
deployment is qualified by this work. New conversations use the new preparations;
existing instances keep their original programs and captured permissions.

Local verification only (2026-10-10): the user requires local builds and has
explicitly prohibited using staging for this work. Run builds, tests and harness
evaluations locally through the existing bounded workload guard. Do not dispatch
GitHub Actions or use staging as a test/build worker. Earlier remote evidence
remains historical; it does not authorize further access to staging.

Harness verification follow-up (2026-10-10): the locally built candidate
`874e72833496df02c56b76a66724e7b1d1f30b056dc1b3a7edec277b1f242a6f`
includes command advertisement retention, bounded permission details and replay
operand/fingerprint reuse. The original failed step produces the exact predecessor
proposal without another native dispatch. Both local typechecks, 39 focused checks
and the complete controlled browser journey pass. Its Claude WSL desktop journey
was stopped by the Windows supervisor at an observed 103 C after files, reopening
and attachments; this is not passing native acceptance. Codex, Windows Claude and
the final local full suite were not reached. Do not replay that thermal cancellation
automatically or claim production readiness. The candidate was not delivered.
Another task installed `d5d1c537623bf1227ea95a0b26ade6d370a8926c6a73b987731e4f8c78be4b58`
while qualification was running; preserve that intervening work before any later
delivery. Original failures, unsealed SQLite evidence, diagnostic-only recovery,
full feed review and cleanup are retained.

Harness opening and continuity correction (2026-10-10): Control execution status
is authoritative even when no new Port output arrives; the shared Conversation
merges same-execution observations and reads generic root conversation.activity.
Independent new harness components activate through the existing Bindings and
HostComponents owners, without replacing the desktop document. ACP retains bounded
confirmed idle connections behind its original State CAS claim. Losing claimants,
lost release acknowledgments and old Port closure cannot close a later admitted
use. Slow durable output admission uses the operation lifetime, not a two-second
cutoff. Keep the original finite MCP worker and full predecessor Tool Targets;
a turn that uses Berry MCP retires its native connection before the next use.
Version 5 offers explicit fresh native continuity inside the same Berry instance,
without repeating an interrupted operation. Accepted older programs stay exact.
Artifact `168d968ec6b0375fab781b97d54415ad6557612be7be09f6a7cb8ce886cc54f7`
passed complete isolated Windows desktop journeys for Codex WSL, Claude WSL and
Claude Windows, including Add/idle, files, reopening, attachments, catalog forms,
native permissions, cancellation and continuation. All final feed rows and answers
were inspected alongside original user and older evaluation traces. The artifact
was delivered to `C:\Berry`, retaining all 177 previous Targets, 28 models and four
instances. The installed Claude selection was ordinarily updated to version 5;
its three new Targets preserve every predecessor. Existing instances retain their
original code; new conversations use the new selection. No native account/runtime
change, new grant, user-machine inference or Usage charge occurred. Empty Usage's
construction revision advanced from 12208 to 12210; no stored totals were reset.
The full check is not green: the first had 1,865 passes, ten failures and twelve
skips; seven own regressions were repaired and checked, while native Node faults
and a host-attachment timeout remain recorded. Later full checks were thermally
interrupted; both typechecks, architecture and focused ownership/client checks
passed. Thermal cancellations and incomplete trials remain failures. Short passing
runs do not qualify hardware safety, and Windows-launched WSL owners are outside
proven parent-cgroup containment. See both ACP READMEs.

Laptop thermal measurements (2026-10-10): the user requires timestamped CPU
temperature and workload evidence during local testing. Record bounded test/eval
sessions, with a short baseline and cooldown; do not leave a 24/7 collector.
Retain explicit missing/stale sensor states rather than zero-degree readings.
Low CPU utilization alone does not authorize increasing load on this laptop.
The short initial one/two-CPU pilot trials do not qualify
sustained thermal safety. The configured host now automatically guards ordinary
Berry/Cloud npm test, check, eval and build commands; see `evals/host/README.md`.
It owns aggregate OS CPU/memory limits, session-only temperature evidence and
bounded cleanup. Use `npm run workload -- <command>` for other direct heavy
commands and `npm run workload:status` for a read-only status. Do not bypass the
host or replay a thermally cancelled evaluation automatically. Windows/device
leases remain required; GPU/privileged containers and unmanaged model servers
are not qualified by CPU containment. The verification does not establish BSOD
root-cause repair.
The guarded root check passed both typechecks and the 499-file architecture check,
then was cancelled at an observed 80 C (exit 125) after 322 completed top-level
checks. It is not a green full suite. The user's subsequent correction rejects
80–85 C as an automatic CPU cancellation condition. The revised CPU policy admits
warm operation, backs off after sustained 90 C, and cancels at 95 C for 30 seconds
or 100 C immediately; see the host README for hysteresis and evidence limits.
These provisional settings are not measured BSOD temperatures or OEM guidance.
The correction passed focused root checks (14 policy checks, both typechecks,
499-file architecture check), a 180-sample decision replay, and Windows synthetic
parity/lifetime witnesses.
These results do not establish that a full suite passes under a new physical load.
Validate policy changes with recorded/synthetic traces and bounded checks, not
by heating this laptop until a crash or replaying uncertain evaluation effects.
The original check's temperature peak coincided with Windows
System/vmmemWSL CPU activity; that does not identify a particular driver.

Capacity tuning evidence (2026-10-10, through 04:32 Moscow): 958 recent sensor
samples include two real 100–101 C episodes and five thermally cancelled commands
while Cloud checks, web builds and root checks overlapped. The latest session's
mean Linux workload CPU was only 0.192 CPU; Windows VM/kernel work is a separate
accounting scope. A focused 107-test run passed in 91 seconds with temperature
p95 78 C and peak 91 C. The aggregate Linux ceiling remains three CPUs; neither
an optimal throughput setting nor extra thermal headroom is established. Compare
fixed workloads and queue time separately before increasing capacity.

Thermal usability follow-up (2026-10-10): the user explicitly requested weaker
restrictions and rejected a six-second critical-temperature confirmation window.
Policy revision 4 permits brief 100–102 C CPU peaks; cancellation requires 15
seconds continuously at least 100 C, 30 seconds at least 95 C, or 103 C immediately.
Fresh sensor timestamps, gaps and independent Windows lifetime checks still apply.
These provisional limits are not a measured BSOD boundary or OEM recommendation.
IO PSI closes admission but no longer reduces CPU for already running work;
fractional aggregate CPU quotas allow ceil(quota) invocation slots, without
raising the three-CPU Linux budget. Keep Windows/device leases and cancellation
semantics. A temperature drop after an earlier cancellation does not prove that
the same work would have cooled had it continued. The newer recorded period had
eight cancellations in five episodes, and reached 103 C even with no active
guarded job. Earlier dated settings and
evidence above describe their own runs, not the current installed policy.

CPU cancellation boundary correction (2026-10-10): the user explicitly requires
running tests to continue at CPU temperatures up to and including 100 C, regardless
of duration. Policy revision 5 removes the former 95 C/30-second cancellation and
starts its 15-second timer only strictly above 100 C; returning to 100 C resets it.
The immediate 103 C condition, admission/backoff, sensor freshness and independent
GPU rule remain. Linux and Windows must use the same CPU boundary. Earlier dated
records retain their original results.
The updated workload client waits before submitting to an older running policy,
allowing that service to drain accepted work and retire without interruption.
Nested commands already admitted to its cgroup retain their existing reservation.

Resource access foundation (2026-10-10): configured MCP revision 3 adds explicit
provider OAuth through managed Secrets and an ordinary component HostChannel/view.
Revision 2 and existing selections remain exact. Pending exchange/refresh intent
has its own nonce: reconstructed owners must not mistake another owner's CAS
winner for their lost acknowledgment. Refresh retains a grant; reconnect creates
a new one. Uncertain exchange requires explicit reconnect and never replays an
MCP effect. Provider login grants no machine operations. Read the MCP README and
Secrets contract before extending authorization or callback delivery.

Cloud resource work is merged into submodule main at `6f9c5b1`, pinned by Berry
`e1e3b208`. Existing Gateway/Journal/Ledger own zero/multiple-meter finite Tool
profiles, explicitly qualified original acceptance recovery and bounded operation
files. Public recovery and ProviderLookup remain read-only. Files are scoped to
their original operation; upload/read cannot dispatch generation. Read Cloud's
GATEWAY/PROVIDER_JOURNAL and its resource-foundation evidence before adding a
supplier. No real vendor login, paid catalog publication or Cloud deployment was
performed; concrete media and self-hosted integrations remain separate work.

The packaged OAuth connection/restart/Reset/disconnect journey passed against a
controlled provider. Artifact `af878c2aeb37e6fe58af463c5f1b3bf2d4abbedb3bd0d95fc53c931160044276`
was delivered to `C:\Berry`; all 198 Targets, 28 models, four original instances,
configuration, permissions, secret references and Usage were preserved. The
browser handoff was followed by the isolated observer; real OS browser launch,
provider login, hosted relay and mobile callbacks are not qualified. Later full
Linux checks retain Node SIGSEGV and isolated-checkout setup failures; focused
passing checks do not establish native-fault repair or a fully green suite.

Machine work context and routing (2026-10-10): observable machine state projects
Installations, Control and History; do not add a mutable routing-context registry.
`$.machine.agents` describes selected public agents; `$.machine.work` provides
bounded permitted work, original requests and latest public input/output evidence.
Templates and code use get_machine; Communication pages the same work query under
its captured delegation ceiling. These scopes need not expose identical rows.
The classifier selects from the user's observed declarations and retained work;
no built-in agent-name branch belongs in route_request. Keep the default prompt
at `$.machine.summary` (4 KiB); detailed work is read on demand. Original opening
provenance and exact export grants determine retained-work access, even when
several preparations share a callable Target. See Templates and Messaging.

Live routing qualification (2026-10-10): the assistant offers route_request for
delivery; repeated calls reuse the first retained Call receipt, and explicit
execution-ID messages use the same policy. Native conversation activity is
progress, so it cannot displace the latest public answer in machine.work. Real
Assistant/Agent Builder and Claude Code/Codex restart/readers passed in isolated
Linux profiles. Only eight of twenty generation connections passed the complete
strict routing matrix; retain schema, loop, deadline, direct-clarification and
HTTP failures. Media catalog presence and pending Voice Call are not execution
qualification. See Messaging for frozen revisions, thermal interruptions and
exact coverage.

Real recipient follow-up (2026-10-10): routing remains a Tool; correct direct
answers or necessary clarification do not require a classifier call. The new
seventeen-case actual Assistant/AB/VS/Codex/Claude journey completed five AB/VS
and self-answer cases before the host guard cancelled it at 100 C, 02:03:47 UTC.
Native delivery had not started; do not claim complete end-to-end coverage or
automatically replay the pending classification. Read-only inspection preserved
History byte-for-byte. A controlled regression fixed dropped initial native
invocation input using the existing conversation queue. Discovered conversation
version 6 requires ordinary review; prior preparations stay exact. Upgrade checks
from versions 1–5, root typecheck and architecture check pass. See Messaging
for full limits.

Agent description path correction (2026-10-10): agents are a root section,
`$.machine.agents`, with no software nesting or alias. Templates owns the
version-3 reader contract. The prompt still uses the compact `$.machine.summary`.
Earlier version-2 artifact evidence below does not qualify this path correction.

Routing release follow-up (2026-10-10): v3 machine.summary omits per-read time;
observation.at retains it. Unchanged facts must preserve the Native/provider Tool
continuation, while real changes still refresh through ordinary reader calls.
Exact accepted v2 readers remain available only through retained bindings; fresh
preparations use root agents and work. Routing preflight errors cannot claim an
input before classification/delivery, but valid pending, failed or unknown calls
keep their first receipt. No second dispatch, registry or agent-name branch.
Agent Builder handles forwarded discussion itself; actual implementation still
uses develop. The newly authorized four-case AB cohort passed at 51–54 C. VS and
both native harnesses have separate successful discussion/restart cohorts. Latest
per-connection results pass 18/20; Gemini Flash Lite remains noncompliant and the
direct Anthropic API remains unqualified. Earlier local worker deadline failures
remain evidence; later passing trials do not establish their cause or repair.
The root check passed 1,887 tests with twelve skips before subsequent focused
fixes. Final focused checks, 21 packaged Windows runtime checks and 29 client
checks pass. The final three-case Windows UI journey verifies separate projects,
exact continuation after restart, visible answers and hidden observation envelopes.
These envelopes remain in History and model input. Independent projects are a
generic classifier policy; no name branch or coded project matcher is added.
The host publishes get_machine independently of its saved grant; ordinary explicit
authorization is still required. Adding that grant changed 19 current delegation
Targets through their captured ceiling, while all five earlier preparations kept
exact Targets and permissions. Fresh Assistant, Agent Builder and existing Claude
package selections were updated; existing conversations retain their old code.
Artifact `77062a623fa644707b6bcf9f93049b33c6ce2211585847ac2c208943891ed937`
was delivered to `C:\Berry`. Its final UI-only delivery preserved all 208 current
Targets, eight preparations, four conversations, 28 models, settings, grants,
secret references and Usage. No inference ran on the user machine. The renderer
was rebuilt from qualified predecessor sources with one presentation correction;
its runtime is byte-identical to the 21-test Windows candidate. Read Messaging
for distinct frozen revisions, original failures and thermal records. This does
not qualify all models, macOS or separate native attachment/permission work.

Machine vocabulary and prompt correction (2026-10-09): Assistant, Agent Builder
and Video Studio are agents, not applications. Application means classical
software without an agentic component; a UI does not change that classification.
The resource description uses `agents` for individual public declarations,
with existing installation provenance; packages and libraries are not agents.
The assistant uses `$.machine.summary`, a compact orientation capped at 4 KiB,
and reads detailed sections only as needed. Do not inject the entire model/Tool
catalog, internal routines, hashes or repeated Tool schemas into its prompt.
See Templates for the current reader contract. Earlier deployment evidence
below describes its original artifact, not qualification of this correction.
The correction candidate `7c92073043df2a90edd40374a7d6acd4ffb84b3d5cfcccf0c09a906206f40f56`
passed isolated Windows reader and desktop checks; its summary measured 1,531
bytes. Delivery timed out after ten minutes waiting for another live Windows UI
evaluation's lease, before any user-machine mutation. The installed predecessor
remains `b892d009d3fe0062b56aa23f9c7fa06a63b6f5b3b941b48f897a43779e562d02`.
Later delivery must retain
the corrected reader and assistant prompt, and must not replace intervening work.

Machine description follow-up (2026-10-09): `get_machine` projects existing
owners for Native's `$.machine` templates; see Templates and Capability
composition section 34. Metadata grants no operations; existing preparations
and saved ceilings remain exact. Native audio and harness discovery own their
bounded refresh, without another inventory. The first distribution
`bf87fa31ee8cd57ee9cd3207d021d4df199dbb46b79fd64e2385aed47bc004f0`
passed isolated feature/UI tests but failed live read-only preservation: a
concurrent A2UI guide edit changed `show_ui` and made two old agents unavailable.
State/configuration were preserved. The corrected isolated source restores the
exact predecessor catalog guidance (also restored in main); its Windows witness
checks the full old `show_ui` Target. The predecessor distribution is restored
and all 178 original Targets, 28 models, settings and Usage match. The old
Assistant execution had become terminal on the unavailable binding. Its error
remains in History; ordinary Control continuation restored the same instance's
retained program and permissions to waiting input, with zero calls or new Usage.
The corrected artifact passed its isolated Windows UI journey. A concurrent
Video Studio delivery installed `b892d009d3fe0062b56aa23f9c7fa06a63b6f5b3b941b48f897a43779e562d02`,
including all fifteen qualified feature files byte-for-byte. Its exact cached
runtime also passed both isolated machine-reader consumers and the predecessor
UI Target check. All three retained conversations accept input with their old
Targets and permissions; the separate Video Studio selection/ceiling changes
were preserved. The older-artifact delivery guard correctly refused replacement.
The feature's final root check had 1,772 passes, nine skips and six SIGSEGV file
failures; both typechecks and the 493-file architecture check passed. Do not
treat the first candidate as accepted or overwrite these records with an
inferred success.

Video Studio image routing (2026-10-09): the authored prepare_image → choose_image
→ generate_image chain selects four Sunburst/Flare final/draft presets using
captured Tool schemas and dated task criteria. ModelCatalog remains the resource,
schema and tariff owner; no platform classifier, image registry or retry loop is
added. Original prompts/references survive selection unchanged, and the selected
request is retained before media dispatch. Mandatory unsupported choices refuse
before image intent. Nano Banana stays in the machine catalog, outside the initial
agent policy after a real upstream HTTP 429 quota refusal. OpenRouter now retains
large image responses in Content and stores only their references in scoped State;
do not raise the State record limit or repeat lost submissions. Four real selection
cases and two retained images passed, including a reference-conditioned image and
inert reopening. The frozen candidate passed 1,843 tests with nine skips and the
packaged Windows Reset journey. Artifact `b892d009d3fe0062b56aa23f9c7fa06a63b6f5b3b941b48f897a43779e562d02`
was delivered with a new selected Video Studio preparation, preserving all three
agents, four exact retained preparations, existing instances, keys and Usage.
Two explicitly needed image grants were added. Current delegation descriptors
therefore change; verify retained accepted Targets independently of current-name
selection. Existing conversations keep their original code. Original failures,
native fault limits and delivery evidence remain recorded. Read the bundle and
OpenRouter READMEs for limits.

OpenRouter media catalog follow-up (2026-10-09): seven image models and Seedance
2.5 use the existing ModelCatalog, scoped State, Content, Control and Usage.
Read `components/openrouter/README.md` and Capability composition section 35 for
profiles, evidence and limits. Catalog choices do not widen saved grants or
switch Video Studio. Preserve qualified unchanged native binaries when rebuilding:
legacy WASAPI recompilation changed three Targets despite unchanged sources.
The final delivery retained the original binary and verified every earlier Target;
do not mask that boundary with aliases or relaxed post-delivery comparisons.

Resource retry ownership correction (2026-10-09): local and remote resources
share Control's existing Tool dispatch path. Trusted integrations classify safe
repeat or original-operation recovery with top-level ToolResult.retry; Control
owns bounded attempts, durable absolute waits, cancellation, exact Targets and
shared allowance. Native routines no longer implement a second resource retry
loop. Per-operation State and Usage use call.attempt?.id ?? call.id while call.id
retains invocation authority. Waiting before a new operation releases host IO
capacity; unresolved original operations keep their reservations. Usage retains
qualified tariff ceilings and finite-inference exposure without fabricating known
charges. No new retry manager, resource registry or agent-specific recovery law.
Gemini Media revision 2 removes its failure-retry loop and distinguishes confirmed
terminal Veo failure from observation/download loss; old Targets are not aliased.
Read docs/TOOLS.md, docs/MODEL_CATALOG.md and the component README before extending
these contracts. Controlled local-file, provider, budget, restart and SIGKILL
tests pass. The final 2026-10-09 root check passed 1,822 tests with nine skips,
both typechecks and the 491-file architecture check. Earlier native SIGSEGV runs
remain retained; this passing run does not establish their root-cause repair or
universal resource qualification.

Attachment input correction (2026-10-09): the shared composer accepts up to
100 MiB total per message, including successive picks. Large files and videos
use the existing authenticated Content file transfer; drafts and Port messages
retain only explicit file references. Small inline media keeps its earlier
provider path. A retained file descriptor is not a model observation: readers
and media operations still require ordinary granted Tools. Do not inflate the
JSON/Port allowance, put video base64 in client preferences, add a blob registry,
or replay an uncertain upload. The isolated Windows 100 MiB MP4 journey passed
draft reload, sending, playback, digest-equal export and cumulative-limit refusal.
Artifact `8510be39ab8ca2b0b8746247bda0b643a0410851902963910702576954d5d04a`
was delivered to `C:\Berry`, preserving machine configuration, instances and
Usage. See Clients and Media.
The direct-machine witness does not qualify the separately owned Cloud relay's
8 MiB profile. The full check had 1,784 passes, two failures and seven skips;
the affected files passed separately. Do not describe that run as fully green.

Instance interface restoration (2026-10-09): declared graphical offers belong to
the exact instance and are available before its first message. Existing Views
retains dock visibility and exact offer/service choice; Surfaces retains current
documents and drafts, while instance State owns application data. No agent-name
branches or new UI registry. `access.files: output` explicitly delegates only
retained file references returned by a completed action to its current mount;
file reads cannot dispatch/retry work. Video Studio uses this contract with a
packaged default view and finite State reader, without a new viewer service.
Read UI Presentation for the authority, refresh allowance and persistence bounds.
The qualified artifact `e32943cccf4b1c59e1b667c6faaf0daf2e4102fe99dfd9217ab8065bf93e4b60`
was delivered to `C:\Berry`.
Later deliveries must retain these shared client/backend changes. Existing
instances keep their original declarations; updating a selected package does not
rewrite them. The new Video Studio instance uses its newly selected preparation.

Reset configuration correction (2026-10-09): the user requires the current machine
configuration as SSOT, including selected behavioral packages. Reset retains
Installations selections, removal tombstones, pending permissions/connections,
exact selected preparations and their captured implementation inputs through the
existing Reset intent and State/History owners. It erases executions, project data
and unselected preparations. Initial assembly defaults cannot replace selections
or resurrect removed agents. Catalog presence alone does not prove reset acceptance:
test the configured agent's availability and editable fresh conversation in the
packaged client. See docs/RESET.md; do not add a Video Studio reset exception.

Resource scheduling correction (2026-10-08): the user removed the two-core
limit and blanket serialization of independent work when WSL has capacity.
Inspect the current CPU allocation, available memory and load; use the existing
test runner's up-to-eight-file concurrency without a two-core affinity mask.
The inspected WSL allocation was 16 CPUs and 31 GiB RAM, with about 25 GiB
available. These observations are not permanent resource limits. Independent
builds/checks may overlap when their inputs and output directories are isolated
and resources permit. Retain exclusive leases for an actually shared resource,
including the Windows UI/clipboard or physical devices. This supersedes the
earlier blanket `eval-laptop` queue and two-core execution convention; do not
remove ownership protections merely to increase concurrency.

Reset setup correction (2026-10-06): reset must retain configured component
selections, package content, exact secret references, custody namespace, consumed
import receipts and the host permission ceiling, in addition to account affinity.
The user's saved keys survived the earlier reset but their configured consumers
did not; a visible shell with Home setup required is not passing acceptance.
Use `retainMachineSetup` and existing State/History restoration; never guess a key
by its name or destination, repeat an uncertain import, resurrect a removed
selection or broaden permissions. The Windows account journey requires editable
Home after reset with environment credentials omitted. See docs/RESET.md.

Persistent project instructions for coding agents working in
`/home/costa-al/berry`, the Berry language machine.

Account reset boundary (2026-10-06): resetting one machine must not sign out,
delete the Cloud account or remove its other machines. Preserve the selected
Cloud origin, exact account/enrollment affinity and credential references through
the existing Reset intent and State owners; Secrets retains credential values.
Fresh session validation still applies. Read `docs/RESET.md` and
`composition/CLOUD_ACCOUNT.md` before extending this path. Cloud server selection
belongs behind the top-right Developer settings gear on the shared sign-in and
account screens, including web and mobile, not in the ordinary sign-in form.

Integration direction (2026-10-05): the user requested merging the complete
capability/resource/device refactor into `main` and continuing in this checkout.
Preserve main's Home/taskbar shell, configured-agent visibility, retained public
opening provenance and evaluation isolation while using the refactor's Resource,
ContentResource, HostChannel and device contracts. Architecture documents remain
local under the existing ignore policy and are reconciled in this checkout;
the old refactor worktree is no longer the active development destination.

Architecture clarification (2026-10-03): the machine is the foundational system,
with its own defining modules and authoritative mechanisms. Keep machine modules,
installed capability components, application bundles, language implementations and
presentation/authoring subsystems distinct. Do not place them all in a Component
hierarchy. A component's package, configured installation and live resources have
separate identities. The user requires SSOT: reuse existing State, History,
Control and Services owners rather than duplicate storage, admission, scheduling,
supervision or evidence. Do not add wrappers over wrappers; a new object must own
an actual resource, state or lifecycle that cannot reasonably belong to an
existing owner. The user authorized the full refactor across the subsystem audit,
with these boundaries and preservation of user state.

Platform terminology review (2026-10-05): the user paused the Resource refactor
to request an industry/code/paper study and a complete entity dictionary before
the subsequent refactor. Read [Platform terminology](docs/TERMINOLOGY.md) for
cross-subsystem meanings, ownership tests and source-audit findings; specialized
contracts retain their schema/lifecycle authority and Capability composition owns
the resource/capability refactor sequence. Component and Resource are separate roots; provider,
driver and adapter are qualified roles, and protocol is an interaction contract.
Resource.identity denotes implementation-defined access scope, not attested
continuity of external objects or sessions. No class is required for every noun,
and no extra registry, wrapper or grant store follows from the glossary.
The user subsequently resumed implementation and removal of superseded paths.
Current owner migrations and finite transcription are recorded in
[Capability composition](docs/CAPABILITY_COMPOSITION.md#18-current-resource-owners-and-finite-transcription);
research alone does not certify code, and the record's evidence limits still apply.
The follow-up captures callable/provider admission once, projects model owners
from ModelCatalog, and supports installation-relative host declarations through
`machine/component-capabilities.ts`. The initial finite Windows slice used
AudioCaptureResource; the subsequent device follow-up below replaces that live
owner with per-device access. An accepted capture is a bounded use, never an
installed DeviceComponent. Keep original packet observations and partial bytes;
stop, drain and History admission are separate facts. See the
[follow-up record](docs/CAPABILITY_COMPOSITION.md#19-composed-audio-admission-and-delivery)
and `components/audio/README.md`. Controlled audio and remote-job witnesses do not
establish physical microphone quality or a production external job service.
The [documentation map](docs/README.md) assigns current contract owners and
classifies dated research/audits. The glossary's coverage assessment is the
semantic baseline for the inventoried platform, not certification of unfinished
code or future device/stream/federation contracts. Preserve dated evidence;
update a law at its owner and link it from overviews instead of duplicating plans.

Device architecture re-audit (2026-10-05): the user requires platform-agnostic
device contracts for Windows, Linux, macOS and other supported hosts. Host OS
and host/client/remote device location are separate axes. Read
[Devices](docs/DEVICES.md) for the `Device extends Resource` boundary,
distinct from backing equipment, installed Component and opened use. It is not
an abstract Component subtype. The authorized follow-up implements this Device
base, finite NativeAudioDevice ownership and independent WASAPI/ALSA helpers.
DeviceReference.instance denotes a supplied object's lifetime, not physical
incarnation. Discovery and explicit management refresh share supplier-owned
objects; loss/withdrawal never revives an old reference. Keep native APIs inside
concrete components; discovery does not admit executable bindings or grant use.
Do not add a parallel DeviceResource, mandatory DeviceComponent superclass,
second inventory or forwarding provider. Capability composition owns the only
ordered follow-up; the linked research records primary-source evidence and limits.
Platform conditions in package configuration resolve at construction and persist
as concrete selections. macOS capture, live client/remote integrations, physical
hardware fault acceptance and continuous streams remain unclaimed by this slice.

Audio execution follow-up (2026-10-05): finite capture, continuous acquisition and
stateful ASR are distinct contracts. ALSA drain/EAGAIN requires observed stopped
state; cleanup drop may confirm stop without confirming drain. Reject contradictory
native receipts rather than invent completion. `bundles/audio-capture` composes
the existing finite capture and transcription operations, retaining original
outcomes and refusing ASR on incomplete or reported-gapped capture without retry.
This is bundle policy, not a restriction on every agent. The isolated
`evals/scenarios/audio-native.ts` uses real ALSA software input and actual local
Parakeet with retained bytes, exact model revision and independent text grading;
it proves neither physical microphone behavior nor continuous recording. See
[the execution record](docs/CAPABILITY_COMPOSITION.md#21-audio-execution-research-and-finite-asr-acceptance).

Native audio acceptance (2026-10-05): known native endpoint invalidation withdraws
the supplied Device; explicit rediscovery creates a new instance. Generic IO,
XRUN and suspension do not prove device loss. WASAPI packet leases and discarded
tails are bounded by the actual native buffer; copied samples survive subsequent
release/stop failure. Native position units remain separate from retained PCM
offsets after OS conversion. Never erase original discontinuity flags to pass ASR.
`evals/scenarios/audio-device.ts` uses an explicitly authorized Windows microphone
in an isolated profile, retaining finite capture, cancellation, contention and
backend-loss evidence without inference. Controlled native faults, physical
unplug/privacy revocation and continuous capture remain distinct acceptance
boundaries. See [the native acceptance record](docs/CAPABILITY_COMPOSITION.md#23-native-fault-and-physical-microphone-acceptance).

Task-scoped recording (2026-10-05): AudioRecording is an independent capability
beside AudioCapture, implemented by the same Device owner. One admitted call opens
the native input once and retains ordered PCM segments through its existing Port.
Native output and host admission have bounded queues; pressure or a two-second
admission timeout stops the original use without waiting for storage. Input-Port
stop still requires ordinary admission. PCM duration, raw source clocks, gaps,
stop, drain and retention remain separate observations. Host loss never reopens
the microphone. Windows Audio revision 3 and ALSA Audio revision 2 require ordinary
component update; do not alias old descriptors or broaden accepted grants.
`evals/scenarios/audio-recording.ts` proves the narrow Windows lifecycle using
explicitly authorized local Realtek input, not gap-free sound, unattended Services,
streaming ASR or macOS. Read the [recording implementation record](docs/CAPABILITY_COMPOSITION.md#24-task-scoped-continuous-recording)
before extending it; reuse the current owners rather than adding a stream manager.

Recording-to-ASR composition (2026-10-06): `bundles/audio-recording` connects one
task-scoped recording to bounded asynchronous windows of existing finite ASR.
Communication's `read_call` and `send_call` resolve only the caller's own admitted
child Ports from frozen call provenance. They reuse Control read/subscription and
stable input admission; no stream manager, journal or grant store is added.
Waiting reads occupy ordinary Tool slots. Async native connections obtain admission
through `context.receipt`, not by awaiting the final result. `next` carries bounded
counters/cursors, never earlier PCM or cumulative transcripts. Source-ordered
outputs preserve original ASR outcomes and gaps; backlog/failure requests one stop,
and recovery never reopens capture or repeats uncertain inference. Finite segment
recognition is not a stateful streaming recognizer or proof of cut-boundary quality.
See [the composition record](docs/CAPABILITY_COMPOSITION.md#25-recording-to-finite-asr-composition)
and the bundle README for current verification and limits.

Audio activation compatibility blocker (2026-10-06): production delivery exposed
that `openAssembly` intersects the development grant with currently supplied
bindings before hashing Development's identity. Making already-authorized
`windows-audio.devices` and `windows-audio.capture` available therefore changed
`inspect_agent`/`build_agent` and invalidated two accepted agents. This is a
generic authority/availability coupling, not an ASR failure. Do not fix it with
binding aliases, historical rewrites or a profile reset. The user's Windows Audio
selection is revision 3, temporarily disabled; settings, host permissions and the
two original instances are retained, and both agents are available again. Enabling
it again is blocked on the compatibility repair in Capability composition section
25. Fresh-profile Windows IO and local ASR witnesses passed, but do not certify
existing-agent upgrade compatibility. No uncertain inference was replayed.

Binding compatibility follow-up (2026-10-06): Development delegation derives
from the explicit saved ceiling, independently of transient supplier availability.
Development retains immutable constructor inputs in existing Content/History;
Installations verifies complete historical preparations before publishing exact
implementations. Bindings owns current-name selection and full Target resolution;
native calls, transfers and model requests retain their accepted Targets. Never
fall back from an exact Target to a newer same-name implementation. Captured native
Tool/model catalog observations preserve original instructions; host environment
and native-format compatibility still require validation. Pre-capture adoption
requires a bounded candidate reproducing the entire accepted Target, under the
current ceiling. Component review includes indirect Development consumers.
Read [the research and acceptance record](docs/BINDING_COMPATIBILITY_RESEARCH_2026_10_06.md)
and Capability composition section 26. The controlled snapshot check passed 1,334
tests with five skips; the isolated Windows predecessor/candidate witness passed
activation and loss with exact retained preparations, conversations and grants.
The compatible artifact was delivered to `C:\Berry`; Windows Audio revision 3
is enabled and ready, and both original agents/instances remain available.
No History rewrite, grant widening, real model call or microphone test occurred
on the user's machine. Arbitrary code/resource migrations remain separate gates.

Bounded model sessions (2026-10-06): SessionResource opens one provider-owned use;
ModelResource still imposes no finite Tool or audio methods. The catalog projects
a task-scoped duplex semantic Port, with explicit response commands from admitted
sender calls. Existing Usage retains original session/message/source correlation,
tariffs and complete response evidence; loss stays unknown and never reopens the
provider. Native prompts retain their own frontmatter model/settings/tools and
body instructions; the bounded SessionRoutine captures read_call/send_call as
granted execution dependencies and delegates tools through Control. The optional
OpenAI Realtime component uses its official SDK, text-only manual responses and
bounded lifetime/queues. It occupies an ordinary Tool slot; commands and nested
sessions need additional capacity. Read `components/openai-realtime/README.md`
and Capability composition section 28 before extending it. Controlled local TLS
evidence is not real-provider quality, audio attachment, autonomous inference or
call UX acceptance. Default installations and the user's machine remain unchanged.
The additive session format extension recognizes only the exact complete
predecessor finite-language reference as supported captured guidance; restoring
it must still reproduce the full accepted Target. Other format changes remain
subject to explicit compatibility validation, never permissive text restoration.

Gemini Live follow-up (2026-10-06): the optional `berry/gemini-live@1` component
supplies `gemini-3.8-live` through the official Google SDK. Its bounded profile
accepts explicit text and retains mono 24 kHz PCM with provider transcription in
existing Content; it grants no microphone, playout or WebRTC attachment. Blocking
function batches yield through the same Native/Control path. `metering: turn`
keeps one Usage dispatch pending across admitted tool-result continuations;
an abandoned turn remains unknown. The SDK worker owns setup/socket lifetime and
close joins termination. Unsolicited resumption handles are not retained or used.
The isolated live witness executed one declared tool and retained real speech,
but Google's total counters exceeded their modality breakdown. Keep that original
evidence unpriced and stop later dispatch under a configured threshold; do not
guess missing modality prices. Read `components/gemini-live/README.md` and the
follow-up in Capability composition section 28 for bounds, research, exact trial
evidence and remaining media/call gates. Legacy recovery policy is not a machine law.

Audio attachment follow-up (2026-10-06): WebRTC revision 2 adds the separately
granted task-scoped `<installation>.open_audio` Tool. The resource's existing live
map owns that connection; no Services record duplicates task lifetime. A model
attachment resolves original source/model child calls from the sender's exact
frozen invocation and checks the complete source Target. The connection owns
one exclusive IO lease. Gemini revision 2 adds a separate YAML-declared `duplex`
profile; original Gemini/OpenAI descriptors retain their identities. Explicit
10–5,000 ms windows precede manual activity boundaries, with reauthorization
after capture. Gaps retain partial packets and refuse before model dispatch or
Usage. Final accounting precedes paced buffered playback; output loss never
replays inference. Local lease release, native generation cut and transport
termination remain separate facts. Read Streams and Capability composition
section 28 plus both component READMEs before extending this profile. Controlled
Chromium/native/SDK evidence does not qualify real audio-input model quality,
physical IO, continuous low-latency audio, VAD, interruption or a call UI.

Incremental audio follow-up (2026-10-06): Gemini revision 3 adds the separate YAML
`stream` profile while preserving both earlier descriptors and their preference.
The same explicit 10–5,000 ms activity now submits frames incrementally, with
Usage admission before acquisition and the first SDK input. Interrupted input
can already have effects: retain original partial/offending packets and unknown
unfinished charges, never reuse the buffered profile's zero-dispatch claim.
AudioAttachment owns the bounded output ring and conversion across chunk
boundaries; provider event processing does not await playback. A same-event final
completion survives output overflow and settles through existing Usage. SDK
submission acknowledgments do not prove network drain or provider consumption.
Read Streams, Model Catalog and the streaming record in Capability composition
section 28. The version 2 isolated Chromium/native/SDK witness checks timing and
waveforms; its buffered predecessor is a negative control. This does not qualify
automatic VAD, open-ended listening, interruption/context repair, real model
audio-input quality, physical devices, WAN/TURN or a shipped call composition.

Continuous audio and Native composition (2026-10-06): Gemini revision 4 adds a
separate YAML `live` profile. The three prior descriptors and preference remain
exact. One finite listen command admits Usage before input; individually identified
turn reports use its original receipt and tariff. Missing counters and the final
unreported input tail remain unknown. Provider VAD owns interruption; AudioAttachment
cuts/fences queued output while keeping input open. A cut is not remote hearing.
Native SessionRoutine accepts an explicitly lent immediate-parent audio source
from original invocation input, requires both Ports and read/send/cancel_call,
and maps provider function cancellation only to its own actual children through
Control. No cancellation rolls back effects; late observations remain in History.
`bundles/audio-session` keeps prompts/tools in frontmatter and composes call and
dictation uses without a new agent or call manager. Controlled Chromium/SDK
interruption and non-call reuse passed. One real Gemini/WebRTC trial retained
matching provider input/output transcripts and 37,441 output samples; regrading
corrected a filename-based expected-phrase error without replaying inference.
This proves the protocol path, not independent recognition quality, physical
sound, WAN/TURN or OpenAI audio context repair. Read Capability composition's
continuous-session record and the normative Model Catalog, Streams and Compositions.

Relay qualification (2026-10-06): the isolated audio-attachment witness now
requires a nominated relay-to-relay pair through its own local coturn process.
Both peers need explicit ICE access; relay candidates cannot pair with remote
mDNS host candidates. Never expose custody credentials or disable browser privacy
to work around that boundary. WebRTC revision 3 retains failed task-use terminal
observations and cleanup separately, with a new task binding identity and no
old-Target alias. The call bundle preserves its primary error during cleanup.
After relay loss, native concealment can continue until ICE failure or the finite
input allowance ends; neither is immediate detection or proof of remote hearing.
The grader preserves both outcomes and original unknown charges. Call interruption
and dictation passed with independent decoded tones; loss ended the original use
without replay. See Streams, the component README and Capability composition's
relay qualification record. These are host-local UDP witnesses, not WAN/NAT,
TCP/TLS, physical audio or packaged Windows acceptance. Earlier temporary live
artifacts were lost on host restart; that real-provider result is historical,
and paid inference was not repeated. New sealed evidence and source copies live
under `node_modules/.cache/berry-audio-acceptance`.

Browser audio participation (2026-10-06): the shared web client recognizes inert
recorded audio invitations. RealtimeAudioChannel follows original Control output
connections, verifies exact source Target/readiness and projects the owning
composition Port. UI responses share the same bounded recorded-output resolver.
The resource's existing connection owns one peer claim; claim precedes microphone
permission, and another window cannot renegotiate the first participant. The
conversation view owns BrowserAudio outside virtualized rows. Explicit activation,
mute, end, view exit, logout and late permission cleanup retain local release,
command admission and observed remote completion as distinct facts. No automatic
reacquisition, signaling replay, provider selection or TURN credential exposure
is introduced. Read Streams and Capability composition section 28 before extending
this profile. The isolated actual-web-client witness passed two fake-device
native WebRTC connections through ordinary account admission, mute/end/logout
and inert restoration. Physical sound, client TURN provisioning, WAN, native
mobile, real model recognition and Windows distribution remain separate gates.

Client TURN follow-up (2026-10-07): WebRTC revision 4 adds an optional client ICE
profile with a separate `webrtc-client:<installation>` Secrets destination. The
existing connection reserves its original one-time peer claim before deriving
coturn TURN REST credentials. Cancellation/closure fence publication; failed
issuance closes that use. Issuer values and derived credentials stay outside
History, observation and saved client preferences. Short relay credentials are
bearer authority, not cryptographic call/IP binding or immediate allocation
revocation. No automatic renewal, claim takeover or new manager is admitted.
Absent client settings reproduce the exact captured revision-3 Tool Target.
The user selected isolated local TURN only. UDP, wrong-key and relay-loss trials
passed; TCP passed with coturn 4.18.0 while the old 4.5.2 attempts remain failures.
Read Streams, the WebRTC README and Capability composition section 28 for original
evidence and current host qualification; local relay success does not establish
WAN/TLS, physical sound or native mobile acceptance.

Windows WebRTC original qualification blocker (2026-10-07): the isolated packaged-client
journey reaches normal account admission, but the published
`@roamhq/wrtc-win32-x64@0.10.0` worker fails before media readiness. Independent
diagnostics retained a fractional subnormal first Opus `clockRate` under Node
24.21.0 and Node 22.23.3. A subsequent receiver query was valid, but querying the
receiver first did not repair the worker. Do not guess 48,000, warm up by querying
until a value looks valid, downgrade the user's runtime or claim the distribution
build as media acceptance. The attempted receiver/profile adjustment was removed;
Linux behavior and exact Targets remain unchanged. The scenario and original
failed trials remain available. A qualified native build or separately accepted
backend must precede Windows delivery; see Capability composition section 28.

Windows WebRTC correction (2026-10-07): revision 5 backports LLVM #149521's
complete x64 delay-load thunk and unwind record to the exact published native
binary at distribution build time. Its first floating-point argument was saved
inside the callee's shadow space; do not mask that ABI fault with codec defaults
or warmup queries. Input/output SHA-256 pins and runtime verification refuse
unqualified bytes. The corrected Windows digest changes implementation identity;
non-Windows Targets remain exact, without old-Target aliases. Read
`components/webrtc/native-windows.md` before changing this build path. The isolated
manifest-pinned Windows journey passed first-call capabilities, native readiness,
synthetic duplex RTP, mute/end and confirmed release. Original failures remain
retained. Physical acoustics, WAN, macOS and native mobile are separate gates;
the user's machine and default installations were not changed.

Gemini-first long calls (2026-10-07): the user selected Gemini, calls up to 30
minutes and isolated local TURN; OpenAI audio is outside this release. Gemini
revision 5 adds the separate `conversation` descriptor, preserving its four
predecessors and preference. The model use owns at most four planned GoAway
checkpoint continuations with fresh exact-model authorization. Handles remain
ephemeral; late old-generation proposals cannot execute. The Developer API has
no supported consumed-input cursor: transition frames remain retained but omitted,
and checkpoint context coverage stays unconfirmed. Unexpected loss never reopens
or replays the use. Existing Usage separates reported costs, provisional amounts
and reservations; an orderly covered tail permits later budgeted calls while
actual cost remains unknown. Loss, malformed counters and pending receipts after
restart remain uncovered. No invoice or hard spending cap is claimed.
WebRTC revision 6 adds explicit `taskMaxSeconds`; omission keeps the predecessor
Target. Content links already admitted audio segments through existing History.
The same Gemini use owns at most eight asynchronous retention segments plus its
current chunk, with a ten-second admission deadline including queue wait;
capture never awaits storage. The first long controlled trial
failed on an original source gap and remains retained. Short real-provider and
controlled continuation witnesses passed. The repeated real duration witness
retained all 180,000 contiguous input packets and three replies across its full
30-minute allowance, with joined cleanup and covered unknown cost. It observed
no GoAway, so real-provider replacement remains unobserved. The packaged Windows
Voice Call journey passed synthetic Start/Connect/reply/End. Physical acceptance
is recorded separately in Capability composition section 28. The optional
`bundles/gemini-call` keeps prompt/settings/tools in frontmatter and changes no
default installation or saved permission ceiling. Read its README, Model Catalog
and Streams before extending this profile.

Physical playout correction (2026-10-07): the participant reported clicks on the
first physical Gemini call. WebRTC revision 7 uses monotonic output deadlines and
bounded transport credits; AudioAttachment no longer has a second pacing timer.
A queued renderer rechecks generation after readiness, and local queue release
is not remote hearing. The independent Windows waveform witness detected an
8-second tone stretched to 12.31 seconds before correction. The participant
confirmed clean sound after correction, but that call separately failed because
provider speech overflowed the five-second ring. Gemini revision 6 changes only
`conversation` to the already admitted complete-response allowance: 1,048,576
PCM16 samples (2 MiB); all four predecessor descriptors remain exact. Larger
capacity does not defer playback or relax the native 80 ms lead, response, budget,
lifetime or overflow limits. An immediate eight-second burst passed waveform
grading; a longer real-Gemini Windows call reached 291,840 queued samples and
completed with covered unknown cost. Preserve the failed original trials and
separate acoustic, session-completion, duration and WAN observations. See the
physical playout record in Capability composition section 28. The corrected
artifact was delivered to `C:\Berry`; read-only runtime inspection and hashes
preserved the machine database and sealed custody through the differential copy.
The combined check results passed 1,491 tests with five skips after isolated
evaluator setup repairs; the original failed full run remains recorded.

Finite agent launch (2026-10-07): a public finite agent whose exact prepared
input contract accepts an empty invocation exposes Start through the existing
Agents projection and idempotent startAgent request. It is not relabeled as a
conversation; listing and returning to its retained view do not start work.
Required-input agents retain their declared interfaces or explicit invocation.
The Voice Call composition uses this path before the separate Connect audio
action. Normal credential intake now includes the component-declared Gemini
environment names; this does not bypass custody, repeat imports or alter reset's
omission of environment credentials. Read Clients and the Gemini call README.

Staging TURN follow-up (2026-10-07): the user explicitly authorized SSH deployment
on the existing staging host, superseding the earlier local-only relay selection.
`deploy/turn/README.md` owns the separate relay's deployment, custody and CI handoff;
legacy infrastructure keeps its existing owners. WebRTC revision 8 shares bounded
candidate gathering between native and browser owners. After seven seconds, a
nonempty observed candidate set may be published once while other interfaces are
pending; `offeredIce` retains that distinction. Empty sets and cancellation refuse.
No later candidate delivery, reconnection or Target alias follows. Read Streams
and the staging acceptance record in Capability composition before extending it.
The external evaluator requires actual nominated public relay candidates; its
negative credential check must first observe a valid native offer and browser
answer creation. A STUN listener or TLS handshake alone does not qualify media.

Native TURN issuance follow-up (2026-10-07): WebRTC revision 9 accepts an explicit
native `iceServers[].issuer` reference, mutually exclusive with username/password
settings. Secrets authorizes `webrtc-issuer:<installation>` independently of
`webrtc:<installation>` passwords and `webrtc-client:<installation>` issuance.
The Resource derives fresh bounded credentials before each native opening;
there is no saved expiring password, renewal manager or reopened use. Its new
implementation Target requires ordinary component review. The external duration
witness retains the actual transport-selected candidate pair, its original state
and periodic RTP counters; a transient ICE-check state is not a new route.
Staging health checks use existing systemd ownership and publish bounded status,
without selecting an external alert recipient. The pinned native library's TLS
trust store remains separate from Node and needs a qualified Linux/Windows source
rebuild; see `components/webrtc/native-windows.md` and the staging runbook.

Transient browser ICE follow-up (2026-10-07): BrowserAudio retains its original
peer for at most five seconds after `disconnected`, with visible interruption
and a monotonic deadline that repeated events cannot extend. Recovery preserves
mute and never repeats capture, signaling or the composition's connected command.
Terminal states, expiry and explicit exits still release; no late event revives
the use. Read Streams for the boundary. The real thirty-minute staging Gemini
trial completed provider work but failed strict WAN stability on two disconnected
observations; preserve that result. The separate actual-client duration witness
retains a bounded event trace to grade same-peer recovery, not gap-free sound.
The final client-duration attempt ended around twelve minutes on the active VPN
route; thirty-minute WAN acceptance remains open. The corrected Windows artifact
was rebased on the concurrent resource-access delivery, passed 1,517 tests and
isolated packaged audio, and was delivered with user state unchanged. Read the
Native TURN issuance record in Capability composition and `deploy/turn/README.md`
for exact artifacts and remaining release gates before repeating network trials.

Linux native TURN TLS candidate (2026-10-07): `components/webrtc/native-build`
pins the source build and reviewed Mozilla roots without relaxing TLS or hostname
verification. Its exact Linux candidate passed public TLS and trust refusals,
actual client TLS/UDP/TCP, local relay loss and controlled Gemini attachment.
The recipe, original failing prebuild and sealed witnesses are recorded in
Capability composition's Linux native TLS candidate section. It remains an
isolated artifact, not an admitted runtime replacement. Preserve exact candidate
identity in evaluation; never hot-replace the shared dependency or alias its
predecessor Target. Windows source/loader/packaged qualification and ordinary
rollout remain open. The user confirmed only the current network route is
available; no independent thirty-minute WAN acceptance or VPN change is implied.

Windows native TURN TLS candidate (2026-10-07): the separate source build now
passes native public TLS/trust refusals, packaged TLS/UDP/TCP media and independently
decoded local/TLS streaming playout. Its exact hash, private SDK/compiler recipe,
MSVC-layout patch, original failing prebuild control and sealed evidence are in
the Windows candidate record in Capability composition and
`components/webrtc/native-build/README.md`. Both candidate receipts still say
`acceptedForRuntime: false`; the ordinary native identities and user's installed
application were not changed. Stage reviewed bytes under a distinct native
identity and ordinary component review; never send this artifact through the old
PE-backport function, alias predecessor Targets or relax certificate verification.
The active VPN remains the only available route. CI/alert wiring and ordinary
artifact/custody rollout remain separate release gates in `deploy/turn/README.md`.
The new Linux-candidate actual-client thirty-minute TLS witness passed the
same-peer recovery/lifecycle grade on that route, but retained 27 disconnected
intervals (longest 3,630.7 ms). Preserve those observations; this is neither
gap-free sound nor an independent-route or Windows-duration acceptance.
The subsequent desktop transport review distinguishes Electron's embedded client
engine from the current Node-side addon. Gemini uses WSS/PCM; a local PCM bridge
to existing AudioIO is a proposal, not delivered behavior. See Capability
composition's desktop engine review before treating this native build as a
requirement for every machine or moving model/session ownership into the client.

## Persistent language rule

Resource placement follow-up (2026-10-07): consumer location, backing-subject
placement, transport, lifecycle ownership and permission remain independent.
Read Resources' consumer/access contract and Capability composition section 31.
Model-server and TEI access retains the complete configured gateway mount; root
URLs preserve their earlier identities. Docker selects its context endpoint once
per live owner and carries it into attached CLI processes and sandbox workers.
Container State receipts retain that route; changed or missing predecessor
routes refuse before object adoption or cleanup. Never reconstruct earlier route
evidence from today's context or add local/cloud Resource subclasses.
The common check passed 1,514 tests with five skips. The isolated Windows smoke
passed after updating its controlled account setup and Agents navigation; the
manifest-pinned distribution was delivered differentially to `C:\Berry`.
Read-only restart inspection retained machine identity, generation, History
revision, both agent selections, three instances and credential custody.

Finite embeddings follow-up (2026-10-07): EmbeddingResource is a finite model
specialization; Component and ModelResource roots remain unchanged. The optional
`berry/tei@1` component borrows a configured Hugging Face TEI endpoint through the
official OpenAI SDK with explicit float output, zero retries and selected custody.
Model declarations belong to saved installation configuration. A required vector
space is distinct from endpoint/account identity; matching dimensions do not
permit reuse of an incompatible index. Preserve raw observations and uncertain
dispatches through existing ModelCatalog, Control, History and Usage. `/info`
preflight does not attest hidden pipeline settings or atomically pin the next
request. Read components/tei/README.md, Model Catalog's finite embeddings contract
and Capability composition section 30 before extending this profile. Controlled
evidence does not qualify a live model, persistent index or production deployment.

Mandatory client sign-in (2026-10-06): the user explicitly superseded optional
account navigation. Before a verified human session, the shared client shows only
account entry/recovery; it does not construct Conversation or observe machine
contents. Main windows, independent windows and explicit destinations all follow
this boundary. Logout immediately hides the workspace while preserving History,
drafts, installed selections and ongoing machine work. The existing account owner
projects bounded session verification; Secrets remains the sole credential owner.
Read `composition/CLOUD_ACCOUNT.md` for expiration, resume and transport boundaries.
The machine bearer is still a separate administrative capability; this client
gate does not claim to replace server admission or local OS profile protection.
Desktop evaluation profiles use a controlled account peer through normal account
admission, never a shipped bypass. See `evals/README.md` for the mandatory-entry
journey and its evidence limits.

User reaffirmed on 2026-09-30: **all authored project content must be in English**,
including application UI, agent prompts, metadata, errors, comments, examples,
tests and documentation. A Russian conversation is not a request to localize the
product. Communicate with the user in Russian when appropriate; keep repository
and generated application content in English. Check new files for accidental
Cyrillic before delivering them.

## Test machine isolation

Model-facing guidance (2026-10-01): the user requests explicit, informative
instructions and feedback throughout shipped compositions and runtime Tool
interfaces. Explain input meaning, discriminating decision criteria, evidence,
output form and the next useful action. Use supported env.* templates and actual
runtime identifiers, phases, expected/observed constraints and cursors where
helpful. Distinguish refusal before dispatch, pending admission, completed work,
missing observation and uncertain effects. Keep complete original inputs and
evidence; never replace them with a diagnostic summary. Extra prose must clarify
the contract rather than repeat it or invent signals. Keep all authored content
in English. Validate shared feedback with controlled tests and classifier quality
with the isolated `evals/scenarios/model-feedback.ts`; neither proves arbitrary
agent quality. Preserve protocol values, exact historical content, third-party
schemas and deliberately minimal test prompts.

Evaluation harness (2026-10-01): new evaluations use `evals/` and `npm run eval --`
with independent trial state, source snapshots, retained full History and
separate evidence-based grading. Read `evals/README.md` before adding scenarios.
Use `--resource eval-laptop` to serialize heavy runs across Codex worktrees on this
host. Regrading never re-executes the subject. Preserve unsuccessful attempts;
contract/API witnesses are not the Windows product gate. Keep evaluator code
outside machine/runtime ownership. Existing standalone live scripts require
explicit migration; do not claim they already use the shared lifecycle.
Windows scenarios use `DesktopDriver` and `DesktopSession`: a manifest-pinned
cached distribution, a separate profile/backend, dynamic ports and Windows Job
Object ownership. The developer desktop scenario is migrated; its old standalone
runner is removed. UI trials queue on a shared Windows lease. Named resource
leases live in the common Git directory across worktrees; never steal a stale
lease without checking its recorded owner. Scenario source and desktop artifact
identities are distinct. Changes in a trial's snapshot are never hot-applied.
Read `evals/README.md` for commands, evidence boundaries and two-session workflow.
The evaluator's Windows witness is `npm run test:eval:windows`; its controlled
provider checks infrastructure, not live agent task quality. Isolated desktop
profiles must not register OS protocol associations. Completed Windows builds
publish this capability in their pinned distribution; the evaluator refuses
older distributions before launch. Build within the worktree without deploying
to or restarting the user's application.

User reaffirmed on 2026-09-30: run authoring evaluations, application tests and
UI smoke journeys in a separate machine with its own history, State, workspace
and client profile. Start only the resources needed by that scenario. The user's
existing machine is a delivery destination, not a test fixture. Do not restart,
populate or exercise it as part of a test. Install and launch the verified result
there only as the requested delivery; keep test artifacts and records isolated.

## Standing direction: an open language machine

User direction consolidated on 2026-09-26: **the user's environment should
outlive changes of models, agents, providers, and hosts.** Berry is the shared
machine and meta-harness for creating, installing, and running agents and
libraries. Its personal assistant is a composition on that foundation.

Read [Direction](docs/DIRECTION.md) before architectural, product, or roadmap
decisions, then read the governing component contract before changing behavior.
This section is persistent project memory; the linked document owns the full
rationale, primary evidence, and decision criteria.

Capability composition architecture (2026-10-04): before extending model operation
families or refactoring their integration, read
[Capability composition](docs/CAPABILITY_COMPOSITION.md). It owns the cross-layer
requirements and ordered gates, not a claim of delivered broader model support.
Component management and native authoring retain their existing contract owners.

Connection identity refactor (2026-10-04, isolated capability-composition branch):
ModelCatalog derives one binding from the execution projection and the concrete
connection identity. Price/provenance observations remain in original Usage
receipts; recovery settles them once at the original tariff. SecretStore.read
returns an opaque value revision, and the sole SecretResolver.use returns
{value, version}. Model components check that revision and current grants before
dispatch; failed recovery authorization preserves uncertainty. Keep the abstract
Component unchanged. No old binding aliases or string-returning credential path
exist. Preserve historical bytes and unavailable original preparations. A routine
that explicitly consumes catalog prices still captures those as behavioral input.
Automatic catalog refresh, verified upstream account continuity and broader model
operations are not delivered by this first implementation slice.

- Use the IBM PC analogy for replaceable components, published boundaries, and
  independent extension. Keep AI-era product vocabulary; the analogy proves
  neither market inevitability nor a business model.
- Keep model-directed policy in compositions and deterministic admission,
  authority, limits, scheduling, and recording in machine mechanisms. Models
  are resources, not the exclusive source of control. Agents remain complete
  compositions; their roles do not require special core execution types.
- Establish substitution for a particular model/settings/routine/tools/task
  combination. Separate structural compatibility, lifecycle guarantees,
  compatibility with retained data/resources, and evaluated task quality. State
  external harness limits at its actual boundary.
- Preserve user ownership and open extension contracts. Record observable
  evidence without claiming hashes explain a model's reasons or authenticate
  an adversarially rewritten history. Earn retention through usefulness rather
  than inaccessible memory or compulsory proprietary dependencies.
- Prove platform value through reuse by a second agent and supported component
  changes with less setup and supervision. Keep memory, closures, bundles,
  loading, and build/install/run as the current foundation priority. Broader
  ambition does not authorize speculative schedulers, deferred integrations,
  version changes, or user-state resets.

Resource root migration (2026-10-05, isolated capability-composition branch):
`machine/resource.ts` owns the independent Resource root: opaque identity and
family-derived local ID, component provenance and versioned interfaces. It has
no Tool or universal lifecycle dependency. `machine/models/resource.ts` owns
model descriptors and authorization scope; concrete Anthropic/OpenRouter
operations inherit the specialized generation/classification resources.
Resource and ModelResource bases impose no finite Tool methods; these belong to
the operation specializations. The cross-platform re-audit is recorded in
docs/RESOURCE_RESEARCH_2026_10_05.md and its normative decisions in Resources.
The catalog admits these owners and derives execution projections with the existing
authorization, accounting and binding formula. It does not admit old connection
records. Description validation lives in `machine/models/descriptor.ts`.
Packaged bytes use `machine/content-resources.ts`; HTTP presentation uses
`server/channel.ts` HostChannel and component contributions use `channels`.
Retained content keys, HTTP resource routes and accepted binding identities stay
unchanged. The public component SDK exports the real resource classes. Browser
ownership is implemented by the subsequent Gate 1B below; remaining families follow
[Capability composition](docs/CAPABILITY_COMPOSITION.md#resource-migration-order).

Browser resource migration (2026-10-05, isolated capability-composition branch):
`machine/browser.ts` owns the family contract; PlaywrightBrowserResource owns
the context, MCP client/server, serialized operations and cleanup. The component
owns installation settings and contribution, with no direct open/tools/view API.
BrowserView and Tool bindings use that same resource. Close fences admission and
queued work and drains cleanup. A local context is owned; a CDP connection is
borrowed. browser_close disconnects borrowed use without bulk page closure;
browser_tabs closes an explicitly named tab. Playwright can project pages from
different external contexts into one CDP context, so its page list is not an
ownership boundary. Host embedded mode is explicit; its ephemeral bridge locator
does not replace a stable profile scope. Configured remote routes do affect
identity. Strengthened browser bindings include resource scope; old weaker
bindings remain unavailable with their original History, never auto-rebound or
registered as aliases. See Resources and the Gate 1B execution record.

## Current development decision: a fresh implementation

Software updates direction (2026-10-05): the user requires one foundation for
updating the machine runtime, installed components and agent bundles while
preserving user data. Use OOP through actual existing owners and narrow contracts,
not a universal Component hierarchy or an additional update registry. Read
[Updates](docs/UPDATES.md) for primary platform/harness research, the read-only
legacy audit and ordered acceptance gates. Shared reviews bind machine/generation,
candidate and State dependency versions; selection commits through existing
State/History. Runtime inspection uses the candidate's read-only store and current
record readers without booting components. These first mechanisms do not yet
deliver migration of existing conversations or a signed desktop updater. The
latest Home direction is a pinned continuing conversation of the configured
startup agent; Assistant is a default, any compatible public agent can fill that
role. The pinned layout is implemented through Agents' read-only Home projection
and the existing startup receipt; mutable assignment remains a separate gate. Preserve
original execution history, grants, drafts and application data across changes.

Home agent implementation (2026-10-05): Home opens the configured startup agent's
retained initial instance and continuation chain, including after code selection
updates, provider unavailability or installation removal. A main client starts on
Home; explicit destinations still take precedence. Home has no close or replacement
conversation action and no duplicate taskbar entry. Stop response uses ordinary
Control cancellation; only new input can continue work. Agents and History are
separate taskbar destinations. Setup failures retain Settings and installed-agent
discovery. Startup matches exact public selection/agent provenance, not the current
target version; retained accepted code, grants and History stay unchanged. No Home
registry or new execution lifecycle exists. Mutable reassignment and migration of
an existing instance to newer code remain separate update gates.
The common check passed 1,294 tests with five skips; the final pending-public-agent
correction passed both typechecks and 14 manifest tests. Isolated Windows
client-navigation and configured-agents journeys passed on the final artifact,
then differential delivery to `C:\Berry` retained both instance identities,
installation selections and History revision. The UX document records exact
artifacts and evidence; these checks do not establish arbitrary code migration or
long-history rendering performance.

Client UX direction (2026-10-05): the user requires a generic personal environment
using a desktop/taskbar interaction model. The analogy supplies familiar actions,
not OS application ontology or product labels: keep agents, tools, views, bundles,
components and the machine in Berry's vocabulary. Personal and professional use
depend on what the person installs. Do not center
the shell on work, projects, or a compulsory assistant. Preserve Berry's bundle,
public agent, instance, view, component, and machine boundaries. Launching,
switching, closing a view, stopping activity, and removing an installation remain
distinct operations through existing owners. Read
[Client UX architecture](docs/CLIENT_UX_ARCHITECTURE.md) before the client
refactor. It contains the current-source audit, primary-source platform research,
proposed Home/taskbar design, component-library assessment, and ordered acceptance
gates. Detailed layouts and library choices are proposals, not delivered behavior
or verified dependency compatibility. This direction supersedes the work-oriented
navigation framing below without changing its retained-state guarantees.

Client reading, installation and Cloud selection (2026-10-06): the first three
UX stages use existing Conversation, Executions, Installations and State owners.
See the [implementation and acceptance record](docs/CLIENT_UX_ARCHITECTURE.md#25-home-history-and-installation-research-before-implementation-2026-10-06),
[History](docs/HISTORY.md#conversation-reading-windows-2026-10-06),
[Bundles](docs/BUNDLES.md#client-inspection-and-reviewed-file-installation-2026-10-06)
and [Account](composition/CLOUD_ACCOUNT.md). Client drafts/bookmarks follow machine
identity across endpoint changes. Cloud selection retains origin-specific custody
and requires sign-out/reopen; Dev Cloud is host loopback port 8788. Retained UI
references stay inert on replay, including forwarded child publications. Frozen
desktop sources must include the accepted native-format compatibility repair;
current-checkout tests alone cannot establish compatibility of an older artifact.

Local service follow-up (2026-10-05): ordinary local sites use normal browser
loading for external fonts, CSS, scripts, media, APIs and workers; do not impose
the generated-UI publication profiles on serve. Separate origins, scoped API
admission and retained content remain authoritative. Services owns exact
replace_service transitions: validate the complete new configuration, confirm
the named predecessor's stop, then admit its successor with replaces provenance.
Names and program bytes never identify a singleton. Separate copies keep their
own port/data and lifetime. Builder cleanup follows each resource's purpose;
temporary probes use restore:false and explicit confirmed cleanup, while delivery
and unrelated user services remain. Terminal service observations remove their
taskbar/dock views without deleting History or inventing another lifecycle store.
Unknown termination stays visible. See docs/WEB_RUNTIME.md and the isolated
evals/scenarios/local-services.ts witness; model cleanup quality is distinct from
the controlled mechanism/UI checks. Preserve editable project sources and data
after publication; immutable Content is not a reason to delete the project.
The delivery classifier treats an invented source-deletion requirement as an
invalid row that establishes no defect; model-feedback version 11 contrasts that
case with a real leftover temporary service. An available hosting owner publishes its current Tool catalog
independently of the initial capability list; saved permissions and accepted
preparations remain the authority for use.

Client shell implementation (2026-10-05): Home now launches installed agents and
shows recent retained instances; History, Tools and Scheduled are separate user
destinations. The bottom taskbar presents exact open instances and standalone
services, with an Open agents & tools dialog and compact navigation. More options
holds secondary instance actions. Existing Views owns opened/closed presentation
preferences and reads the earlier closed-ID array; completion keeps an open view,
and observations cannot reopen an explicitly closed one. No new execution,
installation or window owner was added. HTML modal dialogs restore focus and
temporarily remove native browser guests through the existing presentation API.
The isolated Windows client-navigation, configured-agents and desktop-smoke
witnesses passed, as did browser agent/instance journeys; npm run check passed
1,187 tests with five skips. The full Windows distribution was delivered differentially to
`C:\Berry`, with changed bytes verified and the existing profile preserved.
Read the UX document's implementation record for artifact identity, evidence and
limits. Graphical bundle acquisition/installation, complete accessibility
acceptance and native mobile verification remain separate gates.

Configured-agent visibility (2026-10-05): the user requires agents declared by the
machine's saved configuration to remain visible before their required connections
are ready. Successful preparation is not the visibility condition. AssemblyStatus
projects public manifest metadata from the retained pending bundles; executable
Agents still requires accepted preparation. Both projections use the same public
identity rule. Home and All agents show pending entries with Needs setup and the
original diagnostic, and explicit bundle removal uses the existing installation
CAS/tombstone. Do not substitute current distribution defaults for retained source
or recreate removed selections. (Superseded 2026-10-17 by the user for bundled
agents: a selection of a distribution package follows the installed app's bundled
package at each opening, keeping its grants; removal stays. Manual desktop-select
and its whole-machine quiescence gate were deleted. New packages are still not
added to an existing machine. Since 2026-10-18 a selection follows only while it
is on the package the app last applied (`machine.configuration/installations.declared`),
a component the declaration installed follows the app's revision the same way
(`components.declared`) unless a still shipped predecessor's Tools were renamed,
a user-installed agent never gains a grant without the person, and every failed
renewal keeps its reason with the agent.) The user's OpenRouter secret existed in Berry
Vault but its component had no selected secret reference; an explicit reviewed
selection restored that reference without copying or replacing the key.
The isolated configured-agents Windows witness uses no provider credentials and
verifies Home, All agents, original setup details and removal across restart
without creating an instance. This is distinct from the prepared-agent journey.

Taskbar hierarchy (2026-10-06): Home is followed immediately by open views; Agents,
History and Settings are anchored at the bottom of side rails or the trailing end
of horizontal rails. Open views scroll inside the bar on all window sizes; there
is no All open/Open chooser. Notifications use a separate circular button beside
the navigation and an overlay that preserves the selected view and draft. Its
unread dot projects undismissed entries from the existing notification feed;
opening the panel does not dismiss them. Closing a view remains distinct from
stopping activity; History and Tools retain closed activity. This supersedes
the earlier chooser layout without adding a store or execution owner.
The version 5 isolated Windows navigation witness passed on the complete build,
then differential delivery to `C:\Berry` retained both current conversation
identities and installation selections. The UX execution record includes exact
artifacts, the unrelated Terminal Bench architecture-check failure, and the
delivery shutdown correction; do not claim a completely green common check.

Taskbar placement (2026-10-05): Settings → General → Taskbar position offers
Left, Bottom, Top and Right, with Bottom as the initial preference. The choice
uses existing client storage and does not change machine configuration, open
instances or drafts. Side placements are vertical; top/bottom are horizontal.
Keep the same content subtree while changing layout. Available taskbar space
constrains the scrollable view region; every open view remains directly reachable.
Narrow layouts retain all four placement choices.

Public agent manifests (2026-10-04): `manifest.yaml` owns a bundle's optional
`agents` map. Each stable public ID declares `title`, `description` and a callable
`entry`; packages may provide several agents and reusable exports together.
Agents require package name/version. Routine frontmatter remains the technical
call contract, never the public launcher identity. Root manifest `entry` and
`berry.yaml` authoring paths are removed. Native compiler entry metadata remains
a technical captured-content contract; normal manifest builds export declared
agent entries without a competing composition launcher. Package declarations,
accepted preparations, State selections and root-opening provenance in History
are the owners; there is no agent registry or host-Step publication fallback.
Assembly startup selects an installation's sole agent or `installation#agent`.
Install/check receipts expose `agents`, not a singular `launcher`. Opened work
retains its original package metadata, target and grants through update/removal;
the client associates instances by public agent ID, never a shared routine target.
Removing a multi-agent bundle names all affected agents before confirmation.
One bounded, resumable upgrade preserves existing selections and pending default
content without changing compiled behavior, grants, documents or original History.
Exact migration witnesses allow previously unnamed packages to adopt their first
distribution name explicitly; subsequent updates retain that name. See the local
docs/MANIFESTS.md contract and tests/agent-manifests.test.ts. Existing legacy
comparison sources and the protected `berry/` remain historical references.

Manifest audit (2026-10-05): Installations owns the shared retained-export
projection used by Agents, instance context and attached UI. Explicit opening
provenance pins the exact preparation, public declaration, complete target and
grants; a matching routine alone cannot select another package release. Technical
openings without provenance report no preparation when several match. All opened
conversation drafts use the initial instance identity, including startup agents;
older draft keys transfer only after their retained execution chain is verified.
Startup is a default selection, not a separate instance lifecycle. Source and
selection migration progress share the existing State record; a pending source
is pinned explicitly until its owner finishes conversion. Fresh technical source
cannot become an agent through reopening. Unprepared packaged content remains
inspectable without preparation. Historical Builder comparison sources stay in
the repository but are excluded from desktop distributions.

Provider catalog ownership (2026-10-04): ModelProviderComponent is the specialized
description/connection contract; abstract Component remains unchanged. Anthropic
and OpenRouter own their packaged models.yaml, normalization and protocols.
API-key custody is a collaborator, not a requirement of the family. Installed
instances contribute providers through start(); no distribution provider registry
or central assemblies/models.yaml remains. Assembly models.preference ranks
connections; installed packages supply them and saved permissions grant access.
Retained old assembly snapshots provide only their preference, never a second
catalog. All 21 previous descriptor hashes remain unchanged. The acquired-provider
witness uses two agents, separate accounts, update/removal and retained outcomes.
Automatic discovery, upstream account continuity, separate execution/price
revisions and reseller settlement remain separate gates. See
[Provider catalog research](docs/PROVIDER_CATALOG_RESEARCH_2026_10_04.md#implementation-record-provider-ownership-2026-10-04).

Client navigation (2026-10-04): Agents is the installed launcher; its management
page owns explicit new-work, connection-update and removal controls. My work is
the user-facing destination for existing instance, view, service and schedule
observations, separated into Recent work, Apps & tools and Scheduled. Internal
addresses and original diagnostics belong behind details. Preserve visible
unavailability and uncertain results; friendly wording must not imply recovery.
These are client projections, not new lifecycle or storage owners. Opening saved
work cannot start a replacement instance, and removal retains earlier history.
Accepted startup receipts in History keep their work discoverable even when the
current startup selection is unavailable or removed; a live host pointer is not
its membership owner.
The controlled Windows witness is evals/scenarios/client-navigation.ts.

Cloud model binding (2026-10-05): the optional Berry Cloud component now implements
ModelProvider with explicit, bounded funded-profile discovery through the public
Cloud client. State retains exact profiles; reopening applies changed availability.
Removed profiles remain for read-only recovery but cannot be newly selected.
History retains prepared input; the globally scoped Control call ID determines
one Cloud operation. Ledger alone resolves `periodId: "current"` once. Key rotation
does not change account/enrollment/profile identity; every request rechecks common
Secrets custody. Recovery never submits inference. Keep original supplier bytes
as ordered observations, separate from finite text continuation. Shared Chat
chronology lives in adapters/models/chat.ts, not another component's internals.
Read components/cloud/README.md and the pinned Cloud discovery/binding research.
The isolated process-loss witness is tests/cloud-generation-recovery.test.ts.
Practical quota bounds, live packaged consumption and hosted production remain
separate gates; this change is not a public deployment or new Windows acceptance.

Universal account direction (2026-10-06): account registration, sign-in, profile,
plans and allowances belong to the built-in RN/Expo application shared by desktop,
web and mobile. They must not require installing a Cloud component or opening a
separate account website. `composition/cloud-account.ts` owns the machine-bound
connection; common State and Secrets retain affinity and credentials. Cloud keeps
supplier keys, commercial admission and settlement. Preserve exact connection,
enrollment and model identities when migrating a previous installation. The
shared screen is `clients/app/src/components/cloud-account.tsx`; platform modules
own only genuinely different payment/custody/transport primitives. Read
`composition/CLOUD_ACCOUNT.md` and the private universal-account research for
implemented scope and acceptance limits. A shared mobile build is not proof of
independent mobile authentication or storefront payment acceptance.

Account UX follow-up (2026-10-06): the final taskbar control is a round account
avatar, with Settings and explicit account/sign-out actions in its quick dialog.
Account is a shared destination; Workspace owns one observation for the avatar
and page. Keep the legacy strawberry asset and welcome headline while retaining
the current machine State/Secrets and Cloud session owners. Email signup,
verification instructions, reset requests and login have separate presentation
steps. Google/Apple controls remain explicitly unavailable until server provider
configuration and the platform return transport are implemented and verified.
The account channel's transient feedback is separate from its connection phase;
an in-flight fresh login must not replace the form with saved-connection recovery.
Logout uncertainty stays recoverable and cannot delete local history or drafts.
Read docs/ACCOUNT_UX_RESEARCH_2026_10_06.md and the UX architecture follow-up before
extending these paths. A controlled HTTP peer is not real-provider authentication
or proof of inbox delivery.

Account mail settings (2026-10-06): an issued mailbox belongs to the account;
machines receive explicit Read/Send access and agents retain ordinary machine
grants. Read docs/MAIL.md and docs/MAIL_UI_RESEARCH_2026_10_06.md before extending
the shared Account → Email screen. The existing account channel uses the public
Cloud metadata codec, State for one exact pending mutation, and Secrets for
session custody. Refresh never writes; resume retains the original identity and
revision; dismissal cannot undo an already accepted Cloud effect. Keep drafts
separate from server observations and require review after a conflicting change.
Platform checkboxes own actual keyboard/checked semantics; no second session,
grant or mail execution manager is introduced. Reserved addresses explicitly
report delivery not connected. The packaged controlled peer and database tests
do not prove real mail delivery or perform legacy receiving-domain cutover.

Account mail execution (2026-10-06): `berry/account-mail@1` supplies ordinary
MailResources through the existing account enrollment credential collaborator.
Its Tool is installation-relative (`cloud-mail.mail` in the default assembly).
Mail's provider-facing function label is separately qualified for model API
grammar; it does not replace the original binding identity or grant address.
Cloud owns account correspondence and its shared provider dispatch journal;
the machine retains per-consumer cursors and input admission through existing
Mail, State, Endpoint and History. Installation, Cloud read/send permissions and
agent grants remain separate. Changed discovery is applied on machine reopening;
revocation is enforced by Cloud before new use. Never resend an uncertain letter.
The first profile is bounded plaintext, with incoming attachment metadata but no
attachment bytes. Read `docs/MAIL.md` and the private Cloud mailbox contract;
provider keys and human sessions must not enter this component or the renderer.

Mail boundary follow-up (2026-10-06): read docs/MAIL.md and its boundary study.
Sender/inbox interfaces revision 2 describe per-resource limits, routing and
identifiers through the existing scoped addresses action. Resend revision 3
requires a selected webhook event source for authenticated envelope receiving;
without it only sending is offered. Never use To/Bcc/received_for as recipient
authority or reinterpret earlier message-ID cursors as event IDs. Account Mail
revision 2 keeps the public Cloud boundary. Apply ordinary component updates;
do not alias old bindings, rewrite History or silently widen grants. Cloud's
shared ResendClient owns transport only; machine admission and Cloud mailbox,
quota and dispatch owners remain separate.

Cloud project boundary (2026-10-04): Berry Cloud lives in the private `cloud/`
submodule, backed by `turing-machines/berry-cloud`. Use the product name Berry
Cloud and the repository name berry-cloud without generational suffixes or a
two-project narrative. Support hosted machines and local machines using paid
cloud resources, initially for the United States and Europe. The pinned
`berry/cloud/` checkout remains read-only; both paths refer to the same repository
at their respective revisions. Do not import reference code into Cloud runtime
or build paths. Keep private research and economics inside the private submodule.
The cloud foundation now includes internal PostgreSQL account/enrollment,
shared resource reservations and settlement, and concurrent fleet placement.
Desktop signup must create a local enrollment without hosted compute or disk;
local and hosted machines consume the same account budget. Public signup,
payments, provider dispatch and real hosted process/storage enforcement remain
integration work, not a deployed service. See `cloud/docs/FOUNDATION.md` and run
the submodule's own checks. Machine execution, State, History, Control, Services,
Schedules, component management and bundle installation retain their owners.

Secrets architecture and settings (2026-10-04): the user requires machine-wide
custody with replaceable vendor storage components, Berry Vault by default. Keep
the common secret reference/admission contract separate from the concrete storage
owner. General, Components and Secrets are the Settings tab order. Secrets is the
single management destination; a component may still configure a credential via
the same custody operation and retain only its reference. Do not duplicate vaults,
credential mutation routes or component-private secret lists. The implemented
`secrets` resource replaces credential administration through `components`.
`machine/secrets.ts` owns immutable State references and scoped resolution;
selected `secret-store-v1` components own values, grants and atomic revisions.
Berry Vault owns the local implementation. Contextual fields reuse the Secrets
editor; raw values never enter component settings. Desktop wraps its master key
through safeStorage; headless key-file mode has distinct guarantees. Preserve
existing references, bindings and one-time import/removal semantics. Import
collisions fail explicitly and unreadable custody leaves recovery settings open.
There is no offline CLI writer or process-worker vault reconstruction. See
docs/SECRETS.md and its audit for the implemented contract and measured evidence.
The isolated browser and packaged Windows journeys passed. The verified build was
delivered to `C:\Berry`, retaining machine identity, generation and credential
metadata while migrating the master key to OS protection. These controlled
journeys do not establish commercial vault integration or live provider quality.

Secret naming (2026-10-04): new automatic imports use package-declared environment
names such as OPENROUTER_API_KEY, with an uppercase suffix for named component
instances. Do not restore the generated imported.* convention. A Secrets entry
has an immutable reference id, a user-facing name and a distinct provider item.
The name lives on the existing State reference record. Bounded migration changes
only proven auto-import names, preserving encrypted custody, selected settings
and accepted references. Replacement/removal use id; create/bind use name. Do not
add alternate name-resolution aliases or reimport a consumed environment value
because its proposed name changed. Custom names and vendor item identifiers
remain valid; uppercase is a default convention, not a universal vendor grammar.

Declarative machine configuration (2026-10-04): assemblies use one flat `packages`
list for components and behavioral bundles. `assemblies/packages.yaml` advertises
trusted distribution releases; `assemblies/assistant.yaml` is the default new-machine
configuration. Concrete descriptors own schema/defaults. `config` stores only
overrides; utils/object.ts owns recursive object merge, with array/scalar/null
replacement. `capabilities` names callable declarations, never component membership.
Do not restore vendor imports or implicit package selection in common construction,
the former `components`/`installations` YAML fields, or host mail/browser/MCP settings.
Managed opening pins its initial compiled source; component initialization runs
once and resumes interruptions. New distribution defaults cannot add packages to
an existing machine. The `configuration` resource projects current selections
from ComponentManager and Installations and delegates CAS changes to those owners;
it has no duplicate mutable store. Acquired code retains explicit trust.
An absent external Tool may retain its exact accepted callable as a refusal binding,
keeping available work usable with a warning. That binding has no recovery method:
unknown effects and reservations persist. Changed implementations are never
substituted; other missing execution dependencies can still prevent exact rebinding.
See tests/machine-configuration.test.ts, tests/partial-agent.test.ts and the isolated
Windows evals/scenarios/machine-configuration.ts witness.

UI catalog reproducibility (2026-10-04): Tailwind auto-discovery made the same
renderer schema/client/stream produce different CSS in a checkout and a source
snapshot. Because the exact artifact version appears in show_ui and content
guides, that changed accepted agent dependencies. clients/ui-kit/style.css now
disables implicit discovery and explicitly selects client.jsx and the installed
shadcn implementation. tests/ui-catalog-build.test.ts builds clean/noisy directories
and compares all catalog/client/stream/style bytes. Do not restore ambient source
scanning. Actual renderer changes still require explicit acceptance; do not erase
version checks or silently redirect historical instances. The two selected agents
on the delivery machine were prepared again from their exact retained source and
unchanged grants, then selected through ordinary CAS after inspecting all external
Tool differences. Only show_ui and derived content readers changed. Original
preparations and instances remain retained; their states are not migrated to a new
renderer contract by this selection.

Component change review (2026-10-04): Components administration supports a
non-mutating dryRun using the existing schema/dependency planner. Reviewed
selection checks component/application collection versions in State's existing
History transaction; it has no separate revision or review store. Impact includes
transitive consumers and conservatively affected preparations. This is not code
execution or provider compatibility certification. Agents offers explicit
re-preparation of retained source with unchanged grants, followed by ordinary
CAS selection; original instances and outcomes stay on their accepted bindings.
The SQLite failure/recovery witness is `tests/component-recovery.test.ts`.
The provider audit in `docs/PROVIDER_INTEGRATION_AUDIT_2026_10_04.md` distinguishes
component extensibility from provider-owned model discovery, account/route pinning, durable
media jobs and commercial access. Cloud owns commercial settlement; do not create
a second wallet in components or claim that local usage estimates guarantee a
customer spending cap. BYOK never implicitly authorizes company-paid fallback.

Component management architecture (2026-10-04): the user requires one component
entity, meaningful family contracts, independently distributable vendor
implementations, package-owned metadata/settings and the complete management
lifecycle for every current component. Berry is one vendor of Computer, Sandbox
and Browser; remote implementations are eligible. MCP, API clients, ordinary
code and local stacks are implementation choices. Components extend capabilities;
behavioral bundles run through Control. Read docs/COMPONENTS.md and the current
execution record in docs/MODULAR_PLATFORM_RESEARCH_2026_10_04.md. The tracked
components/README.md owns the implemented SDK, execution profiles and boundaries.
Acquired host-module-v1 code requires exact trust and exports the real Component
subclass; it is not sandboxed. Docker sandbox is an installed owner with an exact
optional dependency from Local Computer. MCP HTTP needs no process executor.
Production setup imports credentials once into SecretVault, with non-secret State
markers; removal cannot reimport the old environment key. Pending default apps
have a separate assembly observation. Do not present old test counts or an
unverified desktop build as completed acceptance. Preserve the existing machine's data and accepted
bindings while migrating recognized installation records through State.


Component ownership (2026-10-04): `machine/components.ts` owns installed component
selections through versioned State. `Component` and `ComponentScope` own object
activation and reverse cleanup, including partial initialization. Concrete OOP
owners live in `components/`; their provider clients and protocol implementations
stay with them. Host assembly constructs selected owners after reopening State;
changed defaults cannot replace saved configuration or resurrect removals.
Settings apply on host reopen. Shipped and acquired packages support named
instances, subject to actual contributed-identity conflicts, and retained programs through
existing Services. Installation grants nothing. Machine foundation modules and
agent bundles remain separate owners. Mail has a provider interface with optional
sender/inbox capabilities; Resend-specific scanning stays inside Resend. Optional
views declare owned resources and supported client profiles without making UI a
runtime dependency. See [component ownership](components/README.md),
[the contract](docs/COMPONENTS.md), and the isolated `components` Windows journey.
The local model server uses the common package path; Parakeet stays inside its
separate Python service. Process packages select provisioned runtimes; container
packages pin OCI artifacts containing runtime and weights. The Container driver
can acquire a missing repository digest, records an exact daemon object ID before
start, and never adopts names or replays uncertain starts. Services remains the
only intent owner. This is a local Linux Docker contract, not remote scheduling
or proof of recognition quality. Computer sandbox policy cannot be bypassed.

Public component contracts (2026-10-04): `components/contracts.ts`, `host.ts` and
`profile.ts` expose distinct contribution and trusted construction interfaces.
`machine/models/provider.ts` and `machine/service-driver.ts` own their specialized
contracts. BindingContext supplies scoped State, Content and admitted inputs,
never Machine or raw History; components cannot import composition. This boundary
does not sandbox trusted host code. Independent classes register through
HostComponents types or the explicitly trusted host-module-v1 profile. Declarative
packages select supported transcription or MCP HTTP profiles and service drivers. Validate contributions before
publication and release rejected owners without disabling independent peers.
The host validates optional view ownership, while clients decide renderer support.
`ComponentSnapshot` distinguishes selected, applied and observed identities;
binding ready never proves service/model readiness or task quality.

Machine authorization (2026-10-04): `machine/permissions.ts` stores the explicit
host ceiling in versioned State. Distribution permissions initialize only its
absence. Superseded 2026-10-17 by user decision: the ceiling follows the
installed app as its bundled agents do. A permission a newer distribution
declares joins it at opening; one the person removed stays removed
(`machine.permissions/declared` keeps the declaration last followed). Extended
2026-10-18 by user decision: one three-way rule (`machine/follow.ts`) for the
ceiling, host capabilities, declared components and agents; what the app no
longer declares also leaves, while the person's and host's changes stay. Settings Agent access edits that ceiling with CAS; the next opening
captures it for new preparation and delegation. Installation grants nothing,
and revocation does not rewrite accepted grants. Removal leaves original evidence
and refuses unavailable bindings. The class, independent-provider, second-agent,
reopening, revocation and removal witnesses live in the component contract tests.
Direct active host Steps retain the existing pre-dispatch startup check when an
explicit ceiling change is incompatible. Changed distribution defaults alone do
not revoke saved authority. The final common check passed 1,092 tests with five
skips; real Docker and the CPU ASR package were verified separately. Full Windows
x64 build completed (manifest identity
`652b885970fa60c5d56a47dc47721ac07f86ceefb84b5b36edc2b7016cfe8ab5`).
The user identified the installed Windows machine as a test machine and requested
direct delivery without rollback copies. This distribution is now installed at
`C:\Berry`; both Desktop and Start menu shortcuts select it. The client and backend
started, retained the machine identity and published `components-v1` with eight
ready bindings. This readiness observation is not full desktop acceptance:
Defender quarantined the unchanged evaluator Job Object supervisor, so the
isolated Windows UI gate remains unpassed. Do not bypass Defender. Do not create
deployment backups unless requested; remove obsolete saved distributions instead
of accumulating copies. This direction does not request deleting machine data.

Bundle, composition and component boundaries (2026-10-03): the user corrected
the architecture vocabulary explicitly. An agent is delivered and installed as
a bundle in the machine; bundles can provide agents, routines and skills.
Composition describes how behavior is assembled within that content and is not
a replacement for the bundle as the installation unit. The machine's Control
Unit governs execution of the installed behavior. Machine components supply
capabilities and access to resources used during that execution. Do not present
an example agent as a composition-level installation or omit the bundle and
Control Unit from the architectural account.

The user rejected overengineering through wrapper proliferation. Do not make
each Tool group or internal service a managed Component subclass merely because
it can be wrapped in a class. Concrete independently managed facilities inherit
Component; internal collaborators remain ordinary objects. In particular,
FileToolsComponent, InstanceToolsComponent and an empty ModelProvidersComponent
are not justified component boundaries. Refactor ownership, not only syntax.

Object-oriented component architecture (2026-10-03): the user explicitly rejected
a factory-function architecture with component behavior spread through central
composition. Use explicit objects, encapsulated ownership and narrow polymorphic
interfaces for managed components and their lifecycles. Concrete Computer and
Browser components own their implementations and configuration. Composition
connects these public objects; it does not implement their private behavior.
Prefer composition of collaborating objects over a speculative inheritance tree.
Value records, serialization and pure operations need not become classes.

Inference terminology (2026-10-03): inference is a model execution operation,
not a component category or a justification for an InferenceComponent class.
The concrete local infrastructure deliverable is a local model server: it owns
model loading, queues, batching and computation. ASR is one capability; Parakeet
is one backend implementation inside that service. A machine-side adapter speaks
the server's public API. Use concrete lifecycle and ownership boundaries rather
than an umbrella inference object. These are Berry design decisions, not claims
about a particular architect's implementation.

Component boundaries and management (2026-10-03): a component is an installable,
managed part of the machine, with a coherent implementation owner, dependencies,
configuration and typed capabilities. Its distributed package and configured
installed instance are distinct. An adapter translates an implementation or
protocol inside that boundary; do not globally rename adapters or spread one
component's private logic through central assembly. An extension is a distribution
term, not a mandatory extra runtime entity. Full management covers acquisition,
installation, activation, observations, update, disablement and removal through
existing owners. Component intent, service observations and accepted execution
history stay separate. Removing an instance does not erase application data,
shared artifacts or borrowed remote services. Bootstrap facilities retain an
explicit host profile.

The ordinary machine starts with installed components, including Computer,
Browser and providers. Audit all existing startup paths, not just ASR: distributed
packages, default installations, user selections and active instances are distinct.
Built-in and later installed capabilities share component management; defaults
initialize a new machine once and cannot resurrect removals or overwrite an
explicit revision. Keep the minimum bootstrap requirements explicit.

Local inference is a separately deployable component that may be installed as a
container or another supported program profile. Its model catalog, loading,
backends such as Parakeet, queues and batching belong inside that service; the
machine adapter knows its public API and supported operations. One connection
may expose many models. Do not encode Parakeet configuration in the generic
component manager or place its server implementation in the client adapter.
Local models/programs come first; video clip production is deferred. Read
[Components](docs/COMPONENTS.md) and the updated
[migration plan](docs/EXTENSION_BACKBONE_AUDIT_2026_10_03.md) before continuing.
Remove superseded paths in the current implementation as consumers migrate;
the protected `berry/` remains read-only. The user authorized refactoring toward
these boundaries, without preserving replaced implementation aliases.

Historical component construction baseline (2026-10-03, superseded by the
2026-10-04 component ownership entry above): this paragraph records the earlier
construction-only implementation, including its former paths and factories.
At that stage, the built-in browser was a component,
not an independently installed component package. The construction foundation
below does not yet deliver the full component manager described above.
`composition/component.ts` owns selected dependency construction and reverse
cleanup. Host owners and per-Machine binding owners have separate scopes;
preflight releases its own scope, and `resources(machine)` requires the exact
owner. Shared host surfaces are borrowed and closed by their component. Factories
remain trusted host code, not a sandbox or a dynamic package installer. Model
providers contribute pure normalization and connection construction; generation
and classification remain the supported operation contracts. `access` in host
configuration creates opt-in named MCP/mail connection views, selected and granted
through ordinary assemblies. Adding an unrelated account preserves a view's
identity; replacing its configuration does not redirect accepted work. Scoped
mail also checks the caller's own recipient grants before provider access.
Aggregate bindings retain their original contracts. See [Assembly](docs/ASSEMBLY.md)
and `tests/components.test.ts`; no new extension installation, media job runtime,
live component replacement or schedule delegation policy is implied.

Legacy capabilities 6–7 completion (2026-10-03): an optional sandbox.workspaceMB
binds the shared workspace to a separately provisioned bounded ext4 filesystem
on Linux. The OS enforces bytes and inodes for all writers; directory scans and
per-file limits are not aggregate quotas. Workspace and Docker admission verify
the original mount; nested mounts are refused, History stays on another filesystem,
and scripts/workspace-volume.py is an explicit administrator operation, never a
Tool or automatic migration. MCP configured servers and dynamically admitted
connections share one adapter and queue. Host mcp.connect policy grants transports
and tool names; connect may only narrow it. Exact catalogs include connection,
configuration and grants, so even identical replacements refuse old receipts.
Dynamic sessions are not automatically restarted or persisted as installation
defaults. Preserve original schemas, credential destinations and uncertain effects.
The Windows witness is evals/scenarios/mcp-connections.ts; Linux ext4 and Docker
enforcement have separate isolated infrastructure tests.

Legacy capabilities 8–11 (2026-10-03): mail is a configured Resend adapter whose
inbound cursor acknowledges the existing Endpoint's stable input admission.
Keep original pending correspondence in retained Content; never replace it after
an uncertain acknowledgement or replay an uncertain send. Polling is an ordinary
scheduled export. Literal reminders use the same Schedules and a State-backed
notification feed; publication, one claimed OS attempt and human observation are
different facts. PTY/ConPTY is a mode of Computer's existing process launch,
presented as a service with one authoritative xterm screen. Human and Tool input
share that handle. Persistent hosts give services and yielded commands a separate
OS owner, a private authenticated endpoint and bounded filtered journals. Recovery
authenticates the original owner and binding; no PID-based adoption, command
relaunch or stdin replay is allowed. Loss of the owner leaves uncertainty and
retained observations. Machine Services owns intent; process journals own only
host observations, and are neither History nor portable checkpoints. Preserve
the configured sandbox and secret boundary when adding process modes. The
controlled Windows witness is evals/scenarios/host-capabilities.ts; it does not
prove live agent quality, real email delivery or that an OS toast was seen.

Builder trajectory repair (2026-10-02): review replanning checks available current
change dependencies, not unbuilt future components. Completed implementation
subjects and independent acceptance are distinct; unchanged ready stages must
not rerun after review repair. Owned-child inspection retains full non-inference
Tool evidence, using the same media projection and evidence flag as prepared
invocations. Invalid observer citations retain actual calls for correction.
Runtime review material describes each prepared root once; source review stays
complete. Verifiers can test owned service lifecycle and report validated live
replacement identities, invalidating stale runtime acceptance. Mixed human/model
document edits share application history and preservation semantics. A fresh
isolated test on a changed revision is not a replay of an uncertain effect;
checker repairs must retain full semantic assertions. See the tracked
[DeepSeek audit](evals/scenarios/presentations/deepseek-flow-audit.md).

Evaluation model choice (2026-10-02): the user replaced expensive Opus evaluation
generation with DeepSeek V4.1 Flash, retaining Jev classification and image input.
The focused Agent Builder assembly selects its request/stream connections. Full
desktop trials must pin the same generation catalog in an isolated distribution;
changing only the focused assembly does not change desktop startup. The ordinary
assistant default remains Luna. GPT-6 Sol (not 6.1) is also available through
OpenRouter request/stream catalog entries, with dated prompt-length pricing and
auto/none Tool choice; no unmeasured allowed_tools capability is implied.

Content refusal and output grammar repair (2026-10-02): History owns the
distinction between a rejected incomplete content closure and uncertain storage
IO. Control must not close the machine for the former. Tool results with missing
references use existing unknown/validate_result diagnostics, without replaying
effects. Anthropic output grammars admit only exactly supported constraints;
unsupported schemas remain complete in instructions and local final validation,
including array counts. Direct and OpenRouter routes share that profile. Never
erase constraints or rewrite accepted prepared wire bodies to obtain admission.

Builder component repair (2026-10-02): accepted plans may rename, split or merge
component labels while reusing exact retained roots and complete source/resource
ownership. Report validation cannot block an explicit replan/blocked exit; keep
its unvalidated proposal/receipt without replacing validated candidates. Repeated
invalid mappings, including A/B/A, return to planning under existing budgets.
Observations follow exact scoped roots/services, not a review kind or component
label; reuse never transfers acceptance. Review inputs share current identity
records while retaining full requirements and original evidence. Static array
cardinality uses the common Schema minItems/maxItems constraints and existing
generation-output correction. No app-specific retry or evidence truncation is
introduced. See evals/scenarios/presentations/component-flow-audit.md.

Assembly audit (2026-10-02): host binding construction contains only configured
resources. Installations alone binds application content after reopening History;
existing selections and removal tombstones prevent changed defaults from binding.
The startup input contract comes from the accepted preparation. There is no
assembly export registry or standalone loadAssembly/loadBundle execution path.
SourceCapture in composition/build.ts owns the shared bounded directory/file
capture; the duplicate composition/load.ts is removed. Source-level witnesses and
manifest builds use the same reader. tests/manifest.test.ts reproduces reopening
an accepted/removed application while its changed default requires an unavailable
model. The witness fails under the removed eager-binding path and passes through
ordinary preparation/selection. Unavailable accepted resources stay observable;
opening never replaces them with the latest default.

Context retention (2026-10-02): native model state retains a content trajectory
with head and base cursors. The selected interval is (base, head]; completed
exchanges are immutable and remain in History. Automatic compaction advances
base and retains its summary, source trajectory and recorded summary calls.
Ordinary preparation reads the selected interval; explicit inspection and custom
selection may reopen earlier evidence. Late content results use their admitted
call target, without replaying all omitted turns. Prepared model requests use
exact shared JSON documents, expanded only by the model owner. Control supplies
captured content reads and atomically admits proposed graph values with the Step;
it interprets neither model context nor adapter request bodies. Do not restore
full-context or full-composition snapshots per decision. Historical bytes are
not rewritten. The legacy implementation remains a separate read-only reference.

Bundle manifests (2026-10-02): composition/build.ts owns one manifest capture and
build path for CLI, workspace build_agent and host assemblies. The manifest
directory bounds native source discovery; frontmatter names remain authoritative
and no main.md is required. Optional entry, exports, imports, resources, interfaces
and package describe author intent. Imports select exactly one source manifest,
bundle file or retained root, with optional public export. Machine Tool symbols
come from the supplied build catalog; requirements are derived, never a second
author list. CLI can use connected targets or an explicit offline target catalog.
build_agent accepts a workspace manifest path and optional manifest file version;
the old inline sources API and assembly routines fields are removed. Native
buildComposition remains the captured-content compiler API, not a second parser.
Prepared applications appear in Agents only through selected membership, including
the startup application. The machine's public entry is the published agent ID,
not its execution target ID. Removal hides the launcher immediately but retains
accepted instances. evals/scenarios/preinstalled.ts checks the packaged Windows
path in an isolated profile without inference.
Assemblies declare installations by stable local ID and manifest path; entry
selects an installation's declared launcher or a host Step, and startup requests
execution separately. The default desktop assembly supplies Assistant and Agent
Builder as ordinary selected preparations. Defaults initialize only absent
selections; removals and user-selected revisions survive reopening. Changes to
default sources do not silently replace accepted user selections. Runtime
bundles, exact preparation, authority, instances and user state retain their
existing owners. Manifest loading never downloads or executes dependencies.

Language boundary audit (2026-10-02): native authoring is one implementation
above the machine, not its execution schema. Adapters never import `native/`;
the captured-code compiler contract lives in `machine/code.ts`. A Step binding
may supply a pure `describeState` projection. Control resolves the exact retained
position/Target and delegates opaque state to that implementation; it does not
interpret model context, source syntax or provider continuation. Public model
observations use `machine/models/state.ts`; shared context and UI readers consume
them without importing ModelRoutine. Their original frozen-call scope and UI
authority checks remain mandatory. Missing or changed implementations refuse
inspection; never substitute a latest binding or expose private state as a fallback.
Native syntax guidance belongs in its parser/reference, not generic model or
callable admission. The architecture checker restricts native integration to
explicit host construction/authoring modules and checks common readers
transitively. `tests/language-boundaries.test.ts` exercises a non-native producer,
frozen context, recovery and transferred UI provenance. This does not deliver
another source language or an automatic format-discovery registry. The pure JSON
codec in `machine/memory/json.ts` is shared by host and guest through its closed
factory; adapters do not copy an arbitrary memory function's source or imports.

Content foundation (2026-10-02): selected membership retains a content/package
root independently of executable preparation. Selecting an exact accepted
preparation also pins its capabilities; public selection receipts distinguish
root from preparation. Data-only membership needs no loader and grants nothing.
Historical accepted selections retain their original bytes. Loader.describe owns
entry, resources and interfaces; common UI/HTTP hosting never parses native roots.
Directory discovery recognizes named native frontmatter and does not interpret
ordinary program JavaScript as native code. Local definitions win over unrelated
external catalog names. Opaque imports retain exact content closures; callable
imports still require explicit exports. start_service.program materializes a
retained directory using the existing workspace format, with separate mutable
cwd. Explicit scope: instance on service creation uses admitted caller identity
and the existing instance authority resolver. It adds presentation, never grants
or lifecycle coupling. WorkArea presents these services through ServiceContent.
Author source declarations and host assemblies remain representation above these
mechanisms; neither a main.md filename nor package metadata makes data executable.

Retained-work repair (2026-10-02): code replay transports exact position-local
state, input, calls and deliveries once; completed predecessor outcomes remain in
History instead of consuming every later guest envelope. Inherited pending work
and notifications retain completion/recovery semantics and existing limits.
Builder source acceptance excludes mutable service IDs; runtime acceptance keeps
them. Unchanged rejected source replans before further review, worker handoff
retains its receipt and source-location summary, and review-capacity repair follows
the attributed phase without summarizing evidence. The verifier uses existing
execution discovery and individual network inspection. Playwright screenshots
with filename return file-only output; omit it for inline pixels or read the saved
image before judging it. See the
[retained-work audit](evals/scenarios/presentations/retained-work-audit.md).

Runtime instruction data (2026-10-02): authored model bodies support singular
RFC 9535 paths inside Berry double-brace tags. input is the active argument;
parent traverses caller inputs/calls frozen at child admission; calls refers to
recorded positions, never fuzzy Tool names. Native preparation derives granted
get_context/get_instance_state reads and records them before inference. Control
and History retain their existing owners and know no template syntax. Input and
parent-only text is fixed per invocation; own calls/State refresh only for new
model decisions. Exact retries retain prepared inputs; changed prefixes use
public-exchange replay. No scope/reads declarations, global mutable store, private
Step-state exposure, recursive expansion or silent missing-value fallback exists.
Use existing versioned State for published data created during work. Templates
never reduce required classifier evidence or bypass capacity. Agent Builder's
model-only coordinator and workers use the ordinary get_context reader for their
caller context; there is no private generated carry envelope. Runtime templates
remain available to other compositions. Keep blank lines around block placeholders.
See native/format.ts,
native/template.ts and tests/runtime-templates.test.ts for the executable contract.

Instance State ownership (2026-10-02): `composition/instance.ts` owns the granted
instance identity/read/write Tools independently of UIHost. They authenticate the
active call and resolve its stable root continuation, then reuse State's namespace
and CAS mechanisms. UIHost supplies only a versioned attachment resolver with
its publication/action authority checks. It registers no instance Tools. Existing
UI binding identities, namespaces and source provenance remain unchanged; the
headless own-instance policy is distinct so removing UI authority cannot silently
redirect accepted actions. No new store, dynamic scope API or automatic model
context inheritance was added. Headless nested access, independent roots, SQLite
restart/continuation and UI refusals are covered by controlled tests.

Buffered inference and builder failures (2026-10-02): ordinary routed Luna stream
defaults allow 120 seconds to first data and between meaningful chunks. An exact
body replay completed after a 45-second model-data gap; heartbeats alone still do
not renew the allowance. This is catalog policy through the existing adapter
timeout and native retry owners, not a new retry loop or forced provider switch.
Historical prepared requests keep their exact settings. Failed builder stages
retain admission receipts, outcomes and calls in History, even before any candidate
report exists. The model coordinator recovers these through ordinary inspection;
the former JavaScript-generated call inventory is removed. An empty candidate list
never proves an empty workspace. `evals/scenarios/model-reception.ts` observes one
explicit retained
request without dispatching proposed Tools. See the
[silence audit](evals/scenarios/presentations/silence-flow-audit.md).

Presentation routing repair (2026-10-01): ordinary Luna generation selects the
new routed request/stream catalog connections, with gateway fallback permitted
and latency preferred. Existing pinned OpenAI connections remain unchanged for
accepted histories and the measured allowed_tools capability. Do not broaden
that capability to unverified upstreams. Exact native retries retain their body,
allowance and publication barriers; fallback permission is not a guarantee of a
different upstream. Failed streams retain only allowlisted reported routing
metadata and IDs, never arbitrary provider error bodies. Native content loading
presents another full copy only when the exact loaded value is absent from the
selected exchanges, messages and completion notices. Original history stays
complete; compaction restores held content and grants remain independent.
Builder plans hand off discovery, use stable source obligations revalidated on
candidate changes, and identify who can execute each check. An explicitly
caller-owned host restart is verified externally; internal candidate acceptance
never certifies that restart. The presentation evaluator still performs it.
See [routing and flow audit](evals/scenarios/presentations/routing-flow-audit.md).

Explicit source namespaces (2026-10-01): the user selected declared logical
names, analogous to C# namespaces, rather than names inferred from file paths.
The frontmatter `name` is authoritative for every native source. Use qualified
names for related definitions, such as `patterns.react`, and recommend a matching
layout `patterns/react.md`: the basename matches the final name segment. This is
an authoring convention, not filesystem-based resolution. Moving Markdown source
files without changing their declarations or bodies does not rename definitions.
Use full names across namespaces and local short names within a namespace.
Content references, instruction inclusion, callable connections and configuration
use the common name resolver; directories do not provide additional aliases.
Preserve exact imported aliases and accepted historical bindings. This adopts
explicit namespaces, not C# syntax or a new import mechanism. See
[Native format](docs/NATIVE_FORMAT.md#source-names-and-namespaces).

Agent Builder (2026-10-02): the user explicitly requires model-only development
policy and asked for a from-scratch builder with an architecturally clean
workflow. `bundles/agent-builder` is a native loop of two generators and one
classifier with no JavaScript routine and no coordinating model:
`develop` (builds or repairs the candidate) -> `verify` (independent observation
with one coverage row per explicit requirement) -> `evaluate` (Jev). The
classifier's decision selects the next position through `next`: accepted ->
`install_agent(candidate.selection)`, revise -> `develop`, complete or blocked ->
`conclude`. Correction (2026-10-16): the former observe -> `verify` edge returned
a report to the observer that wrote it without saying what was missing; a live
run looped 15 times on unchanged all-passed rows until the deadline. Only the
observer continues an observation (its report `status: incomplete` routes to
`verify` itself); missing evidence in a completed report returns to the builder
as revise. Page verification (2026-10-16) is one `browser.run_code` script run
whole: a Playwright function of page, replayed in the machine's QuickJS guest
runtime (no host capability, clock or randomness), whose page operations alone
reach the browser on a page of its own. The builder lists its scripts in
`candidate.verification`; the observer reruns them and checks what they omit. The conversation calls `develop({goal})` with
the user's request word for word; the machine then passes goal, candidate and
observation between positions through `next.input`, so no model paraphrases
them. `install_agent` is offered to no model. Do not reintroduce JavaScript
routing, a coordinator model, plan validation or coded delivery steps.

This structure guarantees that an accepted classification of machine-passed data
preceded every installation and that the installed selection is the builder's
proposal unchanged. It does not guarantee the candidate's quality, the observer's
coverage, the classifier's judgment or convergence: the loop is bounded only by
the shared call, step and deadline limits. Do not claim more, and do not use
scripted model choices as proof of policy quality. The delivered result is an
installation receipt; `conclude` reports endings that install nothing. A failed
or done:false result is ended work that the conversation must not restart for
the same input without new direction.

Builder scope (2026-10-02): the user stated that Agent Builder builds workflows,
not only agents: an agent is one composition among them. Its instructions name
agents, workflows, libraries and applications, and every repair must hold for
any workflow a user may request, never for one evaluation scenario. The builder
and the observer may create and inspect schedules; a candidate reports its
active `schedules` beside its services. Generated files are checked with a
strict parser of their format, by the builder and by the observer; the shared
environment instructions name the host's parsers. Five applied scenarios in
`evals/scenarios/workflows/` (invoice intake, inbox triage, diff review, contact
cleaning, scheduled digest) judge the installed workflow on inputs the builder
never saw; read their README before adding one.

Trial isolation (2026-10-02): in `/tmp/berry-eval-uiuCVY` the builder's observer
could not restore shared State it had changed, so it opened the trial machine's
SQLite file, probed local ports and read the repository `.env` through `exec`.
Eleven values reached a Tool result, among them `GOOGLE_CLIENT_SECRET` and
`RESEND_WEBHOOK_SECRET`; no provider API key did. Repairs at three layers: the
observer has `set_state` to restore what a real journey changed; one shared
instructions source, `bundles/agent-builder/boundaries.md`, tells both working
positions that reach through a process is not permission and that a missing
Tool is reported, never worked around; and the evaluation harness runs Linux
API trials in mount and PID namespaces (`evals/isolation.ts`, bubblewrap) and
searches retained evidence for host credentials. Instructions are policy, not a
guarantee. The namespaces hide the host from a trial; they are not a sandbox of
the `exec` Tool itself, which still runs host processes with the user's rights
on a real machine and in Windows desktop trials. Do not describe `exec` as
confined.

Long-horizon work (2026-10-03): the user ran a product-sized goal overnight on
the personal machine and demanded a product that works for hours, days, weeks
and months. The trace: 1,024 calls in 78 minutes, six revise rounds, the shared
allowance exhausted, the conversation itself failed, nothing delivered though
six candidates existed, 68.7 million input tokens with 39% cached, a 423,000
token prompt without compaction. Repairs, all generic: a call request may
carry `limits`, making the child the allowance of its own subtree (clamped to
the caller's, recorded as `allowance` on `execution.started`); a native model
position ends an allowance at a checkpoint (final call without tools, then a
structured refusal with its input) and the builder conversation continues the
same candidate under a new allowance; the candidate report carries a `plan`
backlog; builder and observer publish progress lines through forwarded output
ports and a transfer publishes only text; presentations of loaded content are
retained with their turn so request prefixes stay cacheable; the per-turn budget
message is compact and names an unchanged observation; the host compaction
policy caps input at 160,000 tokens; `start_service` probes a declared URL and
reports `ready`; `inspect_agent` shows the sources of an unprepared content
root; `develop` has the complete browser Tool set; the workspace has a recorded
`delete_path` and the builder lays the workspace out by deliverable
(`<name>/program`, `<name>/data`, `<name>/probe-<n>`, deleted after use) while
the observer fails leftovers; a portable replay lifts recorded media behind
the exchange text instead of failing preparation; `get_instance_context` reports the
prepared root of the instance's installation; and the builder exports
`continue_development`, a scheduled occurrence that continues the work record
kept in shared State so that development runs unattended for days. Do not
restore a shared allowance for the builder's loop or an ephemeral per-request
presentation. See [Tools](docs/TOOLS.md), [Context](docs/CONTEXT.md) and the
builder README.

Continuation at the position (2026-10-03): a live long-horizon trial restarted
`develop` at every checkpoint and never let `verify` finish, and a chain whose
observer transferred to the classifier with no call left failed as an invalid
transition. Now a checkpoint is one contract for every program: a native
generation or classification position that cannot infer ends `failed` with
`reason`, `position` and its exact `input`, and a deadline ends each program
of the closed tree with `{reason, position, input}` as its `deadline` outcome
(Control, not the routine). The builder's continuation is deterministic code
in `bundles/agent-builder`: `resume({call})` and `handoff({call, name, at})`
read the exact checkpoint of the named conversation call through
`get_context` (`$.parent.calls` lists call identities; an index then selects
the recorded result) and `continue_development({key})` reads the State work
record; each invokes the named position with the exact input under its own
allowance. No model copies a candidate, an observation or a goal; the
conversation passes only a call ID. A schedule occurrence may now run for up
to a day. Only a routine whose final answer is text streams to its output
port; a structured position publishes its commentary when a response with
calls completes and never its final value or a rejected attempt at it. A
forwarded port record names its origin in `source`, and the client groups a
connected child's lines into one progress account instead of a bubble each.
DeepSeek responses whose text is leaked DSML markup are refused as text
(`adapters/deepseek/dialect.ts`, primary source: the published encoding
file); every leak so far was the model calling the unoffered `install_agent`,
which the serving route left unparsed. Regenerating such a response ended two
positions after three identical leaks, so the adapter now presents the leak
as a refused call (`markupCall`) beside the calls the route did parse: the
model reads the refusal as a Tool result and continues, and no correction
attempt is spent.
A batch larger than the remaining allowance runs what fits and refuses the
rest in the model's turn instead of ending the position as an invalid
transition; exhausted corrections end a position with its position and input
beside the reason, which `resume` may continue and a schedule never does.
Reasoning exhaustion at 32,768 output tokens was observed once; builder and
observer budgets are 65,536 and 32,768. The `get_context` whole read walks
through code callers to the nearest model context, so a position continued
by `resume` still reads the conversation. A chain continued from `evaluate`
whose decision went back to `develop` failed as "Transfer requires compatible
invocation ports": the invocation had no port. A classifier may now declare
an output port (`input: false`), and `evaluate` and `conclude` declare the
same port as the generators, so every position is a valid start of the chain.
A position whose `next` may name a Tool keeps one call for that transfer:
`evaluate` decided "accepted" with its last call and the chain failed at
`install_agent`. A working position that offers tools does not begin on its
last call: an observer did and reported every requirement unobserved. An exact
user value is a code responsibility of the authored application, extracted
before any inference with the checked `exact_values` example; a delivered
slide agent copied a sentence's period into an exact title. The budget message
itself names the moment to wrap up (ten calls left: start nothing new, close
and clean up, answer), so the positions' closing rules follow a machine signal
rather than a count of their own. The client shows a progress line repeated
verbatim once. The stream byte allowance counts the model's output, not
transport framing: a route sending one token per frame refused a 21,000-token
response at 84,000 characters. Selecting a runnable composition's content root
is refused with the preparation to select instead: a builder installed a
preparation's `compositionRoot` and delivered a selection with no launcher. Long-work evaluation scales the builder's connection
allowances in a generated copy of the bundle (`evals/scenarios/agent-builder/checkpoints.ts`)
and keeps the host limits, which also bound every public invocation of the
delivered workflow: lowering them cut a delivered workflow off at 64 calls.

Interrupted-trial repair (2026-10-03): a WSL restart ended a presentation trial
after 28 minutes; its retained Windows profile was read instead of discarded.
A builder that may not install had no act for "install the finished agent" and
spent twelve turns on substitute calls: the route constrains calls to offered
names, so the intent never surfaced as a refusal. `check_installation`
validates a selection by the rules of `install_agent` and changes nothing
(`Installations.check` shares `#target` with `select`); `develop` settles its
selection with it and `verify` validates the proposal with it. No model is
offered `install_agent`; do not add a coded step for this. `inspect_agent`
lists a retained directory root with file sizes and SHA-256 digests: an
observer asked for a service's program root to compare it with the workspace
and was refused. An export-target prefix is refused with the prepared root.
`env.host.runtime` is `node` when the configured PATH resolves that name to
the host's own executable, otherwise the absolute path: an observer mangled a
150-character path. Process owners: Windows refuses to replace a file another
process holds open, even for reading (reproduced: 5,531 EPERM against 488
replaces under two readers), which ended a healthy service as "unknown" with
a stranded `journal.json.next`. `ownerWrite` waits for the handle within about
1.3 seconds, a failed journal write no longer refuses every later one, a live
owner answers status from what it observes, and a journal that stays
unwritable ends the subject with the reason. A read without a cursor is at the
owner's current cursor; the backend's copy lags an acknowledgement in flight,
which is why start receipts came back without `ready`. A cursor given to a
reader stays readable after the process ends: the owner's journal keeps a page
boundary at each one (`read(after, until)`), where pages cut by size alone
refused a command's own earlier cursor. `check_installation` returns the
checked arguments as `selection`, apart from what an installation would record,
whose `root` is the content root. The conversation shows no call ID, hash or
allowance term, and the client trims progress lines. A `get_context` selection
of several paths returns what exists and names the rest under `unavailable`
with reasons; it fails only when nothing resolves, and an invalid path still
refuses the request: a builder asked for `$.input` and `$.parent.input` in one
read in two consecutive trials and lost both. Runtime templates stay strict.
Builder and observer try each member of a rule the goal states over a set it
enumerates: a delivered intake rejected an invoice without its number after
only a missing tax line had been tried.

Strict model JSON (2026-10-02): `adapters/models/json-text.ts` refuses
model-authored JSON that repeats a member name inside one object, for final
answers, OpenRouter Tool arguments and JSON-encoded Tool values. The platform
parser keeps the last member, which silently reduced an observation of eighteen
rows to one. The refusal names the place and goes through the ordinary
correction feedback. Do not repair or merge such text. Anthropic Tool input is
parsed by the vendor SDK and is not covered. Diagnostics repaired from the same
traces say what was received and what is valid: an unquoted colon in YAML, a
field outside its source kind, a narrowed preparation grant, an unknown export
(with the exports the root has), an execution page beyond its range and an
unsupported schema type. The authoring guide lists the mistakes that most often
failed a first build.

The previous builder (generator coordinator, planner, implementer, verifier,
scoped reviewer and delivery gate) is retained unchanged in
`bundles/agent-builder-old`; no assembly selects it. Authoring knowledge is one
shared library, `bundles/authoring`: the native format guide, application and
composition guides, the pattern catalog and `choose_pattern`. Both builders
import it. Machine repairs from the same work: `install_agent` receipts report
`launcher` (the entry Agents lists, or null for a content-only selection);
`get_context` identifies admitted calls as `{id, target: {id, name}, childId}`;
development Tools explain an address that is no composition root and a missing
program entry lists what its snapshot holds; a lost provider connection keeps
its sanitized transport cause and its three retries wait 5, 10 and 20 seconds
instead of 1, 2 and 4. The builder position has browser Tools to look at its own
interface once; without them it wrote its own headless browser driver over exec.
Evaluator journeys bound each wait and an unsealed desktop session retains the
isolated machine's SQLite files. The presentation development
grader reads the machine's agent list instead of a reported flag. See
[the composition contract](evals/scenarios/agent-builder/README.md) and the
[model-only flow audit](evals/scenarios/presentations/model-only-flow-audit.md).

Builder authoring data: native preparation exposes `env.native.format` from shared
admission inventories, `env.machine.tools` from granted definitions and the model
catalog. These snapshots do not grant authority or rewrite accepted histories.
Checked examples remain in `bundles/authoring/guides/native_examples.md`.
Jev's measured request/question limits share the inference admission boundary.
An indivisible capacity refusal preserves candidate work and full original input.
Embedded UI must permit the actual client origin; HTTP success is not proof of
iframe rendering. Browser actions include a depth-5 automatic snapshot; explicit
full/targeted snapshots and actual pixels remain separate observations. A shallow
automatic observation is not proof about deeper content.

Client observation repair (2026-10-01): shared Api JSON reads permit at most
three transport/502/503/504 attempts under one 30-second allowance and the caller's
original signal. Writes, malformed JSON and permanent refusals are not replayed.
Streaming reconnection keeps its existing cursor and owner. TransportError
exposes method/path and a sanitized transport code while retaining the cause.
HTTP response expiry reports 504 before headers, distinguishing observation
timeout from an uncertain mutation; it never claims accepted work was cancelled.
The presentation journey observes the conversation's direct develop call during
work and retrieves the whole trace only afterward. Desktop evaluation diagnostics
also record API transport failures. The earlier fetch failure's original cause
was not retained, so do not retroactively attribute it to a particular socket or
server deadline.

Opus evaluation (2026-10-01): OpenRouter `anthropic/claude-opus-5.5` has request
and stream catalog connections. The focused Agent Builder assembly uses these
for the user's requested evaluation; classification remains Jev. The shared
assistant assembly keeps its Luna default. Opus declares the catalog's measured
modalities, context/output limits, mandatory reasoning effort choices and dated
rates. Do not infer unsupported tool-choice subsets or bypass shared admission.
Anthropic tool dialect (2026-10-01): Messages and OpenRouter Anthropic routes
reject root schema combinators. The shared Anthropic dialect reversibly wraps
such schemas in one `input` property on the wire. Original business definitions,
optional fields and validation remain unchanged. Exact older accepted plain
wire bodies retain their original decoder; new bodies use the wrapped schema.
Malformed envelopes produce normal tool-argument feedback and never dispatch.
Untyped values and open objects reuse the shared explicit JSON-text codec: live
Opus emitted strings for numeric arguments even with an exhaustive type union.
Declared encoding is decoded once; never infer JSON from an ordinary string.
Builder observation retains start arguments and outcomes, including refusals
before any execution exists, so rejection checks have independent evidence.

Manual presentation trace repair (2026-10-01): OpenRouter's OpenAI strict response
grammar does not accept native oneOf. The adapter lowers finite constant choices
exactly and checks the documented strict profile before emitting response_format.
Unrepresentable grammars retain the original schema in instructions and local
final-value validation, as tool-bearing requests already do. Never make optional
fields required, inject null, replace exclusive alternatives with anyOf, or rewrite
accepted historical requests. Typed invalid_json_schema errors remain visible
without recording arbitrary provider bodies. File edits can group 1–64 ordered
exact replacements under one version and one publication; any failed replacement
leaves the file unchanged. inspect_agent can recover authorized accepted
preparations by exact content/package root with pagination, without new binding,
installation, execution or fuzzy address matching. Keep build and preparation
identities separate; start_agent already composes preparation with invocation.

Client presentations (2026-10-01): a destination identifies an existing machine
generation and instance or an idempotently opened agent entry. Shared codecs and
opening logic live in `clients/shared`; platform capabilities live behind
`clients/app/src/platform/contracts.ts`. Desktop Presentations owns native views,
connection handoff and local geometry, never execution. Independent agent windows
reuse InstanceView/WorkArea and contain no global sidebar. Resources can open an
existing instance independently without changing the development conversation.
Closing a view preserves work and its recoverable draft/delivery identity.
Client observations follow changes, never a timer (correction 2026-10-16: a
polling desktop sent about 15 requests per second while a builder worked and the
runtime read History 74 times per second). Every client observes through the
shared observation stream and port event streams. Held streams use the Api's
stream transport: the desktop relays the local machine's event streams through
its own process (`DesktopMachine.relay`), so parallel windows cannot exhaust a
renderer's six connections per host.
Native links and shortcuts contain no credentials and cannot silently select a
different machine. Windows is the current delivery/testing target; the user
deferred Android and web testing. Other platform adapters are not acceptance
evidence. See `docs/CLIENT_PRESENTATION_ARCHITECTURE.md`.

Context replay correction (2026-10-01): editing a retained prefix, changing loaded
interfaces, or replacing a model resource uses public completed exchanges for
the affected history. Context records that replay choice alongside the original
opaque continuation; later decisions and restoration preserve it. Newly produced
turns may keep their exact native continuation under the new prefix. Adapters
still reject incompatible opaque replay rather than modifying signed/encrypted
reasoning. Responses, tool outcomes and media remain evidence, never new calls.
The native content-loading and conversation tests cover this boundary.

Context policy separation (2026-10-01): host defaults and semantic summary
instructions belong in `composition/context-policy.ts`. `composition/native.ts`
binds the explicit `machine/context/policy.ts` contract for every native load;
direct native APIs require the policy. Machine context mechanisms validate
complete exchanges, derived observation selections and bounded preparation.
Internal configuration receives labeled bounded evidence previews for settings
selection; primary routine input and full-state verifier input stay exact.
Select configuration before planning against the effective model. Summary
fragment preparation includes rolling state and framing, preserves accepted
retries, and records source/call provenance. Prefix repairs have a host allowance
in addition to existing calls/deadlines. Optional get_context result pages keep
the original frozen caller scope and never rerun Tools. Original history and
opaque continuation remain retained. These mechanisms do not prove semantic
quality, provider cache hits, an exact tokenizer or bounded long-run host RAM.
The executable boundary check is `scripts/arch-check.ts`.

Classification input preservation (2026-09-30): the user requires the complete
input without loss. Do not introduce automatic model summaries or partial-state
verdicts to fit a classifier. Catalog limits and adapter measurements remain the
shared admission boundary for every routine. An indivisible oversized input
refuses before inference; retained completed work must not be mistaken for an
unaccepted task or repeated because its independent review failed.

Optional Tool arguments (2026-09-30): OpenRouter generation explicitly emits
`strict: false` for function definitions. An OpenAI Responses upstream can make
omitted strict-mode arguments required, even when Berry's original schema keeps
them optional. Preserve that original schema and accepted historical wire bodies;
do not translate empty replacement versions into permission to overwrite files.
Routine configuration stays in internal recorded preparation. Business fields
named `with` or `_config` remain ordinary data and cannot alter model settings.

Desktop screenshot limit (2026-09-30): Electron 44 native guest captures can hang
when the view or its owner is hidden/minimized. BrowserHost refuses these captures
explicitly without changing window visibility or focus; ordinary actions and
snapshots remain available. Visible viewport/element/full-page capture is checked
in the independent Windows witness, including native window pixels. Offscreen
rendering was rejected because it removed the guest from the visible dock.
Reliable hidden native capture remains unresolved; do not call it delivered.

Generation default (2026-09-30): the user selected GPT-6 Luna for generation.
The OpenRouter component's packaged descriptions prefer its stream/request connections;
assistant, Agent Builder and task generation resolve through that catalog.
Classification remains Jev. Luna uses the tested OpenAI route with no fallback,
and declares auto/none/allowed_tools. Dated pricing includes prompt-length tiers
through optional `min_prompt_tokens`; for a quantity/unit/currency the greatest
applicable minimum replaces its base rate. Keep exact accepted historical targets
and explicit selections; do not reset histories when changing the default.

Request configuration (2026-09-30): routine Tools retain their original business
argument schemas. Optional native `configure: {routine, fields}` connects internal
recorded preparation before each generation decision. The policy receives the
current request and declared defaults/catalog; it may return only enabled fields:
`model` selects a permitted generation model, `tools` selects available offered
names, and other fields must be supported model settings such as `effort`.
Omitted fields keep declared defaults, independently on each decision. Tool
selection is a response mask: definitions, schemas and order remain unchanged.
Adapters encode supported masks or refuse before inference; never trim definitions
or silently replace a mask with a prompt instruction. Catalog `tool_choice`
lists supported modes; selection and configuration check them before inference.
Existing connections default to auto/none. OpenRouter GPT-6 Luna request/stream
connections additionally declare allowed_tools, pinned to the tested OpenAI route.
OpenRouter Chat requires the flat Responses spelling of allowed_tools on this
route; the nested OpenAI Chat spelling was ignored. The inspected OpenRouter
Responses endpoint filtered definitions upstream and is not a substitute.
Other undeclared subsets and Anthropic Messages subsets remain unsupported.
Native execution checks the accepted mask before dispatching any proposed tools.
Selection preserves dependencies and async/output connections; it never changes
ports, instructions, input/output contracts, next, authority or execution limits.
Control retains its existing calls and Steps; no binding-reconfiguration protocol,
public `{input, with}` envelope, code configuration argument or `next.with` exists.
Retries and recovery retain accepted configuration; new decisions can choose
again. Only a changed model resource requests portable public-exchange replay;
changing effort, other settings or the mask preserves earlier native continuation.
Original opaque continuations remain exact in History. Stable Berry encoding does
not guarantee a provider cache hit; tool choice and effort can invalidate parts
of provider caches. Observe reported usage for each concrete route.
The mechanism is optional; shipped agents keep defaults until explicitly wired.
See [Compositions](docs/COMPOSITIONS.md#request-configuration).

Streaming API retry correction (2026-09-30): OpenRouter may send an API error as
the first SSE event after HTTP 200. Its SDK APIError has name `Error` and carries
the API code separately from HTTP status. Normalize its typed evidence before
sanitization in `components/openrouter/error.ts`; HTTP, JSON and SSE failures use
the same `api_error` contract and native recorded retry policy. Preserve
Retry-After, one attempt allowance, exact requests and prior accepted effects.
No SDK retries, model fallback, deadline renewal or blanket Tool replay.
Cancellation, refusal and terminal evidence retain their no-retry boundary.
Visible text no longer does (2026-10-15, consumer review): a recognized failure
after shown text retries the same request within the call, exactly like an
interrupted inference; the shown text stays in the transcript and incomplete
Tool proposals never execute. Never infer transient status from arbitrary exception text.
The regression witnesses are `tests/generation-stream.test.ts` and
`tests/model-retry.test.ts`; [Model Catalog](docs/MODEL_CATALOG.md) owns the contract.

OpenRouter routing (2026-09-30): host YAML selects provider preferences under
`extra_body.provider` and stream silence limits under `stream_timeout`. The
adapter owns their protocol schemas; composition materializes them before
catalog validation, environment rendering and binding identity. Explicit catalog
restrictions remain authoritative. Keep `require_parameters: true`; allow
gateway fallback within the selected model and configured filters. Default
unrestricted routes prefer latency; MiniMax retains its Together allowlist.
One injected-clock timeout spans HTTP startup and first model data, then idle
time between meaningful chunks; heartbeat/role-only frames do not renew it and
local port backpressure is excluded. The shipped stream limits are 30 seconds
each. A timeout goes through the existing API-error/retry policy with the same
publication, refusal, terminal and cancellation barriers. Capture reported router
metadata without claiming the gateway always chooses a different provider.
No hidden SDK retry, model substitution or deadline renewal. See
`tests/openrouter-routing.test.ts` and [Model Catalog](docs/MODEL_CATALOG.md).

Shared tasks (2026-09-30): `bundles/task` is finite callable work for complex
goals, not the former conversation/drafting test. Generators perform work,
classification chooses completion, continuation or blocking, and native `next`
implements the loop under existing machine limits. Simple answers and small
direct operations need no task. The assistant connects task asynchronously.
As of 2026-10-01, Agent Builder owns its separate focused composition and the
task's former developer worker connection is removed. Do not move task policy
into Control or add a private three-attempt limit.
Preserve exact goals, original development input, specialist rejection, recorded
effects and caller-owned clarification. Concurrent tasks have separate progress
but share granted files, browser and State; callers must serialize conflicting
work. [Tasks](docs/TASKS.md) owns the composition contract and witnesses.

Execution communication (2026-09-30): `composition/communication.ts` exposes
granted discovery, bounded inspection, independent configured-export start,
delivery and subscriptions over existing Machine/Control operations. Configured
launch permissions come from the assembly's exact bound exports, not inferred
Tool names or another agent directory. Source provenance and optional correlation
travel beside unchanged port content; adapters retain media while presenting
provenance. A receipt is admission, not consumption, effect or application reply.
`machine/observations.ts` retains bounded registration/cursor records in State;
output and outcome references stay in their original History. Delivery precedes
cursor advancement with a stable dedup ID. Queue pressure preserves the cursor;
cancelled recipients are not restarted and deadlines are never renewed.
The assistant's semantic selector and routing code remain ordinary bundle
routines, separate from deterministic delivery. Explicit destinations bypass
selection, ambiguity asks for clarification, and observation notices never become
new user tasks. Mixed input batches must retain user requests independently of
notices; a trimmed candidate list must disclose its incompleteness. See
[Messaging](docs/MESSAGING.md), the controlled communication tests,
`scripts/communication-eval.ts` for eight native planning agents through the
ordinary HTTP client, and `scripts/semantic-routing-live.ts` for selector quality. These
checks do not establish a distributed protocol or the desktop product gate.

Package delivery (2026-09-30): `machine/package.ts` owns optional immutable
`package-v1` distribution metadata over an ordinary content reference. Bundle
encoding, native composition, exact preparation, selected installation and
running work remain separate. `Installations` retains the package reference in
the accepted preparation; a selected package update keeps its distribution name.
Release labels never resolve dependencies or imply publisher authentication.
Native imports capture exact content closures, including packaged libraries.
`composition/package.ts` converts native bundles and bounded skill ZIP inputs
through one decoder used by CLI pack/admit and the granted import_package Tool.
Foreign instructions remain opaque resources behind ordinary native library
exports/load/read_resource. Import does not execute scripts, download dependencies,
grant permissions or select an installation. Agent Plugins 1.0.0 supports a
skills-only import profile; MCP manifests and client extensions fail explicitly
until their runtime adapters exist. Archives reuse portable workspace path limits
and are never extracted during import. See [Packages](docs/PACKAGES.md).

Launcher projection correction (2026-09-30): public callable exports are not
automatically application entries. The composition loader projects the declared
entry from retained source independently of resource binding. Installations
validates that it names an accepted export; Agents lists that entry for each
selection. Native `entry: null` remains a library. Export invocation, UI action
handlers and retained instances remain available under their existing grants.
This projection never rewrites installation receipts or binding identities;
unavailable entries retain their diagnostic. Explicit standalone interface offers
remain discoverable through the existing UI resource.

Instance presentation correction (2026-09-30): selecting a launched instance
must resolve its declared interfaces from the exact retained binding, regardless
of launcher membership or whether it originated in CLI/API, Agents, or
`start_agent(open:true)`. `WorkArea` owns the common header, right-aligned actions,
main region and responsive auxiliary dock using the existing splitter and width
preference. `InstanceView` keeps Conversation in the main region and opens a
declared interface in that dock; UI-only instances use the main region. Activity,
Browser and attachments reuse the same dock. Narrow layouts show its contents
over the main region while retaining the conversation draft. Services and
standalone interfaces reuse the same frame, with only their applicable actions.
Declared applications fill the available viewport; the frame owns closing and
the embedded document owns scrolling. Historical UI retains intrinsic document
height and explicit opening over the same Surface mount/outbox mechanism.
Keep DOM iframe hit testing enabled during splitter gestures; pointer capture
already owns the drag. Native browser guests retain their own visibility rule.
The isolated Windows Electron instance witness covers wheel input before/after
repeated dragging and panel switching, without taking user focus.
The title appears once in the common header, never again above a docked interface.
Do not restore separate chat/graphical headers or a view-mode button row. Multiple
offers remain an explicit choice inside the interface region. `OfferView` uses the existing UI launch/mount
contract for both standalone offers and instance views. Do not add a development
UI registry, a second execution owner, or an inferred attachment: `scope: instance`
still exclusively declares instance authority. Historical message publications
remain inert; opening a declared application view is not replaying chat output.

External authoring (2026-09-30): the running host is the only owner of its history
and execution. CLI and desktop share `clients/shared/api.ts`; build is local native
compilation, while admit/prepare/invoke/observe use ordinary owner HTTP operations.
`Machine.prepare` binds exact resources and grants without selecting installed
membership; `Machine.invoke` starts an exact prepared export. The superseded
`install`/`startInstalled` method names and offline CLI execution are removed.
Durable `installation-v1` records and State namespaces remain unchanged.
Assemblies may declare `entry: null`; a machine does not require an agent to
exist. Startup with no entry is rejected. Compilation uses
`composition/build.ts` for filesystem declarations and the existing native
compiler. Invocation receipts, nested calls, recovery, UI and processes keep the
same owners. Retries reuse exact request identity/input; edits create another
immutable root, never hot-rewrite accepted bindings. Selection versions are
opaque journal positions. Only explicit selection installs a revision.
The repository skill [.agents/skills/berry-agents/SKILL.md](.agents/skills/berry-agents/SKILL.md)
teaches authoring and this common workflow; it grants no additional authority.

Desktop readiness (2026-09-30): startup waits for the owned backend's explicit
ready/failure/exit signal, with cancellation through explicit stop/quit. Do not
kill a healthy restoration after an arbitrary wall-clock startup deadline.
DesktopMachine owns startup state; backend stage events are projected through
trusted preload IPC into the shared client. Show actual stages and elapsed time,
never invented completion percentages. Existing-profile failures show retry and
diagnostic details, not the first-run credential form. Retain the one-writer
checks, shared start promise, encrypted credentials and bounded shutdown.
`test:startup:ui` covers long waits, first setup, failure and retry using the
exported client and a controlled desktop bridge; installed startup is a separate
witness. See [Clients](docs/CLIENTS.md#native-machine-and-tray).

Developer trace repair (2026-09-30): `inspect_agent` scopes invocation evidence by
exact prepared export and retained grants, independently of request-ID transport
spelling; direct-child work inspection stays narrow. Final JSON decoding may
remove one complete JSON fence, then applies the original schema and preserves
exact provider continuation. It must not extract from prose or repair syntax.
Desktop BrowserHost enables guest-local CDP focus emulation at each attachment,
including reconnect, while retaining viewport ownership and never focusing the
user's window. Browser checks for this boundary must not add a second Playwright
observer that silently enables the missing behavior. The independent Windows
witness is `clients/app/scripts/browser-background.mjs`;
[trace audit](docs/DEVELOPER_TRACE_AUDIT_2026-09-30.md) records the repairs and
unresolved provider failures. These checks do not satisfy the desktop product gate.

Machine recovery direction (2026-09-30): a restart must restore the accepted
machine state and continue unfinished work, including nested executions, native
context, port queues and retained output. It must not create replacement roots
or replay accepted effects. Control records `call.recovering` before an exact
bound Tool's optional `recover` hook, reusing the call identity and reservation
under the original grants, deadline and shared call allowance. No hook, uncertain
evidence or failed lookup preserves `unknown`; do not guess an external result.
Finite OpenRouter generation/classification and Anthropic generation report an
interrupted inference through this hook. Native execution then admits a fresh
inference with retained context; partial output stays visible and incomplete Tool
proposals never execute. This does not prove provider cancellation or single
billing. Catalog and binding wrappers must preserve the hook. Host opens retained
resources before driving restored executions. The SQLite SIGKILL witness is
`tests/crash-recovery.test.ts`; it does not establish recovery of arbitrary host
process memory, browser sessions, physical power loss or incompatible upgrades.
Process recovery still follows its driver/restore contract; extending that
contract requires ownership fencing and durable application state, not blind
command replay. Deadlines are not silently renewed. See [Tools](docs/TOOLS.md)
and [History](docs/HISTORY.md) for the delivered guarantees and remaining scope.

Native authoring style (2026-09-30): the user prefers expanded YAML block
mappings and sequences throughout routine frontmatter, including nested schemas,
model selection, connection options and limits. Use two-space indentation. Keep
empty mappings/sequences as `{}`/`[]`; do not turn them into null. Flow/JSON
representations remain accepted syntax, but shipped and newly authored routines
and full authoring examples should use the block style. This is presentation,
not a new language restriction or a change to JavaScript and protocol JSON.

Native standards audit (2026-09-30): [Native format](docs/NATIVE_FORMAT.md) owns
the syntax inventory and supported profiles. Frontmatter uses strict YAML 1.2;
schemas use a declared JSON Schema subset; singular selections follow RFC 9535;
code bodies use ECMAScript 2023 modules. Do not claim full schema/Markdown/template
standard support. Berry connection, environment and execution semantics remain
explicit native contracts. Authored content references use the local YAML tag
`!ref source_name`. One compiler-owned pass captures and substitutes addresses in
schema literals and next.input expressions. No runtime tags or object-key magic:
`const: {$ref: name}` is literal JSON data. Compiled memory edges still use the
existing `{$ref: "sha256:..."}` memory contract. Revalidate linked definitions
before emitting a bundle; aliases must not create duplicate enum values.

Native path syntax (2026-09-30): `next.select`, `next.input` and nested value
selections use absolute JSONPath per RFC 9535, e.g. `$.output.decision`, `$.input`,
`$.output.items[-1]`. The shared pure `utils/json-path.ts` uses the pinned RFC
parser and accepts only singular name/index queries. Missing selection fails;
null remains data. Wildcards, filters, unions, slices and descendants are refused
at build time. Slash-path aliases are removed; retained history is not rewritten.
The `$` root belongs to the value syntax; the `select` field has no `$` prefix.
Control receives values and bound targets, never JSONPath. External UI protocol
pointers keep their own standards and are outside this native-format change.

Classification output (2026-09-30): native model routines declare one `output`
schema. The superseded `questions` frontmatter and implicit answer-envelope output
are removed. `machine/models/classification-output.ts` derives classification
questions and reconstructs the declared JSON value; raw answers and distributions
remain in recorded model calls. This pure mapping is independent of native syntax,
provider transport and Control. Supported output is finite enum, const, oneOf of
exact constants, boolean choice, described probability [0,1], and closed required
objects of these. No implicit threshold or score rounding. Unrepresentable schemas
fail before dispatch. Native compilation resolves content references inside
input/output const and enum values for every implementation, capturing the exact
closure. Gen UI returns `{from: address}` and uses `next: load` without a repeated
choice table. Ordinary next.input remains for actual data transformations. Old user
histories are never reset or rewritten.

Native boundary audit (2026-09-30): source-language implementation lives in
`native/` (formerly `routines/`, removed without aliases). It owns definitions,
frontmatter, source linking, connection expressions, binding and model/code
execution. `machine/control/` owns the generic Step/Call/transfer/port guarantees;
`invoke` shares one recorded single-call implementation between native lowering
and UI Tool actions. `machine/content-resources.ts` owns language-independent URI/MIME
content and read_resource; `server/files.ts` maps it to HTTP paths. Native build
checks resource presence, never renderer-specific HTML. Development/get_context
Tools and runtime UI action binding belong to `composition/`, not the compiler.
Architecture checks reject native imports of the live Machine and control/history
owners. Do not move native syntax into Control or promote policies into new atoms.

Connections (2026-09-30): output from any routine may select declared values or
call targets. Native `next.input` supports typed object/array construction,
singular JSONPath, $literal, !ref and select/cases. The compiler captures source
references in the immutable closure; a selected value never executes itself.
`next` may name an ordinary granted Tool, lowered to a recorded Call through a
Step, with the same grants, budget and recovery. A composed reader must return
an exact known read on every successful terminal path; only that checked bound
identity can retain a result in its model caller's context. Lookalike results,
failed/unknown reads and admission receipts never activate content. Gen UI is
one ordinary use; document selection uses the same mechanism. Tool connection
options own async/output flags, e.g. tools:[child: {async: true, output: true}].
Top-level forward is removed. Loading a definition never executes it or adds
authority. Existing retained histories are not rewritten or reset.

UI delivery correction (2026-09-30): `show_ui` is the single generated UI
entrypoint: `{format,document,title,fallback,actions?,previous?}`. It validates,
retains and emits one document through an explicitly connected output port.
It returns the exact retained source, not proof of rendering. `publish_ui` and
reference-only show arguments have been removed, with no aliases. Retention is
an internal machine guarantee, not an agent-authored publication workflow.
`update_ui` uses the same format/document contract under delegated authority;
`unpublish_ui` deactivates a revision without erasing history or accepted work.
`request_user_input` emits its native controls directly. Explicitly forward the
Tools; no second show call is needed. The development coordinator passes accepted
report `ui` documents through this same entrypoint after review.
Preauthored application offers and MCP Apps retain their existing resource/host
contracts. UI format and delivery do not establish additional authority. This
implements Tool-result delivery, not direct model-final JSON admission or live
patch streaming. [UI publication](docs/UI_PRESENTATION.md) owns the contract.

Installed UI catalogs (2026-09-30): UI libraries are host-installed renderer
content, independent of agents and placement. `UIRenderer` may publish catalog
descriptors; `show_ui` exposes their exact immutable graph through ordinary
`load`. Tool `content` is documentation under the existing Tool grant. Host
composition admits its closure before execution and native binding captures it;
reading never installs code or expands permissions. A2UI registers explicit
schema/validation/rendering profiles. The normal host also ships 36 pinned
json-render/shadcn components from `clients/ui-kit`, built as local JS/CSS with
schemas derived from their definitions. Keep these frontend dependencies outside
the machine runtime. Publications pin the renderer version; mixed/missing/changed
artifacts fail. Events use existing source-bound actions and outboxes; local
editing, drafts and domain records remain distinct. Do not invent a second
scheduler, chat registry or model call for component rendering. See the
[catalog adapter](adapters/json-render/README.md) for the finite web profile.

Native terminology clarification (2026-09-30): `RoutineDefinition` is the shared
callable contract for `ModelRoutineDefinition` and `CodeRoutineDefinition`.
`Instructions` is non-callable reusable content; do not call it a routine.
`native/definition.ts` owns these types; parsing/admission remains in `parse.ts`.
`ModelRoutine` in `native/model.ts` implements model execution, not a base class
for all routines. Composition produces `BoundRoutine` bindings for both model
and code implementations. Instructions, definitions, calls and executions remain
distinct. Names alone must not change retained content or accepted bindings.
[Compositions](docs/COMPOSITIONS.md#native-definitions-and-execution) owns this
boundary; keep machine control independent of the native authoring language.

Structured input correction (2026-09-30): a question with answer choices uses
`request_user_input`, which emits host-owned controls and a single
source-bound answer delivered through the existing instance input/continuation.
It needs no authored HTML, build, service or new agent. `machine/ui/input.ts` owns
content/answer semantics; `composition/ui-input.ts` binds the retained publication
and one answer action over existing Surfaces and Control. Generic component actions
remain distinct from answers. The ordinary `gen_ui` composition selects and reads the appropriate
guide; UI recipes remain separate addressed content. Do not restore
HTML as the default for answer controls. Input requests cannot renew their answer
allowance or be revised; new questions get new publications. Reopening never
resubmits an answer. Conversation follows external continuations of its selected
instance without sending its draft. See [UI publication](docs/UI_PRESENTATION.md#structured-user-input-2026-09-30).


UI foundation clarification (2026-09-29): generated UI is a producer independent
of conversation or graphical placement. `machine/ui/` owns retained publications,
action admission, exact-source drafts and receipts over State. State compares
multiple names in one History commit; UI records no longer share one growing
value. Old ledgers stay readable without rewriting them or forgetting dedup IDs.
Composition binds exact granted Tools or prepared handlers under publisher grants. HTML uses
isolated, leased mounts and a client-owned outbox. Closing/expiry never cancels
accepted work; historical UI stays inert until explicit opening. Retry the same
source, ID, input, target and recorded deadline. Never interpret page flags as
trusted approval or route to the selected conversation.
Native offers are optional composition content. An export association alone is
not attachment; `scope: instance` binds an explicitly chosen initial root of that
exact prepared export. Attachment cannot change, and old offers survive selection
changes. `get_instance_context` returns provenance, not authority. Ordinary native
work can use `get_instance_state`/`set_instance_state`; attached UI handlers also
need publisher `access.state: instance`. These Tools select the namespace from
the accepted call, never an argument. Existing shared State and host file grants
keep their broader boundaries; this is not a process sandbox.
`access.input: instance` plus `send_instance_input` explicitly delivers to the
bound initial root's existing continuation chain. Control deduplicates recorded
port inputs across successors; its receipt is delivery, not an agent answer.
`access.publication: document` plus `update_ui` may replace the source document
and labels, preserving recipients, attachment and remaining action allowances.
Only a new owner publication or explicit owner `renew_actions` renews allowances.
The HTML bridge cannot invoke renewal. Drafts use version comparison and remain
separate from work and domain data. Another authorized client may read retained
drafts and discover accepted actions; offline unsent outboxes remain client-owned.
Host-installed `UIRenderer` contracts prepare packaged content without execution
or authority access; non-default renderer versions are pinned in publications.
Build/load validate offer structure/resources; format-specific validation occurs
at publication through the selected renderer. Missing/changed renderers fail
explicitly. The normal host also registers the finite A2UI packaged-forms profile
with catalog `urn:berry:a2ui:forms:1` and pinned official v0.9.1 envelope schemas.
It produces isolated host-authored DOM and uses ordinary exact-bound actions;
it does not imply Basic Catalog or live A2A transport support. The
[A2UI adapter](adapters/a2ui/README.md) owns the profile and limits.
[AG-UI](adapters/ag-ui/README.md) exposes finite public exports through an owner
endpoint: exact full-input retry reuses accepted work; disconnect ends observation.
Client Tools and interrupt resumption are explicitly unsupported in this profile.
[MCP Apps](adapters/mcp-app/README.md) uses the official SDK handshake, packaged
resources, optional separate initial data, isolated origin/CSP and source-bound
native actions over the existing outbox. Initial data is authored content, not
an execution receipt. Protocol data never expands grants. Arbitrary remote MCP
catalogs, native-mobile and the five-success installed-desktop product gate remain
separate integrations/acceptance. [UI publication](docs/UI_PRESENTATION.md) owns the common
publication and authority contract.

Model admission clarification (2026-09-29): requirements apply to every model
operation and interaction, including future live/realtime sessions. Keep common
constraint measurements, scopes, units and structured preparation refusal in
`machine/models/constraints.ts`; operation adapters measure their actual prepared
representation using the selected catalog descriptor. Do not put provider/model
branches or speculative realtime transports in Control. Native generation repairs
eligible completed context before proposing inference; classification may partition
independent named questions with identical full state, never silently split state
or merge partial-state verdicts. Retained observations may have explicit derived
text descriptions; protected goals and exact authored sources stay unchanged.
A planning estimate is not an exact tokenizer or proof of provider acceptance.
The finite request witnesses do not establish realtime lifecycle support. See
[Model admission](docs/MODEL_ADMISSION.md) for the implementation and remaining gate.

Runtime observation clarification (2026-09-29): the user requested machine state
as feedback to model decisions, with SSOT ownership. Control supplies an explicit
snapshot to Steps; Tool owners may expose synchronous `observe(callId)` of their
existing facts without IO or mutation. Native generation records/presents the
snapshot with model/context facts; retries keep the exact old observation and
new decisions receive fresh facts. Hosting projects its existing service records.
Scope follows accepted calls and explicit predecessors under current grants,
never all user resources. Original input, fixed `env.*`, classification evidence
and authority stay separate. Missing observations do not prove termination;
unknown states remain explicit. [Context](docs/CONTEXT.md#runtime-observations-2026-09-29)
owns the implemented boundary; [research](docs/RUNTIME_OBSERVATIONS_REVIEW.md)
records primary sources and the legacy comparison. Live MiniMax process checks
are mechanism witnesses, not the desktop product gate.

Retained work clarification (2026-09-29): returning to work uses the existing
opened root and continuation chain over History. Do not add projects, a second
session registry, automatic forks or replacement instances. Resources discovers
retained instances using bounded first-input previews and activity projected from
accepted events. Opening reads history; explicit input continues only through the
existing Control contract, with unavailable/non-continuable reasons visible.
Closing a view survives client restart and does not stop work. Independent state
and context do not imply filesystem isolation or ownership of detached services.
[Lifecycles](docs/LIFECYCLES.md#finding-and-continuing-retained-work) owns the
contract and tests.

Feed scrolling clarification (2026-09-28): growing conversation, Activity and
service-output feeds share `clients/app/src/scroll.ts`. Follow new content and
layout changes while the reader is at the end; preserve the position after an
upward scroll, and resume following on return to the end. Keep this presentation
policy in one hook, independent of messages, calls and process lifecycles. Static
navigation and forms are not history feeds. The UI witness is
`npm run test:scroll:ui`; native mobile behavior remains separately unverified.

Browser isolation clarification (2026-09-28): an agent's test-page confirmation
belongs to its browser interaction, not the user's main window. Guest dialogs
must remain observable and answerable through ordinary browser Tools without a
native modal stealing the user's focus. Never auto-accept to unblock tests.
Disconnect/cancellation declines pending guest requests; accepted responses are
not replayed. [Browser](docs/BROWSER.md) owns the Electron compatibility boundary
and its Windows witness, including the independent negative check.

Browser downloads (2026-10-01): agent-owned guest downloads never open native
Save As dialogs. BrowserHost translates only the guest CDP download contract to
Electron DownloadItem, with synchronous destination assignment, independent
transfer names, recorded browser-tool observations and cancellation on driver
disconnect. Suggested page filenames cannot select the destination path. The
ordinary Playwright attachment retains the native viewport and enables download
handling; do not restore `noDefaults: true` without an explicit download owner.
The evaluator separately enables `acceptDownloads` for its own application
context. Its observer is not evidence that guest handling works. The independent
Windows witness is `clients/app/scripts/browser-downloads.mjs` (HTTP, blob,
duplicate names and reconnect, no second observer or user focus). This establishes
download behavior, not successful application authoring or the product gate.

Creation and installation clarification (2026-09-28): a built agent may be
started by any authorized agent without being installed in the user environment.
That launch may expose an instance in the sidebar, including for testing.
Preparation binds and records exact resources/grants; installation selects a
prepared revision for continued use. `prepare_agent` performs preparation,
`start_agent` accepts built or prepared roots with optional `open:true`, and
`install_agent` performs explicit version-checked membership changes. No separate
test-agent type, registry or authority path exists. Agents projects configured
exports and selected installations only. Resources observes instances, services
and schedules. Sidebar views may show uninstalled work; closing a view is a
client preference and must not stop work, remove an installation or erase history.
Retain existing v1 binding receipts and exact historical targets without rewriting
user state. [Development](docs/DEVELOPMENT.md) and [Clients](docs/CLIENTS.md) own
the current contracts.

Context management correction (2026-09-28): the user rejected opt-in context
compaction as a requirement placed on each agent author. Working-context capacity
is a machine responsibility and must work for nested generation by default.
`machine/context/compaction.ts` owns descriptor-based planning, semantic evidence
projection and bounded fragments; native execution coordinates recorded calls
through the already selected model. Explicit policies remain overrides, not a
prerequisite. Preserve full history, completed Tool exchanges, grants, budgets,
media modality and recovery; do not introduce hidden provider requests. Summaries
are derived and potentially lossy. A single protected input or classification
evidence set cannot silently become a different task to satisfy a capacity limit.
The full photo-app product gate remains required after this foundation change.

Template direction (2026-09-28): the user requested the reusable template engine
first, with model instructions rendered from explicitly supplied variables; host
platform information is the first later variable source. Keep this operation
independent of platform discovery, model adapters and Control. The requested
architecture and delivered boundary are recorded in [Text templates](docs/TEMPLATES.md),
including the existing source-inclusion syntax collision, strict rendering and
binding/replay boundaries. `utils/template.ts` provides pure namespace-selected
parsing and substitution; native binding supplies explicit fixed values. Host
platform/runtime and workspace come from their existing owners. Dynamic execution
variables remain outside this static integration. Explicit `{{env.machine.models}}`
now renders ModelCatalog descriptors and preference filtered by composition grants
at native binding. The catalog owns that key; it cannot be supplied as an override.
Only referenced values affect identity; accepted historical requests stay exact.
The user clarified that `{{name}}` instruction inclusion and `[[name]]` rendered
references are native language constructs resolved during build, not environment
variables. Keep compilation, environment preparation and text rendering separate;
never resolve a missing source through environment or a missing environment value
through source lookup. Explain this boundary directly without classical analogies.
Native instructions use `env.*`; host processes do not automatically expose
their environment. The loader captures a snapshot and only referenced values
affect native binding identity. Do not re-render accepted historical requests.

The user set these decisions on 2026-09-24:

- Build the new implementation at the repository root, `/home/costa-al/berry`.
  The user deliberately removed the previous root implementation. Preserve those
  deletions; do not restore that code or its tooling without an explicit request.
- User reaffirmed on 2026-10-02: `/home/costa-al/berry/berry/` is the protected
  legacy implementation. It must remain at that path. Do not modify, move or
  delete it without the user's explicit permission. Its configuration, nested
  repositories and runtime state are included in this protection.
- The legacy implementation is a source of examples, behavior, and failure
  history. Its architecture and internal formats are not the contract for the
  new implementation. Do not import it as a dependency or recreate its structure
  by default. Check a reused idea against the new design deliberately.
- The goal is a clean, coherent open-source reference implementation. Hold its
  decomposition, composition, contracts, and documentation to that standard.
- The implementation style is **object-oriented plus procedural**. The user's
  architectural reference is **Tim Sweeney**: exceptional decomposition and
  composition, with a reusable machine beneath its applications.
- Use **Kubernetes platform practices** as design references for declarations,
  lifecycle, reconciliation, ownership, and extension boundaries. Choose the
  mechanisms that serve this machine's requirements.
- A machine is assembled from components, like a classical computer. Models are
  components drawn from a catalog across vendors; tools, channels, and other
  capabilities participate through their own contracts. The machine must not
  be architecturally tied to one model or provider.

Terminology clarified by the user on 2026-09-25: an agent is a complete
behavioral composition, built from Berry routines and tools or supplied through
an external harness. The machine supplies configured resources, ports, and
common execution guarantees beneath them. A routine is the native reusable
unit in the current design. An execution holds running state and may issue many
calls. Invoking a routine creates a child execution; an ordinary tool call need
not. Keep machine configuration separate from agent composition. Native format
support belongs in `native/`; external harness details belong in adapters.

Product framing clarified by the user on 2026-09-25: Berry is a language machine
and meta-harness for creating, installing, and running native and external agents.
The personal assistant is its main agent and can itself be extended with
libraries of routines. Created agents also use the machine's model catalog;
model access is not exclusive to the assistant. People create and install agents
or libraries. Computer, OS, desktop, and Win32 are explanatory analogies, not
product entities or a vocabulary to import. Prefer AI-era terms; borrow older
terms only when no suitable AI term exists. The accepted product frame is
[PRODUCT_FRAME.md](PRODUCT_FRAME.md).

Product extension clarification (2026-09-25): independently working behavior,
such as background reflection, is an agent with its own work and lifecycle.
Routines, models, tools, and skills remain reusable components. A routine or
library may be exposed through a skill that an agent discovers and activates
during execution when needed. Installation, activation, and invocation are
distinct; activation does not expand grants or change already accepted calls.
Use the Agent Skills vocabulary and progressive disclosure as references. DLL
is only the user's analogy for loading capabilities when needed, not a product
entity or a binary linking requirement. These are product requirements; their
runtime contracts and implementation must be established separately.

Foundation and creation clarification (2026-09-26): agents are complete
compositions and may include deterministic code, retained data, graphical
interfaces, and model-directed behavior. Background reflection is one role an
agent can take. Long-lived availability does not imply a recursive or constantly
running agent loop. Keep installed capabilities, bounded executions, conversations,
interfaces, and host resource lifetimes distinct. Build from minimal computation,
data, IO, event, and resource-lifecycle capabilities through existing host
mechanisms; do not rebuild a host OS or make every operation a model call.
[Resources](docs/RESOURCES.md) owns these requirements and scenario checks.

Bundle and development clarification (2026-09-26): build the startup bundle
before loading its declared main agent. Assistant, development, and reflection
behavior belongs in bundles, not Control. Use the same build mechanism for
startup and for an installed development agent that knows the format and lets
the user create, test, install, run, and iterate on agents inside Berry. When it
supports conversation, it uses the shared Conversation UI independently of the
assistant's one continuing chat. A created agent may have its own web UI and use catalog models under its
grants. Source linking, inline instructions, rendered metadata, installation,
and activation requirements are in [Bundles](docs/BUNDLES.md). These are design
requirements, not delivered APIs. User data, history, and credentials remain
separate from built content. Keep existing v1 markers and postpone external
harness integration as previously directed.

Agent interface clarification (2026-09-26): Conversation UI is a general
interaction mode for any agent that supports conversation. It is not a special
development chat or a mechanism owned by the development agent. An agent may
instead provide only a graphical UI, combine graphical and conversational
interfaces, or work without a human-facing UI. Interface support is independent
of the agent's role. The assistant's one-chat policy remains specific to that
agent. [Clients](docs/CLIENTS.md#agent-interfaces-product-direction) owns shared
agent selection and Conversation UI, which use the existing native `conversation`
parameter. Custom graphical interface installation remains a separate contract;
do not present it as implemented by conversation support.

Agent instance clarification (2026-09-26): Agents is the launcher for installed
agents; the sidebar should select launched instances independently of their
interface type. One installed agent must permit independent instances, including
two Claude Code or other external-harness sessions. Do not generalize the personal
assistant's one-chat policy into a machine-wide singleton rule. An instance,
a bounded execution, a conversation, a view, and a host process are distinct;
shared files or other resources require explicit sharing. Opening an existing
instance and creating another are separate actions. The default launcher action
is still a client policy to settle, not a core restriction. These are product
requirements; external harness integration remains deferred.

Instance and Activity clarification (2026-09-27, extended 2026-09-28): test
executions remain inspectable work; `start_agent(open:true)` records an explicit
instance launch without installing it. The sidebar follows startup/open/instance
launch receipts independently of installed membership.
Sidebar lifetime correction (2026-09-28): confirmed stopped, completed and failed
services leave the sidebar automatically; retained observations remain available
in Resources. Instance status is derived from its latest execution and the
binding's continuation capability, independently of interface metadata:
`running`, `idle`, `terminated`, or `unknown` when a finished instance's binding
is unavailable. An input wait is idle only after pending input, calls and results
are consumed. A terminal bounded execution may leave a resumable instance idle;
a finite instance becomes terminated and leaves the sidebar. Execution outcomes
remain separate and unchanged. Control owns the continuation check used by both
observation and resume. Project existing execution/service facts rather than
persisting another lifecycle registry. Detached services retain their own
lifetime; causality does not imply aggregate ownership or cascading stop.
An unconfirmed service termination remains visible as unknown. Closing a view
still changes presentation only. [Lifecycles](docs/LIFECYCLES.md) owns these
implemented distinctions and their limits.
Activity must display nested routine and Tool calls with their recorded parent
identities and live statuses, not only the selected root's immediate calls.
Calls remain in chronological journal acceptance order across all nesting levels;
parent identities determine depth only, never grouping or feed order. Updating
a status must not move the row. This ordering was requested on 2026-09-30.
Keep call labels aligned near the left edge; show nesting with one thin vertical
bar per level, without progressively indenting the text or parent captions.
Both views project the existing journal; neither owns a second execution registry.

Product acceptance clarification (2026-09-28): after the user's repeated desktop
failures, acceptance must follow the complete installed desktop journey with real
MiniMax M3 generation and Jev review, including creation through Conversation UI,
opening the produced web UI, real UI interactions and persistence. The requested
calorie-tracker scenario requires five consecutive successful runs after fixes;
controlled tests and separate browser checks do not substitute for that gate.
The user's corrected goal is a beautiful consumer calorie diary with photo
upload and automatic agent analysis. Verify the actual web UI → authored process
→ native agent/model → durable diary → process → UI chain. A manual calorie
entry form or direct site API bypass does not satisfy this scenario. The shipped
development agent must create and connect the application; the evaluator may
observe receipts but must not author or attach the missing components for it.
Activity must expose input/output accounting and live progress. Distinguish
reported tokens from estimates and silence; never expose private reasoning or
animate a fictitious counter. Selected model constraints must be consulted before
dispatch; context adjustment belongs to the consuming composition, never silent
evidence loss or blind retries of an unchanged oversized request.
Retained application records must survive backend/service restart and changes
of client. Browser storage alone does not satisfy this; [Web runtime](docs/WEB_RUNTIME.md)
owns the origin and durable-data boundary. Preserve observed UI results during
review compression, including when console/screenshot calls follow the last DOM snapshot.

Development UI clarification (2026-09-26): create and revise agents inside the
already running machine through the shared Conversation UI. The developer is
an ordinary exported routine in the startup bundle, with one source of
instructions. Do not introduce CLI-specific prompt wrappers or a second host
for this journey. Build, install, start, and inspect operate on the current
Machine; created conversation exports appear in the common Agents view.

Development acceptance clarification (2026-09-27): the development agent composes
a builder, an independent completion checker, and a bounded JavaScript feedback
loop. The checker evaluates retained artifacts and observed tests against the
user's goal, returning acceptance or concrete unmet criteria. Accepted work ends
without optional rewriting. Feedback goes to the next builder attempt; exhaustion
remains unmet. Keep this policy in the development bundle, with one source of
format instructions. Machine mechanisms supply inspection and schema validation.
The development coordinator returns missing/mismatched artifact observations to
the builder before invoking the semantic checker; a model cannot waive that
check, and invalid reports must not spend a review inference.
Review scope clarification (2026-09-28): judge the current deliverable using exact
retained sources, representative tests and observed runtime behavior. A runtime
window requires recorded starts for every current live deliverable service;
without those receipts preserve the full observation window. Known failures of
earlier construction remain indexed in History, uncertain effects remain explicit,
and current failures and browser results remain evidence. Do not count stopped
prototype configuration as current implementation, silently trim protected input,
or retry an unchanged request after capacity refusal. Full-trajectory audits still
inspect the complete journal, including service-initiated executions.
Review retains all builder attempts, including when a later attempt only corrects
its report. Inspect owned services after their final change: intended-running
services must actually run against reported prepared revisions. A responding URL
cannot certify a different or failed process. Preserve process exit failures even
when their enclosing Tool call completed. These checks stay in the development
composition; the machine continues recording exact operation outcomes.

Product trace correction (2026-09-29): packaging existing authored files must not
require a model to reproduce their bytes. `build_agent` may capture source/resource
paths through the host-injected Workspace reader, with optional expected versions;
inline content remains supported. Keep one compiler/linker and admit only a complete
valid bundle. A resource URI is not a host path, and file reads do not expand
composition grants. Before semantic review, the development coordinator obtains
fresh service evidence through a recorded `inspect_services` call itself; a missing
builder-side read must not spend another artifact revision. This does not waive
failed service, exact revision, IO or browser checks. [Run 28](docs/PRODUCT28_AUDIT.md)
records the failures and verification boundaries.

Conversation output clarification (2026-09-27): once assistant text is shown, it
must remain in the transcript. Text before a Tool call is an assistant message,
not disposable progress. Commit each accepted model response separately; final
answers must not erase earlier commentary. Preserve visible partial output after
stop/failure and across continuation and reopening. Streaming fragments of one
response may consolidate into that response without duplicating it.
Execution outcomes are status, not assistant messages: normal cancellation must
not appear as a persistent error bubble. Show failures concisely in the header and
retain recorded diagnostics in Activity; continuing a chat does not rewrite the
previous outcome.

Final-output boundary (2026-09-29): a routine's output schema constrains its
successful final result, not intermediate Tool calls. OpenRouter tool-bearing
requests render that schema in final-answer instructions and validate completion
locally; wire response_format/response-healing apply only to tool-free text requests.
This common adapter policy replaces the M3-specific exception after DeepSeek
Run30 reproduced empty reports on a strict-schema serving route. Dialects own
argument/text representations, not a second final-output policy. Live model tests
must grant/assert the exact connection under test, including request vs stream.

Run31 boundary correction (2026-09-29): native media and Tool-bearing OpenRouter
requests use final-schema instructions plus local validation; wire schema/healing
is limited to tool-free text. Preserve exact received continuation in History.
A rejected malformed JSON proposal may replay only as a reversible data carrier
paired with its recorded failure; never execute or guess repaired arguments.
`inspect_agent` defaults to derived binary observations across input, call args,
outputs and results; explicit `evidence:false` reads exact records. Artifact
sources and actual inference media remain exact. Model-selection diagnostics
come from permitted catalog descriptors and their mismatch reasons, never an
invented model inventory. [Run31 audit](docs/PRODUCT31_AUDIT.md) records evidence
and the outstanding product gate.

Generation selection update (2026-09-29): the user selected DeepSeek V4.1
Flash for generation, superseding the MiniMax M3 default below. The configured
ID is `deepseek/deepseek-v4.1-flash`; Jev `typesafe/jev-1.13` remains classification.
Preserve explicit model selections and accepted historical bindings. Product
acceptance now verifies DeepSeek generation, Jev review and the same full desktop
photo/process/native-agent/persistence journey; changing the model does not waive
the five-success gate. Dialect-specific controlled witnesses select their model
explicitly rather than inheriting the product default.

Model evaluation decision (2026-09-26), corrected explicitly by the user on
2026-09-27: generation and classification are separate model tasks. The latest
user selection on 2026-09-27 is MiniMax M3 for **generation**, replacing the
previous DeepSeek default in the assistant and development assemblies.
The development completion checker uses Jev **classification**. One request
evaluates independent named criteria; code forwards failed criterion/choice
pairs to the builder. The user rejected an extra feedback-generation pass as
unnecessary latency. The generator does not own the completion verdict. The configured
IDs are `minimax/minimax-m3` and
`typesafe/jev-1.13`. Model metadata and grants remain in YAML catalog/assembly.
Verify the actual operation and dispatched model in live acceptance. Controlled
protocol tests remain independent of paid inference.

Generation recovery clarification (2026-09-28): the user requested observation
and corrective feedback for reasoning-only exhaustion and similar received-model
failures. Keep this in the common native ModelRoutine: diagnose known output exhaustion,
empty completion, schema violations and fully received invalid model representations;
give concrete feedback and bounded fresh
generation attempts under the existing execution allowance. Retain prior effects,
visible output and all observed failures. Do not retry cancellation, refusal,
unknown effects or an interrupted stream as if no work happened.
Transport recovery clarification (2026-09-29): Control
records bounded exception messages, codes and causes for synchronous throws,
Promise rejection and result validation. Tool owners sanitize external errors;
Control preserves unknown effects; recovery requires the exact Tool owner's
explicit contract described above. OpenRouter
may identify a known network interruption before text publication was attempted
and before terminal evidence as a retryable API failure. The existing ModelRoutine
budget records each fresh inference and retains progress and prior tool effects.
Cancellation, refusal, port failures, visible partial answers and missing durable
outcomes remain non-retryable. The final user
selection remains MiniMax M3 generation and Jev classification; the intervening
Sonnet 5 switch request was withdrawn before deployment. Never execute tool markup
from prose; surface the adapter diagnostic through common generation feedback.
Agent Builder can host/check web deliverables through the ordinary hosting/browser
Tools. Its routine declarations own output allowances. Independent review reads
actual action evidence and retained resource source, excluding repeated inference
transport bodies.

Model dialect research (2026-09-27): the user requested comparison with legacy
MiniMax fixes and official guidance before designing M3 dialect support.
[Model dialects](docs/MODEL_DIALECTS.md) records the implemented adapter boundary,
observed route failures and acceptance scope. Keep transport,
serving-route settings and model representation distinct. Preserve native
continuation, normalize display before publication, and leave schema validation
and execution with Control. A model identifier alone does not establish the
capabilities or correctness of every serving endpoint.

Bundle identity clarification (2026-09-26): use a bundle as the common unit for
building, exchanging, and loading compositions, including startup content.
Its conceptual basis is serialization of a selected finite graph closure. The
same mechanism may carry compositions, libraries, data, or selected history;
the root's contract determines interpretation. Composition content includes
entries/exports and declared external resource requirements. Define the graph
boundary explicitly; content dependency, causality, and authority are distinct.
The receiving machine binds its own resources. A startup composition does not
implicitly export live execution or user data; those can be explicitly scoped
bundle payloads too. The implemented v1 memory and encoding contract is in
[Bundles](docs/BUNDLES.md#composition-closure-and-bytes).

Foundation priority clarification (2026-09-26): work upward from immutable memory,
explicit content references, graph closures, common bundles, and machine loading
from a built bundle. The user explicitly deferred process/resource-lifecycle work
for this stage. Keep one byte admission path for source startup and built startup,
and use the same closure encoding for history. Remove superseded representations;
do not retain old readers, bump v1 markers, or rewrite existing user state.

Foundation implementation direction (2026-09-26): the user approved the ordered
work in [Foundation review](docs/FOUNDATION_REVIEW.md): explicit content ownership,
separate compilation and content linking, durable admission, reusable composition
exports and requirements, and in-machine build/install/run/revision. Keep the v1
canonical encoding for this stage. [Bundles](docs/BUNDLES.md) and
[Development](docs/DEVELOPMENT.md) specify the implemented boundaries and limits.

Composition reuse direction (2026-09-26): the user requested both imports from
installed native libraries and portable authored code. Imports pin public exports
and composition content, never another installation's authority. The receiving
machine checks transitive resource grants. Model and JavaScript routines share
Step, calls, child executions and budgets. Guest code runs in a bounded worker;
asynchronous proposals wait outside History admission and must match the current
execution before acceptance. Keep parsing, guest execution and Control separate.
[Tools](docs/TOOLS.md#portable-javascript-routines) and
[Development](docs/DEVELOPMENT.md) own the current contract and limits.

Routine body clarification (updated 2026-09-29): frontmatter retains `name`,
`description`, and optional `input`/`output` schemas. `language: javascript`
selects an ordinary module in the body, with `export default` as its function
entry. The first argument is the invocation value, the second is the declared
`tools`; return the actual result, including through async/await. Authors do not
need to construct Step envelopes. Static JS module dependencies are captured at
build from supplied `.js`/`.mjs` sources; relative imports use source labels and
bare imports select exact supplied module labels. No runtime host module or npm
lookup is implied. The bounded guest replays pure computation and recorded call
results in their accepted settlement order; it never redispatches recorded calls.
Uncaught dependency outcomes remain exact, including unknown, and accepted sibling
calls settle before completion. Omitted input schemas accept absent input or any
JSON value; omitted output schemas accept any JSON result, never undefined.
Only explicit schemas narrow these machine contracts. Generation returns text
unless its native definition requests structured output; classification returns
answers and code returns its actual value. Presentation belongs to model adapters.
The user explicitly rejected compatibility: only the default-function authoring
contract is supported. Remove superseded `step` readers/executors and migrate
shipped compositions; never rewrite retained user content. Internal Step remains
the machine execution boundary. Optional third-argument `context` supplies
`receive()`/`emit()` for declared ports and `await receipt(promise)` for admitted
own calls, before completion. Awaiting the tool Promise separately returns its
result. Model/code roles remain composable through Control. [Tools](docs/TOOLS.md#portable-javascript-routines) owns the profile.

Execution flow clarification (2026-09-30): the machine owns invocation identity,
local Steps, transfers, call ownership, typed boundaries, ports, budgets and
recorded recovery independently of native syntax or model class. A successful
Step may propose `next` with an exact bound target and input; Control commits
`execution.advanced` and resets only local state. Execution retains its original
identity, calls, port and shared allowances; current position has its own exact
binding, input and narrowed permissions. Nested calls return the final outcome
of the complete invoked chain. Provider stop markers are not machine exits.
Native `tools: [B, C]` waits for results; `tools: [B: async, C]` explicitly selects
receipt-first interaction for B. No separate async execution registry exists.
Async calls may survive transfers; unconsumed results are presented as correlated
notifications to the current position. They never mutate an accepted inference.
The last position must consume inherited results and cannot successfully abandon
open calls. A model routine waits for late results; code can explicitly receive
them. Cancellation, failure and deadlines close the same owned tree.
Native `next: B` passes output to input. Conditional native links select an allowed
connection through an output JSONPath; the machine does not know `questions`,
Jev, labels or Markdown. Explicit input projection selects exact input/output
values without another model or arbitrary code. Model input descriptions have a
shared lossless textual presentation in adapters; original typed values, media,
and schema validation stay authoritative. No format is mandatory for other authors.
Do not restore the old universal receipt-first policy or add compatibility paths.
Keep v1 markers and retained history; no reset is authorized by this refactor.
[Compositions](docs/COMPOSITIONS.md) and [Context](docs/CONTEXT.md) own the format
and presentation boundaries. Controlled flow tests and `eval:control-flow`
exercise actual transitions, not a JavaScript or generator coordinator.

Recovery implementation (2026-09-26): installation availability is observed from
accepted content and current resources, never a second persistent registry.
An incompatible installed composition must not prevent healthy installations
from loading; recorded work must not silently switch bindings. Execution
profiles that are no longer supported (including a JavaScript module without
the required default function) are an explicit unavailable binding. Preserve
the stored content and refusal; do not restore an old executor or relabel
malformed content and arbitrary loader bugs as successful recovery. Owner call
reconciliation records an explicit decision to release unresolved accounting,
not a successful external result or permission to retry. Keep this operation
outside ordinary agent Tools, preserve accepted outcomes, and refuse release of
locally running work. [Tools](docs/TOOLS.md#recorded-events-and-outcomes) and
[Development](docs/DEVELOPMENT.md#persistence-and-reopening) own these contracts.

Machine scope clarified by the user on 2026-09-25: the language machine has its
own identity, configuration, state, resources, and multimodal IO ports. Keep
these independent of a particular process, host, or provider. Local/server
hosting, later import/export, scaling, networking, and federation belong to the
machine's direction. Start with one process and one storage file; this does not
require distributed mechanisms in the first implementation. The framing is in
[the implementation reference](docs/IMPLEMENTATION_REFERENCE.md#placement-portability-and-connected-machines).

Port design clarification (2026-09-25): machine IO contracts must be agnostic to
models and providers. Requirements found through Jev examples are interaction
requirements, not Jev-specific ports. Keep operation-specific preparation in
model contracts and wire formats in adapters; general input, output, progress,
cancellation and streaming lifecycles must serve other components too.

Native input clarification (2026-09-25): support text and media generally, not
only images. The machine records and passes content; the selected model
interprets supported modalities. Provider formats belong in adapters. The
implemented content convention and current connection limits are in
[Media](docs/MEDIA.md).

User direction (2026-09-25): build a personal assistant as the startup composition
and develop the machine through that working application. Native conversations
can wait after answers, preserve context, accept text/media follow-ups and resume
after restart. This policy belongs in routines and the assistant bundle, not in
Control or provider-specific server flow. The contract is [Assistant](docs/ASSISTANT.md).

Client direction (2026-09-25): user-facing clients live in `clients/`, including
the CLI. Build one shared graphical client for web, desktop and mobile delivery;
keep platform capabilities and packaging separate from shared screens,
conversation state and machine access. The protected legacy clients are a
read-only reference. Client packaging and machine hosting are separate concerns;
the server remains in `server/` and host construction in `composition/`.
Desktop targets Windows, macOS and Linux and starts the backend in the native
OS. Reuse a running backend, keep the app in the tray while the machine runs,
and separate hiding the window from quitting the machine. Package the required
runtime. Current acceptance is Windows; postpone Android tests. The Windows
delivery destination is `C:\Berry`; the user explicitly requested replacement
of all its previous legacy distribution contents on 2026-09-25. User machine
state belongs in OS application data, outside that delivery directory.
The graphical layout and verification boundaries are in [Clients](docs/CLIENTS.md).

User clarification (2026-09-25): the personal assistant has one continuing chat.
Do not expose a New conversation action. Stopping work must preserve the chat,
its context and an editable composer. Finite execution limits remain in force;
the next explicit user message can continue retained state in a new execution.

Read [MANIFESTO.md](MANIFESTO.md) for the standing design convictions and
[PRODUCT_FRAME.md](PRODUCT_FRAME.md) for the accepted product scope and vocabulary.
[PRODUCT_HYPOTHESIS.md](PRODUCT_HYPOTHESIS.md) records market and business hypotheses.
Use [Resources](docs/RESOURCES.md) for the operational Resource root,
[Lifecycles](docs/LIFECYCLES.md) for native lifecycle observations, and
[Bundles](docs/BUNDLES.md) for content preparation and software membership.
Use [docs/IMPLEMENTATION_REFERENCE.md](docs/IMPLEMENTATION_REFERENCE.md) for the
current design baseline and [docs/HISTORY.md](docs/HISTORY.md) for the selected
history model and recording contract. Model descriptors, settings, selection,
and pricing are described in [docs/MODEL_CATALOG.md](docs/MODEL_CATALOG.md).
The callable boundary and call/result rules are described in
[docs/TOOLS.md](docs/TOOLS.md).
Explicit context selection and provider compilation are described in
[docs/CONTEXT.md](docs/CONTEXT.md).
Running-execution input, intermediate output, progress, live subscriptions,
atomic fragment batches, port limits and recovery
are described in [docs/PORTS.md](docs/PORTS.md). These are general machine
mechanisms; current process stdio connections reuse them through the boundary in
[Process IO](docs/PROCESS_IO_REVIEW.md). External harness integrations remain deferred.
Local network access, start receipts, SSE reconnect and hosting lifecycle are
specified in [docs/SERVER.md](docs/SERVER.md). The server module lives beside
the machine; its process entrypoint belongs in composition.
Legacy findings are documented separately in
[docs/HISTORY_REVIEW.md](docs/HISTORY_REVIEW.md).
Separate intended behavior, implemented behavior, and verified behavior. These
instructions record durable user decisions; they are not a claim that the new
implementation already exists.

## Top rule: fact-check every claim

Never state a claim that has not been fact-checked. When you state a claim, you
have fact-checked it first.

- **Code, tests and results:** read the code or run the command, and quote what
  it shows.
- **Products, competitors, numbers, dates and API behavior:** fetch the primary
  source now and cite it.
- **Absolute negatives** ("no", "nobody", "no export"): check every layer
  separately, then write "not found in <sources> as of <date>".
- **Subagent reports are not fact-checks.**
- **When a claim cannot be checked,** say "not verified".

## Top rule: the revolution standard

This project aims at a revolution, so it is held to that bar. Names, canons
and paradigms are checked against primary sources before they are adopted.
Everything is double-checked and fact-checked: a result counts only after an
independent second check, such as a witness shown to fail when the code breaks,
a live run, or a primary source. No garbage: no placeholders passed off as
done, no dead helpers, no fake components, no stale docs, no leftovers from a
rename. Clean architecture: one concept, one name, one home, and every
dependency points inward. The user set this rule on 2026-09-24.

## Top rule: names come from the LLM-era canon

Every entity, type, event, field and file takes its primary name from the
LLM-era canon: MCP, OpenAI (API and Agents SDK), Anthropic (API, Claude Agent
SDK, Claude Code), Google (Gemini API, ADK), A2A. Look the name up in the
primary source and quote it before using it. Only when the canon has no name,
choose the name closest in meaning, or the classic computer-science term. Never
coin a word the canon already has, and never import classic-software or
hardware vocabulary where the canon names the thing. When the canon collides
with an earlier explicit user decision, show the evidence and ask. The user set
this rule on 2026-09-24.

## Architecture practice

Media ownership correction (2026-10-09): Video Studio consumes independently
installed implementations through the existing preparation `connections` map.
`components/gemini-media` owns SDK requests and original provider jobs in scoped
State, with shared ModelCredential/Secrets and Usage; it requires no Computer,
workspace, FFmpeg or viewer. `components/ffmpeg` borrows the selected Computer
ProcessResource and explicitly qualified host Workspace; it needs no provider
credential. The separate acquired Video Studio review package borrows Content
and contributes only a Services driver. Story, timeline, async continuation and
revision policy stay in native routines/instance State. These are ordinary
Component implementations, not new platform entities or a new media registry,
scheduler, grant store or ModelCatalog. Current source no longer builds the
combined package. Preserve the user's exact previously acquired bytes, accepted
Targets and preparations; do not alias them to these new Tool names or infer
permission/secret-reference migration. The code-only predecessor fixture pins
the actual delivered package. Read Capability composition section 33 and both
component READMEs for evidence and locality/quality limits.

User decision (2026-09-25): do not reinvent existing mechanisms. Provider
adapters must use vendor-maintained libraries when available rather than hand-written
HTTP clients or reimplementations of their protocols. Keep those SDKs inside
adapters and preserve the machine's explicit cancellation, attempt accounting,
and recovery rules; configure SDK retries deliberately. A missing vendor library
or a demonstrated contract mismatch must be established before choosing a custom
implementation. This rule applies to new integrations and refactoring alike.

User clarification (2026-09-25): use the official OpenAI SDK for OpenRouter's
OpenAI-compatible API, not the OpenRouter SDK. Preserve multimodal content and
provider extensions at this boundary. The user reported dropped image inputs
with the OpenRouter library; that report is the reason for this choice, not a
verified claim about every release of that library.

User decision (2026-09-25): store the configured model catalog in YAML files.
Code loads and validates those declarations; do not embed the model catalog in
TypeScript. Credentials remain outside catalog files and tracked source.

User direction (2026-09-25): keep the foundation simple and extend it from
demonstrated needs. Initial automatic compaction uses usage already returned
by the provider; do not add a token-count Tool or preliminary counting requests
for this policy.

User decision (2026-09-25): postpone external harness integration and implement
declarative machine assembly next. [Assembly](docs/ASSEMBLY.md) governs component
selection, startup, grants, limits and active-binding compatibility. Assembly is
machine configuration; agent flow stays in routines and code. CLI startup selects
one assembly, while credentials and the physical state file come from the host.

Credential discovery: check the root `.env` as well as the process environment
before reporting a provider key unavailable. Never print its contents or key
values. `npm start` loads an optional root `.env` using Node's built-in support;
the machine still receives credentials only through explicitly composed adapters.

Apply the user's OOP and procedural direction as follows:

1. Objects own meaningful state, invariants, behavior, and lifecycle. Make each
   owner explicit and keep mutation behind its contract.
2. Procedures express algorithms and ordered execution directly. Use plain
   data and functions where they make the operation clearer; do not invent an
   object hierarchy for every step.
3. Compose collaborators through explicit dependencies and narrow contracts.
   Prefer replaceable components to deep inheritance trees or an ever-growing
   central object. An abstraction must remove a real coupling or express a
   necessary guarantee.
4. Separate machine mechanisms from application behavior and provider details.
   Installing a capability or replacing a component should use the established
   extension boundary. New core behavior requires an explicit invariant.
5. Review a decomposition by its owners, dependencies, and composition: what
   each part owns, what it requires, how it is assembled, and what can change
   independently. More files and interfaces do not establish a better design.

The Tim Sweeney reference is a user-selected architectural standard. For a
primary source, GDC lists Tim Sweeney and Martin Sweitzer's
[Building a Flexible Game Engine](https://www.gdcvault.com/play/1013183/Building-a-Flexible-Game-Engine),
whose description names "abstraction, indirection, and orthogonality". The
practices above are Berry's interpretation of the user's direction, not quotes
or a claim that Sweeney prescribed this particular architecture.

Use Kubernetes references precisely:

- **Desired and observed state:** declarations describe the intended assembly;
  observations and status describe what actually exists.
- **Controllers:** give each reconciliation responsibility a clear owner.
  Kubernetes says, "Each controller tries to move the current cluster state
  closer to the desired state."
  [Controllers](https://kubernetes.io/docs/concepts/architecture/controller/)
- **Extension boundaries:** configuration stays data, and independently
  implemented behavior connects through explicit contracts. Kubernetes describes
  controllers that read `.spec` and update `.status`.
  [Extending Kubernetes](https://kubernetes.io/docs/concepts/extend-kubernetes/)
- In Berry, reconciliation must respect cancellation, deadlines, budgets, and
  recovery. Repeating reconciliation must not blindly repeat external effects.
  Adopt a platform mechanism only when its guarantees justify its complexity.

The computer analogy guides assembly and component replacement. Continue using
the established LLM-era names for models, tools, channels, and other entities.
Provider adapters implement vendor details; the machine and reusable routines
depend on declared capabilities. Compatibility and acceptable task quality
must be demonstrated when substituting a model.

## Implementation contract

Keep one shared machine implementation for local and hosted use. Isolate
physical environment differences in adapters and compose host policy explicitly.
Applications, personal assistants, and interfaces are built on that machine.

Before changing behavior, read the governing design document for the new
component. Change the governing law deliberately with the implementation and
its behavioral witnesses. `berry/ARCHITECTURE.md` documents the protected legacy
implementation; it is reference material for new work, not its governing law.

Before adding a type or operation, ask whether existing components already
compose to provide it. Keep tool invocation arguments distinct from new external
user input. Do not copy legacy types, register layouts, or event formats merely
because they existed in the old implementation.

User preference (2026-09-20): this project is in active development. Remove
superseded forms completely when refactoring, including stored execution
formats, compiler output and runtime readers. Do not retain legacy aliases,
compatibility layers, fallback readers or parallel representations for backward
compatibility unless the user explicitly requests them. Keep one canonical form.
This applies to the new implementation. It does not authorize removing the
protected legacy tree or erasing or rewriting the user's runtime history.

## Repository map

User direction (2026-09-26): keep reusable utility operations in `utils/`, one
file per concern. Pure operations use functions; objects own actual state and
lifecycle. Do not move domain rules into utilities: canonical memory encoding,
routine name resolution, grants and execution rules retain their component
owners. Utilities may not import Berry components or provide ambient services.
Changes to their allowed dependencies belong in `scripts/arch-check.ts`.

| Path | Responsibility |
|---|---|
| `AGENTS.md` | Persistent user decisions and contributor instructions. |
| `MANIFESTO.md` | Design convictions for the language machine. |
| `PRODUCT_FRAME.md` | Accepted product scope, agents and libraries, user journeys, and the meta-harness framing. |
| `PRODUCT_HYPOTHESIS.md` | Adoption, competitive, validation, and business hypotheses within the product frame. |
| `docs/DIRECTION.md` | Long-term open-machine thesis, IBM PC analogy and its limits, architectural decision criteria, and primary evidence. |
| `docs/` | Governing contracts, current maps and dated evidence, classified in `docs/README.md`. |
| `docs/TERMINOLOGY.md` | Shared meanings, entity/value/role/contract distinctions, ownership and coverage audit. |
| `docs/RESOURCES.md` | Independent Resource root, access identity/provenance, specialized interfaces and ownership invariants. |
| `docs/EXTERNAL_HARNESSES.md` | Revisable reference for deferred harness integration: inspected kagent mechanisms, proposed Berry boundaries, and future acceptance scenarios; not a delivered API. |
| `docs/BUNDLES.md` | Shared graph-closure serialization, content exchange, loading, preparation and software membership; component activation is separate. |
| `docs/CONTENT.md` | Generic addressed reads, retained context references, native interface projection, grants and recovery. |
| `machine/` | Machine facade, Control, execution contracts, immutable graph memory and bundles, History, bounded message ports and live subscriptions, model catalog/operation contracts, and explicit context selection. |
| `machine/memory/` | Generic immutable values, explicit references, graph linking, shared closure traversal, bounded value cache and canonical bundle encoding, independent of execution and History. |
| `machine/content.ts` | Generic `load` Tool over an explicitly injected immutable graph; no native-format interpretation. |
| `machine/installations.ts` | Explicit installation acceptance, resource rebinding and current selections over History/State; no independent persistent registry. |
| `machine/agents.ts` | Public exports, independent native instance projection and launch policy; reconstructed from accepted roots and continuation links. |
| `machine/services.ts` | History-backed service intent and disposable driver handles; durable start/stop admission, bounded ownership and explicit uncertainty. |
| `machine/endpoint.ts` | Transport-independent recipient binding over existing start, input and observation operations; context remains owned by the recipient. |
| `machine/schedules.ts` | Finite interval occurrences, overlap/missed-event policy and recovery through ordinary Machine start receipts. |
| `machine/control/executions.ts` | Accepted execution projections, disposable query indexes, historical views and bounded observation; Control alone publishes accepted changes. |
| `machine/ports/subscriptions.ts` | Transient observer wakeups and cleanup; no payload queue or durable cursor. |
| `server/` | Local authenticated HTTP access to the public Machine API, SSE transport and listener lifecycle. |
| `server/site.ts` | Ordinary HTTP site delivery on a separate loopback origin, with scoped native-call receipts and no owner credential. |
| `adapters/` | Shared storage, clock, workspace, credential custody, code runtime, HTTP and model-format implementations behind machine contracts. Domain-owned integrations live inside their components. |
| `adapters/stores/` | Asynchronous Store implementations; FileStore owns a bounded worker connection and the worker exclusively owns SQLite. |
| `components/` | Concrete installed owners: Computer, Browser, MCP, Mail, Web, model providers and local model server package support. See its README for boundaries and management limits. |
| `components/computer/` | Host-owned bounded process sessions, finite command execution, stdin and cursor-based observations; native process cleanup without a second execution journal. |
| `machine/components.ts` | Component package descriptors and installed selections in State, including schemas, exact revisions, dependencies and removal tombstones. |
| `adapters/workspace/` | Shared workspace paths, versioned text mutations, recorded deletion, bounded file/media reads and directory capture/restoration over common bundles. Snapshot Tools receive narrow machine content access. |
| `adapters/code/` | Bounded QuickJS guest execution and worker transport behind the injected code runtime contract. |
| `native/` | Native language definitions, parsing, compilation, linking, composition loading and model/code execution over public machine contracts; no live Machine access or host Tools. |
| `native/content.ts` | Native content presentation and permitted interface projection over addressed reads and Context references. |
| `machine/content-resources.ts` | Packaged URI/MIME descriptors and addressed base64 bytes, with an ordinary scoped `read_resource` Tool; no host filesystem or network lookup. |
| `composition/hosting.ts` | Validated packaged resources projected into ordinary web paths; static content needs no native entry or model. |
| `assemblies/` | Machine declarations selecting packages, model preference, default manifest installations, entry, permissions and limits. Provider components own model descriptions. |
| `bundles/text/` | Code and native-routine examples, word-count Tool, and classification questions. |
| `bundles/assistant/` | Default personal assistant instructions, continuing conversation, workspace and browser Tool composition. |
| `bundles/support/` | A native agent composition of entry, classification, and response routines. |
| `bundles/decisions/` | Code compositions for classifier-led routing, bounded verification, and dynamic evidence selection. |
| `bundles/revision/` | Portable body-code example: generation, classification, a reusable structured-input JS routine, and final generation. |
| `bundles/workspace/` | Native project inspection, editing and verification routine. |
| `bundles/workspace-verify/` | Multi-routine evaluation agents around the unchanged workspace routine: a chain with an observer in a separate context and one repair (`workspace-verify`, `-jev`); a checklist of the task's requirements observed item by item with up to two repairs (`workspace-checklist`); and the routed agent (`workspace-routed`), whose repair policy three Jev classifications of the task select and whose arbiter confirms a defect only where the task's words fix the point, judging the observer's finding against the readings the work recorded (`list_decisions`, `arbitrate_reading`). Selected by `assemblies/workspace-*.yaml` for benchmark comparison; no product assembly uses them. |
| `evals/scenarios/task-labels.ts`, `evals/scenarios/arbiter-readings.ts` | Live checks of the routed agent's routines against fixtures in `evals/fixtures/`: the three task classifications against one reader's hand labels, and the decisions-and-arbiter repair gate against recorded observer findings; task and trial texts stay untracked and arrive as `--input`. |
| `bundles/compaction/` | A plain text summary routine used by declared compaction policies. |
| `bundles/loading/` | A model routine read by address and reused through its permitted code interface. |
| `bundles/agent-builder/` | Development conversation, a native develop -> verify -> evaluate loop whose accepted decision installs the candidate, and the deterministic continuation code (`resume`, `handoff`, `continue_development`) that carries checkpoints to the position they name. |
| `bundles/agent-builder-old/` | The previous coordinator-based builder, retained for comparison; not selected by any assembly. |
| `bundles/authoring/` | Shared authoring knowledge: native format guide, application and composition guides, pattern catalog and `choose_pattern`. |
| `bundles/resources/` | Portable JavaScript report using a packaged JSON table through `read_resource`; selected by `assemblies/resources.yaml`. |
| `composition/` | Assembly build/load, host resources and cleanup, machine construction and history restoration, installation rebinding, development authority, active-binding preflight and declared startup. |
| `composition/host.ts` | Machine driver and lifetime, attached listener shutdown; listeners cannot close the machine. |
| `composition/hosting.ts` | HTTP/process service drivers, hosting Tools, scoped installed-routine requests and client resource observations. |
| `composition/service-connections.ts` | Live process-to-machine wiring, exclusive observation, authority, transport replies and explicit disconnection; no second durable inbox. |
| `composition/development.ts` | Build/prepare/install/start/inspect Tools and their frozen Machine capability surface; native compilation stays separately callable without a live Machine. |
| `clients/cli/` | Bundle build, startup, installed-agent execution, inspection, resume, cancellation, history export and restoration. |
| `clients/app/` | Shared Expo/React Native UI; Client owns verified connection and work selection, optional Conversation owns drafts, input and transcript observation. Themes and platform facilities remain presentation concerns. |
| `server/protocol.ts`, `server/presentation.ts`, `server/observations.ts`, `server/account.ts` | Explicit public wire projections and readers for client observations; no runtime Machine/Agents dependency or second domain owner. |
| `clients/app/src/views.ts` | Client-local closed-view preferences; opening and closing presentation never owns execution, service intent or installed membership. |
| `clients/desktop/` | Electron window, tray, credential custody, native backend lifecycle and desktop packaging. |
| `tests/`, `scripts/` | Failure witnesses, cross-component tests, bounded test runner, and dependency checks. |
| `bench/terminal-bench/` | Harbor installed-agent adapter, frozen source/runtime preparation and Terminal-Bench 2.1 runs over a selected workspace assembly; `compare.sh` interleaves assemblies and `compare.py` reports rewards, time, cost and reference access. Dataset, cache and results stay untracked; legacy is not a dependency. |
| `utils/` | Object shape checks, deterministic string ordering, strict YAML parsing and bounded text substitution; no machine state or domain policy. |
| `berry/` | Protected legacy reference, including its existing clients and cloud submodule. |
| `README.md`, root toolchain | Working commands and strict Node/TypeScript checks. |

Update this map when actual new responsibilities have homes. Never present a
proposed directory structure as an implemented one.

Runtime state belongs outside tracked source. Never commit or hand-edit user
history, credentials, or provider keys. Preserve the legacy runtime state too.

Desktop browser decision (2026-09-25): the browser dock embeds live browser
pages with native interaction, as the legacy desktop did. Do not substitute a
screenshot or screencast surface on desktop. People and browser tools operate
the same pages. Keep Electron details outside the machine.

Parallel calls decision (2026-09-25): Control is the single owner of call
scheduling and concurrency limits. Calls submitted together are eligible for
parallel execution through the same boundary, including Tools and child routines.
Native routines submit the complete model tool-call batch; they do not serialize
it themselves. Join results by recorded call identity and request order, never
completion order. Dependent work is expressed by subsequent calls after its
prerequisites return.

Versioning decision (2026-09-25): we are developing v1. Do not change version
numbers or version markers during feature work or refactoring, including
implementation and persisted-format versions. Keep the native routine
composition marker `routine-v1`. Change a version only when the user explicitly
requests it.

Client recovery decision (2026-09-25): sleep/wake and transient connection loss
must recover automatically when the backend is available. Keep the conversation
and draft visible; brief transport failures must not require a Reconnect action
or show a raw fetch error. Conversation owns recovery, and platform lifecycle
events only notify it. Reconnection must not duplicate input or start new work.
The presentation foundation refactor (2026-10-07) moves verified connection and
selection recovery to Client; its optional Conversation retains draft, pending
input and transcript recovery. Finite and graphical-only agents do not construct
a Conversation. See [Client presentation architecture](docs/CLIENT_PRESENTATION_ARCHITECTURE.md#foundation-implementation-2026-10-07)
for the isolated implementation, declared view profiles and acceptance evidence.

## Invariants

IO routing clarification (2026-09-28): the existing machine port is generic input
and output for computation, never a chat-specific base class. Source, recipient,
state/context policy and transport are independent. A recipient can be an existing
resident execution or a fresh invocation of an installed export; either may contain
models, code, chains and fan-outs. Context selection/retention stays in routines.
`machine/endpoint.ts` composes existing admission and port operations;
`composition/service-connections.ts` connects process IO without another durable
queue or history. Transport acceptance is not processing completion. Explicit
stdin actions remain recorded Tools; transport replies only report accepted facts.
[Ports](docs/PORTS.md) and [Process IO](docs/PROCESS_IO_REVIEW.md) own the boundaries.

Installation foundation (2026-09-27): a bundle is generic graph content; retaining
bytes cannot install executable authority through root shape. Explicit accepted
installations and current selections are distinct State records in the existing
History. Installations owns their validation; UI and Tools use the same operation.
Updates identify a stable local selection plus expected version, never a matching
title or inferred newest timestamp. Candidates stay outside the launcher until
selected. Removal, stopping, authority revocation and deletion are different acts.
Instances retain exact targets, transcripts and drafts independently of launcher
membership. `name` is the callable identifier; optional `title` is common display
metadata following MCP. Keep the common bundle format and v1 markers unchanged.
The Agent Builder coordinator selects proposed deliverables only after independent
acceptance; failed selection is reported without silently rebuilding accepted work.
[Bundles](docs/BUNDLES.md) and [Development](docs/DEVELOPMENT.md) own the contract.

Browser evidence direction (2026-09-27): any agent with the relevant tools may
create or repair a site. Browser console/network observations belong in ordinary
tool results delivered to that caller, independently of its role. Keep browser
capture in the browser adapter and model-directed repair in compositions. Results
identify the observed page; a shared browser does not establish exclusive agent
ownership. Console errors do not prove an action failed or authorize a repeat.
Return post-action page state inline through the SDK snapshot tool; a later
model-requested screenshot can miss transient feedback. Observation failure must
not reinterpret an already performed action as a refusal.
Reuse Playwright MCP's console/network tools and logs instead of a second CDP
collector. No developer-specific observer or implicit restart of a finished
initiator. [Browser](docs/BROWSER.md) owns this boundary and the legacy evidence.

Web and background platform direction (2026-09-27): the user authorized the
previously deferred UI/hosting/resource stage. UI is general presentation for
sites, deterministic programs, processes and agents. Use ordinary web applications,
HTTP serving and host mechanisms; a static site needs no model or synthetic agent
execution. Separate content, installation, bounded work, service lifetime,
schedule, data and view. Reuse the existing server, bundle, History, State and
admission boundaries. Keep user-authored web origins and grants separate from
the privileged client. [Web runtime](docs/WEB_RUNTIME.md) owns this stage's
research, boundaries and acceptance order. External harnesses remain deferred.

Development evidence (2026-09-27): the development composition checks
installation/test identities, current revision coverage and call pagination
before semantic review. The classifier receives separate source and observation
records; the builder's summary is not proof. Jev owns named criteria and their
rejection labels; code collects failed answers without a second decision table
or generated explanation. These are bundle rules, not new machine primitives.
Keep live quality and latency evidence separate from controlled lifecycle tests.
Development delegation (2026-09-27): the conversation calls a code routine with
no generated specification. The explicitly granted native `get_context` reads its
caller's recorded context at invocation; code forwards the original external input,
prior report and earlier conversation separately. Do not restore model copying of
those values or add a diagnostic generator. Context reads use the current call
receipt, never an arbitrary model-supplied conversation ID. Keep duplicate-work
protection in the composition and paid task-quality checks separate from exact
data forwarding. [Content](docs/CONTENT.md) owns the read boundary.
[Development](docs/DEVELOPMENT.md) owns the contract.

Shared application data (2026-09-27): `machine/history/state.ts` owns versioned
namespace/key heads over immutable values and `state.updated` events in the
existing History journal. `machine/state.ts` supplies separately granted
get_state/set_state Tools with a host-fixed namespace. State is independent of
installation revisions and conversations; keys do not grant privacy. Keep CAS,
durable acknowledgement and conflict handling explicit. [State](docs/STATE.md)
owns the contract. Arbitrary content admission cannot update named state.

Instance UI (2026-09-27): Open retains the default conversation; New instance
creates independent work for other agents. The personal assistant keeps its
one-chat policy. Sidebar selection and new-instance drafts use the initial
execution root, surviving continuation. Start receipts are persisted before IO
and retried with the same request identity after acknowledgement loss.

Foundation correction (2026-09-26): the user rejected a separate `skills` field,
activation Tool, and skill-specific state as premature sugar. Build the general
addressed-content and context mechanisms first. A routine can be read for its
instructions/interfaces or invoked; reading does not execute it or grant rights.
Skills may remain a product role or authoring convenience over that foundation,
not an additional primitive. [Content](docs/CONTENT.md) specifies the implemented
`load` Tool, explicit readable graph, retained context references and native
interface projection. Keep v1 and remove superseded forms.

Storage direction (2026-09-26): the user requested asynchronous persistence as
the foundation for performance and later scale. Keep Store and mutation receipts
asynchronous end to end. The SQLite adapter owns one persistent worker and one
connection; History owns bounded admission through durable acknowledgement and
projection publication. Models, Tools and human input wait outside that queue.
Never acknowledge an effect or input before persistence, or solve throughput by
weakening durability. Keep v1 formats unchanged. Measure responsiveness separately
from write throughput; [History](docs/HISTORY.md) governs the contract and
[Storage performance](docs/STORAGE_PERFORMANCE.md) owns the reproducible workload,
measurements and remaining scaling limits.

History transport boundary (2026-09-26): streamed and buffered export use one
canonical v1 encoder. A streamed export pins its prefix and explicit resource
budget; CLI publication exposes only complete files. Larger archive budgets do
not change installation defaults or grants. History retains commit metadata and
content edges, reads payloads on demand through Store, and owns a bounded evictable
cache. A point read returns the selected canonical value, not the containing
multi-value commit. Keep durable reads asynchronous through callers; do not
restore an eager copy of the whole graph or add a second persistent source of truth. Metadata,
execution projections and hydrated outcomes remain resident, and restoration
still materializes archives. Keep those limits visible and use the bounded
accumulated-history witness before claiming scale.

1. Follow the manifesto's guarantees for history, invocation, authority,
   budgets, supervision, and recovery. Establish their concrete representation
   in the new implementation deliberately.
2. Mutable state and authority have one owner. Dependencies, limits, secrets,
   time, randomness, storage, providers, and host capabilities are composed
   explicitly; no ambient service locators or duplicate state channels.
3. Every wait/retry loop has a terminal bound or caller cancellation.
4. New implementation code must not depend on the protected legacy tree.

## Dependency walls

Establish executable dependency and ownership checks alongside the new
implementation. Keep dependencies pointed toward the contracts they implement;
composition may assemble components, while components do not reach outward for
their own dependencies. Once a checker exists, run it after moving an import or
responsibility. The checker inside `berry/` governs the legacy implementation.

## Toolchain and style

- Node 24+, ESM, native TypeScript stripping; backend relative imports include
  `.ts`. No syntax requiring transpilation.
- Strict TypeScript with exact optional properties and unchecked-index checks.
- No semicolons. Prefer `Readonly<{...}>`, validating constructors, and
  explicit constructor dependencies.
- Comments explain the invariant or failure history, not the syntax.
- Repository language is English in code, docs, UI strings, and diagnostics.
  This includes comments, model prompts, test scenarios and evaluation inputs.
  A user's Russian message is context to translate, not text to copy into code.
  Communicate with the user in their language; keep all authored repository text
  in English. User reaffirmed this requirement on 2026-09-21.
- Root npm dependencies are architectural decisions. Do not add one for a
  convenience that the existing platform or algebra already supplies.
- Preserve unrelated changes in a dirty worktree. Use `apply_patch`; never use
  destructive Git commands unless the user explicitly requests them.

## Commands

User preference (2026-09-13): do not test iOS builds or run iOS simulators.
Focus mobile testing on Android unless the user explicitly changes this instruction.

User preference (2026-09-23): `npm test` runs at most eight files at a time
(`--test-concurrency` is the smaller of 8 and the machine's cores minus one, so a
two-core CI runner keeps its one). Never raise that bound, run the suite in loops,
or start several suites at once. This laptop reboots under sustained all-core
load: a saturated WSL VM ended in bugcheck 0x1CA (SYNTHETIC_WATCHDOG_TIMEOUT),
and whole test files died with SIGSEGV only while the host was contended.

Run new-implementation commands from `/home/costa-al/berry`, using the root
toolchain when it exists. Follow Verification scope above for completion:
use the relevant `eval qualify` suite, or `npm run check -- <test files>` for
changes without an applicable journey. Both typechecks, architecture and the
selected behavior witnesses remain required. If the root manifest or command is
absent, report that checks are unavailable; do not run legacy scripts as a
substitute or recreate deleted tooling merely to obtain a passing check.

For documentation-only work before the new toolchain exists, verify the edited
documents, their local links, whitespace, and the scope of the diff. Do not claim
runtime validation.

When new client delivery commands are established, a packaged desktop UI change
requires the full build and deployment. A loose renderer update or typecheck
alone cannot establish what the installed application contains. Do not invoke
legacy build or deployment scripts for new-implementation work.
User clarification (2026-09-28): a full build does not require copying every
distribution file again. Deploy only new or changed contents; retire obsolete
manifest-owned files and preserve unrelated files and user state. Compare the
build manifest with the last successful deployment receipt; do not scan thousands
of unchanged installation files through WSL. Verify changed artifacts and keep
ordinary deployment distinct from an explicit integrity audit.

User direction (2026-09-30): whenever changes are not picked up automatically
and require rebuilding the desktop or another delivered artifact, complete that
build and deployment as part of the task. Do not leave a stale installed client
or ask the user to repeat the rebuild request. Verify the delivered artifacts;
use differential deployment and preserve the user's machine state. Build and
test on isolated machines, not on the user's live machine.

Never print or commit `.env` or provider keys.

Generated UI boundary (2026-09-30): UI is a machine subsystem available under
explicit grants to existing agents. Generating a document never requires
building, preparing, installing or starting another agent. UI actions bind exact
already-granted Tools or finite prepared exports and use ordinary bounded
executions. Rendering starts no work. `forward` connects declared dependency
ports without selecting an ambient chat. Fresh subscribed content may open once;
replay stays inert. Test the document Tool with no compiler, loader or installed
composition. Retain exact history without restoring removed public APIs.

Generated UI appearance (2026-09-30): installed component output follows the
selected application theme, including streaming previews. Conversation placement
uses ordinary assistant bubbles for surrounding prose and omits publication
borders, Close/Hide and draft-management chrome. Standalone Resources retains
management controls; recovery remains visible. Size output intrinsically so the
conversation scrolls, preserving intentional table/field overflow. Theme and
placement are client presentation context, never grants or model-authored policy.

Inline UI output (2026-09-30): native json-render spec fences are an independent
producer over the same UI admission/action/retention owner as explicit show_ui
documents. The composition adapter follows recorded output connections and checks
captured grants and catalog identity; clients supply record identities, never
publication authority. History retains exact responses. Partial previews are
opaque and inert; cancelled/refused/malformed output admits no actions. Replaying
an admitted response cannot renew allowances. One selected catalog guide includes
grammar and component schemas. MCP Apps web views use a sandbox proxy and reject
initial results without preceding explicit inputs. No remote MCP discovery or
full upstream protocol conformance is implied by these finite profiles.

Shared UI guidance (2026-09-30): common Gen UI authoring instructions belong in
`bundles/ui/`, with `ui.guide` owning the general recipe. The current `gen_ui`
composition selects material and reads it through the ordinary `load` Tool.
Keep source references and native invocation distinct; do not copy the recipe
into assistant and builder prompts or add a special loader. `{{environment}}`
remains unconditional source inclusion. Shared UI content does not build another
agent or grant Tools. Caller capabilities and output/review policy remain
explicit in each composition.

Gen UI trace correction (2026-09-30): a directory snapshot returned by
`import_directory` is not a prepared composition and cannot be used as
`show_ui.document`. New inline content is passed as a structured document. Keep
`gen_ui` focused on working user interfaces; optional packaging, protocol and
advanced-action instructions live in `bundles/ui/` and are read through explicit
references only when needed. Do not turn a request for UI examples into a
protocol/source-code reference manual. Reproduce the user's actual short phrase
when validating routing; a more constrained notes request does not cover it.

Cloud-first Live direction (2026-10-07): the user prioritized account-funded
Gemini for ordinary users; BYOK expansion and the proposed local desktop PCM
optimization are deferred. Local and hosted machine placement remain independent
of funding. Read Capability composition's Cloud-first Live integration record
and the Cloud-owned GATEWAY contract. The backend work is isolated in
`/home/costa-al/berry-cloud-live` (`work/gemini-live`); `cloud/` remains the pinned
reference. Reuse Gateway, Ledger and ProviderJournal for live admission, and
SessionResource, Native/Control, AudioAttachment and existing client ownership
for machine execution. No second call balance, session registry or agent type.
Do not claim Cloud-funded voice from prior direct-key audio witnesses. The user
approved confirmed-token customer charging and Berry coverage of the
unreported remainder within a separately configured finite budget. The Cloud
implementation passed 345 controlled tests, retaining supplier uncertainty and
preventing later customer recharging. No paid policy or actual Gemini Cloud
supplier is activated; machine binding, relay provisioning and full acceptance
remain outstanding.

Managed Gemini follow-up (2026-10-08–09): the Cloud SDK supplier, machine binding,
account-quota Usage projection, managed TURN and optional `berry/cloud-call@1`
composition now have controlled and short actual-provider evidence. Read the
managed Gemini record in Capability composition, Model Catalog and Cloud-owned
GATEWAY/QUOTAS/TURN/HOSTING contracts before extending them. Customer admission
uses original remaining funding capped by policy; the last confirmed excess and
unknown tail belong to Berry under a separate finite supplier reserve. A token
charge is not a provider invoice. Live aggregate counters are prompt+response;
auxiliary thoughts/tool counts stay original and are not added again for Cloud
billing. Unexpected loss never reopens a provider. Process exit, remote stop and
financial settlement remain separate evidence. Native's added funding selector
supports only exact complete predecessor guidance. `vendor/` pins the public
Cloud client; `cloud/` remains a read-only reference. Explicit source-native
distribution selection uses reviewed hashes and never replaces shared dependencies.
Google Billing Export is not configured, so unknown supplier holds stay held and
cannot be recycled by age or customer coverage. Production catalog activation,
supplier reconciliation and complete long Cloud/WAN acceptance remain distinct
release gates; earlier direct-key acoustic checks cannot certify them.

Managed Gemini release verification (2026-10-09): a complete last response now
drains through the existing AudioAttachment after normal Cloud quota/duration/
response-limit termination. Input stops immediately; End and loss still cut,
and financial inspection proceeds independently. Twelve composed Cloud checks,
395 backend checks and the isolated rebuilt Windows native/client witness pass.
Current full root checks remain non-green: separate Node 24.21.0 processes
SIGSEGV at both eight and four workers, while the affected files pass separately.
Cause is not established; do not convert selective reruns into complete acceptance.
Read the managed record and sealed local handoff under
`node_modules/.cache/berry-audio-acceptance/cloud-commercial-2026-10-09`.
The rebuilt Windows artifact is not delivered. Billing setup, production catalog/
CI rollout, full Cloud/WAN acceptance and the root runtime crash remain open.

Recall follow-up (2026-10-07): `berry/retained-index@2` supplies bounded corpus
access through RetrievalResource; independent EmbeddingResource calls remain
ordinary Control/Usage work. Existing State selects one retained snapshot;
Content holds original passages and vectors. Explicit publication compositions
copy notes, complete files or selected original strings into that corpus's read
scope. They do not crawl History or preserve external ACLs on copied text.
Index only missing vectors; unchanged exact text and space incur no inference.
V1 data has a strict reader and migrates only on an explicit v2 mutation, without
old Target aliases. Preparation connections map authored names to actual captured
Targets and grants across imports; empty maps preserve predecessor bytes. The
component view follows its declared opaque HostChannel and retains the original
invocation request before dispatch; reopening is inert and lost acknowledgement
resolves that same request. Read docs/RECALL.md and Capability composition §32.
Real pinned Qwen/TEI bilingual evidence and the packaged Windows corpus journey
passed; the latter uses controlled vectors. The qualified artifact was delivered
with existing agents, setup and custody unchanged. Optional Recall Assistant has
compilation/preparation evidence, not broad conversation-quality qualification.
