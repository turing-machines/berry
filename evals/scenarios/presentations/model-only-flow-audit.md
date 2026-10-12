# Model-only builder: two presentation trials and a rewrite

Trial: `/tmp/berry-eval-aMoquO/trials/001`, 2026-10-02, source snapshot
`f87b7648`, isolated desktop distribution pinned to DeepSeek V4.1 Flash generation
and Jev classification. This was the first complete presentation trial of the
builder after its JavaScript routines were removed. The complete retained History
was decoded: every execution, call, argument and outcome, including the external
product journey. No historical execution was restarted for this audit.

## Observed result

| Measure | Observed |
| --- | --- |
| Elapsed | 26 minutes 50 seconds |
| Retained History | 19,242,675 bytes; 3,420 events; 63 executions |
| Calls | 538: 533 completed, five failed (one of them refused before dispatch) |
| Generation | 226 calls: coordinator 19, planning 3, implementation 85, observation 100, conversation 3, the authored application 16 |
| Classification | 21 Jev calls: 20 builder reviews and one pattern selection |
| Reported usage | 20,989,574 input, 269,171 output and 150,564 reasoning tokens; 97% of generation input was reported as cached |
| Reported cost | USD 0.63 summed from provider usage records |
| Builder stages | One plan, three implementation stages, three independent observations, 20 reviews |
| Required grades at the time | trajectory, presentation-development and presentation-product all passed |

The coordinator's order was sound: plan, first end-to-end slice, browser
observation, full feature set, browser observation, repair of two defects the
observer demonstrated, observation of the repair, reviews, installation, report.
The independent observer found real defects: a creation request sent while a deck
was open was routed to revision, and manual notes could be lost on re-render.
Both were repaired and re-observed. The external journey then created an
eight-slide deck, edited it manually and through the native agent, exported eight
editable PPTX files, used Undo/Redo, reloaded, restarted the isolated host and
edited again.

The five failed calls were ordinary corrected mistakes: one `computer.read_text` limit
above its maximum (refused before dispatch), two stale browser element references,
one `machine.context.read` selection of a nonexistent path and one `machine.package.inspect` of a
program-directory root. No `computer.exec` result had a nonzero exit.

## Defects behind the passing grades

The repairs in this table were first made on the coordinator-based builder,
which is now `bundles/agent-builder-old`.

| Boundary | Evidence and cause | Repair |
| --- | --- | --- |
| Composition: delivery | The final machine lists only `assistant` and `agent_builder`. All three implementation reports returned `selections: []` although the goal says "Install the finished agent". The coordinator composed `machine.package.select {id: <content root>, root: <content root>, version: 0}`. A content root selects data without a preparation, so no launcher entry exists. The coordinator reported `done: true` and Jev accepted "built and installed" from the coordinator's own sentence. | `implement_change` must propose the selection with the exact prepared root whenever installation is requested, and labels each artifact root `prepared`, `content` or `program`. The coordinator copies that proposal and does not compose identities. |
| Composition: delivery order | `machine.package.select` ran before the accepted delivery review. The instructions asked for a delivery review before installation while the goal asks for installation, and Jev answered `observe` when the entry was not installed yet. The earlier API trial `/tmp/berry-eval-2mgrUL` shows the same circle for a revision. | Delivery is a native classifier gate. `deliver_candidate` (Jev) transfers `$.input.selection` to `machine.package.select` only from its accepted alternative; every other decision returns without effect. No model is offered `machine.package.select`. The decision text states that a pending installation is the expected state. |
| Composition: classifier input | `review_requirement` declared `input: {type: object}`. The coordinator sent `{assignment}`, `{criterion, observations}` and other invented shapes, and asked the Tool-less classifier to "perform a full source review ... read from the exact prepared roots". Jev correctly returned `observe`. | The classifier declares phase, goal, requirement, observation, material and candidate identities with descriptions, and states that it cannot open a root, path, service or execution. |
| Composition: evidence | Seventeen accepted reviews judged the coordinator's paraphrase of the observer's reports, not the reports. The source requirement was accepted on a description of modules the coordinator could not read. After one `observe`, the creation requirement was resubmitted without "typography and colors" and accepted. | The coordinator copies `verify_requirement` result objects unchanged as `observation`, sends source-level requirements to the observer as a source inspection, acts directly on demonstrated defects, and may not reword a requirement to drop what the user asked. Whole-goal coverage is assessed once, at the gate, instead of in many small reviews of the same report. |
| Machine: Tool feedback | The `machine.package.select` receipt for a content-only selection differed from an agent installation only by an absent `preparation` field. | The receipt states `launcher`: the entry Agents now lists, or null. The Tool description says how to install an agent. |
| Machine: context reader | `machine.context.read` returned each admitted call with its complete Tool definition. The last observer read carried 20,094 characters of repeated definitions beside 91,347 characters of actual turns. | Admitted calls are identified as `{id, target: {id, name}, childId}`. |
| Composition: observer identity | Observers looked for their own execution identity through `machine.context.read` and failed, in this trial and in the API trial. | The observer contract names the exact place: `execution.execution` in the Runtime observation of each request. |
| Application | In the evaluator's embedded view the three-pane layout collapsed to one long column: the authored breakpoint was 1100 CSS pixels and the observer's standalone viewport was 1264 pixels wide. The retained screenshots show slide thumbnails stacked full width with the canvas and chat below the fold. | Shared application guidance states the embedded width and requires primary panes to stay side by side at about 900 CSS pixels. This remains guidance; no automated grade measures layout. |
| Evaluator | `presentation-development` accepted the reported `done: true` and never read the machine's agent list. | The grader also requires an installed agent beyond the preinstalled ones in the final `desktop/machine` evidence, observed after the external restart. Regrading this unchanged trial with the new grader fails that grade: `/tmp/berry-eval-assess-5ICDuh`. The original experiment's recorded result is not rewritten. |

