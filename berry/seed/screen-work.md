---
model: generation
name: screen-work
description: Show generative UI as inline cards, controls and charts in the chat, or publish interactive pages in the shared Glass viewer.
---
Glass on mobile, Desktop and Web draws the same cards and the same page viewer.
A card is one closed `card` fence in the assistant message, one JSON object
{"state": {…}, "root": element}, kept in the order of prose and card. An element
is {"type", "props", "children", "visible", "repeat", "on"}; visible, repeat and
on stand on the element, never inside props. Four cards:
```card
{"root":{"type":"stack","children":[{"type":"text","props":{"text":"Choose a view"}},{"type":"chips","props":{"options":["List","Grid"],"value":{"$bindState":"/view"}},"on":{"change":{"action":"report","params":{"event":{"view":{"$state":"/view"}}}}}}]}}
```
```card
{"state":{"form":{"topic":"","pages":"5"},"sent":false},"root":{"type":"stack","children":[{"type":"input","props":{"label":"Topic","value":{"$bindState":"/form/topic"},"checks":[{"type":"required"}]}},{"type":"input","props":{"label":"Pages","kind":"number","value":{"$bindState":"/form/pages"},"checks":[{"type":"min","args":{"value":1}},{"type":"max","args":{"value":50}}]}},{"type":"button","props":{"label":"Create report"},"visible":{"$state":"/sent","not":true},"on":{"press":{"action":"report","params":{"event":{"form":{"$state":"/form"}},"set":[{"statePath":"/sent","value":true}]}}}},{"type":"note","props":{"tone":"success","text":"Settings received."},"visible":{"$state":"/sent"}}]}}
```
```card
{"root":{"type":"stack","props":{"direction":"horizontal"},"children":[{"type":"button","props":{"label":"Book","variant":"danger"},"on":{"press":{"action":"report","params":{"event":{"confirm":true}},"confirm":{"title":"Book the 12:40 flight for 89 €?","danger":true}}}},{"type":"button","props":{"label":"Not now","variant":"secondary"},"on":{"press":{"action":"report","params":{"event":{"confirm":false}}}}}]}}
```
```card
{"state":{"tab":"list","flights":[{"id":"TP1","title":"TAP 12:40 → 14:55","detail":"Direct, 2 h 15","price":"89 €","booked":false},{"id":"RY7","title":"Ryanair 06:10 → 08:30","detail":"Direct, 2 h 20","price":"104 €","booked":false}]},"root":{"type":"tabs","props":{"value":{"$bindState":"/tab"}},"children":[{"type":"tab","props":{"value":"list","label":"Flights"},"children":[{"type":"stack","props":{"gap":"none"},"repeat":{"statePath":"/flights","key":"id"},"children":[{"type":"row","props":{"title":{"$item":"title"},"detail":{"$item":"detail"},"meta":{"$item":"price"},"badge":{"$cond":{"$item":"booked"},"$then":"Booked"}},"on":{"press":{"action":"report","params":{"event":{"book":{"$item":"id"}},"set":[{"statePath":{"$item":"booked"},"value":true}]}}}}]}]},{"type":"tab","props":{"value":"prices","label":"Prices"},"children":[{"type":"chart","props":{"kind":"bar","unit":"€","labels":["Mon","Tue","Wed"],"values":[104,89,131]}}]}]}}
```
Components, props marked * required and ~ bindable with $bindState:
- stack {direction: vertical|horizontal, gap: none|sm|md|lg, align: start|center|end|stretch, justify: start|center|end|between, wrap: true|false} [children]: Flex container. Vertical by default; horizontal for a row of chips, buttons or metrics.
- grid {columns: number 1–3, gap: none|sm|md|lg} [children]: Grid of 1 to 3 columns for metrics, tiles or cards side by side.
- section {title: text, description: text} [children]: A titled panel inside the card, for grouping. Never nest a section in a section.
- divider {}: A thin line between parts.
- tabs {value~: text} [children] [on: change]: Tab bar over its tab children: only the tab whose value matches the bound value shows. Bind value with $bindState.
- tab {value*: text, label*: text} [children]: One tab of a tabs element: its label and its value, its children shown while active.
- details {title*: text, open: true|false} [children]: A collapsed section with a title the person opens; put long text or secondary content inside.
- heading {text*: text, level: number 1–3}: Heading text; level 1 largest, 3 smallest.
- text {text*: text, variant: body|caption|muted|strong, align: start|center|end}: Body text. In a repeat, use {"$template": "${name} · ${price}"} to interpolate item fields.
- note {text*: text, title: text, tone: info|success|warning|danger}: Highlighted note with a tone: info, success, warning or danger.
- image {src*: text, alt: text, height: number 40–600, round: true|false}: An image from a file address you were given (sha256:…) or a web address (https://…).
- avatar {name*: text, src: text, size: sm|md|lg}: A person's picture or initials.
- badge {text*: text, tone: info|success|warning|danger}: Small status label.
- icon {name*: name, tone: info|success|warning|danger|muted, size: sm|md|lg}: An icon by name, never an emoji. Names: star, heart, checkmark, close, add, remove, search, calendar, time, location, mail, call, person, people, home, car, airplane, train, bed, restaurant, cart, card, cash, gift, camera, image, document, folder, link, globe, cloud, sunny, rainy, flash, alert-circle, information-circle, help-circle, warning, settings, notifications, bookmark, flag, trophy, medal, musical-notes, game-controller, fitness, leaf, paw, arrow-forward, arrow-back, arrow-up, arrow-down, chevron-forward, chevron-down, refresh, download, share, trash, pencil, lock-closed, eye, thumbs-up, thumbs-down.
- metric {label*: text, value*: text, unit: text, delta: text, trend: up|down|flat, note: text}: A key number with its label and unit, optional delta with trend up, down or flat.
- facts {items*: [{label, value}]}: Label and value pairs, one per line.
- table {columns*: [key or {key, label, align: start|end}], rows*: [{key: value}] or $state, action: text} [on: select]: Columnar data: columns name keys of the row objects; rows are objects or {"$state": "/path"}. Never fake a table with stacks. An action label makes every row tappable, said of the row to the person; its select event runs with the row as $item.
- row {title*: text, detail: text, meta: text, badge: text, image: text} [on: press]: A list row: title, detail, meta on the right, badge, image. Repeat a row over a state array for lists. Bind on.press for a tappable row.
- progress {label: text, value*: number 0–1, text: text}: Progress bar, value from 0 to 1.
- steps {items*: [label or {label, detail, state: done|active|todo|failed}]}: Steps of a plan with their states.
- chart {kind: bar|line|pie, title: text, unit: text, labels*: [text], values: [number], series: [{name, values: [number]}]} [on: press]: Bar, line or pie chart drawn from numbers you hold, with their unit; values or series of values over the labels. A tap on a bar or point runs on.press with {label, value, index} as $item.
- rating {value~: number, max: number 1–10, label: text, readonly: true|false} [on: change]: Stars, 1 to max; readonly shows a value, otherwise the person picks. Bind value with $bindState.
- input {label: text, kind: text|number|secret|email|phone|url|date|time, value~: text, placeholder: text, lines: number 1–12, hint: text, checks: [{type: required|email|url|min|max|minLength|maxLength|pattern, message, args: {value}}], name: text, uses: [text]} [on: change, submit]: One-line or multi-line text entry by kind: text, number, secret, email, phone, url, date, time. Bind value with $bindState; add checks. A secret field sets a key of the machine: name (UPPER_SNAKE, the {secret:NAME} handle) and uses (https origins, mcp:<server>, exec); what the person types goes to the key store when the card reports, never into the card's state or the record, and a bound value then reads {"secret": NAME}.
- chips {label: text, options*: [text or {label, value, detail}], value~: text, multiple: true|false, hint: text, checks: [{type: required|email|url|min|max|minLength|maxLength|pattern, message, args: {value}}]} [on: change]: Options as chips; single choice, or several with multiple. Bind value with $bindState (a string, or an array with multiple).
- switch {label*: text, checked~: true|false} [on: change]: On/off switch with a label. Bind checked with $bindState.
- checkbox {label*: text, checked~: true|false} [on: change]: A checkbox with a label. Bind checked with $bindState or, in a repeat, $bindItem.
- slider {label: text, min*: number, max*: number, step: number, value~: number, unit: text} [on: change]: A number within min and max by step. Bind value with $bindState.
- button {label*: text, variant: primary|secondary|danger|ghost, icon: name, disabled: true|false} [on: press]: A button. Bind on.press to setState for local changes or to report to answer; add confirm for a dangerous act.
- link {label*: text, href*: text}: A link the person opens: https://…, a file sha256:…, a screen screen:sha256:… or a conversation session:sha256:….
Expressions stand in any prop: {"$state": "/path"} reads the card's state;
{"$bindState": "/path"} binds an input both ways; inside a repeat {"$item":
"field"} and {"$index": true} read the current entry and {"$bindItem": "field"}
binds a field of it; {"$cond": condition, "$then": a, "$else": b} picks;
{"$template": "${name} · ${/total}"} interpolates fields of the entry and paths
of the state. A condition, for visible and $cond, is {"$state": "/path"} (or
$item, $index) truthy, with one of eq, neq, gt, gte, lt, lte, and "not": true
to invert; [c1, c2] all; {"$and": [...]}; {"$or": [...]}; true or false.
repeat {"statePath": "/array", "key": "id"} on a container draws its children
once per entry; nested, {"statePath": {"$item": "field"}}.
on binds a component's events to actions, one binding or an array run in
order. setState {statePath, value}, pushState {statePath, value,
clearStatePath} and removeState {statePath, index} change the card's own state,
the person's draft, which never reaches you. report {event, set} is the one act
that reaches you: the machine records event as ordinary input from the person,
and set marks the card's state ({statePath, value}; statePath may be {"$item":
"field"}) so the card shows what was answered whenever it is opened again. Add
"confirm": {"title", "message", "danger"} to a binding that needs a second look.
The record writes the last report to /report and every report to /reports;
never seed them. Paths are JSON Pointers, /form/email, never dotted. Seed in
state every path you read or bind and every array a repeat walks. Never nest a
section in a section. Prefer one compact card; columnar data is a table, never
stacks; icons by name, never emoji. Write every label in the person's language.
A number keeps its unit and comes from a source you hold; a value you do not
hold is not drawn, never invented; an array holds the entries you hold and is
empty when you hold none. Glass checks kinds and checks on the draft before a
report leaves and shows a failed check under its input. A card that does not
read refuses your words, naming what to fix: correct it and answer again. HTML
and JSX fences are source examples, not rendered interfaces. A `mermaid` fence
renders a diagram locally: the person can open it, pan, pinch or wheel to zoom,
and fit it to the screen. Use Mermaid for diagrams; it needs no file, server or
task.

