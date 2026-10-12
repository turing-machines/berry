# Installed json-render component catalog

Berry uses `@json-render/react` and `@json-render/shadcn` 0.21.0 as an installed
web renderer. The model supplies a finite JSON document, not JavaScript. This
adapter owns document admission; `clients/ui-kit/` owns the third-party component
build. Machine publication, grants, actions, drafts and recovery are unchanged.

## Build and register

```sh
npm ci --prefix clients/ui-kit
npm run ui:build
```

`npm run check` and `npm run client:build` rebuild the UI kit. Desktop packaging
includes the generated files under this adapter; it needs no CDN or runtime npm
installation. Root machine dependencies do not include React or the UI toolkit.
The lockfile pins the separate renderer dependency graph.

The normal host registers `jsonRenderer`. A host can pass its selected
`UIRenderer[]` to `components` or `UIHost`. A renderer may advertise several
catalogs. Each descriptor contains ID, version, instructions, schema and component
definitions. A2UI also exposes `createA2UIRenderer` for multiple installed
schema/validation/rendering profiles. Catalog registration is trusted host code,
not code installation through model output or a remote catalog URI.

The generated descriptor contains 36 shadcn component definitions, their events
and property schemas. Nullable properties may be omitted and use upstream
defaults; required properties remain required. The renderer version hashes the
descriptor and exact renderer, stream runtime and CSS bytes. Startup refuses mixed artifacts. Retained
publications pin that version and refuse a missing or changed renderer.

## Authoring

Read the selected catalog address in `machine.ui.publish` through ordinary `load`. One read
includes the document grammar and every component schema; the shared `gen_ui`
and `ui.catalogs` instructions describe selection without copying those schemas.
There is no catalog-specific load Tool or authority expansion. Host Tool content
is admitted to History before use; native binding captures its exact readable
closure under the existing Tool grant. Previously accepted reads remain exact.

Ordinary conversation UI uses the upstream inline mode: a short explanation and
one `spec` fence containing JSONL add/replace/remove patches for root, state and
elements. `stream.ts` uses the pinned upstream patch parser/runtime. It adds the
finite profile's bounds and validates each complete snapshot using `readDocument`.
Ordinary JSON prose and quoted examples are not a second document language.

`ReferenceChip` is an installed catalog component. Its `reference` names an
existing public instance or carries a standard non-text Part (retained file,
HTTPS URL or inline base64). The ordinary `readContent` codec validates media
metadata, canonical bytes and credential-free HTTPS URLs before publication
and at the client opening boundary. Remote URLs are not retained files. It uses the
same visual leaf as attachment chips, and the enclosing Surface handles opening
through the shared workspace/viewer. There is no delegation strip, call poller,
agent-name branch or separate chip protocol in message content. A chip occupies
its original output position in the conversation, including after reopening.
Its title/detail are authored message data, not live execution status. Instance
existence and the current machine generation are checked before navigation;
opening cannot invoke Tools, send input or create an instance. Content `$ref`
objects remain literal data; validation does not dereference them. Drafts, preview
inertness and historical publication rules are unchanged.

`UIResponses` follows recorded output connections to the exact admitted native
generation, checks its captured `machine.ui.publish` capability/version and permissions,
and derives UI without changing model providers or Control. Complete responses
use the same publication path as explicit Tool documents. A completed generation
and exact native output are required; cancelled/refused/malformed output cannot
activate actions. Lazy projection is idempotent by generation call identity;
reading the response again cannot renew action allowances. History retains the
original response text. A changed catalog fails rather than silently rebinding it.

Partial snapshots render in an opaque, inert iframe with no bridge, storage or
network. Actions become available only in the completed retained publication.
Inline `submit.params.action` names an already granted Tool with one use, one
call, two steps and a 30-second timeout. Instance state/input Tools retain source
attachment. Repeated actions, prepared handlers and explicit revision replacement
use the Tool producer's declared limits instead.

For an explicit Tool document, pass this JSON value with `format: json-render`:

```json
{
  "catalogId": "urn:berry:json-render:shadcn:1",
  "catalogVersion": "<exact version read from the installed descriptor>",
  "spec": {
    "root": "card",
    "state": {"form": {"note": ""}},
    "elements": {
      "card": {"type": "Card", "props": {"title": "Notes"}, "children": ["note", "save"]},
      "note": {"type": "Input", "props": {"label": "Note", "name": "note", "value": {"$bindState": "/form/note"}}},
      "save": {"type": "Button", "props": {"label": "Save"}, "on": {"press": {"action": "submit", "params": {"action": "save", "input": {"$state": "/form"}}}}}
    }
  }
}
```

The publisher must bind `save` to a granted Tool or existing prepared handler
whose input accepts that object. This example's domain handler owns persistence;
editing a field writes only renderer state. Instance State needs the ordinary
`access.state: instance` delegation. UI declarations confer no permissions.
An unbound declared action is refused before publication. Local state operations
do not invoke the machine. A question returning one answer to its agent still
uses `machine.user.request`, which emits its controls directly through an explicitly
forwarded output port.

