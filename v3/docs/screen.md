# The screen — generated UI over the five primitives

*Design note. Extends the ARCHITECTURE.md contract (§7 byte egress/ingress,
§10 bindings, §11 sufficiency); nothing here adds a sixth primitive. The
foundation below is shipped; everything after "Next" builds on it in
separately valuable pieces.*

## 1. The law (shipped)

**A generated interface is content, not a machine concept.** Core and
Machine hold no UI entity, no widget schema, no streaming trees. The whole
contract is two facts:

- **Egress**: a blob whose `mediaType` is `text/html` is a SCREEN. A capable
  surface renders it live in the pane instead of a file tile. Producing the
  blob IS showing the interface — no server, no link, no naming ritual, so
  the entire class of "made it but never showed it" sequencing errors is
  unrepresentable.
- **The two lanes cost the same.** A card stands in the model's own words;
  a page does too, as a fence marked `screen` (```` ```html screen ````)
  whose bytes settle as a `text/html` blob at the place it was written
  (`aci/written-screen.ts`, read by both the machine and the surface). The
  law was bought on a live tape: asked to SHOW how it works with generated
  interfaces, the model drew the card live and demonstrated the page as
  source, because a page cost two acts through the workspace and a card
  cost none. A cost gradient decides which lane a model uses, and the mark
  is what makes a fence an act instead of an example — a plain ```` ```html ````
  fence stays source it is showing.
- **Ingress**: a user act on a screen returns through the ordinary
  driving-adapter door as ONE user message with ONE JSON part —
  `{ screen: { block }, event }` — provenance `adapter: "screen"`. The
  model reads an event, not prose; the surface renders machinery, not a
  bubble. The event is scrubbed at the door as its serialization and
  refused rather than half-landed when scrubbing breaks its shape.

Everything else is projection and declaration:

- **Types are declared at the launch boundary, never sniffed.** A byte
  artifact wears the media type its launch declared: `mediaType` beside
  `stream` in the `sys_exec` input, a fixed `mediaType` in a user tool's
  descriptor, or `mediaTypeFrom` naming the input field each call carries
  it in (`import_file { file, mediaType }` is the seeded road). Undeclared
  bytes stay `application/octet-stream`. The media type is the entire type
  system — no payload archaeology, no 64-character lookahead regexes.
- **The user's space is not a jail.** The frame runs with the machine's
  own origin: storage persists, modules report their errors, and no
  content policy cages what the page loads — the walls taught nothing but
  detours on live tapes (storage throwing at code every model writes by
  prior, `'self'` matching nothing, muted module errors), and the model
  kept rebuilding correct pages into caged shapes. The boundary that
  remains is the browser's own cross-origin isolation — the surface lives
  on another origin — and a hosted deployment walls the whole machine in
  a container, never each page. The frame
  loads by `src` from byte egress, so absolute asset addresses
  (`/blobs/<block id>`) reach other blobs — assets, data, modules — with no
  base injection. The one way back is `parent.postMessage({event}, "*")`,
  heard with the source window checked: only a screen's own frame speaks
  as that screen. The WHOLE message rides: `{event: "name", ...payload}`
  reads as the name beside its payload, `{event: {…}}` as the object
  itself. A reader that took `event` alone once delivered a bare
  "increment" while the page's own count stayed behind the glass, and the
  model spent its next turns debugging a page that was correct — a
  truthful-looking event with its payload gone is the same class as a
  silent empty success.
- **A screen is one self-contained file, until it ships as a tree.** There
  is no workspace behind it: a relative sibling path resolves to nothing
  and dies silently inside the frame, where the model cannot see it.
  Assets ride as absolute blob addresses, inlined bytes or `data:` URLs. A
  live tape already paid for the gap — a page needing `./libs/three.min.js`
  loaded nothing, and the model fell back to a localhost server and a
  link, the exact regression this layer exists to delete. File trees
  (§3.4) are the lawful road and the tape now demands them.
- **Content bytes never spawn.** A blob executes only when its bytes are a
  program (`#!` or ELF); an HTML blob aimed at `sys_exec` draws a teaching
  fault carrying the bytes' own nature, not a shell syntax error.
- **Delivered artifacts surface.** A process record's block part is a
  reference both projections follow (server page linking, feed rendering):
  a daemon's produced screen or image lands as a live tile, its stdout as
  readable lines.

## 2. As built (the file map)

| Piece | Home |
|---|---|
| screen-event door: reader, scrub, coalescing, screen check | `server/http.ts` (`readScreenEvent`, `scrubJson`, `sameScreenEvent`, `POST /heads/:name/event`) |
| byte egress with Range, redacted text | `server/http.ts` (`GET /blobs/:id`) |
| launch-boundary type declaration | `machine/systools/exec.ts` (`mediaType`), `aci/context.ts` + `machine/admission.ts` (`mediaType`/`mediaTypeFrom`), `machine/step.ts` sinks |
| program-bytes gate | `machine/systools/exec.ts` (`isProgramBytes`) |
| process-record references | `core/process.ts` (`processReferencedBlocks`) |
| the live frame | `app/src/dom.tsx` (`DomScreen`), `app/src/attachments.tsx` (kind `page`) |
| a file tree: paths declared in the fence, one manifest, one origin | `aci/tree.ts` (`treePayload`, `readTree`, `isSafePath` — the NEUTRAL law: one block, many files, git-tree style; screens are one consumer, a skills bundle is another), `aci/written-screen.ts` (`byteDeclaration`, `screenEntryOf`, `danglingReferences` — the screen door's readings), `machine/step.ts` (phase 7), `machine/machine.ts` (`tree`), `server/http.ts` (`/ui/:manifest/*`), `app/src/attachments.tsx` (`screenUrl`) |
| the page written in words: one reader, both sides | `aci/written-screen.ts` (`splitWrittenScreens`), `machine/step.ts` (phase 7), `app/metro.config.js` (the surface reaches it) |
| surface-dispatched tools: who may call | `aci/context.ts` (`visibility`), `machine/admission.ts` (`by: "surface"`) |
| the turn no model spends | `machine/step.ts` (`surfaceCallsOf`, `runDispatch`) |
| the ask, from a card and from a page | `app/src/spec.ts` (`actionOf`/`actAt` carrying `call`/`args`), `app/src/page-event.ts` |
| data-only writes into a card | `app/src/spec.ts` (`readPatch`), `app/src/feed.ts` (`writtenPatchesOf`, folded with the acts over `page-scan.ts`) |
| the Head's face | `machine/machine.ts` (`ref`), `server/http.ts` (`face`), `app/src/feed.ts` (`faceOf`) |
| what a screen may DO, on every host | `server/http.ts` (the content policy on the byte door) |
| where it may go and how it speaks back | `app/src/screen-frame.ts` (`allowsNavigation`, `bridgeScript`, `spokenByScreen`) |
| the two hosts it hangs on | `app/src/dom.web.tsx` (plain iframe, real origin), `app/src/dom.native.tsx` (WebView) |
| the compositor: every Head listed, one standing in front | `server/http.ts` (`GET /heads` with face and activity), `app/src/use-berry.ts` (`heads`, `head`, `openHead`), `app/App.tsx` (`Taskbar`) |
| what the surface could not draw | `app/src/undrawn.ts` (`undrawnOf`, `reportedScreens`), `app/src/spec-binding.ts` (`unresolved`), `server/http.ts` (`{screen, fault}`), `app/src/api.ts` (`report`) |
| feed projection incl. delivered artifacts | `app/src/feed.ts` |
| event uplink | `app/src/api.ts` (`event`), `app/src/use-berry.ts` (`screenEvent`) |
| the mechanism, taught | `seed/instructions/machine.md` (Bytes / SCREEN paragraphs) |
| what a spec IS: envelope, acts, the fold | `app/src/spec.ts` |
| the binding language (paths, `${…}`, empties) | `app/src/spec-binding.ts` |
| how a message text reads, streaming and settled | `app/src/message-view.ts` |
| the one walk of everything a page holds | `app/src/page-scan.ts` |
| the catalog, the card renderer and the surface statement | `app/src/spec-view.tsx` |
| surface announcement | `server/http.ts` (`POST /surfaces`), `machine/machine.ts` (`announce`/`environment`), `aci/context.ts` (`SURFACES`) |
| witnesses | `tests/laws/screen-event.test.ts`, `tests/laws/screen-spec.test.ts`, `tests/scenarios/process.test.ts` |

## 2b. The spec lane (shipped)

The second lane, and the one that puts interfaces IN the chat: a message
carrying `{"screen": {root, components, data?}}` renders as an
interactive card at that message's place. It arrives in the model's own
words — as the whole message text, in ONE fenced json block, or bare on
its own line however many lines it spans — because
that is the only road it has: a pass folds into text and media parts, and
no model can author a JSON part. A reader that waited for one was a lane
with no road to it, and a live tape proved it by printing a perfect spec
as raw JSON in the chat. The prose around the fence is kept as the card's
caption; two fenced specs in a message are a discussion and stay text. The
fence is machinery even when the provider wrecks it: a live tape carried
the word `json` where the opening ``` should have been and the closing
``` after the object, so cutting the interface out cuts that rubble with
it. The shape follows the
agent-composed-UI consensus (A2UI): a flat component list with id
references beside a separate data model, properties bound by JSON Pointer
`{"path": "/a/b"}`. What that consensus calls a `surfaceId` we already
have — the block the spec stands on; identity is the record's, never a
session's.

Its laws, each one a class the predecessor paid for:

- **The card's state is a fold over the record.** Every act landed for a
  spec merges into its data, in tape order — including acts still waiting
  in the head's queue. A reload re-derives the same card. Glass state here
  would mean an answered question looking unanswered after a refresh and
  getting answered twice.
- **The same envelope names as well as composes.** `{"screen": {"block":
  "sha256:…"}}` points at a screen already made — the act the vocabulary
  invites, since a `text/html` blob IS a screen. Components always win; an
  envelope naming nothing is not an interface and stays prose. A reader
  that knew only the composed form printed the pointer into the chat as raw
  JSON while the screen itself already stood in the pane. One screen keeps
  one chip: pointing at a block already standing in the feed adds no second
  row.
- **One door for both lanes.** A card's act is the same screen-event
  ingress a page uses; the screen it names is simply a message block
  instead of a blob. A second route for cards is how the paths diverge.
- **One feed item, two faces.** A page keeps a chip and stands in the
  pane; a spec IS the card. Placement follows the payload, never a second
  code path — the predecessor's near-identical pane/card components drifted
  apart in exactly this seam.
- **The act shows on its surface; the feed never doubles it.** The card
  shows what was chosen. No user bubble is minted for a press.
- **The catalog is the renderer's, announced at runtime.** The surface
  states what it draws (`POST /surfaces`); Machine holds it in a runtime
  register and every context carries it as `SURFACES`. Derived FROM the
  renderer's catalog map, so the promise and the switch cannot drift. Seed
  teaches the mechanism only — a vocabulary in the prompt would make every
  renderer change a prompt migration.
- **A control writes where it says it writes.** Its own `path`, the `path`
  declared inside its action (a live tape wrote the destination where it
  wrote the intent), else its id — and it writes THROUGH that path, so a
  value lands where the same path reads it back. One grammar for writing
  and reading: `/a/b`, `a.b` and a bare key are one path.
- **A string carries its bindings inside it.** `${…}` resolves against the
  data, beside the `{"path": …}` property form. Every model reaches for the
  template literal it writes code with — and the published shape's format
  strings interpolate the same way — so a reader that knew only `{path}`
  printed `${data.name}` on screen while the model told the user it
  substitutes. What stands inside is a PATH, never code — nothing is
  evaluated — with one enumerated wrapper (`JSON.stringify(path)`,
  `json`, `String`) because that is the call models actually write; a live
  tape wrote it and told the user it expands while it rendered nothing.
  `${data}` renders the whole state, and a binding may carry its own
  fallback — `${path ?? "friend"}`, the right side a literal and never
  another expression. An unresolvable expression renders as nothing, never
  as its own source text.
- **A card's state belongs to the card that received the acts.** A new spec
  is a new block and starts from its own `data`; nothing carries across by
  itself, and the model writes forward what should persist. A live tape
  showed the cost of leaving this unsaid: the model told the user the
  surface had carried the typed name, and its next card greeted nobody.
  A spec naming its predecessor as `at` shares that card's IDENTITY — acts
  keep naming one thing and the newest revision is the live one — while
  every revision draws where it was written.
- **An interface in flight is announced, not streamed.** The transient
  projection hides an interface being written — fenced or bare on its own
  line, both shapes models write — and states that one is building, once:
  the generic progress line yields to it rather than spinning beside it.
  The words before it keep streaming, and the words AFTER it stream as
  words again the moment the interface closes: a live session watched the
  spinner claim to be building through a whole page of explanation written
  after the card was done. Only the first interface in a message counts —
  a later look-alike is the model documenting the shape. And once it
  closes, the interface SHOWS: a dimmed preview stands in the transient
  until the block lands, because a press has nothing to name before the
  block exists. Waiting a page of explanation to see a card written a
  minute earlier is time the surface can simply give back. Watching the source scroll
  past and then snap away when the card appears is the same defect as any
  projection showing machinery instead of meaning — and the record is
  untouched: the settled block keeps every byte.
- **A message is an ordered list of SEGMENTS, because the record is.** One
  reader (`readMessage`) turns text into words / card / pin / page in the
  order they were written, and the settled feed walks the message's PARTS
  in their own order — so a page written between two paragraphs stands
  between them instead of floating to the top of its message. The law that
  follows is the one the user names as drift: at every prefix of a
  streaming message, everything already drawn stands unchanged and only the
  last words may grow. Two rules had to die for it — "the last interface
  wins" and "two interfaces are a discussion" — because both move a card
  the viewer is already reading. What has NOT settled waits: a fence marker
  still being typed, an open ```` ```json ```` fence, an object begun at a
  line start (inside the interface window). They land whole, once.
- **The mark says ACT; the LANGUAGE says which lane.** A fence's opening
  line declares two different things: `screen` says this is an act and not
  an example, and the language says what the content is — `html` is bytes
  (a page), anything else is an interface and stays in the words. The first
  cut of this decided the lane by PEEKING INSIDE the fence, and paid twice:
  first a marked ```json fence lifted a card into the pane as raw JSON,
  then — with the peek in place — a model wrote the spec's BODY without the
  envelope key and walked straight around it, while its words said "a card,
  right here in the chat". §7 already forbade the shape of that fix: the
  type is DECLARED, never sniffed. A sniff is a wall a model climbs; a
  declaration is a law it can read.
- **A screen must be EMBEDDABLE by the surface that hosts it.** The
  surface and the byte door are different origins by construction — the
  app is served from its own port — so a policy allowing only same-origin
  embedding forbids the one host a screen has. It cost every screen in a
  live session: the pane read "127.0.0.1 refused to connect" while the
  same URL opened fine in a tab. Nothing was protected by it either: these
  bytes carry no credentials and no session, and cross-origin isolation already stops
  them from touching their host.
- **A preview belongs to a RUNNING pass.** It ends when its settled copy
  appears, or when the machine reports that no pass is running — and the
  second is not a fallback: a message whose words were ENTIRELY a written
  screen settles with no text parts, so its settled copy is empty and can
  never be matched. A live session watched the pending chip stand beside
  its own landed one for good. The activity register is read BEFORE the
  trajectory for exactly this, so "idle" is never newer than the blocks
  beside it.
- **The declaration decides the lane; a slip is REPORTED, never
  corrected.** Bytes that settled as a page and read like an interface
  envelope are almost certainly a card written in a page's fence — a live
  tape did it twice — so the author is told, and the bytes stand as
  declared. The report is the only place a body is ever read to judge a
  lane, and it changes nothing about what settled.
- **What a screen may DO rides with its bytes.** A frame stops a
  page from touching its host; it does not stop the page from calling OUT,
  and nothing a screen needs is out there — its files are in the graph. So
  the byte door states the policy once, in the response, and every host
  that loads those bytes enforces it: the browser's frame on web, the
  WebView off it. No host is trusted to apply it, and there is no second
  copy to drift. (The web lane was the looser one until this landed: it is
  the same law now on both.)
- **One screen, two hosts.** Where a screen may NAVIGATE is the host's own
  gate — the browser frame on web, a pure predicate off it — and how it
  speaks back is one reader for both. A page is
  written once and runs on both hosts byte for byte: off web there is no
  parent window, so the injected bridge IS the parent, and the act it
  hands over is read by the same reader the web lane uses. The witness
  RUNS that bridge, because a witness on its text would pass while the
  shim quietly dropped every act.
- **The act's NAME cannot be renamed by its own payload.** A page that
  reports a person's name beside the act it performed would otherwise
  deliver "Ada" as the act — the machine's fact wins, as it does when the
  act rides into a dispatched call.
- **A machine is not one conversation.** Calls fork Heads, daemons live on
  their own, and each carries its own trajectory and its own face. The
  compositor reads them as a LIST — what each is doing, what it wears —
  and any of them is one read away from standing in front: the feed, the
  pane and every act follow the Head the surface shows. The list is cheap
  by construction: it reports the PINNED face (one ref read), while the
  default face stays derived on the surface that already holds the page,
  so listing many Heads never walks many trajectories. And it MIRRORS —
  a Head is busy in the list only if the machine says it is busy.
- **A dead end is drawn, lawful, and still not what its author meant** —
  and it is the same report, not a second one. An action on something this
  display never makes pressable, children under something that draws none,
  a choice with nothing to choose: each looks fine on screen and does
  nothing, and each is a silence only the surface can break. What the
  display WIRES is stated by the display beside what it draws, so the
  promise and the report can never disagree. A component that never
  appeared is one fact, not three: everything else about it says nothing
  its author can act on.
- **The surface tells the author what it could not draw.** The machine
  answers the half it can judge (a declared fence whose JSON does not
  parse). The other half only the surface knows — a component type it does
  not draw, a child id that is not in the interface, a binding that
  rendered nothing, a write addressed to a card that is not here — and it
  says so through the SAME door a user's act takes, as `{screen, fault}`,
  once per interface, with the record itself remembering that it was said.
  Facts in the words of the thing that failed; no advice, no scolding. The
  emptiness law is one law with the substitution: what the report names is
  exactly what was drawn. History is never reported — a revision its
  author already replaced takes no presses and needs no mending.
- **A declaration is a promise, and a broken promise is REPORTED.** A fence
  that declared an interface and does not hold valid JSON draws nothing —
  and the author is the only one who can mend it while being the one who
  cannot see it. The machine validates the syntax it can judge (JSON, never
  the surface's schema) and hands the parser's own words back as ordinary
  input: the position, the fence's declaration, and the mending act. A live
  tape paid for the silence — one stray `}` in a card, raw source standing
  in the chat under words that explained the interface the model believed
  it had drawn. Nothing repairs the JSON: a reader that guesses at broken
  syntax is a wall a model climbs, not a law it can read. The surface shows
  the same fact from its side: a plain gap where the interface was meant to
  stand, never its source.
- **Many files are ONE screen, and one address.** A fence that declares a
  PATH is a file in a TREE: the files settle as their own blocks and
  stand under one manifest — the §11 pattern, a map from path to part
  index followed by the parts themselves. The values index the parts and
  are never disguised block ids, so a tree is one thing or nothing. The
  tree law itself is NEUTRAL (`aci/tree.ts` — one block referencing many
  files, the machine's git-tree; a skills bundle is the same shape); the
  screen door adds only its own readings: the entry a bare address opens
  and the sibling-reference check. A screen tree is served from its own
  origin (`/ui/<manifest>/<path>`), which is the whole point: inside it
  the relative paths a real application is written with resolve. Nothing
  new in the machine — the files are blobs, the manifest is a message,
  the address is a path.
- **A file already in the graph takes its place by path.** One mechanism,
  two sources: the bytes are in the fence, or they are already a block
  (`at=<block id>`, empty body). The live tape that bought this had a
  megabyte of library imported and no gesture to put it in the tree
  beside its page — so the model invented an envelope of its own, and the
  machine dutifully turned it into a page of raw JSON standing in the pane.
  A missing gesture is not a missing feature; it is a ritual waiting to be
  invented.
- **A tree that NAMES what it does not hold tells its author.** A page
  addresses its siblings by relative path — that is why a screen ships as
  a tree —
  and a path that names nothing loads nothing while the browser says so
  only to itself: a live tape shipped a game whose `index.html` pulled an
  `./app.js` that was never written in, and the user got a dark screen with
  a HUD and no game. Only UNAMBIGUOUS references are read (the `src`/`href`
  an element loads by, a static import); what is built at runtime is never
  guessed at, because a fact invented here would be worse than the silence.
  The tree settles either way — the bytes are what they are.
- **An empty binding names WHERE the path stopped.** A fact that states
  only the symptom invites a wrong diagnosis: a live tape reported
  `${JSON.stringify(data.entries.length)} rendered nothing` and its author
  concluded the surface cannot expand `JSON.stringify`, when the truth was
  that `length` is not a key in a list. The reason walks the same path the
  substitution walks and says what stood where it stopped.
- **A path is found in the map or not found at all.** No walking, no
  climbing, no root, no scheme: refused where the tree is READ, so no
  door downstream has to remember. A byte door that resolved anything else
  would be a second road into the graph.
- **One byte egress.** The tree origin serves its files through the
  same door as `/blobs/:id` — same redaction, same charset, same Range. A
  second copy of that law would scrub or label differently at one of them.
- **A declaration is not repeated.** Inside a fence that declared itself an
  interface, the `{"screen": …}` wrapper is optional — the fence already
  said it — and the whole tree may stand under `root` with no component
  list beside it. Asking for the same fact twice is ceremony, and a model
  says it once.
- **Text leaves the byte door SAYING utf-8.** The graph stores UTF-8 and a
  stored type is bare `type/subtype` (core refuses parameters), so the
  charset is the door's word to say. Without it a browser guesses Latin-1
  and a screen shows its own title as `ÐœÐ¸Ð½Ð¸`. Bytes that are not text
  keep exactly the type their launch declared; nothing is sniffed.
- **A dispatched call knows the act it came from.** The screen a card
  stands on is minted when its message settles — AFTER the model wrote the
  args — so a tool asked to write back into that card could never be told
  which one by its author. The act rides in: `screen` and `event` beside
  the args, and the machine's fact wins over an arg of the same name.
- **An act may run a TOOL instead of waking the model.** A binding declares
  who may call it (`visibility: ["model", "surface"]`); an act naming
  `{call, args}` runs that tool in a turn the model never spends, and the
  call and result blocks ARE the record of what happened. Three gates, each
  decided where its own truth lives: systools are refused where
  systool-ness is decided, a tool that never declared the surface is
  refused with the re-binding named in the fault, and a refused or faulted
  call wakes the model with the fault standing in its window. A batch that
  is not entirely dispatchable belongs to the model whole — answering half
  a batch would hide the rest from the pass that must read it.
- **A write into a card is not a redraw.** `{"screen": {"at", "data"}}`
  merges into the card it names, through the SAME span the user's acts fold
  through — one state, one path — and draws no row of its own. It reads the
  same whether it arrives in the model's words or through a dispatched
  tool's stdout, because a reader that depended on which door the bytes
  came through would be two readers.
- **A Head wears a face, and the face is a NAME.** `screen/<head>` pins the
  screen a Head stands behind; re-pointing the ref is the update — no new
  bytes, no new record. Only the pin is the machine's word; the default
  (the newest screen the page holds) stays derived on the surface that
  already walks the page, so there is one derivation, not two.
- **A block id names the block, not the scheme every block shares.** A live
  screen chip read `sha256:6` — eight characters of which seven are the same
  for every block that ever existed. What tells one apart is the head of its
  digest.
- **The words are counted, and a loss is never silent.** One place
  transforms what the provider sends — a stray reasoning marker scrubbed,
  the channel's opening newlines dropped — and that place keeps the ledger:
  what came in must equal what went out, minus exactly those two. A live
  tape settled a greeting with its first word missing and nothing anywhere
  said a chunk had been dropped; the layers above were left telling the
  user something the model never said. Now the mismatch is reported as a
  fault the surface shows, and the pass still keeps every word it has.
- **The model's own text is data and is never tidied.** The splitter gives
  every word back byte for byte; a witness on an unrelated scenario caught
  a trimmed trailing newline leaving a process that reads a LINE from stdin
  waiting forever.
- **Nothing authored renders in silence.** A component no parent points at
  still draws, after the root's tree; a text that resolved to nothing draws
  no empty gap. A live card left its name field out of the root's children:
  the field vanished, and the model spent two turns telling the user to type
  into something that was not on screen.
- **A revision stands at its own place; only the newest one is live.** The
  canon splits here and so do we: a long-lived app updates in place (that
  is the pane, and A2UI's surfaceId model), while a component inside a
  transcript belongs to its turn (that is MCP Apps, where "each rendered UI
  instance has its own state"). The feed is the record's projection and a
  chat reads as a log: an interface that rewrites itself higher up hides
  what the user chose two steps ago and moves the action out of sight. So
  `at` carries identity, never position; a replaced revision keeps showing
  what stood there and takes no acts, since a press would write into the
  state its successor owns; and each revision folds the acts it received
  while it was live, so starting over is not overwritten by yesterday.
- **A control writes; only an act travels.** A form has many inputs and one
  moment of submission. A card that woke the model on the first checkbox
  froze mid-fill — the reply superseded it while the user was still
  choosing — so inputs are collected IN the card and one explicit act
  carries the whole collection. This is the consensus shape: A2UI binds
  inputs to the data model and notifies the agent only through a declared
  action. A button always sends, a field sends when submitted, anything
  else sends only when its action carries a NAME; a bare `{path}` states a
  destination, not an intent. A card where nothing could send would be a
  dead end, so there every control sends its own touch. What is typed but
  not sent lives in the surface and dies with it: the record holds acts,
  never keystrokes.
- **A card computes nothing.** It shows what the model wrote and what acts
  folded into it. A total or a conversion recalculates only when the model
  writes the card again — a live tape built a tip calculator whose result
  line looked live and never was, and the amount the user typed never
  appeared: it landed at the control's own key while the text read another.
  Typed text also reaches the machine only when submitted, so a field with
  no button beside it must show its own way to send.
- **The catalog grows on evidence.** Shipped: `column`, `row`, `text`,
  `button`, `choice`, `field` — the last one added when a tape showed the
  workaround: the model wrote "type your name below" and, with no input to
  reach for, offered three names as a choice. The predecessor shipped a dozen components before any
  tape asked, and its last live session used none of them.

## 3. Next (build order; each piece stands alone)

1. **Voice, and the modalities after it** (§4 "Where it unfolds"): a live
   call is a Head beside the conversation, its realtime session a display
   of that Head. No new display concepts — the geometry is already here.

## 4. Where it unfolds

- **GL and beyond, three roads, all zero-core.** (a) WebGL/WebGPU already
  run inside the frame — shaders, games, visualizations are html-lane
  content today. (b) A native GL display attaches announcing its OWN
  catalog (scene nodes, draw lists); the model composes in that
  vocabulary as it composes cards — the rule is one: the display
  declares, the model composes, the projection renders. (c) A peripheral
  display: a `sys_exec` daemon observing the trajectory through the
  driving API and rendering anywhere — a GL window, a terminal, an LED
  wall. Every future organ is this same kind of thing, meeting the
  machine only at the record.
- **Voice joins the same geometry.** A live call is a Head beside the
  conversation; utterances land as messages, audio frames never become
  blocks (transients ride the observation channel, which already reserves
  audio); the realtime session is a display of its Head — it renders as a
  screen with no new display concepts. Audio blobs already play; barge-in
  is `interrupt(head)`, already reserved.
- **Screens that work.** Surface-dispatched tools plus data patches close
  a loop where a dashboard refreshes itself, a form validates, a game
  ticks — all without model turns; the model is woken only by acts that
  need it, with faults in view.
- **Screens as records.** Old screens are old blocks: re-shown by moving
  a ref, diffed, branched, forever addressable. History is free because
  the tape is the truth and the display holds no state that is not
  derivable from it.

## 5. What stays out

- No UI block type, no screen systool, no widget schema in Core — a
  surface is a blob or a message, a pin is a ref, an act is a message.
- No payload sniffing: the media type and the part kind are the type
  system. (The predecessor recognized pages by regex lookahead — a
  heuristic wall it paid for; the media type deletes it.)
- No catalog vocabulary in the seed: mechanism only, or every display
  change becomes a prompt migration and the model hallucinates components
  a display never had.
- No second commit path from observation; what streams is data, never
  trees; the durable unit stays the settled block.
- No HTML outside the frame; systools never
  surface-callable. Off web, where there is no browser frame, the same
  line holds by construction: navigation refused off-origin, the network
  refused by policy, storage and file access off.
- No prefix-matched naming (`screen*` once matched `screenshot`): ref
  namespaces are segment-exact.
- No protocol vocabulary ahead of the tapes. The published shapes are
  borrowed exactly where a tape confirmed them — the spec's form (flat
  components + data model + pointer binding) is the one adoption that
  earned its place. The rest was proposed twice and rejected twice: a
  JSON-RPC method bridge over `postMessage` (pages already call tools;
  height and theme have no tape) and a catalog-definition schema for the
  announcement (prose derived from the catalog is the SSOT; foreign
  renderers have no tape). A transport standard duplicating the driving
  API stays an adapter, like any other protocol. When a tape demands a
  fact, that fact is added — never the vocabulary it arrived in.

## 6. Scars this design already carries

Every law above was bought on a live tape, this machine's or its
predecessor's: the untyped-artifact class (a screen that could never
render, six calls of hand-built wrapper to say `text/html`); the
non-program spawn (HTML run as sh, diagnosed from the corpse); the
invisible delivery (a produced screen rendering as `[process …]`); the
nearest-hash trap (an ack's block ids read as "my file"); the
default-that-fights-the-prior (a spec placement law reversed after a
session of live tapes); the display that lied by re-deriving liveness
locally; the mangled-completion widget-schema hallucination (a transient
provider failure, retried, never landed). The witnesses in `tests/` name these
classes; the tapes stay readable proof.
