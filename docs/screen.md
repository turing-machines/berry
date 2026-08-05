# The screen — tape-mapped generative UI

*Design note for the screen layer. Extends §7 of [concept.md](concept.md);
nothing here touches the waist. Market survey: July 2026.*

## 1. What the market settled on

Generative UI stopped being a per-framework feature in 2026 and settled into
layers, with a détente between the two big camps:

- **MCP Apps** (`io.modelcontextprotocol/ui`, ratified 2026-01-26, Linux
  Foundation) — *developer-authored* HTML mini-apps in sandboxed iframes,
  JSON-RPC over postMessage. The standard for third-party UI inside chat
  hosts; ChatGPT, Claude, Goose, VS Code all ship it. Web-only payload.
- **A2UI** (Google, v0.9, v1.0 RC) — *agent-composed* UI as data: a flat JSON
  component list with id references plus a separate data model, streamed as
  JSONL, validated against a **client-owned catalog**. No code execution at
  all. Renderers: Lit, Angular, Flutter, React; SwiftUI/Compose on roadmap.
- **AG-UI** (CopilotKit) — the agent↔frontend event transport the formats
  ride on. Adopted by LangGraph, CrewAI, ADK, Microsoft Agent Framework, AWS.
- The consensus rule of thumb: *"MCP Apps when the developer owns the app;
  A2UI when the agent composes the interface."* The winning pattern for
  agent-composed UI is **constrained authorship**: the model emits a flat
  declarative tree over a catalog the client owns (A2UI, Vercel json-render,
  Open-JSON-UI all converged on this shape independently). Model-authored raw
  HTML survives only inside sandboxes (Claude Artifacts, Gemini Dynamic View)
  — it works but costs ~100x more output tokens than component composition
  and cannot reach native or terminal screens.

Berry's position follows from its system prompt: the machine composes
interfaces, so **the payload is data over a catalog — the A2UI shape — with
sandboxed HTML as a browser-only escape hatch**. We adopt the shape, not (yet)
a dependency: v1.0 of A2UI is still an RC, and Berry's surface payload is a
deliberate subset that can become literal A2UI when it freezes.

## 2. The tape contract

Everything below is convention above the waist — refs, blocks, and steps the
core already has. No new systool, no new block type.

**A surface is self-declaring content.** An interface is a block whose
payload says so itself — a full HTML page or a `{"surface"}` spec. The
newest such block on a line *is* that line's screen — a page always, a spec
when it asks for the pane (`"placement": "screen"`, §3; by default a spec
is a card in the feed); producing one is the whole act of showing it. `ref("screen")` **pins** a particular block
instead — the way to bring an older artifact back. A pin always
materializes: a page as a page, a data block by its media, prose as plain
text — an explicit act must never succeed into silence, so a fumbled pin
shows what it hit instead of hiding it. Content over ceremony: there is no
naming ritual to get wrong, which removes an entire class of model
sequencing errors by construction.

**A display is an observer of that ref.** Displays already watch the tape
through the port (§7: output is reading). When the `screen` name moves, a
display resolves the block it points to and materializes it however it can.
The tape stays the single source of truth; a display holds no UI state that
is not derivable from the tape.

**Input is an external step.** A user action on a rendered surface returns to
the machine through the same admission path as chat: an event whose action
carries a `"call"` runs that tool — the call and result blocks are the act's
record — and any other event lands as a user block, a JSON object with an
`"action"` field the system prompt teaches the machine to read as a screen
event, not prose. This is the A2UI action loop expressed as tape I/O.

**History is free.** Old surfaces are old blocks: any past interface can be
re-shown by moving the ref back, diffed, or branched — the same way as any
other tape content. Nothing is ever lost.

## 3. Payload conventions

A display decides how to render a surface block by looking at it:

| Payload | Rendered as | Displays |
|---|---|---|
| JSON with a `"surface"` envelope | component tree over the display's catalog | all |
| a full HTML page (`<!doctype`/`<html`) | sandboxed iframe / WebView | browser-class only |
| anything else (text, markdown) | plain text | all |
| `data` block | by its `media` type | capability-dependent |

