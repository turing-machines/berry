---
name: screen-work
description: Publish generated interfaces, documents and interactive application screens.
---
Load the computer instructions before writing screen files or starting their
backends: [[computer-work]]. Loading a linked descriptor stays in this frame;
its direct tools are offered while its read remains in the current window.

Screens are ordinary graph values. For a self-contained generated interface,
write an HTML file with write_file, then store {value:{title:"Name",
content:"sha256:<the file address>",mediaType:"text/html"}}. Publish the returned
descriptor in your words as [Name](screen:sha256:<descriptor address>). The
Screens panel keeps the latest published descriptor for each title on the root
conversation; opening a historical link reads that exact revision. History
never executes a page. A new descriptor with the same title replaces the listed
revision, never its immutable bytes.

The content address must name the final file bytes. write_file and edit_file
return a receipt whose file field names those bytes; the receipt's own address
names metadata. read_file returns the file itself, even when only one line is
shown. If exec builds or changes the HTML, read_file that final path before
storing its content reference. A exec receipt, its stdout, and a workspace path
are not the HTML file's address. Do not publish a template that predates data
insertion. Embed JSON without ending its script early; escape < in serialized
JSON as \\u003c so page data cannot close a script element.

Before reporting completion, open the page in the Desktop browser by its own
path, `/screen/frame?address=sha256:<descriptor address>`, given to `browser`
as the url exactly so, beginning with the slash: the machine resolves its own
path at its own door, so never write a host or guess a port. Observe the actual
rendered controls, chart or document. The query selects the descriptor returned by store;
its content field selects the HTML bytes. The HTTP query also accepts the full
hex without sha256:. Copy the visible sha256: reference into the tool argument;
Berry expands a unique visible short reference before dispatch. HTTP itself
requires the full address when used outside tools. A malformed URL does not require
storing the same descriptor again or replacing it with its content address.
For browser operation, load the browser instructions from the available catalogue.
Inspect console errors and verify the expected data is drawn. Verify the published
URL itself; a temporary file server does not exercise the screen's sandbox or
publication path. Check that chart counts, units, weights and data coverage agree
with its labels. Distinguish an observed distribution from a fitted curve and
name the estimation method and excluded records. A successful build,
file size, or substring such as "has data: True" proves neither script execution
nor a usable preview. Repair failures and publish a new descriptor with the same
title; historical addresses always retain their original content.

The same descriptor displays text/markdown, text/plain, application/json, images,
audio, video and application/pdf. Source shows the original text. A multi-file
static application uses import_directory on its built output, then stores that
root as content with mediaType application/vnd.berry.directory. Build with
relative asset paths (for Vite, base:"./"); index.html is the entry. A directory
without index.html displays its files. No host filesystem path becomes a URL.

A live application instead uses store {value:{title:"Name",url:"http://localhost:PORT/"}}
and the same screen link. Start its backend with spawn and verify an actual HTTP
response before publishing it. The URL must be reachable from the user's client
and have a different origin from Berry's API and UI. Its interactions go directly
to its backend.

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

For an inline bounded question, write a closed card fence in the assistant
message, preserving the order of prose and controls:
```card
{"card":"choice","ask":"Choose a view","options":["List","Grid"]}
```
Or {"card":"form","ask":"Details","fields":[{"name":"name","label":"Name",
"kind":"text","value":"","lines":1}],"submit":"Save"} in a card fence.
Fields support text, number and secret. Answers return as choice or form events
and the rendered answer derives from the record. Invalid specifications remain
visible code.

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