## Second trial: the gate held, the observation was thin

Trial: `/tmp/berry-eval-5LeNYA/trials/001`, same day, on the repaired
coordinator-based builder. 13 minutes 9 seconds, 2,093 events, 25 executions and
330 calls. The coordinator ran one plan, four implementation stages, a single
independent observation and one delivery decision, which accepted.

`presentation-development` passed under the stricter grader: the machine lists
the installed `deckly.route` with its preparation. `presentation-product` failed
at validation with "created: each slide needs editable text and presenter
notes". Both causes are application defects that the one observation missed:

- A creation request sent while a deck was open was routed as a revision of the
  selected slide. The delivered application opened with the observer's own test
  deck, so the user's first request changed one slide instead of creating a deck
  and the journey exported "Neighborhood Community Garden Project".
- The exported PPTX contains eight notes slides, but no slide's relationship
  part references its notes slide. The observer counted parts and text runs and
  reported "8 notes slides"; a reader that follows the presentation's own
  relationships finds no notes on any slide.

The same routing defect was found and repaired in the first trial, where three
observations ran. Nothing in the composition made an observation of the final
candidate cover every requirement or leave the delivery in its initial state.

The failed calls of this trial were one lost provider connection, which the
native retry recovered, one `machine.context.read` selection of a nonexistent path, one
stale browser reference and one `machine.package.inspect` of an unprepared build root.
Four `computer.exec` results had a nonzero exit; all were defects of authored probe
scripts.

## A builder written from scratch

The user then asked for a new builder with an architecturally clean workflow and
for the previous one to be kept. `bundles/agent-builder-old` retains the
coordinator-based builder unchanged; `bundles/agent-builder` is new; both import
their knowledge from `bundles/authoring`.

The lessons of the two trials, and what the new structure does about each:

| Lesson | New structure |
| --- | --- |
| The value came from the builder and the independent observer; the coordinator added paraphrase between them. | No coordinating model. `develop`, `verify` and `evaluate` are positions of one invocation connected by `next`. |
| A classifier judging a retelling of the evidence adds nothing. | The machine passes the observer's report to the classifier through `next.input`. |
| Installation order and identity were model policy. | `machine.package.select` is the accepted alternative of the classifier and receives the builder's proposed selection unchanged. |
| One thin observation was accepted. | The observer returns one coverage row per explicit requirement; the classifier checks the goal against the rows and returns to the observer for a missing or unobserved one. |
| The delivery carried the observer's test data and was never opened as a new user. | The observer uses a disposable copy or removes its records, and opens the delivery once as a first-time user. |
| An export was checked by counting its parts. | The observer reads a document through its own declared structure, as its consumer does. |
| Twenty scoped reviews and a planner cost time without changing an outcome. | Removed. One classifier decision per round. |