Explicit document authoring is one call:

```javascript
machine.ui.publish({format: 'json-render', title: 'Planner', fallback: 'Shopping planner',
  document: {catalogId, catalogVersion, spec}, actions: []})
```

The host serializes and validates the document through this adapter. Resource
files and a separate publication API are not part of generated UI. Compositions
that review before display pass this same document to machine.ui.publish after acceptance.

## Finite profile and boundaries

- One complete document, 256 KiB, 256 elements, depth 32 and at most 1,024
  expanded tree nodes. Unknown components, properties, events, catalogs and
  versions fail explicitly. All references must resolve and cycles are refused.
- Top-level dynamic props use `$state` or `$bindState`; referenced values must
  exist and match the component type. Visibility is a boolean or a state equality
  condition. Tabs bind their selected value; conditional child panels show its
  content. Static child composition is supported.
- Events use the fixed `submit` bridge or local `setState`, `pushState`,
  `removeState`, `validateForm`. No model-authored code, navigation handlers,
  confirmation flags, action chains, custom functions or repeat loops are admitted.
- Rendering uses packaged host code in Berry's existing isolated web surface.
  This is not native Android rendering, a remote catalog loader, full upstream
  json-render interoperability, live A2UI transport, or an unbounded patch session.
  Inline streams are finite: 512 KiB of response text, at most 1,024 patches, and
  the same complete-document bounds. Move/copy/test operations are not admitted.
- Save/Load draft in the standalone Resources view retains view state through
  the common versioned draft API. Conversation placement omits these management
  controls and the outer publication chrome; action recovery remains available.
  Domain records use bound actions. The exact action/input/request ID is retained
  by the common client outbox before dispatch. Lost acknowledgement is recovered
  explicitly and does not create another accepted execution. Result observation
  is bounded; closing the view does not cancel accepted work.

The host supplies its selected theme as presentation context to both previews
and completed forms. Palette changes preserve the mounted form and local edits.
Content sizes intrinsically inside the conversation; tables keep their internal
scrolling. The installed layout reserves space for carousel arrows and wraps tabs.

## Verification

`tests/ui-catalog.test.ts` covers admission, independent consumers, restart,
unchanged action identity, missing action binding and changed renderer refusal.
`tests/content-loading.test.ts` covers ordinary load and the negative grant case.
`npm run test:catalog:ui` exercises real shadcn controls, tab visibility, a table,
form state, isolated origin, hostile text, drafts, browser restart and lost-reply
recovery with one durable effect and no agent installation.
`tests/ui-response.test.ts` and `npm run test:response:ui` cover direct native
output, inert partial previews, cancellation/refusal, captured grants, changed
renderer refusal, action deduplication and historical reopening.
`scripts/ui-live.ts catalog` exercises the shipped DeepSeek assistant authoring
and operating this format. These checks do not replace the separate installed
desktop photo-diary product gate.

Upstream: [catalog and registry](https://json-render.dev/docs/catalog),
[shadcn components](https://json-render.dev/docs/api/shadcn),
[React renderer](https://json-render.dev/docs/api/react).

## Updating a catalog

One validator and renderer implementation consumes immutable catalog artifacts.
The current catalog supplies newly prepared agents. A trusted distribution may
also carry captured catalog artifacts under `dist/captured/<version>/`; those
snapshots do not become current-name selections. `UIHost` reconstructs their
complete `machine.ui.publish` Targets, and HostComponents offers a retained binding only
when the whole original Target occurs in an accepted preparation. Publications,
completed inline responses and inert previews select their original renderer.
Removing its artifacts refuses that renderer; it does not substitute the current
catalog or rewrite a preparation. Changed stream implementations are unsupported
unless their protocol is separately qualified.

A standalone `AgentPermissions` publication is the narrow presentation exception:
after validation against its intact original catalog, it uses the installed access
card's client and styles when its component descriptor matches exactly. It must
contain only that component, with no state, event bindings, visibility condition
or children. This keeps existing conversation access controls visually current.
The original document, publication, Tool identities and explicit grant operations
are unchanged. Authored applications, stateful cards and inert previews retain
their captured renderer; missing or altered captured catalogs still refuse.

`npm run desktop` carries the installed catalog resources during its build and
refuses a prebuilt candidate that omits one. For a separate distribution build,
set `BERRY_UI_CATALOG_SOURCE` to the verified prior
runtime's `adapters/json-render/dist` directory. `scripts/ui-catalogs.ts` carries
its original and already captured resources into the candidate and verifies their
catalog digest. This copies only packaged renderer resources, never machine data,
grants, provider credentials or old host implementations. A distribution update
must qualify the actual retained preparations and preserve these resources.
Changed assistant instructions take effect in explicitly selected new
preparations and new conversations; existing programs retain their accepted code.
