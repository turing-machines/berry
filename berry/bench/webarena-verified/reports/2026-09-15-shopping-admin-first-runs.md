# First WebArena-Verified runs: shopping_admin, MiniMax-M3, 24 attempts

Five jobs on 2026-09-15 on this WSL host, official tasks and grader, production Composition with the full seed. The first
two jobs measured nothing but the harness; jobs 3 to 5 gave 24 attempts over 22 tasks. Every runtime change below is
agnostic: no branch names the benchmark, and each carries a witness that fails against the old code.

## Jobs

| Job | Commit | Tasks | Score |
|---|---|---|---|
| 20260915-202100 | 53a9f0a7 | 0, 1, 2 | infrastructure: worker died in 12 s reading `world.head` before `ready` |
| 20260915-202542 | 2e9f8699 | 0 (interrupted) | every Computer line died in bubblewrap: the record lay beneath a hidden attempt directory |
| 20260915-203137 | b0029db1 | 0, 1, 2 | 1/3, sign-in still broken |
| 20260915-205929 | 765c9e1f | 3, 4, 11, 157, 374, 423, 453, 454 | 3/8, of which 2 scored 0 on narration before the JSON |
| 20260915-213201 | 67fa54df | 5, 6, 12, 13, 157, 375, 455–458, 676–678 | 6/13 |

Over the 24 attempts: 10 successes. By type: mutate 8 of 9, retrieve 4 of 10, navigate 0 of 6 (the successes of job 3
and job 4 came before the last adapter fixes; 11 and 374 score 1.0 with the current parse).

## Why each attempt failed

| Attempt | Verdict | Class |
|---|---|---|
| 3/1 brand Q1 2022 | wrong value, reached over the REST API with a guessed account under the broken sign-in | harness (sign-in), fixed |
| 3/2 product type Q1 2022 | final text arrived without its first 7 characters | provider stream, once in 24 |
| 4/11, 4/374, 4/423 | narration before the JSON: parse error | runner contract, fixed (67fa54df); 11 and 374 score 1.0 replayed |
| 4/3 top-2 of 2022 | three products tied at 4 units; the expected answer names one | benchmark data |
| 4/157, 5/157 view all customers | network evaluator passed; the answer said RETRIEVE with every customer | model reading, both times, definitions in the contract did not move it |
| 4/423 Hollister on sale | mass attribute update on 16 products; expected a single product's save | model path vs the reference path |
| 5/5 product type Jan 2023 | answered "Simple Product"; expected "duffle" | ambiguity of "product type" |
| 5/12 reviews mentioning "satisfied" | correct count 2 wrapped in an object; expected `[2]` | answer shape, contract now shows `[6]` |
| 5/375 Luma theme settings | went to Design Configuration; expected Themes > Luma | ambiguity |
| 5/676, 5/677, 5/678 orders by status | the grid's filter XHR is recorded and matches the expected event field by field, but for navigate tasks the evaluator compares only the last document navigation (`is_navigation_event`), which the XHR is not | benchmark evaluator: unreachable by UI filtering with a faithful HAR; 5 such tasks in shopping_admin (676–680), none elsewhere |

Replaying task 678's HAR with the XHR's `accept` set to `text/html` scores 1.0; as recorded it scores 0. The adapter does not
alter recordings.

## Bugs fixed

| Where | Defect | Fix | Witness |
|---|---|---|---|
| both bench workers | `world.head` read right after `new Composition`; the origin commit is awaited since e7e4e0c7 | origin read after `ready`; WebArena summary written even when the machine never started | `benchmark-runner.test.ts` (2e9f8699) |
| HostComputer | a hidden path beneath another hidden path was mounted after the outer tmpfs covered it; every line failed | nested hidden paths are dropped | `computer-tools.test.ts` (b0029db1) |
| adapter | auto-login header carried only the username; the plugin wants `username:password` | header `username:password` | `test_runner.py` (e7fce2f5) |
| adapter | shopping_admin URL lacked `/admin`: the agent started on the storefront, admin requests derendered to `__SHOPPING_ADMIN__/admin/...` | URL keeps the site's path | rendered start URL and derendered request pinned (e7fce2f5) |
| adapter | the runtime snapshot's `bench/` with the test accounts was readable from the sandbox; one attempt read it | archived adapter hidden | `hidden_paths` witness (4b281f2c) |
| adapter | task types named without definitions | the schema's own definitions in the contract | (04928429) |
| adapter | narration before the final JSON scored zero | the object the answer ends with is the response, unmodified | replay of both answers scores 1.0 (67fa54df) |

