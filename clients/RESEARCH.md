# Client foundation research

Reviewed 2026-10-11 against baseline `8f10eaf95edf4055a65101af50d16dfc51cd294a`.
This is the research and implementation decision record for the full client
audit. It does not certify unfinished refactoring or the installed application.
The user selected typed contracts and composition for the common UI foundation;
a custom superclass for every React component is not a requirement.

## Scope and evidence

The captured client contains 174 source files: one app entry, 22 model/projection
modules, 51 shared presentation modules, 48 platform modules, eight shared
client modules, ten desktop modules, six authored-catalog modules, two CLI
modules and 26 tooling modules. These are inventory categories, not proof of
semantic review. `artifacts/client-foundation-audit-2026-10-11/inventory.json`
records individual source digests and examination status. The isolated branch
includes the preceding feed/window work and concurrent source changes. The
original main worktree and its index were left untouched.

Public server contracts and their client consumers are in scope. Cloud server
implementation, protected legacy, model quality, paid inference and hardware
repair are not. Preserve exact Targets, retained renderer catalogs, History,
view-scoped drafts, account affinity, and original pending input identities.
The governing domain contracts remain the workspace documents linked from
`docs/README.md`; this record does not redefine their authority.

Versions are the captured application's selections, not recommendations to
upgrade: React 19.2.3, RN 0.86.3, Expo 57.0.25, RN Web 0.21.2-compatible,
Virtuoso 4.18.16, Tailwind 4.2.1 and json-render 0.21.0. Moving upstream
documentation below was consulted on the review date; an upstream feature is
not evidence that the captured dependency supplies it.

## Comparative findings