The `"surface"` spec is a flat adjacency list — the LLM-friendly shape every
mainstream format converged on (streaming-safe, order-free, patchable):

```json
{"surface": {
  "root": "main",
  "components": [
    {"id": "main", "type": "column", "children": ["title", "refresh"], "gap": 12},
    {"id": "title", "type": "text", "text": "Sales today", "size": "title"},
    {"id": "refresh", "type": "button", "label": "Refresh", "action": {"name": "refresh"}}
  ]
}}
```

Rules a renderer enforces (data, not code — the A2UI security model):

- components are validated against the display's catalog; an unknown type
  renders as a labeled placeholder, never breaks the surface;
- children are referenced by id; cycles are cut by a visited set; a dangling
  id renders as a placeholder, and a root that names no component detaches
  to the forest of unreferenced components — an interface never renders as
  silence;
- interactivity is **named intents only** (`action`), round-tripped to the
  machine; no scripts, no eval, no expressions in v1;
- HTML payloads render exclusively inside a sandbox (iframe `sandbox`
  attribute on web; a WebView with injected CSP on native) and communicate
  only via postMessage → action events. Terminal and GL screens simply do not
  render them.

**Placement.** A spec renders as a card at its message's place in the
feed — **the default, matching both the model's prior ("my answer
shows in the chat") and the industry's ("every app initially appears
inline")**. Taking the line's face is the explicit act: `"placement":
"screen"` inside the surface object, next to `root` — for dashboards and
big artifacts. HTML always takes the face, never the chat. The session's
hard lesson, promoted to law: a default that fights the model's prior is a
standing bug factory — the model's natural emission must do the natural
thing. Action events from a
card carry `"at"` — the hash of the card's block — beside `"action"` and
`"screen"`. Content addressing is the message scoping other stacks build
session machinery for: any card in the scrollback stays live, because its
identity is its block. A page becomes an interface only as the entire
message (one markdown fence is tolerated); prose around a page is a
quotation and stays text. A spec, by contrast, may ride with prose — models
caption their artifacts, and fighting that prior loses: exactly one fenced
`{"surface"}` in a message renders (face or card per its placement), and
the surrounding words stay in the feed as its caption. Two fenced
specs in one message is a discussion, not an interface — both stay text.
Nested component objects inside `children` are read charitably and
flattened; ids remain the canonical form.

**Data, bound and patched.** A spec may carry `"data"` beside
`"components"`, and any component property may be `{"path": "/a/b"}` — a
JSON Pointer into that data, resolved at render (the A2UI binding model;
literals stay legal everywhere). A later block `{"surface": {"at": <hash>,
"data": {...}}}` — no components — is a **merge patch** (RFC 7386: objects
merge deep, `null` deletes) feeding the surface it names; without `at` it
feeds the line's current face. The feed shows it as `⊕ data updated`;
the surface re-renders in place, nothing is redrawn. Inputs write into the
data at their `"path"` (default `/<component id>`), and **every action
event carries `"data"`** — the overlay of what the user changed — beside
`action`, `screen`, `at`: Action.Submit semantics with no wiring. A full
spec carrying `"at"` is an **update**: it replaces the surface at that
block in place — face or card — and shows in the feed as
`⊕ screen updated`; a surface-called tool may return one, or a patch, and
the screen follows.

**Surface-called tools.** A tools cell value may declare `"visibility": ["model",
"surface"]`; absent means model-only. A tool visible to `surface` answers
screen events directly: an event whose action is `{"call": "name", "args":
{...}}` is executed by the port through the core's dispatch — no model
step runs, the call and result blocks ARE the act's record on the root
line (no message doubles it), and args are the event's `data` overridden
by explicit `args`. The machine sees the pair in its window on its next
turn; a FAULTED result is unseen input under the reactive law, so the wake
after the event earns a repair turn with the fault in view. Systools are
never surface-callable — the gate sits where systool-ness is decided, and
no cell's claimed visibility reopens it. A tool not visible to `model` is projected by the image
but neither declared to nor callable from a step — the MCP Apps visibility
split, expressed as a field of the cell value. A surface tool that answers with a
data patch is a surface that updates itself without spending a model step.

## 4. Displays are devices

Per §7, a device is description blocks plus a driver. A display's
*description* is its **catalog** — which component types and payload kinds it
renders; its *driver* is the renderer. The taxonomy this design must carry:

| Display | Catalog | Driver |
|---|---|---|
| terminal (`main.ts`) | text only | print; show a pointer for rich payloads |
| Expo app (web + iOS/Android) | the v1 catalog below + sandboxed HTML on web | JSON tree → React Native components |
| future: native GUI / GL | its own primitives (scene nodes, draw lists) | a peripheral process observing the same ref |

v1 catalog of the Expo screen: `column`, `row`, `card`, `text`, `button`,
`textfield`, `image`, `divider`, `badge`, `progress`, `spacer`, `list`.

Catalogs live where the concept points: **on the tape, published by the
port, authored by the display**. A display announces itself when it attaches
(`{type: "display", kind, catalog}`) — its vocabulary and its viewport,
bucketed so window-dragging never spams the permanent tape — and the port
publishes the announcement, redacted and size-capped, as the `displays`
entry of the system region. The vocabulary's single source is the renderer
that implements it (`surface.tsx` exports the catalog beside the switch);
the port asserts nothing on a display's behalf, so a terminal attaching
teaches the machine nothing it cannot do. The machine reads what its
screens render instead of guessing, and the system prompt teaches the
mechanism only, never the vocabulary. The entry also names `/blob/<hash>`:
every data block on the tape is addressable from the display plane, so a
page can use assets the machine `put` on the tape — textures and images
that outlive the outside world.

## 5. Every line has a screen; the client is a compositor

§7's definition, taken literally: a screen is a projection of the tape.
A feed is a projection; a drawn surface is a projection; so both are
faces of the same thing, and "window" is not an entity of this architecture
— at most it is the frame the compositor draws around a screen. The
vocabulary is two words: a **display** is hardware that materializes
projections (§4); a **screen** is the projection of one line of the tape.

- **berry's line is the root screen** — the chat and the surface berry
  draws, two faces of one screen. A wide display composes them side by
  side behind the draggable separator; a narrow one lets the drawing take
  the front, the feed a toggle away. The composer stays under both —
  the shell of the language computer.
- **Every prompt-bodied call forks a line, and that line is a screen**,
  titled by its durable name when the line was born named (the birth ref —
  a spawned run, a call line), by the tool otherwise. In the caller's feed
  the call renders as a **chip** — pressing it opens the screen beside the
  root (over it, on narrow displays; the separator drags). A **taskbar**
  lists screens, running first.
- **A screen's status is the line's liveness, decided by the core's own
  readers — never a local rule.** A screen ends structurally: a merged
  result whose second parent sits on the line (the synchronous return), or
  the closing signature (`closes` in the reader library — the ref
  re-binding the line's own name, authored by that name). A spawn's ack
  result never ends anything — the run is still working when it lands.
  One dress everywhere (chip, panel bar, taskbar): a live line wears the
  green dot; an ended one is dotless and softly faded — the name keeps
  full ink, for a chip too faint to find fails as a handle. When the port
  states quiescence (nothing runs), screens whose ending signal fell
  outside the replayed tail settle to done.
- **The feed is the default projection; a drawing takes the front.**
  The newest self-declaring interface a line produces becomes its screen's
  face (a newer `screen/<name>` ref can pin another), and the feed
  stays one toggle away (the log view) — an OS shows an app's UI, not its
  stdout. Action events carry a `"screen"` field naming the surface they
  came from — and `"at"`, the block hash, when they come from an inline
  card (§3).
- **Screens spawn screens.** An agent calling an agent forks again; the chip
  appears in the parent's feed, and the title bar is a breadcrumb of
  the spawn path, "berry" at the root. The call stack is the topology of the
  DAG, and the breadcrumb renders that topology, literally.
- **A merge completes the screen.** The result lands in the caller's
  feed; the screen stays on the tape, reopenable forever — screens are
  history, not ephemera.

The client derives all of it from `parents[]`, with no core support: a
block belongs to the line of its first parent; the one seam is the **branch
seed** — a `user`-typed args block whose author is not the outside user and
whose first parent is a `call` block — which opens a line; a `result`
carrying that call's id completes it. When the replayed tail clips a branch,
the display **backfills**: missing first-parents of agent-owned blocks (and
of seeds) are fetched by hash through the port until the line reaches its
call site — the root line's own past is deliberately excluded, that is what
paging is for. Code-bodied calls (`bash` and friends) open on a line like
every callee — the same seed, the same merge — so every process has a
terminal by construction; whether a trivial, already-closed process line
earns a visible chip is the display's own policy, read off the tape, never
a different topology.

### The port protocol

What a display speaks with the core — the whole of it:

| Channel | Shape |
|---|---|
| ws → client on connect | `state`: model, block count, tools, names, `history` (recent tail), `historyStart` (its tape index) |
| ws → client, live | `block`: the block plus `i`, its tape index; `busy` / `idle`; `error` |
| client → ws | `say`: a user message (the port redacts and appends it) |
| client → ws | `display`: the display's announcement — kind and catalog text; the port publishes it as the `displays` system entry |
| `GET /state` | the state without history |
| `GET /block/<hash>` | `{block, i}` — one block with its index |
| `GET /blocks?before=<hash>&n=` | `{blocks, start, done}` — a page of older history; `done` means genesis reached |
| `GET /blob/<hash>` | a data block's raw bytes with its media type — tape-hosted assets for pages |
| `POST /put?media=&name=` | body bytes (≤64 MiB) → a data block by `user`: attachments enter the tape here, the same shape the machine's own `put` writes; an empty `say` after them wakes the machine without words |

Indices order everything: pages loaded backwards, live appends, and blocks
fetched by hash all slot into one projection regardless of arrival order.

### The tape viewer

The client's built-in explorer — the machine's own git log, distilled from
the practices of commit-graph clients, block explorers, and agent-trace
viewers: a virtualized list in tape order with a lane rail for branch depth
(list-first, never a canvas); typed one-line summaries with monospace
hashes that copy on press; facet chips by block type plus payload search; a
detail drawer that keeps the list in place, showing the full payload and —
what content-addressed explorers cannot do — parents *and* children as
navigable links; ref names as chips on their target rows; live-tail with
the same jump-back button, paging back to "— genesis —".

The terminal driver shows the same structure as indentation (its trace
prefixes nested calls) — a compositor detached to one dimension.

## 6. What stays out

- **No UI protocol in the core** (§11). The core gained nothing here: a
  surface is a ref, a spec is a block, an action is a step — and a
  surface-called tool is the same dispatch entered from the port.
- **No streaming machinery** in v1: a surface arrives as one block. The flat
  list is already the streaming-safe shape; JSONL partial rendering is a view
  concern for later, not architecture. Data patches already cover the live
  case: what streams is data, not trees.
- **No third-party dependencies** in the renderer: the v1 catalog is ~a dozen
  React Native primitives. If the surface spec becomes literal A2UI at v1.0,
  official renderers become drop-in candidates — that is the point of
  adopting the shape now.

## 7. Evolution map

1. **v1 (this design, shipped):** the `screen` ref plus per-line
   `screen/<name>` surfaces; Expo renderer with the catalog above; HTML
   hatch on web via sandboxed iframe; actions as JSON user messages; inline
   cards (`placement`) with block-hash provenance; the data model with
   JSON-Pointer binding, merge patches, and the input overlay on events;
   surface-visible tools run by the port; line screens with a taskbar,
   breadcrumbs, and a draggable separator.
2. Native WebView escape hatch (react-native-webview, injected CSP) and, if
   hosting third-party MCP servers ever matters, an MCP Apps bridge on
   browser-class screens.
3. A GL/native peripheral display: same contract — self-declaring content,
   a port-published catalog of its own — the proof that the base was laid
   right. (Display-published catalogs shipped: the port sets `system/displays`.)