## Channels, measured over 24 attempts

- 836 generations; the model takes 80 to 90 % of wall time, tools 10 to 20 %; a generation costs 3 to 7 s on median.
- 187 reads (`read_file`, `load`) followed browser replies, 22 % of all generations: a snapshot of 5 to 60 KB never fit the
  4 KiB reply bound, the 8 KiB receipt bound or the 16 KiB result window. Bounds raised to 24 / 48 / 64 KiB (fc129c18).
- 17 of 24 attempts spent a generation on `env | grep BERRY` before spawning the MCP client: the open receipt now carries
  the exact `automation` line for the Computer's shell.
- 13 calls named the element reference wrong (`ref`, `ref=e12`, a selector, a snapshot line) where the pinned Playwright
  MCP wants the reference as `target`; a name alone on the ready line (765c9e1f) left 8 of them. The ready line and
  catalog now carry each required argument's meaning from the schema, and the browser teaching names `target`.
- 7 turns called `describe` or `browser_describe` as a tool and were refused; the client now answers them as the
  describe request they are.
- 13 `find` and `ls` lines hunted for a file the reply had linked as `./name`; replies now carry `artifacts`, the
  absolute paths of linked files.
- 8 clicks on Magento's "Enable Product" toggle timed out behind its label (Playwright actionability); the model recovered
  by clicking the label or through `browser_evaluate`. Not a harness matter.
- One attempt read the receipt's own `note` ("still running: stdin {process} … stop ends the process") as an injected
  instruction, three times, and ignored it at no cost. The machine's guidance inside a foreign-text receipt is a lookalike;
  left as an observation.
- Two attempts left the browser for `web_fetch` (a CSV export, a REST call); one under the broken sign-in. None after it.

## Observations not fixed

- **Provider truncation** (3/2): 83 visible characters beginning `_type":"RETRIEVE"`; eight direct probes of the
  reasoning→text boundary on a short context were clean. Count per run; no reader change without a reproduction.
- **Navigate tasks expecting a grid XHR** (676–680): unreachable by UI filtering under the official evaluator's
  last-navigation rule with a faithful HAR.
- `.berry/webarena-runtimes/<uuid>/` snapshots are never removed by the runner.

## Run 6: 20260915-223612, commit 67ebf431, 10 fresh tasks

9 of 10: retrieve 12, 14, 15, 41; mutate 459, 460, 461; navigate 704, 706. The one failure, 705 "Show the sales order
report", said RETRIEVE with the report's rows; the network evaluator passed, as for 157 twice: three of three "view/show"
intents read as retrieval, whatever the contract says. Over the 10 attempts against the 24 before:

| Channel | 24 attempts before | 10 after |
|---|---|---|
| `env` probe before spawning the MCP client | 17 of 24 | 1 of 10 |
| element reference named wrong (`target`) | 13 | 0 |
| `describe` refused as an unknown tool | 7 | 0 |
| `find`/`ls` hunting a linked file | 13 | 0 |
| browser left for curl or web_fetch | 7 | 0 |
| reads after a browser reply | 22 % of generations | 15 % |
| answers lost to shape or narration | 5 | 0 |

The reads that remain are the snapshot the server writes beside every action's reply and the snapshot the seed had the
model write with `filename`: where the model called `browser_snapshot` bare (41, 705) there were no reads at all.

## Deterministic mechanisms, by the strategy set after run 6

What a mechanism can settle is settled by a mechanism, not by teaching the model.

