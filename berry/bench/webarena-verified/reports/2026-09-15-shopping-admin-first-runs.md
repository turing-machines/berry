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

## Next run

On the commit carrying these changes: fresh retrieve, mutate and document-navigation tasks, plus 12 for the answer shape.
Watch: reads after browser replies, `env` probes, `target` rejections, `describe` refusals, file hunts, answer shapes.