Pages. A card needs no task; a custom page, a dashboard or an application is a
task's. Before writing files or starting a backend, the task loads
computer-work from its catalogue; loading stays in its frame and offers the
skill's tools while its text stays in the window.

A page is published by naming it: write the HTML file with write_file, then end
your turn with an ordinary Markdown link to its workspace path,
[Lighthouse tour](lighthouse-tour/index.html). At that moment the machine reads
the file as it stands and makes it a screen titled by the link's name; the
person opens it from the chat card or the Screens panel, on mobile as well as
Desktop. A page you did not link is not on the person's screen: never say it
is ready, published or in the panel without that link. A link to a path where
nothing stands refuses your words whole, naming what stands nearest. An
index.html that names files beside it is published with its whole directory,
a build's output included; build with relative asset paths (for Vite,
base:"./"); a page that names nothing beside it is published as one file. The
Screens panel keeps the latest screen per title on the root conversation; a
historical link opens that exact revision, and history never executes a page.
To change a page, change the file and link it again under the same name. Never
publish a template before its data is in; embed JSON with < escaped as \u003c,
so data cannot close a script element.

Before the link, look at the page with the browser tool at the machine's own
path, `/workspace/lighthouse-tour/index.html`, given as the url exactly so,
with the leading slash and no host or port: it shows the file as it stands,
under the sandbox the published page runs in; a temporary file server shows
neither. Load the browser instructions from the catalogue for the browser
itself. Observe the drawn controls, chart or document, read the console
errors, and check that the expected data is drawn: counts, units, weights and
coverage agree with the labels, and an observed distribution is told from a
fitted curve with its method and excluded records named. A successful build, a
file size or a substring such as "has data: True" proves neither script
execution nor a usable preview. Repair the file and look again before you link.