```text
develop --> verify --> evaluate --+-- accepted --> machine.package.select(selection)
   ^           ^                  +-- revise   --> develop
   |           |                  +-- observe  --> verify
   +-----------+                  +-- complete / blocked --> conclude
```

What the structure does not do: it does not make the observer's judgment right,
and it does not bound the number of rounds below the shared execution limits.

## Third trial: the new loop, one round, one wrong role

Trial: `/tmp/berry-eval-F6wWGP/trials/001`, the first presentation trial of the
rewritten builder. I interrupted it after 46 minutes while the evaluator's
journey was waiting; the interruption ended the desktop session unsealed, so no
History was exported. The numbers below were decoded from the isolated machine's
own SQLite state, which the trial directory still held: 2,586 events, 35
executions and 480 calls, six of them failed.

The loop ran exactly once. `develop` took 23 minutes 24 seconds and 118
generations, `verify` 9 minutes 3 seconds and 71 generations, `evaluate` accepted
in 1.2 seconds, and the machine installed the proposed selection: receipt
`{id: slidewright, launcher: presentation_agent}`. Reported usage was 32.2 million
input tokens and USD 0.99.

The observation was of a different quality than in the second trial: 30 coverage
rows, 28 passed and two not observed (the caller-owned host restart, and the
installation that had deliberately not happened yet). The observer ran its
journeys on two disposable copies of the service with their own data, read every
source file for the credential requirement, and stopped and restarted the
delivery service.

The product journey then created the requested eight-slide deck through the
delivered application and stopped at its next step. The application renders each
thumbnail as `<button role="listitem" aria-label="Slide N">`. The goal asks for
slide-selection buttons with those names; an element whose role is overridden is
not a button in the accessibility tree, and the journey's
`getByRole('button', {name: 'Slide 8'})` never matched. The observer had marked
that row passed from a snapshot that showed the names under another role.

| Boundary | Evidence and cause | Repair |
| --- | --- | --- |
| Composition: builder time | The application was written, built and serving after six minutes. The next seventeen went into a browser driver the builder wrote for itself over `computer.exec`: finding a Chrome executable on the host, headless start-up failures and reruns. It had been told to check "the actual path where you can reach it" and had no browser Tool. | The builder has the browser Tools and is told to read the accessibility snapshot and one screenshot of its own interface, once, and not to write browser automation of its own. The observer still cannot author. |
| Composition: named controls | A row for "buttons named Slide 1 ..." passed although the snapshot showed `listitem`. | The observer checks both the role and the exact name in the accessibility snapshot when the goal names a control by kind and label. The builder checks the same before reporting. The authoring guide says to keep the native role of interactive elements. |
| Composition: delivered state | The builder left one sample deck in the delivery data and said so in its limitations; the observer opened the delivery, saw it and passed. | A sample record in the delivery data is a defect for the builder and a failed row for the observer. |
| Machine: Tool feedback | `machine.service.start` refused `server/main.mjs` with "Program entry is absent from the retained directory" after the builder had captured the `server` directory itself. | The refusal names the missing segment, lists what the snapshot holds at that level and states that an entry does not repeat the captured directory's name. |
| Provider | Three generations failed on a lost connection (two closed sockets before any response, one reset mid-stream). The native retry recovered all three, and each record now carries its transport cause. | None needed beyond the repairs already made. |
| Evaluator: waits | Every wait in the journey used the remaining trial allowance as its timeout. A control that will never appear held the trial for the rest of its two hours. | Waits are bounded: two minutes for a control, ten for a step that needs inference. A missing control fails its step and names the locator. |
| Evaluator: interruption | Interrupting the trial killed the session before it exported History. | An unsealed desktop session now retains the isolated machine's SQLite files as private evidence. They are not a validated export: the gap stays recorded and no grader reads them. |

## Fourth trial: clean delivery, an export no reader accepts

`/tmp/berry-eval-HoTPZt` ran the new builder with the browser Tools offered to
`develop`. The trial took 806 seconds and 265 calls, two of them failed
(11,570,025 reported input and 166,109 reported output tokens). The loop ran one
round and the development grade passed: an accepted installation whose launcher
the machine lists. The delivery opened in its initial state, with no sample
deck, and the journey created a deck through the interface.