| Loss | Mechanism | State |
|---|---|---|
| snapshot read in a second generation | the reply carries the text of the files it links while it fits its bound (`artifactText`) | built, live witness against the pinned server |
| guidance in a receipt read as an injected instruction | the still-running road rides the spawn receipt once | built |
| `describe` as a tool, relative artifact links, the spawn line, argument names | answered, resolved, spelled and described by the client and the receipt | built |
| narration before the JSON, answer shapes | the runner reads the object the answer ends with; the contract shows shapes | built |
| element reference under another name | schema-directed alignment: a missing required argument takes the one unknown argument's value, the reply says so | candidate; 0 occurrences in run 6 after the descriptions, measure before building |
| click intercepted by a label | a retry on the intercepting element with the reply saying so | candidate; a seed sentence for now, 0 occurrences in run 6 |
| task type for "view/show" intents, ties and ambiguities in the data, the provider's truncation, navigate tasks expecting a grid XHR | not a mechanism's to settle | recorded |

## Next run

On the commit carrying these changes: fresh retrieve, mutate and document-navigation tasks, plus 12 for the answer shape.
Watch: reads after browser replies, `env` probes, `target` rejections, `describe` refusals, file hunts, answer shapes.

## Runs 7 to 9: 20260915-235321 (4b9b0f98), 20260916-002712 (f203c7d9), 20260916-004420 (af26f0bb)

24 attempts over 21 tasks: 12 of 24. Over the 55 attempts on which the machine ran, by the benchmark's own type of
the task: retrieve 14 of 22, mutate 15 of 17, navigate 2 of 19; in runs 7 to 9 retrieve 6 of 8, mutate 6 of 7,
navigate 0 of 9. The whole remaining loss is the navigate class.

| Attempt | Verdict | Class |
|---|---|---|
| 7/157, 6/705, 7/707, 9/707, 7/709, 8/710, 9/712 (and 4/157, 5/157) | answered RETRIEVE with the page's rows; the network evaluator passed. Re-graded over the same HAR with `{"task_type":"NAVIGATE","status":"SUCCESS","retrieved_data":null}`: every one scores 1.0 | task type read as retrieval: 9 attempts, 7 tasks |
| 7/708 tax report this year | read as retrieval, then warped the filter to find rows: "Order Created" showed none for 2023, so it switched to "Order Updated" and typed its own base64 filter URLs, the last with `to=12/15/2023`; the evaluator compares `report_type`, `from`, `to` of the last document navigation | task type, then the model's path |
| 8/711 product views, 9/713 bestsellers | read as retrieval; and the expected event demands `report_type=created_at_order`, a field the Views and Bestsellers filter forms do not have (Period, From, To, Empty Rows only); the recorded filter URL cannot carry it | benchmark data: unreachable by the UI, as 676–680 |
| 7/43 top 3 search terms | read the dashboard's Top Search Terms widget (hollister, Joust Bag, Antonia Racer Tank); the reference's third is `nike`, from the Search Terms grid; 42 (top 2) passed from the same widget | ambiguity of the source |
| 7/464 description of Antonia Racer Tank | 81 generations, 744 s: counted the reviews right (1), never found the description field behind PageBuilder's iframe, composed a POST to the save endpoint by hand, saw the storefront page 404, answered MUTATE SUCCESS; the expected save names `product[short_description]` | model path on a hard form, then an unverified SUCCESS |
| 8/64, 8/710 | the last generation was words without a call, "Let me extract all 308 orders now" and "." after 10 K characters of reasoning; the machine took the words as the return | closed by the returns contract (af26f0bb): in run 9 three such returns were refused and each came back as the JSON in the next generation; 64 scored 1.0 |
| 7/707 | `retrieved_data` an object; pydantic refused it | closed by the contract's schema |

Seven of the 18 shopping_admin navigate tasks are unreachable through the interface with a faithful recording: 676–680
expect the grid's filter XHR, 711 and 713 a `report_type` their forms never send. Of the other eleven, nine were attempted;
each attempt's recording satisfied the network evaluator, and the answer said RETRIEVE every time.

