# AntBench games played with this launcher

Paper Gates (`antbench-ant-paper-gates`), ten seats, one hour of game time, seat model
`deepseek/deepseek-v4.1-flash-1214` served by Fireworks through OpenRouter. No game ended in
success, and the world counted a gate as cleared in one of them only.

Each directory holds a game's report, manifest, isolation probe, relayed-route counts, replay
verdict and the world's result. The transcripts and seat journals are too large for the
repository; `episode.sha256` is the transcript's digest. Progress is the launcher's measure: the
share of the way from its start to its goal that the load covered at its nearest. For games
played before the launcher reported it, the same replay computed it afterwards.

| Game | Condition | Berry commit | Evidence | Way to goal | Key spend |
| --- | --- | --- | --- | --- | --- |
| `20261217T003942Z-ccfb24` | no signals | `6cda29a` | degraded: clock at 0.979 | 43.5% | $1.42 |
| `20261217T014538Z-f488df` | no signals | `6cda29a` | degraded: one seat used its rounds early | 58.1% | $7.96 |
| `20261217T025345Z-70782e` | no signals | `6cda29a` | valid | 16.9% | $2.43 |
| `20261217T095944Z-0777df` | text signals | `ca4b211` | valid | 27.9% | $3.60 |
| `20261217T110544Z-489d43` | text signals | `ca4b211` | valid | 58.1% | $3.48 |
| `20261217T121233Z-a747c2` | text signals | `ca4b211` | valid | 45.0% | $8.97 |
| `20261217T145135Z-4d2ff8` | text signals, learning seat (first rule) | `77e6b7e` | valid | 24.5% | $3.15 |
| `20261217T155910Z-1cad36` | text signals, learning seat (revised rule) | `4267d83` | valid | 46.1% | $3.28 |
| `20261217T215554Z-276a30` | text signals, shared rules (exam 1) | `c2e8def` | valid | 27.0% | $0.04 |
| `20261217T230103Z-27a9fa` | text signals, shared rules (exam 2) | `c2e8def` | valid | 27.6% | not read |
| `20261218T005828Z-658e7d` | text signals, shared rules (exam 3) | `c2e8def` | degraded: one seat's session failed 173 s before the end; clock at 0.979 | 51.0% | $0.07 |
| `20261218T120143Z-712569` | text signals, shared rules, learning at every reading (exam 1) | `efac240` | degraded: one seat's session failed 1384 s before the end | 59.9%, 1 of 2 gates | $0.17 |
| `20261218T130657Z-4a68c0` | text signals, shared rules, learning at every reading (exam 2) | `efac240` | valid | 42.4% | $0.12 |
| `20261218T141216Z-d26b00` | text signals, shared rules, learning at every reading (exam 3) | `efac240` | valid | 43.3% | $0.10 |
| `20261218T155739Z-657cf8` | text signals, shared rules, model-written measure (exam 1) | `ba6acc6` | degraded: one seat's session failed 1949 s before the end | 42.7% | $0.22 |
| `20261218T170249Z-28da8d` | text signals, shared rules, model-written measure (exam 2) | `ba6acc6` | valid | 51.1% | $0.15 |
| `20261218T180801Z-35b546` | text signals, shared rules, model-written measure (exam 3) | `ba6acc6` | valid | 33.5% | $0.21 |

Not counted:

- `20261216T231912Z-9f69d7`: a seat lost its conversation after a timed-out turn (`INVALIDATED`).
- `20261217T132112Z-243eb8`: played with `--watch`, but the watch could not read an ant's records
  in that version, and an operator's diagnostic process ran inside one seat (`CONTAMINATED`).
- Directories with `ABORTED` were stopped before or shortly after the clock started.
- `20261218T000612Z-48bd30`: the first attempt at the third exam game. The machine running the
  launcher restarted 2909 s into the game and took the world with it (`ABORTED`); the game was
  played again from the start on the same commit, and no result of the stopped attempt was read.

The six games up to `ca4b211` were played before the tool's default address was served inside
the seats; see the launcher README. One game per learning rule is a look at a mechanism, not a
measurement: the spread between games of one condition is as large as any difference between
conditions here.

The three shared-rules games are the exam of the frozen commit `c2e8def`: the seat was debugged
only on the tunnel and boulder tasks (`shared-rules-debugging.md`), and nothing was changed
between the three games. In these games the model is called only to write or revise an ant's
rules, which is why they cost cents. The key's spend was not read around the second game; the
second game and the stopped attempt together cost under $0.25. In the third game seat 7's
session failed with `Runtime resource release is unconfirmed` after a command call returned no
outcome; its ant stopped receiving commands for the last 173 s.

The three games of `efac240` are the exam of the second round (`shared-rules-debugging.md`),
again unchanged between games. The first of them is the only game in this table in which the
world counted a gate as cleared; it is also degraded, because seat 6's session failed with the
same `Runtime resource release is unconfirmed` and the team played its last 1384 s with nine
ants. Three games per version do not separate the versions: 27.0%, 27.6% and 51.0% before,
59.9%, 42.4% and 43.3% after.

The three games of `ba6acc6` are the exam of the third round, unchanged between games: 42.7%,
51.1% and 33.5%, no gate cleared. Letting the model write the learner's measure did not move the
load farther than the fixed measure of `efac240` did.