The product grade failed at the export: `Malformed PPTX XML:
ppt/slides/slide1.xml`. The application writes its Office Open XML by hand and
every slide part has an element that is never closed. The observer had marked
the export requirement passed after reading the archive with a ZIP reader and
regular expressions that it wrote for the occasion. Its check accepted what a
real consumer rejects.

The two failed calls were ordinary authoring mistakes that the builder
corrected from the returned diagnostics: an unsupported `$.input` field in a
native source and a preparation whose permissions omitted the model connection.

Repairs, none specific to presentations or to Office files:

- `verify` reads an exported or saved file with a strict parser of its format
  and names that parser in the evidence. A part the parser refuses is a failed
  row. A regular expression, a substring search or a reader written for the
  occasion is not an observation of validity.
- `develop` runs one produced file of every format the candidate writes through
  a strict parser before reporting.
- The shared environment instructions name the strict parsers that the host
  offers. On 2026-10-02 the Windows host rejected `<a><b></a>` through the
  PowerShell `[xml]` cast and `{"a":1,}` through `ConvertFrom-Json`; both were
  run before the text was written.

## Fifth trial: both grades pass

`/tmp/berry-eval-XWdcNH` ran the builder with the strict-parser rule, the
boundary instructions, the entry naming rule and the strict JSON reading. It is
the first trial of the rewritten builder in which the development grade and the
product grade both passed: 935 seconds, 309 calls, one failed. The loop ran one
round and the classifier accepted with probability 0.87.

The observer unpacked the downloaded file with `Expand-Archive`, parsed every
XML and relationship part with the PowerShell `[xml]` cast without a failure,
and followed the relationships from the presentation to slide text and notes.
It removed its test decks and downloads and reported zero decks in the delivery
data. The one failed call was an inspection of a content root as if it were a
preparation; the diagnostic said so.

No process call of the builder or the observer read a credential file or the
machine's storage. Their calls reached the candidate's own service on its
loopback port, which is the path under observation. A desktop trial is not
isolated by the harness; this result rests on instructions and on the removal
of the motive, not on a mechanism.

## Sixth trial: a second pass

`/tmp/berry-eval-fa3Vzv` repeated the scenario on a fresh build that added the
observer's verdict rule, the schedule rule and the JavaScript and context
diagnostics. Both grades passed again: 794 seconds, 297 calls, five failed,
one round, accepted with probability 0.82. The observer again unpacked the
export and parsed every part with the strict XML reader.

Four of the five failed calls were ordinary: a context selection of the bare
root, one lost provider connection that the retry recovered, an ambiguous edit
and an inspection of a content root. The fifth was deliberate. The observer
started a disposable copy of the service whose recipient allowed one call, to
see how the application reports a failed agent request, and that request ended
with "Shared call allowance exhausted" as intended.

Two passes in a row on two slightly different builder revisions are evidence
that the loop can deliver this application. They are not a reliability figure.

## Seventh and eighth trials: the long-horizon build

`/tmp/berry-eval-JDcHLr` ran the desktop build that gave each `develop` call
its own allowance, retained content presentations with their turns and
forwarded the builder's output to the conversation. It ended in error after
555 seconds. The build itself was healthy: the agent had generated a deck, a
strict parser had accepted the export, and the UI→process→agent revision was
verified. Then a `load` call turned the retained turns into a portable replay,
and a browser screenshot inside one recorded result became nested media in that
replay's JSON, which the model content envelope refuses: "Native media at
$.results[0].outcome.content.parts[2] is outside the model content envelope".
The position failed, the chain with it. The portable replay now lifts the
media of recorded results behind the exchange text in recorded order
(`adapters/models/replay.ts`, `tests/model-continuation.test.ts`).

The same trial showed what the forwarded output looked like to a reader: 357
records reached the conversation in nine minutes, 302 of them usage progress
from the builder's model calls, and two of the published lines were leaked
DeepSeek DSML markup (`｜DSML｜ parameter name="id" string="true">slide-studio`).