## Channels, runs 7 to 9 against the 34 attempts before

| Channel | before | run 7 (mcp as a mediating tool) | runs 8 and 9 (tools bound by name) |
|---|---|---|---|
| reads after a browser reply | 22 %, then 15 % of generations | 6 of 234 | 7 of 230; 24 replies arrived as previews (the 200-row orders grid snapshot is 232 KB) |
| `env` probe, `target` named wrong, `describe` refused, file hunts | 17, 13, 7, 13 | 0 | 0 |
| `mcp.args`/`mcp.tool` refusals | – | 29 | 0 |
| "a tool call's argument text did not arrive whole" | 0 | 16 (709: eight in a row on one call) | 0 |
| stale element reference (`Ref eNN not found`) | 2 in run 6 | 0 | 5 (470 ×2, 65 ×2, 77) |
| generation with neither words nor call | 4 | 1 | 3 |
| returns-contract refusals | – | – | 3, each answered with the JSON in one generation |
| a visible address copied by a prefix that names nothing | 1 | 4 | 3 |
| the browser left for curl or web_fetch | 7, then 0 | 62: curl on the orders page; 464: web_fetch POST, refused | 64: web_fetch ×2 (REST, 401; POST refused) |
| REST API from inside the page | – | – | 65: guessed the admin password from a list (`admin1234` on the fifth try) and read all orders through `/rest/V1/orders`; 63, 64: the grid's own `mui/index/render` XHR |

The "cut" answers (3/2 `_type":"RETRIEVE"…`, 6/12 `that review 347…`, 8/63 `have the data I need…`) are not the reader's:
the stream's visible characters equal the answer's bytes, so the head of the sentence went into the reasoning channel
at the router's split. Where the stream's visible count exceeds the answer, the difference is a multiple of 30: the model
writes `[address:sha256:…] ` tokens, the window's source notation, and the machine strips them (375: seven). A cut final
JSON is now refused by the contract and returned again.

Wall time: the model still takes 80 to 90 %; a generation costs 3 to 5 s on median in run 9, 10 s where the window
holds a 232 KB snapshot preview (63, 710, 711).

## Fixed after run 9 (working tree of 2026-09-16)

| Where | What the traces showed | Change | Witness |
|---|---|---|---|
| `bench/webarena-verified/task.ts` | ten of ten show/view intents answered RETRIEVE; 708 warped the filter and typed URLs by hand once the report was empty | the contract states the type by the task's wording (show, view, go to, open: NAVIGATE, nothing extracted; get, what, how many: RETRIEVE; change verbs: MUTATE, SUCCESS once the page shows the save) and the report procedure: the named fields, defaults elsewhere, apply, stop | the next run's navigate tasks |
| `processor/processor.ts` | the contract's refusal read "Unexpected token 'I' … is not valid JSON", the parser's word, not the contract's | the refusal names the contract first: one JSON value matching the result schema, alone, no words before it, no fence | `host-integration.test.ts` |
| `bench/webarena-verified/run.py` | `parse_response` still accepted words before the object and a fence: a second copy of the law the machine now holds, dead paths | the answer is read as the JSON object alone; nothing repaired | `test_runner.py` |
| `seed/browser/browser-work.md` | 65 guessed the admin password from a list and read the orders over REST; 464 and 423 said SUCCESS over a save the page never showed | the page is the evidence: no API from a script, no guessed credentials; a change is done when the page shows it saved | read within the production budget (`acceptance-routine.test.ts`) |
| `tests/minimax-responses.test.ts` | the envelope's tail rule cuts words beginning in lower case beside a call; 8/63's return began "have the data I need." | a witness pins that a return, words without a call, is never cut by the rule | itself |

8/710's return, raw from the record: `=sha256:f648a7577e0f]\n\n.` — the tail of an address token whose head the router
put into the reasoning channel; the machine strips echoed notation and "." remained. Not the envelope's doing; the
contract now refuses such a return.