| System and primary source | Mechanism | Application to Berry and limit |
| --- | --- | --- |
| [React component design](https://react.dev/learn/thinking-in-react) | Component hierarchy follows responsibility and data flow. | Separate primitives, reusable patterns, feature screens and app composition. Directory depth or a superclass is not a correctness metric. |
| [React composition](https://legacy.reactjs.org/docs/composition-vs-inheritance.html), [current Component reference](https://react.dev/reference/react/Component) | Props and children compose specialization; classes remain supported but functions are recommended for new components. | Use shared contracts and concrete RN primitives. Domain objects may share an abstract observation law; they are not mounted React components. The composition article is explicitly historical guidance. |
| [React state structure](https://react.dev/learn/choosing-the-state-structure) | Related facts have an explicit owner; derived and duplicate state are avoided. | One authoritative connection, selected destination, draft and publication request. Distinguish cached observations from mutable intent. |
| [React external stores](https://react.dev/reference/react/useSyncExternalStore) | Stable subscriptions and cached immutable snapshots connect external owners to concurrent rendering. | Consolidate existing snapshot publication; do not create a second global application store. Stable identity until publication and immutable descendants are executable obligations. |
| [React Effects](https://react.dev/learn/you-might-not-need-an-effect), [state lifetime](https://react.dev/learn/preserving-and-resetting-state) | Effects synchronize external systems; keys and tree positions determine component state lifetime. | Explicit user actions dispatch work. Mount/selection/resize must not synthesize sends. Capture and retire each connection lifetime so stale completions cannot update another one. |
| [RN View](https://reactnative.dev/docs/view.html), [architecture overview](https://reactnative.dev/architecture/overview) | Host components are platform-backed rendering primitives. | Preserve native View/Text/Pressable semantics beneath Berry's visual foundation. A shared props contract does not make DOM behavior available on Android. |
| [RN platform code](https://reactnative.dev/docs/platform-specific-code.html), [Expo platform modules](https://docs.expo.dev/router/advanced/platform-specific-modules/) | Platform suffixes isolate different implementations behind imports. | Keep embedding, focus, storage, media and native window operations behind explicit contracts. Expo Router is not required for existing Destination semantics. |
| [Expo monorepos](https://docs.expo.dev/guides/monorepos/), [autolinking](https://docs.expo.dev/modules/autolinking/) | Workspaces share code; dependency duplication and native resolution still matter. | Audit package boundaries and exact versions before adding packages. Reorganizing folders does not justify a new bundler or implicit dependency resolution. |
| [Tailwind theme variables](https://tailwindcss.com/docs/theme), [custom styles](https://tailwindcss.com/docs/adding-custom-styles) | Theme values generate named utilities and ordinary CSS variables. | Share semantic values through the existing appearance projection. Keep Tailwind in the authored DOM catalog; it does not supply RN semantics or action admission. |
| [Tailwind source detection](https://tailwindcss.com/docs/detecting-classes-in-source-files) | Explicit source selection controls generated utilities. | Preserve `source(none)` and declared catalog inputs. Shell changes must not silently rehash accepted catalog resources. |
| [Design Tokens format 2025.10](https://www.w3.org/community/reports/design-tokens/CG-FINAL-format-20251028/) | Typed token values and aliases support translation between representations. | Name semantic roles once, keep units explicit and derive platform representations. Do not add a token exchange compiler without an actual second authoring consumer. This is a Community Group specification. |
| [NativeWind](https://www.nativewind.dev/docs), [platform differences](https://www.nativewind.dev/docs/core-concepts/differences) | Utility styling maps to CSS or native styles; engines retain differences. | The reviewed stable documentation uses Tailwind v3. It is not a drop-in unification of Berry's Tailwind v4 catalog and RN shell. No dependency adoption solely to replace inline syntax. |
| [Tamagui design system](https://tamagui.dev/docs/intro/design-system), [typed variants](https://tamagui.dev/docs/core/variants) | Tokens, semantic themes and constrained component variants are separate mechanisms. | Adopt the separation, not an unmeasured compiler migration. Berry can express its current variants with existing React/RN dependencies. |
| [Tamagui compound context](https://tamagui.dev/docs/core/create-styled-context) | Related subcomponents can share scoped presentation choices. | A field or control may compose icon, label and state. This context must not become an execution, grant or account owner. |
| [Radix composition](https://www.radix-ui.com/primitives/docs/guides/composition) | Leaf components preserve accessibility behavior, events and refs during composition. | Shared controls must forward required accessibility and focus contracts. Do not create clickable generic containers with incomplete button behavior. Radix is a DOM implementation. |
| [React Aria hooks](https://react-aria.adobe.com/hooks), [customization](https://react-aria.adobe.com/customization) | Interaction behavior, state and visual composition have separate reusable contracts. | Reuse this boundary in Berry. Installing an additional focus owner is justified only by a demonstrated gap in the existing platform implementation. The preceding react-spectrum architecture URL was unavailable. |
| [RN Primitives](https://rnprimitives.com/) | Native implementations and Radix-backed web primitives share a public API. | Relevant alternative if a concrete accessibility gap cannot be repaired in existing primitives. Native and web still require separate acceptance. No library-wide parity claim. |
| [shadcn/ui](https://ui.shadcn.com/docs) | Open component source supports composition and local ownership. | Retain the installed authored-content catalog as a distinct renderer and trust boundary. It is not a native shell component library. |
| [RN accessibility](https://reactnative.dev/docs/accessibility), [WAI modal dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) | Accessible names, state, focus and modal interaction must be implemented, not merely styled. | Controls, fields, menus and dialogs require keyboard/role/state witnesses; Android semantics cannot be certified by a Chromium screenshot. |
| [RN list performance](https://reactnative.dev/docs/optimizing-flatlist-configuration) | Window size, measurement and rendering trade responsiveness against blank areas and memory. | Preserve bounded feed windows and semantic bookmarks. Test late media growth, upward reading, explicit send and switching every frame. No fixed-height claim for variable content. |
| [Electron security](https://www.electronjs.org/docs/latest/tutorial/security) | Renderer isolation, narrow bridges and validated IPC preserve trust boundaries. | Platform adapters expose capabilities, not ambient privileged APIs. Authored frames never inherit machine credentials or shell commands from appearance context. |
| [Expo local builds](https://docs.expo.dev/guides/local-app-overview/), [production modes](https://docs.expo.dev/workflow/development-mode/) | Export, development behavior and packaged production behavior are separate evidence. | Use guarded local checks and actual Windows packaging; Android export is only a bundling witness. Do not test iOS under the standing user instruction. |

## Selected architecture

Keep React/RN/Expo for the application and Electron for the desktop shell. Keep
Tailwind/json-render within the installed authored-content renderer. No new
styling or state-management dependency is justified by the observed problems.

The common presentation foundation consists of semantic tokens, a small set of
typed primitives, and composition. A control owns interaction presentation,
accessible naming/state and visual variants. A field owns label/help/error
association. A page or panel owns layout. Feature screens bind these patterns to
existing business owners through explicit values and callbacks. A primitive
must not import Client, Api, account sessions, storage or machine operations.

Client, Conversation, Views and BrowserAccount have actual mutable lifetimes and
observations. A narrow abstract snapshot publisher is justified if it removes
their independently implemented publication law and enforces immutable cached
snapshots for all consumers. It must not own persistence, retry, connection,
credentials, navigation or a global registry. Those remain with the concrete
owner. Render hooks observe that owner; they do not duplicate its writable state.

Platform contracts distinguish portable behavior from actual handles. Native
and web implementations can differ in rendering and input plumbing while
preserving named public semantics. Contracts belong in independent modules;
native implementations should not acquire web implementation dependencies merely
to import a props shape. Browser globals belong in the web adapter, not business
models or shared primitives.

## Audit findings and ordered gates

These are the initial findings. The final source coverage and remaining release
gates are recorded below; earlier dated acceptance remains evidence at its source.
Each gate requires original evidence, correction and a relevant negative witness.

| ID / invariants | Baseline evidence and impact | Correction and acceptance |
| --- | --- | --- |
| C01 / A03, A05, A22 | `Views` publishes mutable nested arrays/references while Client/Conversation use the canonical immutable snapshot codec. `interface` and `observe` retain caller objects across queued writes. A caller can change the saved meaning after the request. Confirmed by three failing baseline behavior checks; corrected in the isolated worktree. | Capture input before queuing; share one immutable publication contract. Verify mutation attempts, delayed persistence, stable snapshot identity, retained exact interface reference and failed-write behavior. |
| C02 / A03, A21 | `BrowserAccount` publishes mutable observations using another listener loop. Consumers can alter what the account presentation reports. Confirmed by a failing baseline mutation check; corrected in the isolated worktree. | Use the same observation foundation without merging browser cookie custody and machine account authority. Verify sign-out, account replacement, pending requests and immutable observations. |
| C03 / A01, A04 | `components/` mixes generic controls, layout patterns and feature orchestration; generic styles and field behavior are repeated. This is a structural finding, not proof every repetition is wrong. | Extract actual repeated primitives and patterns; migrate all consumers and enforce inward dependencies. Audit each feature before moving it. Remove old implementation paths. |
| C04 / A15, A26 | App entry combines hosted admission, renewal, navigation listeners and rendering. Account actions use hook-local lifetime flags. Late-completion and replacement behavior needs explicit witnesses. Risk under review, not a confirmed runtime defect. | Trace and test connection replacement, Strict Mode setup/cleanup, delayed actions and unmount. Move real lifetime ownership where the evidence requires it. |
| C05 / A04, A31 | Native Dialog imports the web implementation module for its props type; shared control props are not systematically separated from implementations. | Independent contracts and concrete platform adapters. Verify both TypeScript resolution and Android export; test actual Windows focus and narrow geometry. |
| C06 / A01, A28, A32 | Architecture checker treats most app imports as one area; `.mjs` desktop and `.jsx` catalog are outside its TS graph. Passing the current checker cannot prove the requested internal client boundaries. | Extend the maintained checker to declared client layers and source forms, with negative fixtures for outward imports and cycles. Keep legitimate build/runtime boundaries explicit. |

1. Research, complete source inventory, ownership map and falsifiable findings.
2. Immutable observable state and captured asynchronous input; existing owner
   semantics, persistence keys and public identities preserved.
3. Shared presentation foundation: semantic tokens, controls, fields, notices,
   typography and layout patterns, with complete consumer migration.
4. Feature/shell boundaries and explicit connection, observation and operation
   lifetimes. Review navigation, auth, configuration, installation, conversation,
   retained work, files, media, browser, publication and approval paths.
5. Platform contracts, desktop/preload and embedded renderer audit; remove
   competing lifetimes and duplicated implementation paths found by witnesses.
6. Enforce the final dependency graph and finish the file/invariant ledger.
7. Full guarded checks, browser/Android bundling and relevant packaged Windows
   journeys, including predecessor state and original failed witnesses.
8. Integrate audit commits into current main while preserving concurrent work.
   Rebuild the actual distribution from the merged final client sources. Complete
   authorized delivery and verify source, built, installed and running identities.

Completion requires every in-scope file and owner to be accounted for, no open
P0/P1 violation, passing relevant behavior/negative controls, no superseded live
path, and verified merged distribution delivery. A passing first slice or this
research document cannot close the goal.

## First verified slice: observations and queued preferences

`ObservableState` in `clients/shared/state.ts` now owns cached immutable snapshots
and stable subscriptions for Client, Conversation, Views and BrowserAccount.
Concrete owners retain their original persistence, cancellation and authorization.
Views captures interface references and discovered IDs before asynchronous writes.

The original sources passed 18 checks and failed the four new counterexamples.
The first integration attempt exposed a protected-method name collision with
Conversation's existing `update(instance)` operation (24 failures); its original
log remains retained. The publisher now uses the distinct `publish` operation.
The corrected focused run passes all 52 checks, including reconnection, lost
input acknowledgements, native continuation, draft preservation, account affinity
and failed preference writes. Both root and app TypeScript checks pass.
These are source checks only. Packaged, Android and complete audit acceptance
remain open. Evidence is in `artifacts/client-foundation-audit-2026-10-11/`.

## Presentation foundation and platform contracts

The initial concrete foundation now lives in `clients/app/src/ui/`: typed
control contracts, buttons, collection/disclosure layouts, immutable semantic
tokens and their React theme provider. Existing consumers import this owner;
there are no forwarding files at the former paths. The storage protocol lives
in `clients/shared/storage.ts`; preference adoption remains in client-storage.
Dialog, menu, checkbox, splitter, window and theme adapters consume independent
UI contracts. Browser-frame and payment data contracts live beside Environment.
No native adapter imports a web implementation merely to obtain its props.

The maintained architecture checker rejects seven counterexample graphs:
primitives importing Client, a feature, Api or a concrete platform dialog; a
native adapter importing a web implementation; a platform adapter importing a
feature; and a circular primitive dependency. Platform-neutral extensionless
imports resolve to the native peer in native files. The first checker iteration
incorrectly treated such an import as web code; the original rejection remains
recorded, and a positive native-resolution fixture now covers this distinction.
The original checker accepted the first forbidden graph.

Both TypeScript checks, the 535-file graph check, the boundary/storage checks,
web export and Android export pass. The controlled browser journey passes window
chrome, opening, frame-by-frame restoration, upward reading, explicit send,
resizing, paging, streaming, reader reflow, diagrams and embedded theme checks;
its page-error list is empty and its final screenshot was inspected. The first
web export omitted a Git-ignored generated diagram asset in the isolated tree.
The asset was copied only after its bytes matched the filename digest and the
captured source declaration, then the web export was repeated before the journey.
Original compiler import-migration errors are also retained.

Six inspected implementation samples have exact file hashes and selected
versions in `implementation-samples.json`: React DOM's external-store cache,
RN's accessibility/ref projection, RN Web's input forwarding and DOM relations,
and Berry's explicit Tailwind inputs/catalog build. These complement the
upstream comparisons; no whole-library or Android device acceptance is claimed.

This closes the initial contract extraction, not the complete presentation
audit. Field/help/error semantics, feature operation lifetimes, remaining
platform behavior, desktop/preload/catalog graph coverage, full source ledger,
complete tests and packaged delivery remain open.

## Account input and retirement follow-up

C07 / A05, A15, A21: three additional executable counterexamples confirmed
BrowserAccount ownership drift. A caller could replace a verification action
with a password-reset action while initial server storage was pending. Closing
at that storage boundary still invoked the request adapter. Closing during the
sign-out marker read allowed a late continuation to restore the retired private
session identity. These are controlled fixture results, not actions against the
user's account or evidence of an observed production exploit.

Actions are now captured with the existing immutable codec before notifications
or asynchronous reads. Retirement is checked after both admission reads and
before invoking the HTTP adapter. The original failed checks remain in
`account-input-baseline.tap`, `account-close-baseline.tap` and
`account-custody-baseline.tap`. All 21 account/hosted-client checks and both
TypeScript checks pass. The preceding browser/export witnesses predate this
source change; final packaging and journey acceptance remain required.

## Desktop and catalog ownership

C06 now includes the JavaScript desktop host, preload and JSX catalog in the
same maintained dependency graph: 551 sources, with negative fixtures for
outward imports, preload escape, unknown generated modules, missing canonical
inputs and JavaScript cycles. Desktop packaging and graph inspection share one
declaration of stripped portable modules. Native window colors use the existing
semantic palette; the duplicate shell palette is removed. ReferenceChip is a
presentation leaf under `ui/`, consumed by both attachments and the installed
catalog, with no forwarding module at its old path.

C08 / A03, A05, A21: ConversationAccess was a fifth mutable observation owner.
Two original counterexamples show supplier mutation changing an observation and
a subscriber enlarging the pending permission array before dispatch. It now
uses ObservableState; grant admission, version checks and the existing scoped
port remain unchanged. The renderer was rebuilt and both original catalog
identities retained. Accepted publications and preparations are not rewritten.

C09 / A15, A19, A26: four controlled native-boundary counterexamples failed on
the original BrowserHost: concurrent creation exceeded the 24-tab allowance,
closing forgot a provisional guest, debugger admission failure leaked its native
allocation, and dock movement during opening lost the original parent. The
existing host now reserves provisional guests before awaiting native readiness,
releases failed allocations, joins provisional shutdown and captures the actual
parent. This follows Electron's explicit [WebContentsView lifetime
requirement](https://github.com/electron/electron/blob/main/docs/api/base-window.md)
and [webContents.close behavior](https://www.electronjs.org/docs/latest/api/web-contents/).
The four corrected checks exercise the real BrowserHost with controlled Electron
handles and a real loopback WebSocket. They do not qualify real native rendering.

C10 / A15, A26: DesktopMachine previously reported a successful reopen when it
only reconnected to a backend belonging to another owner. The original loopback
counterexample fails; the existing process owner now refuses that operation.
The attached process remains available. This implements CLIENTS' existing
attached-writer exclusion; no process is stopped to demonstrate the refusal.

Both TypeScript checks and the 551-source graph pass. Of 35 focused checks, 34
passed and one exposed a stale copied fixture path after ReferenceChip moved.
The corrected catalog fixture includes its actual immutable-codec dependencies
and passes separately. All original failures are retained. Real Electron,
merged-source packaging and installed/running identity verification remain open.

## Form presentation and remaining observation owners

C11 / A04, A31: `TextField` now owns the repeated native/web field frame, focus
reference, label, help and error relations. Account entry/profile/mail, machine
connection, component/credential configuration and structured answers compose
it with their existing drafts and commands. `Notice` owns ordinary error text;
specialized feed banners and compound diagnostics keep their existing layout.
Composer, terminal input, browser address and collection search remain distinct
interactions, not arbitrary variants of a form engine. No visual superclass,
schema-driven validation framework or new state dependency was introduced.

Web field errors use the [WAI error identification and description
relations](https://www.w3.org/WAI/WCAG21/Techniques/aria/ARIA21); native fields
receive the corresponding [accessibility hint](https://reactnative.dev/docs/accessibility).
The controlled browser witness verifies password input, error/help association,
imperative focus, editing lock, draft retention, multiline help and 390-pixel
geometry. Account validation identifies its actual invalid field. Android export
passes, but no Android device/screen-reader acceptance is claimed.

C12 / A05, A15: a deferred storage witness confirmed that two theme choices
could complete in reverse order and save the older value. ThemeProvider now
serializes its own explicit preference writes and fences error publication by
storage/effect lifetime and choice revision. It neither replays a failed write
nor introduces another preference owner.

C13 / A03, A04: replacing `useResource`'s reader retained an observation decoded
by its predecessor. The browser counterexample fails on the original hook; the
cached observation and failure now include the reader in their identity. This
qualifies the hook's replacement contract, not an observed production incident:
the inspected current feature callers supply stable readers.

C14 / A03, A05: BundleInstaller was the remaining independent mutable snapshot
publisher. Its original real-machine counterexample accepted an unchosen Tool
permission inserted through the presentation observation. It now composes the
same ObservableState base, capturing optional proposal fields before persistence.
All six actual publishers share that law. Installation admission, captured
connections, receipt recovery and exact preparation identities remain in their
existing owners. The 17 installation/connection/access checks pass.

Both TypeScript checks and the 553-source graph pass. Browser field, reader and
theme witnesses pass with no page errors; the original alias-setup error and
incorrect password-role expectation remain recorded as fixture failures. The
complete feed/chrome witness passes, and its final image was inspected. An older
structured-input harness first stalled at the account gate; it now supplies an
isolated real CloudAccount and retains screenshots on failure. Its corrected
journey passes answer delivery, lost acknowledgement, same-instance continuation
and reopening, with no duplicate installation or execution. Original failure
evidence remains. The web export was repeated after Android export before that
journey because both originally targeted Expo's default `dist` directory.

This is an additional verified slice. Remaining feature/platform coverage,
complete source/invariant accounting, final full checks, merge, desktop build,
real packaged journeys and authorized installed/running verification remain
mandatory before completion.

## Context menu keyboard semantics

C15 / A04, A31: the shared workspace browser witness reproduced Tab closing the
agent menu while trapping focus on its trigger. ActionMenu now allows the
browser's ordinary Tab transition after closing; Escape still restores the
trigger. Stateful commands use `menuitemcheckbox` and expose their checked state;
ordinary commands keep `menuitem`. Keyboard item discovery includes both roles.
This follows the [WAI menu keyboard and state
contract](https://www.w3.org/WAI/ARIA/apg/patterns/menubar/). Existing browser and
packaged journey selectors were migrated to the meaningful roles. WindowFrame
also uses the existing WindowBarProps contract instead of restating it.

The original Tab witness fails. The corrected complete chrome/feed journey,
both TypeScript checks and 553-source graph pass. Native menu/dialog, splitter,
window frame, media, isolated document bridge and diagram adapters were inspected
at their actual platform boundaries; native device acceptance remains separate.

## Final source review and captured operation inputs

The user selected typed contracts and composition. Visual components have no
artificial superclass. ObservableState owns only the repeated immutable external
observation law; Client, Conversation, Views, BrowserAccount, ConversationAccess
and BundleInstaller retain their distinct authority, persistence and lifetime.
BrowserAudio has one callback consumer and reuses the snapshot codec without
acquiring a subscription hierarchy. Platform SiteView and Preview implementations
now also consume one declared props contract. The remaining ordinary password
and credential-import fields use TextField; specialized composers, terminal and
search inputs retain their actual interaction responsibilities.

C16 / A03, A05, A15: BrowserAudio retained its caller's invitation while awaiting
microphone permission and exposed writable observations. Controlled negative
tests changed subsequent offer/answer destinations and fabricated a connected
state. It now captures the original invitation and each published observation.
The audio hook reads the owner's initial state instead of repeating it. No new
media inventory, reconnect owner or physical device acceptance was introduced.

C17 / A05, A22: Conversation stored a captured context but used the original
argument after awaiting writes. The real local Host counterexample saved a draft
under a replaced machine/agent scope. The current operation now consumes the
same captured context as later reconnects. All 31 client checks pass. All eleven
audio checks pass after correcting the fixture's teardown order. Original
behavioral and fixture failures remain in the audit artifacts.

At revision `733fe96e`, the complete guarded check passed both TypeScript projects,
the 553-source dependency graph and 2,253 tests, with twelve skips, zero failures
and zero cancellations. The later C16/C17 changes pass focused checks, both
typechecks and the graph. That earlier full check does not qualify later sources.

The inventory now accounts for every captured client, shared and UI-kit source,
entry, platform adapter, CLI, desktop host/preload, metadata file, image asset
and client recipe. It distinguishes source review from executed acceptance.
Older standalone recipes contain historical setup/SSE/scroll assumptions and
are not evidence for the current client. The maintained controlled suite below
selects current feature journeys. Live provider/payment recipes were read but
not executed. Protected legacy, Cloud implementation, iOS, physical Android,
real audio devices, WAN behavior, paid inference and payment settlement are
excluded from this client audit's acceptance.

C04 is resolved as an ownership review, not a fabricated defect: AccountClient
is keyed by endpoint identity; its account hook and AuthorizedWorkspace effects
retire their observations and own bounded renewal/connection lifetimes. Current
callers supply stable inputs. No additional application manager or class is
justified. Existing hosted/account/client tests cover controlled replacement,
transport loss, retirement and draft recovery; device storage and real OAuth
provider behavior are not established by those tests.

## Client invariant coverage

These results apply to inspected client boundaries. Backend financial admission,
accepted execution and storage law remain with their maintained owners. Source
review and controlled tests do not claim all-platform conformance.

| Invariant | Owner and inspected boundary | Evidence and limit |
| --- | --- | --- |
| A01 | UI primitives, feature composition, concrete lifetime owners | Six publishers share one law; no global UI superclass or new manager. |
| A02 | Client resources and agent projections | Resources/agents/workspace reviewed; opening does not synthesize a Component. |
| A03 | ObservableState, ThemeProvider, useResource, BrowserAudio | C01/C02/C12–C14/C16 negative controls; stable immutable observations. |
| A04 | ui/contracts, platform/contracts, feature callbacks | Dependency graph and forbidden-import fixtures; native implementation remains distinct. |
| A05 | Destination, Views, Conversation, BrowserAccount | Captured inputs and scoped storage; C01/C07/C17 counterexamples. |
| A06 | Interface references, grants, BundleInstaller | Exact retained references and reviewed selections; no Target aliasing. |
| A07 | Machine identity/generation, conversation lifetime | Client reconnect/reset tests; no generation inferred from address. |
| A08 | Agent/resource discovery and permission cards | Observations do not grant use; final packaged permission and recovery journey passes. |
| A09 | ConversationAccess and scoped UI bridge | User actions carry original invocation scope; grant fixture checks pass. |
| A10 | Availability, installation and access views | Presentation separates pending/unavailable from configured permission. |
| A11 | Client drafts, canonical Storage and UIOutbox | Durable intent before send; failed storage and captured queue witnesses. |
| A12 | Api writes, outbox and account actions | Lost acknowledgement remains uncertain; reads alone retry automatically. |
| A13 | Pending input/operation IDs and replay | Same accepted receipt survives reconnect without a fresh effect. |
| A14 | Conversation, AudioUse, BrowserHost, DesktopMachine | View close/release and remote completion distinct; preserve concurrent Stop changes on integration. |
| A15 | App effects, account owner, BrowserHost | Retirement fences; provisional browser allocation/cleanup tests; C07/C16. |
| A16 | Feed windows, bridge queues, browser inputs | Bounded history/rows, 32 bridge calls, 64 queued inputs, 24 guest reservations. |
| A17 | Conversation output projection and retained UI | Original output scope and renderer retained; no history rewrite. |
| A18 | Feed anchors, native geometry, audio deadline | Semantic anchor and pixel units explicit; monotonic finite ICE grace tested. |
| A19 | Environment and BrowserAccount custody | Exact server affinity and narrow preload bridge; credential values not copied into UI tokens. |
| A20 | Account billing/Usage presentation | Commands observed; payment settlement and external billing implementation excluded. |
| A21 | Resource observation, audio and installation | Requested state distinct from actual receipts; C13/C16 witnesses. |
| A22 | Installation/configuration forms and Views | Original reviewed revision and captured request; C01/C14/C17. |
| A23 | Conversation history, saved interfaces, catalog assets | Retained accepted identity remains exact; package must preserve predecessor catalogs. |
| A24 | Main/dock/dedicated workspace and BrowserHost | Placement does not create another work owner; shared workspace journey. |
| A25 | Api, account destination and original audio invitation | No route guessing; C07/C16; exact-origin frame checks reviewed. |
| A26 | Features and presentation primitives | Explicit callbacks admit actions; render/mount does not send user work. |
| A27 | Preload, isolated frames and native document bridge | Narrow IPC, origin/nonce/CSP checks; no ambient capability from theme. |
| A28 | Architecture checker and presentation policy | 553-source graph includes desktop JS and catalog JSX; UI cannot import business owners. |
| A29 | Client reset handling and desktop connection owner | Source checks and final packaged account/reset journey pass. |
| A30 | BrowserAccount, machine Account and hosted admission | Separate session/custody and machine authority; Cloud implementation excluded. |
| A31 | Shared contracts, exports and retained catalogs | Typechecks, web/Android bundling and controlled browser evidence; no physical mobile claim. |
| A32 | Source/hash receipts and guarded qualification | Final source, rebuilt, installed and running identities verified; interrupted duplicates remain recorded separately. |

The audit-only delta through `422cfc60` is integrated into the main working tree.
The integration preserved concurrent Stop/partial-response behavior, all 2,695
captured unrelated files and the existing index. Both TypeScript projects, the
553-source dependency graph and 43 combined client/audio checks pass. Android
export also passes; this is bundling evidence, not physical-device acceptance.
The merge receipt is `artifacts/client-foundation-audit-2026-10-11/integration/`.
This is working-tree integration, not a claim that main contains a merge commit.

The combined manifest refactor exposed stale public-agent identities in fixtures
and array-shaped package handling in evaluation profiles. Those consumers now
use the selected installation and canonical package map; native routine names
remain separate from public package-derived names. Original failures and two
GPU-interrupted checks remain in the audit evidence. Subsequent checks use one
CPU affinity inside the unchanged workload guard. Passing subsets do not turn an
interrupted full run into a passing one.

Combined source `198eeec1cb54fb82e41340a9f6def9999433081b106b16e84d4d0b240e53bd98`
passes both typechecks, the dependency check and 2,277 tests with twelve skips,
zero failures and zero cancellations. Its actual Windows artifact
`2e031b43bba2e3b4988b1fe03aa3134c71a094c86be18caebad587c5322cbe08`
passes nine controlled cases across the retained qualification and continuation
runs. Original fixture failures remain recorded: copying uncaptured build-cache
links, missing isolated model configuration, and a stale menu role expectation.
The corrections use captured source files, an unused isolated credential with
zero-inference receipts, and the existing checked menu semantics respectively.
The later permissions journey deliberately tests the concurrent Gen UI recovery
change; the older artifact cannot satisfy it. That failure is retained and is
not repaired by weakening the journey. The final combined rebuild must include
the later message/fence/recovery changes and rerun the complete maintained suite.

## Final combined qualification

Final client source `43c92fce7fe994efe2162e1301a099db663640a44f4bf4881948ab6c7cd141cf`
at main base `ae4e69fa` was rebuilt through the canonical desktop build. Full
staged integrity verifies 23,349 files and 738 captured packaged-host sources.
Its artifact is `91dc2ca225d8091f2e8b208b3c2d2ca9cf16744c9a15e5c52af1e4c220696997`.

The passing combined full check at `8d957b2a970ec2b5f3ce4296ac9a2222d1e25bf9efb9cafad014fa48b4b7b61d`
ran 2,296 tests: 2,284 passed, twelve skipped, zero failed/cancelled. All 905
compared production files and 456 unit-test/fixture files match the final client
capture; the rebuilt complete artifact is identical. Later build-entrypoint and
evaluation changes have their own type, graph, build and packaged witnesses.
The audit's duplicate full run was GPU-cancelled after 978 top-level passes and
one ACP timeout. Its unchanged large-report counterexample subsequently passed
in 12.095 seconds. That interrupted duplicate remains a failed verification
attempt; it is not relabeled as the passing full check. Exact reuse boundaries
and original logs are in `combined-check-reuse.json` and `interrupted-04.json`.

All eleven maintained controlled desktop cases pass on artifact `91dc2ca2`:
the first ten in `packaged-final-01`, and the corrected embedding fixture in
`packaged-embedded-final-02`. The embedding fixture now declares its web profile,
same-device loopback placement and verified isolated account explicitly; it
still proves native CSP refusal and recovery with zero model calls. Earlier
fixture failures remain unchanged. Final feed, recovery and embedding screenshots
were inspected. No product changes followed the final client capture.

The parallel Gen UI delivery installed this identical combined artifact and
verified original conversation records, calls, values, preparations, grants and
Usage preservation. This audit independently verified the current installation,
selected executable/renderer/runtime bytes and the same running main/backend
processes. It performed no second installation, restart or user-state mutation.
`final-built.json`, `final-running.json`, `final-inventory.json` and
`completion-audit.json` under `artifacts/client-foundation-audit-2026-10-11/`
record the separate source/build/install/run identities and closed release gates.
Main contains the integrated working-tree changes; unrelated work and the index
remain preserved, and no formal merge commit is claimed. Physical Android/iOS,
WAN behavior, paid-model quality and hardware safety remain outside this audit.

## Settings composition (2026-10-12)

The settings redesign uses one left-aligned page, titled sections, responsive
label/value rows and shared permission lists. Rows wrap using their containing
pane's available width; window width does not determine dock layout. Settings
owners retain their drafts, revision checks, admission and acknowledgement rules.
Filtering permissions never changes selection. Explanations remain visible;
long Tool descriptions expand in place. Unavailable access keeps its reason.

Primary design references reviewed:
- [Apple HIG: Settings](https://developer.apple.com/design/human-interface-guidelines/settings): group related settings and keep the settings surface approachable.
- [Carbon: Form](https://carbondesignsystem.com/components/form/usage/): persistent labels, aligned controls, visible assistance and adjacent validation.
- [shadcn/ui: Field](https://ui.shadcn.com/docs/components/base/field): compose labels, descriptions, controls and groups; use responsive horizontal/vertical layouts.

The existing React Native primitives cover shared web/native rendering. Adding
a DOM-only form library would not replace those responsibilities. SettingsPage,
SettingsSection, SettingRow and SettingsField compose existing controls instead.
PermissionList owns only filtering and description disclosure. Profile, account,
appearance, component and credential configuration, session settings, installation
reviews and conversation access use these shared patterns. The schema renderer
continues to use the original schema and distinguishes explicit, inherited and
unset values. Shared controls keep native keyboard and accessible names.

`node scripts/settings-ui.ts` exercises container resizing, editable drafts,
inherited/unset values, invalid numbers, permission filtering and keyboard
selection, profile saving, and light/dark/narrow layouts. The packaged acceptance
selection is `evals/suites/settings-ui.json`.

Session settings use the same label/value rows, switches and segmented choices.
Long catalogs use the shared platform Select instead of expanding every value
into the dialog. SettingsGrid wraps from two columns to one according to its
containing surface. Invalidating a conversation settings revision retains its
last observed controls with writes disabled; the next confirmed revision replaces
them. A transient empty invalidation cannot collapse the open settings dialog.
`evals/suites/session-settings.json` checks real ACP configuration, every painted
dialog frame, responsive layouts and the unsent conversation draft.

# Consumer presentation (2026-10-14)

Code, reported diffs and long answers share consumers across ordinary native and
ACP conversations. Parsed-tree previews preserve whole fenced sources for copying;
the diff algorithm reconstructs both exact sources with bounded comparison work.
Activity call details stay passive. The maintained consumer-presentation suite
checks both producers in actual Windows packages, including light/dark and narrow
layouts, default folding, complete copying and retained permission/UI journeys.
This establishes presentation and lifecycle mechanics, not external harness or
model output quality. See docs/CLIENTS.md and the task's qualification receipts.

Retained activity is part of that same contract. `readTranscriptChunk` projects
text-only observations into passive reports with literal code and unknown status;
the client never turns activity into an unbounded Progress line. Original History
stays immutable. Current ACP command inputs retain a bounded code source through
partial status patches, independently of their compact heading. The common report
consumer uses Code for these bytes, with default folding and complete copying.
`evals/suites/activity-presentation.json` covers the reported saved-data shape,
current protocol updates, narrow layout, reopening and unchanged History.

Activity uses compact unboxed journal rows in both the conversation and Activity
panel. Status remains accessible, completed actions use a quiet check, and only
opened details get a single guide. Code and changes keep their existing consumers.