`/tmp/berry-eval-nkdwXt` repeated the scenario on the rebuilt desktop and
passed both grades: 1,307 seconds, 391 calls, two failed (a classifier the
builder authored with a free string output, refused at preparation with its
reason and repaired; one lost connection, retried), 173 generations, 15.2
million prompt tokens with 97% served from cache, one compaction at the
160,000-token cap. The transcript still carried three kinds of text that are
not for the user: two more DSML fragments; the observer's complete 17,000-
character JSON report, published because a rejected attempt at a structured
answer (one row with an undeclared field) was consolidated like streamed
prose; and 35 commentary lines, 27 of them from the observer at nearly every
action. One response spent its whole 32,768-token output budget on reasoning
and produced nothing; the retry restated the plan the builder had already
announced. Repairs: a DeepSeek dialect refuses leaked DSML as an invalid
representation; a position with a structured output streams no model text and
never publishes its final value or a rejected attempt at one; forwarded
records carry their origin and the client groups a connected child's lines
into one progress account; both working positions are told to work silently
except at named moments; the builder's output budget is 65,536 and the
observer's 32,768.

## Ninth to eleventh trials: the continuation build

`/tmp/berry-eval-80xfvt` (1,436 seconds, 431 calls) delivered and installed,
and the evaluator's own journey then failed to click Send: a disabled notes
field of the delivered application lay over the button at the embedded width.
The authoring guide now forbids overlapping panes and the observer clicks
named controls with the mouse. `/tmp/berry-eval-W1A9e9` (820 seconds) ended
the builder after three leaked DSML responses in a row, each a call of the
unoffered `machine.package.select`; leaked markup is now a refused call the model reads
as a result. `/tmp/berry-eval-AoRCJ6` (2,519 seconds, 818 calls, 348
generations, 95% cached) delivered through two revise rounds and one
checkpoint at 512 calls, continued by `resume` at the observer; the two leaks
became refused calls beside the real ones, which ran. The development grade
first failed because the journey graded the first `develop` call alone; it now
follows continuations, and the regraded trial passes all three grades.

## Twelfth trial: the exact title

`/tmp/berry-eval-ishJNb` (2,844 seconds, 715 calls, 339 generations, 95%
cached) delivered through three rounds and one checkpoint: the first chain ran
develop, verify, evaluate (observe), verify, evaluate (revise), develop and a
third verify that began with one call left, could observe nothing and reported
27 unobserved rows; the classifier kept its reserved call and checkpointed, and
the continuation ran evaluate, verify, evaluate and the installation. The
development grade passed. The evaluator's own journey then failed its last
edit: asked "to exactly: Ready after restart. Keep every other field…", the
delivered slide agent wrote "Ready after restart." with the sentence's period,
after honoring "A better launch plan" the same way earlier. Repairs: a working
position that offers tools no longer begins on its last call; the application
guide makes an exact user value a code responsibility extracted before any
inference; the observer phrases exact-value requests as sentences that continue
after the value and compares character for character.

## Thirteenth to fifteenth trials: the stream allowance, an interrupted run, a pass

`/tmp/berry-eval-X2wzpb` failed in 116 seconds: the builder's first response
was refused as exceeding the stream's byte allowance at 83,921 characters of
output, because the adapter charged every serialized frame of a route that
sends one token per frame. The allowance now counts model output.

`/tmp/berry-eval-aVhXGz` was interrupted after 28 minutes by a restart of the
WSL virtual machine, whose cause was not established; its `/tmp` evidence was
lost. The isolated Windows profile survived and its history was read from a
copy (602 calls). What it showed:

| Evidence | Repair |
| --- | --- |
| The builder decided "now the mandatory install" and spent twelve generations on substitute calls (`machine.instance.state.read` with invented keys, `load` of its own routine graph): the route constrains calls to offered names, so its intent to call the unoffered `machine.package.select` never surfaced as a refusal. | `machine.package.check` validates a selection by the rules of installation and changes nothing; `develop` settles its selection with it and `verify` validates the proposal with it. |
| An observer's disposable service ended as `unknown`, "Original process owner is unavailable". Its owner directory held a stranded `journal.json.next` newer than `journal.json`: Windows refused the replace while another process had the journal open. Reproduced with the packaged runtime: 5,531 EPERM against 488 replaces under two readers. One failed write then refused every later one and the owner stopped its subject. | The replace waits for the handle within about 1.3 seconds; a failed write is repaired by the next; a live owner answers status from what it observes. |
| Eight of thirteen `machine.service.start` receipts had no `ready`: the receipt's read used the backend's copy of the output cursor while the service connection's acknowledgement was in flight, and the owner refused the stale cursor. | A read without a cursor is at the owner's own cursor. |
| An observer copied the 150-character path of the packaged `node.exe`, with its 64-character hash, into 35 commands and dropped ten characters once. | `env.host.runtime` is `node` when the configured PATH resolves that name to the host's executable. |
| Builder and observer asked `machine.package.inspect` for a service's program root to compare it with the workspace and were refused. | A retained directory root is listed with file sizes and SHA-256 digests. |
| The conversation showed call IDs. | Its instructions keep identifiers and machine terms out of what it tells the user. |