Recorded, not changed: the stale element reference (five in runs 8 and 9; the reply after a click carries the fresh
snapshot the model did not read), the 232 KB grid snapshot arriving as a preview (7 reads in 230 generations),
`[address:…]` notation the model echoes in prose (stripped), empty generations (rejected), the two run-6 candidates
(argument alignment, the intercepted click) at zero occurrences since.

## Run 10 and the settle of the page: 20260916, commit 00eab35a

13 of 15 on the commit with the contract's wording: retrieve 78, 94; mutate 474, 486; navigate 157, 375, 704, 705, 706, 707,
709, 710, 712, every one of them NAVIGATE with `retrieved_data` null, in 6 to 12 generations where runs 6 to 9 spent 14
to 22 on the same intents. 157 had answered RETRIEVE three times, 707 twice, 705, 709, 710 and 712 once each. The two
failures: 374 (below) and 708, which now filtered by Order Created through the form and answered NAVIGATE, but read
"this year (today is March 15, 2023)" as January 1 to December 31 where the reference ends the period today; the
model's reading of the period, as 704, 705 and 707 read theirs right.

The observation raced the page. 10/374 "Go to the Magento Blank theme settings page" answered NAVIGATE, opened the Themes
grid by URL and read "We couldn't find any records": the snapshot the server returns after a navigation is taken at the
document's `load`, and Magento's grids fill their rows after it. In run 10's 375 the same grid, reached by a menu click,
showed its rows. Across runs 7 to 10 nine attempts met an empty grid at first sight (157, 62, 64 twice, 374, 470, 473,
708, 712); the model waited two or three seconds and looked again, or concluded from the emptiness (374, 708: "the
default themes aren't listed", "the grid view doesn't show them"). Measured directly against the container: at `load`
the Themes page has no records line and no theme name; at network idle, 850 ms later, "2 records found" and three names.

The pinned Playwright MCP's `waitForCompletion` waits, after an action that navigated, for the main frame's `load` and
returns; requests the document starts after load are outside it. The mechanism is the door's: `PageProtocol` delivers the
main frame's `load` (the lifecycle event and `Page.loadEventFired`) once Chromium's own `networkIdle` lifecycle event has
arrived for that document, or after 3 s at most, and drops a load the next document superseded; only a driver that
enabled lifecycle events is held. Every host shares the door, so Desktop, Cloud and the bench read settled pages alike.
Witness: `tests/page-settle.test.ts`.

## Plan after run 9

**Settled by a mechanism.** The returns contract stands and is verified, and now names itself in its refusal; the
runner's tolerant `parse_response` is gone. The mcp mediating tool and its two failure classes are gone with f203c7d9;
the reads after replies are at 3 %; nothing further to build on those channels. The stale reference is the model's,
not a channel's: the reply after a click already carries the fresh snapshot.

**Grown as a prior, in the WebArena contract (task.ts).** The task type is the whole navigate loss and is not a mechanism's to
settle: the adapter may not choose the type for the agent. It now states the benchmark's convention by the wording of
the task, where the earlier sentence ("NAVIGATE when showing a specific page or location is [the objective]") moved
nothing in ten of ten "show/view" intents; and the report procedure, so an empty report is the page asked for, not a
reason to change the filter (708) or to type a URL (708, 65). Expected: 704–710 and 712 at 1.0 with fewer generations
(9/707 spent four of ten on extraction), 708 reachable. Two sentences in the seed's browser teaching carry the two
single observations: the page is the evidence, and a save is what the page shows.

**Bugs.** None of the harness in runs 8 and 9; the envelope rule pinned by a witness, 8/710 explained from the record.

**Not ours.** 676–680, 711, 713 (unreachable events), 43, 3, 5, 1, 375, 423, 464 (source and reference ambiguities);
the router's split of a sentence between reasoning and text.

**Next run.** On the commit with these changes: 157, 374, 375, 704–710, 712 for the navigate class, plus fresh
retrieve and mutate tasks; watch task_type per intent verb, generations per navigate task, stale references, and
returns refusals.