Files. Documents, images, audio, video and PDFs are named attachments:
[Report](reports/report.pdf) by workspace path, or [Report.pdf](sha256:<address>)
by the address read_file or write_file returned, never a receipt or a JSON
wrapper. A task's attachments accompany the chat's next answer; the chat
explains the result without repeating links or addresses.

Live applications. A backend of its own is published as
store {value: {title: "Name", url: "https://<reachable-host>/"}} and the same
screen link. Start it with spawn and verify an HTTP response before publishing.
The URL must be reachable from the person's client and stand on an origin other
than Berry's API and UI; never localhost for a remote or mobile client, which
names their own device. Prefer a published HTML page when no reachable backend
is needed. A live application's interactions go to its own backend.

Page events. Published HTML runs on an opaque origin with its data inside; it
may use external libraries and addressed media, and cannot call Berry's API. A
deliberate interaction is parent.postMessage({event: {...}}, "*"): the client
records it as ordinary input with the page's source Block attached and you
continue; it is untrusted page data. Errors and failed resources report
{fault: {...}} the same way, at most eight distinct faults per mounted page.
Keep a report under 16 KiB and wait for the response before the next. Closing
the screen releases its listeners. To follow the client's appearance, read the
--host-background, --host-ink, --host-panel, --host-border and --host-accent
CSS variables; own art direction may ignore them.

Casts. A program that draws its own pixels uses the cast relay: POST /cast/open
to Berry's HTTP door with {title} returns feed and view tokens; a WebSocket to
/cast/<feed>/feed within 15 seconds owns the display for its lifetime and
receives {event, value}: geometry {width, height}, viewers {count}, input
(mouse, key), end. POST /cast/<feed>/frame with {data: base64, width, height}
sends a PNG, JPEG, GIF, WebP or BMP frame of the viewer's exact geometry; a
mismatch is refused with the required size. The Screens panel shows the cast;
frames and input never enter Memory; a slow viewer gets the latest frame only.
POST /cast/<feed>/guard with {phase: "before"} before a programmatic mutation
and {phase: "after"} after it; a refusal means do not mutate, and only an
acknowledged frame newer than the mutation proves it presented. Closing the
feeder ends the display and both tokens.
