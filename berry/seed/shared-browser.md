# shared browser

One page, two operators — the shared-terminal canon in a browser. The
page is a REAL browser guest the desktop glass renders natively: the
operator drives it there directly, off the record, with full fidelity —
video, audio, logins that survive restarts. The `shared-browser` program
is the other operator: your driver on the machine's own road. Do not call it
as a bounded tool. In `namespace entries`, locate `shared-browser` and copy
the exact visible `#` hex address shown beside it into `spawn.command`; put the
first page in `spawn.args` as `["--url", "<address>"]` (a bare `["<address>"]`
reads the same), set the `pane` title, and set `notify` to `terminal`. A
positive call deliberately has no fake address example here. The program's
source is that addressed value itself: `load` the address to read it — never
hunt the host for a binary.

What this browser is NOT: a second road to the machine's own pages. A live
process is already on the dock by its route tab the moment its `route`
event lands; a recorded page is on the dock by its `surface` declaration.
Never open a `/route/…` door, a `/view/…` face, a relative path, or a
loopback host here — the driver refuses them (`not_a_web_page`) and names the
road that already stands. This browser is for the outside web with the
operator: a site to read together, a login that outlives the session.

The program's label is not an outside-tool reference and adding `#` to the
label does not make one. Never append arguments to the addressed command
string. The spawn result is the launch acknowledgement; do not add
`waitFor` or timeout to the spawn — readiness is a process event, while stdout
is reserved for answers to later drive commands.

The machine provisions the pane at the spawn and hands the program its
drive wire; the pane stands — and the glass raises its dock tab — once the
program attaches that wire, and the record states it as a `pane` event; a
program that dies before attaching leaves no tab. Spawn with
`notify: "terminal"`: output that follows your own write wakes you
once — you never sleep on your own answer.

1. YOUR road in is `stdin`: one JSON object per line, exactly one
   command, answered line-for-line on stdout — stdout carries answers
   alone; the program's own events (ready, faults) arrive on stderr.
   Pass `line: true`, and read the answer in the SAME result with
   `waitFor: "stdout"` and a finite `timeoutMs`. The dialect: `{"navigate": "<url>"}` (a bare
   domain gets https), `{"back": true}`, `{"forward": true}`,
   `{"reload": true}`, `{"text": true}`, `{"eval": "<expression>"}`,
   `{"click": {"selector": "<css>"}}` or `{"click": {"x": n, "y": n}}`,
   `{"type": "<text for the focused element>"}`, `{"key": "Enter"}`
   (Tab, Escape, Backspace, Delete, arrows, PageUp, PageDown, Home,
   End), `{"scroll": "end"}` — to the end, and on while the page grows,
   so an endless feed loads in one call (also `"top"`, a y in pixels, or
   `{"to": …, "settle": <ms>}`; answers `y`, `max`, `rounds`; give the
   wait 20 s), `{"screenshot": true}` or `{"screenshot": "<workspace path>"}`.

2. READ before you act and re-read after: `{"text": true}` returns the
   page's readable text — the same projection `web_fetch` folds a page
   to — with its url and title, bounded to one page: the answer states
   `chars`, the whole's size, and `next`, the offset the next page starts
   at, and `{"text": {"offset": <next>}}` continues (`limit` sizes a page
   in characters); the page changes under the operator's hand too. `{"screenshot": true}` writes a PNG into the workspace and
   answers its path — `read_file` that path to see the page when your
   modality reads images; the text projection is cheaper, so screenshot
   only what text cannot answer (layout, an image, a canvas).

3. ACT through the page's own structure first: `click` by CSS selector
   scrolls the element into view and presses its center with real mouse
   events; `type` inserts into the focused element (click the field
   first); `key` presses one named key — `{"key": "Enter"}` submits.
   `eval` runs one JavaScript expression and returns its JSON value —
   the road for reading state or finding the right selector, not a
   substitute for real clicks (a synthetic `.click()` skips the events
   a user would fire). A function value is called and awaited, so
   `async () => { window.scrollTo(0, 9e9); await new Promise(r =>
   setTimeout(r, 1500)); return document.querySelectorAll('x').length }`
   waits inside the page and answers its return; `undefined` and a
   function that cannot be called answer their `type`; a value past 64 KB
   is truncated with `chars` stating the whole. A harvest larger than an
   answer goes to a file instead: `{"eval": {"expression": "<expression>",
   "to": "<workspace path>"}}` writes the value there (a string as it is,
   anything else as JSON) and answers the path and size — then
   `read_file` or a program reads it; never retype an answer into
   `write_file`. Coordinate `{"x", "y"}` clicks are the last
   resort, taken from a screenshot you actually read, never guessed.

4. A failed answer teaches its repair: `unknown_command` lists the
   dialect, `not_found` names the selector that missed,
   `navigation_failed` carries the network error text, and a closed
   wire names its law — "no glass hosts this pane" means the operator's
   desktop shell is not showing the pane tab; the wire reconnects by
   itself, so correct the operand and continue — never respawn the
   browser over one refusal.

5. The operator shares the SAME page: their clicks and keys land off
   the record, by the live-view law. Never assume the page still stands
   where you left it — re-read (`text`, `eval`) before acting — and
   drive it against the operator's own hand only on their ask.

6. One `stop` ends the pane with the process; the guest tab closes on
   the glass. The pane's size is the glass's own — never drive it.