`/tmp/berry-eval-FddDTK` on the build with these repairs passed in 2,493
seconds: 851 calls, 364 generations, 32.9 million input tokens of which 93%
were cached. The first observation had 27 rows with one failed (a failure
state not shown after a reload), the decision was revise, the first allowance
ended at a checkpoint during the repair, the continuation finished it, the
second observation had 35 rows with 34 passed and the caller-owned restart
unobserved, and the decision accepted with probability 0.6. Every one of the
start receipts carried `ready: true`, no service became unknown, the builder
checked its selection once per round and the observer validated it. The same
trace showed a command's own earlier cursor refused after the command exited
(three calls): the owner's journal now keeps a page boundary at every cursor a
reader was given.

`/tmp/berry-eval-q7BLpz` on the build with that repair passed in 2,677 seconds:
764 calls, 333 generations, 28.4 million input tokens with 94% cached. The
chain ran develop, verify, evaluate (revise), develop, verify and reached its
allowance at the classifier; the continuation ran evaluate (observe), verify,
evaluate (accepted, probability 0.58) and the installation of the checked
selection. All 13 start receipts carried `ready: true` and all 7 `computer.write_stdin`
reads completed. In both passing trials the builder's first call selected
`$.input` and `$.parent.input` together and lost both because its caller is a
conversation; a selection of several paths now returns what exists and names
the rest. Two consecutive passes are not a reliability figure.

## System repairs

| Evidence | Repair |
| --- | --- |
| A lost provider connection exhausted its three retries in 23 seconds and ended a development run (`/tmp/berry-eval-Zob1gI`); the outage lasted at least 34 seconds. | The same three retries wait 5, 10 and 20 seconds when there is no HTTP response. HTTP and rate-limit waits are unchanged. |
| The recorded failure said only "OpenRouter connection failed". | A failure before any response keeps its sanitized transport cause as `diagnostic`. |
| `machine.package.start` answered "Unknown value: sha256:..." for an address that is no composition root. | The development Tools name the kinds of address they accept and state that nothing was prepared or started. |
| The `machine.context.read` parameter description offered `$.parent.input.goal` as its example; workers copied it and failed whenever the caller had no input. | The example names paths that exist and says when a parent input exists. |
| The receipt of a content-only installation looked like an agent installation. | `launcher` in every `machine.package.select` receipt. |
| Every `machine.context.read` read repeated complete Tool definitions for each admitted call. | Calls are identified by ID, target ID and name. |
| A `description` containing `BILLING: ` without quotes failed the build with "Nested mappings are not allowed in compact mappings" (`/tmp/berry-eval-l1gIXK`). | The YAML diagnostic explains that a plain value with a colon and a space is read as a mapping and names the two repairs. |

## Witnesses

- `tests/agent-builder-flow.test.ts` opens the shipped assembly with real Tools
  and scripted inference and drives every route of the new loop: accepted
  installs the exact proposed selection and returns the receipt; revise returns
  the candidate and its observation to the builder with nothing installed;
  observe returns to the observer; blocked and complete end in a report.
- `tests/agent-builder.test.ts` asserts the structure: five model routines, the
  three connections, no routine offered `machine.package.select`, and that the retained
  previous builder and the shared library still compile.
- `tests/agent-builder-ui.test.ts` creates and revises an agent through the
  shared conversation client on the default assembly and reopens the machine.
- `tests/installations.test.ts` checks the `launcher` receipt and the refusal of
  an address that is no composition root.
- `tests/model-retry.test.ts` and `adapters/openrouter/generation.test.ts` check
  the connection backoff and the retained transport cause.
- `tests/presentation-eval.test.ts` checks that the development grade requires a
  receipt and the machine's own listing of that preparation.
- `evals/scenarios/model-feedback.ts` runs the exact shipped classifier through
  its real routing on eleven delivery cases.
