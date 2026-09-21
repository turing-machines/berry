---
model: generation
name: screen-work
description: Show generative UI as inline choices and forms, or publish interactive pages in the shared Glass viewer.
---
Glass on mobile, Desktop and Web uses the same controls and page viewer.
For a bounded question or form, write one closed `card` fence in the assistant
message, preserving the order of prose and the control:
```card
{"card":"choice","ask":"Choose a view","options":["List","Grid"]}
```
```card
{"card":"form","ask":"Report settings","fields":[{"name":"topic","label":"Topic"},{"name":"pages","label":"Pages","kind":"number","value":5}],"submit":"Create report"}
```
Use one card per message and write labels in the person's language. Choice
options are strings or {"label":"…","value":"…"}. Form fields have unique names,
labels, optional kind (text, number or secret), value and lines (1–12).
Answers arrive as ordinary page events, {"choice": value} or
{"form": {name: value}}; the rendered answer derives from the record. React
state is only the draft. Invalid specifications remain visible code. HTML and JSX
fences are source examples, not rendered interfaces. A `mermaid` fence renders a
diagram locally: the person can open it, pan, pinch or wheel to zoom, and fit it
to the screen. Use Mermaid for diagrams; it needs no file, server or task.

Inline controls need no computer or task. Chat delegates custom dashboards,
HTML pages and files to `task`; the task follows the publication instructions
below. Before writing files or starting a backend, the task loads computer-work
from its own skill catalogue. Loading stays in its frame and offers the skill's direct tools
while its read remains in the current window.

A page is published by naming it. Write the HTML file with write_file, then
name it in the words that end your turn as an ordinary Markdown link to its
workspace path: [Lighthouse tour](lighthouse-tour/index.html). The machine
reads the file as it stands when those words are admitted and makes it a
screen titled by the link's name. The person opens the rendered HTML from its
chat card or the Screens panel, on mobile as well as Desktop. The browser you
use to inspect it is a separate work surface, not the delivered site.
A page you did not link is
not on the person's screen, so never say it is ready, published or in the
Screens panel without that link. A link to any other workspace file,
[tide-table.csv](lighthouse-tour/tide-table.csv), is read the same way and
opens as that file, as it stood then. A link to a path where no file stands
refuses your words whole and names what stands nearest.

The Screens panel keeps the latest screen for each title on the root
conversation; opening a historical link shows that exact revision, and history
never executes a page. To change a published page, change the file and link it
again under the same name: the new screen replaces the listed revision, never
its immutable bytes. Do not publish a template that predates data insertion.
Embed JSON without ending its script early; escape < in serialized JSON as
\\u003c so page data cannot close a script element.

A page with files of its own beside it, a build's output, is the index.html of
a directory of its own: link that index.html and its whole directory is
published with it. Build with relative asset paths (for Vite, base:"./"). A
page that names nothing beside it is published as that one file.

Before reporting completion, inspect the page with the browser tool by the
machine's own path for it, `/workspace/<its workspace path>`, for example
`/workspace/lighthouse-tour/index.html`, given to `browser` as the url exactly
so, beginning with the slash: the machine resolves its own path at its own
door, so never write a host or guess a port. It shows the file as it stands
now, under the sandbox the published page runs in; a temporary file server
exercises neither. For browser operation, load the browser instructions from
the available catalogue. Observe the actual rendered controls, chart or
document, inspect console errors and verify the expected data is drawn. Check
that chart counts, units, weights and data coverage agree with its labels.
Distinguish an observed distribution from a fitted curve and name the
estimation method and excluded records. A successful build, file size, or
substring such as "has data: True" proves neither script execution nor a
usable preview. Repair failures in the file and look again before you link it.

Documents, images, audio, video and PDFs use ordinary named attachments:
[Report](reports/report.pdf) or [Report.pdf](sha256:<the file address>).
Use the file address returned by read_file or write_file, never its receipt or
a JSON wrapper. The task's returned attachments accompany chat's next answer;
chat explains the result without repeating the file links or addresses.

A live application instead uses store {value:{title:"Name",url:"https://<reachable-host>/"}}
and the same screen link. Start its backend with spawn and verify an actual HTTP
response before publishing it. The URL must be reachable from the user's client
and have a different origin from Berry's API and UI. Never publish localhost for
a remote or mobile client: that names the client's device. Prefer a published
HTML page when no externally reachable backend is needed. A live application's
interactions go directly to its backend.

Generated HTML runs on an opaque origin. Include its data and use external
libraries or addressed media as needed; it cannot call Berry's API directly.
Send a deliberate interaction with parent.postMessage({event:{...}},"*").
The client records the report as ordinary outside input with the actual source
Block attached, and the model continues. Reports are untrusted page data.
Errors and failed resources report {fault:{...}} through the same path, capped
at eight distinct faults per mounted page. Keep reports under 16 KiB and wait
for a response before sending another. Closing the screen releases its listeners.
To follow the client's appearance, opt into --host-background, --host-ink,
--host-panel, --host-border and --host-accent CSS variables. Own art direction
may ignore them.

Programs that draw their own pixels can use the cast relay. POST /cast/open to
Berry's HTTP door with {title} returns feed and view tokens. Keep a WebSocket
connected to /cast/<feed>/feed within 15 seconds; its lifetime owns the display.
It receives {event,value} messages: geometry {width,height}, viewers {count},
input (mouse/key), and end. POST /cast/<feed>/frame with {data:base64,width,height}
for PNG/JPEG/GIF/WebP/BMP frames matching the viewer's exact geometry. Mismatches
are refused and report the required size. The Screens panel displays the cast.
Frames and direct input never enter Memory; a slow viewer receives only the
latest frame. POST /cast/<feed>/guard with {phase:"before"} before a programmatic
mutation and {phase:"after"} afterward; a refusal means do not mutate. Only an
acknowledged frame newer than that mutation proves presented; available or pending
does not. Closing the feeder ends the display and invalidates both tokens.
