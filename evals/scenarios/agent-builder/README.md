# Agent Builder

The shipped composition lives in `bundles/agent-builder`. It was rewritten on
2026-10-02 as a native loop of two generators and one classifier. It has no
JavaScript coordinator and no coordinating model. Continuation handlers and the
finite UI input handler do not own its development policy. It imports its
authoring knowledge from `bundles/authoring`.

```text
agent_builder (conversation, generator)
    |
    +-- develop({goal})                      called asynchronously
          |
          develop   generator: builds or repairs the candidate
              |  next: {goal, candidate}
          verify    generator: observes the candidate against the goal
              |  next: {goal, candidate, observation}
              +-- incomplete --> verify  continues its own report
              |
          evaluate  classifier (Jev): decides the next position
              |
              +-- accepted --> machine.package.select(candidate.selection)   returns the receipt
              +-- revise   --> develop   with the candidate and the observation
              +-- complete --> conclude  goal met, no installation requested
              +-- blocked  --> conclude  a requirement cannot be met or observed here
```

## Structure

The conversation's side panel shows the project beside it as one strip of tabs.
**Code** is the Computer's read-only workspace view: a folder tree and open files,
which follow the disk's change reports as the builder writes. Code is
highlighted, with agent and skill frontmatter set apart; images, audio and video
play in the attachment viewer's players. The **preview** tab shows the services
and interfaces attached to the conversation; a site that becomes ready while the
work runs is selected once the work finishes. Progress stays in the conversation
and detailed execution in Activity.
`evals/scenarios/agent-builder-workbench.ts` checks the panel with the real
Computer and a served candidate under controlled inference in the packaged
desktop; this establishes UI and binding behavior, not model decision quality.

Every arrow is a native `next` connection executed by the machine. Generators do
the work, the classifier decides, and the connections carry exact data:

- The conversation passes the user's request as `goal`. From then on the machine
  passes `goal`, the builder's `candidate` report and the observer's `observation`
  between positions through `next.input`. No model copies or paraphrases them.
- The whole loop is one invocation that moves through positions. Each position
  starts with fresh model context and its exact input, so a repair round reads
  the current sources and the recorded observation, not a growing transcript.
- `machine.package.select` is offered to no model. It is reachable only as the accepted
  alternative of `evaluate`, which transfers `candidate.selection` unchanged.
- The loop ends in an installation receipt, in a `conclude` report, or at the
  machine's shared call, step and deadline limits. No routine counts attempts.

## Positions

`develop` has the authoring, schedule and complete browser Tools, including
file upload and dialog handling. It decides the design,
writes and builds the candidate, looks once at its own rendered interface, and
returns exact identities: roots with their kind
(`prepared`, `content`, `program`), running services, active schedules, the proposed `selection`
(mandatory when the goal asks for installation, with the prepared root) and its
limitations. In a repair round it receives the previous report and observation.

`verify` has the browser, process and file readers and no authoring Tools. It
has `machine.state.write` only to restore shared State that a real journey changed. It
lists the goal's explicit requirements and returns one coverage row for each:
`passed`, `failed` or `not_observed`, with the action, the expected and the actual
result. It reads exports through their declared structure, reads source for
requirements no journey can establish, and leaves the delivery in the state a
new user will first meet. Its report's `status` is `incomplete` only when its
allowance ended before rows an offered Tool can still observe; it then continues
that report itself. Only a `completed` report reaches the classifier, whose one
way back is `revise`: a sent-back report must reach a position that can act on
it, and a bare classifier label cannot tell an observer what is missing. A live
run looped 15 times through an `observe` decision on unchanged all-passed rows.
The builder checks an interface with one `browser.run_code` script per journey
and lists it in `candidate.verification`; the observer reads each script, reruns
it whole and observes only what the scripts leave out. A run that verified a
page click by click spent 165 model calls re-reading 70,000-140,000 tokens each.
Its granted `computer.exec` still permits host effects; role separation is not a
security sandbox.

Both working positions include `boundaries.md`: their authority is the offered
Tools on the candidate and the workspace; credential files, the machine's own
storage and interface, and files outside the workspace are out of reach by rule,
and a missing Tool is reported instead of worked around. This is model policy.
A process started with `computer.exec` is not confined by the machine.

`evaluate` is Jev without Tools. It checks every explicit requirement of the
goal against the coverage rows and chooses one of five alternatives. A pending
installation is the expected state before acceptance and a check that the goal
assigns to the caller after delivery stays external.

`conclude` writes the report of an ending that installs nothing.

## Long work

The conversation gives every `develop` call an allowance of its own,
`develop: {async: true, output: true, limits: {calls: 512, steps: 1536,
concurrency: 2, timeout: 14400000}}`, clamped to the host's limits. The loop
inside that call ends at a checkpoint when the allowance is spent: the last
call of a position is a final answer without tools, and the next position
(generation or classification) returns `{reason: "Call allowance exhausted
before inference", position, input}` with the exact input it received. A
deadline ends the chain the same way, with a `deadline` outcome carrying the
position and its input. The conversation reports what exists and what remains,
then calls `resume({call})` with the ID of that result's notification. The
code routine reads the recorded checkpoint through `machine.context.read`, invokes the
named position with the exact input under a fresh allowance, and returns the
delivery, the next checkpoint or the ending outcome; the conversation copies
nothing but the ID. A goal that takes days runs as a series of such bounded
invocations, each continuing at the position where the previous one stopped;
the user can stop or redirect between them, and nothing written is lost. A
live trial that restarted `develop` at every checkpoint never let `verify`
finish; continuing at the position is what converges.

For unattended work the conversation calls `handoff({call, name, at})`. The
code routine reads the same checkpoint, writes the work record to shared State
under `development:<name>` ({goal, status, checkpoint: {position, input},
history}), reads the conversation's prepared root through
`machine.instance.read`, and creates a schedule of the same name that runs the
exported `continue_development` every ten minutes with `{key}` for a week,
each occurrence under its own allowance of four hours. Each occurrence reads
the record, invokes the recorded position once with the recorded input under
an allowance that ends before the occurrence's own, and writes the result
back: the next checkpoint, a delivery, or an ended work. Overlapping
occurrences are skipped by the machine; a stopped or delivered record is left
alone; the conversation answers status questions from the record and pauses
the schedule on request. All three continuation routines are JavaScript that
decides nothing: they share `continuation.mjs`, which recognizes a checkpoint
by its form and classifies the chain's end by its form.
`tests/agent-builder-flow.test.ts` drives a checkpoint through `resume`, and
a `handoff` through one occurrence to an installed delivery.

The candidate report carries a `plan`: the backlog of the goal, one item per
capability, each done, open or blocked. The builder writes it before building,
updates it every round and works the open items in the order a user needs
them; the observer fails an item marked done that it cannot observe and a plan
that omits a capability the goal plainly requires; the classifier treats an
open required item as work that remains. The plan is the measure of progress
across rounds, checkpoints and days.

The builder and the observer have output ports, forwarded to the conversation.
They write one line of plain prose before their first tool call of a round,
one when a finding changes the course, and one before the last; the user sees
progress as it happens. A position with a structured output streams no model
text: its commentary is published when a response with calls completes, and
neither its report nor a rejected attempt at one reaches the port. Forwarded
records name their origin, and the client shows a connected child's lines as
one progress account rather than a message each.

## Guarantees and limits

Structural, enforced by the machine:

- An installation is always preceded by an accepted classification of the goal,
  the candidate and the independent observation that the machine supplied.
- The installed selection is the one the builder proposed, unchanged.
- The observer cannot author, build or prepare: it has no such Tool.

Evaluated behavior, not guaranteed:

- That the builder's candidate is good, that the observer covered what matters,
  and that the classifier judged correctly. A wrong `passed` row can be accepted.
- That the loop converges. A classifier that keeps choosing revise runs until the
  shared deadline, and the conversation then receives a failed outcome with the
  work retained.

The conversation receives an installation receipt (delivered), a report with
`done`, or a failed outcome. It names running services from `machine.service.inspect`
and the public agent IDs from the receipt's agents array. The observer's limitations are not part of a
receipt; they remain in History.

## Witnesses

```sh
npm test -- tests/agent-builder-flow.test.ts tests/agent-builder-ui.test.ts tests/invocation-context.test.ts
npm run eval -- run evals/scenarios/model-feedback.ts --resource eval-laptop
npm run eval:builder -- --resource eval-laptop
```

Controlled witnesses open the shipped assembly with real Tools and script only
inference. `agent-builder-flow` drives every route: accepted installs the exact
selection and returns its receipt; revise returns the candidate and observation
to the builder with nothing installed; observe returns to the observer; blocked
and complete end in a report. `agent-builder-ui` creates and revises an agent through the shared conversation
client and reopens the machine. These establish mechanics, not model quality.

The live classifier scenario runs the exact shipped `evaluate` source with
inference-free terminals in place of the other positions and a real prepared
sample. Eleven delivery cases record both the decision and the route the machine
took; accepted cases must return a receipt and the final selection list must
contain exactly those installations. All 26 cases of the scenario matched in two
consecutive runs: `/tmp/berry-eval-MKNtep` and `/tmp/berry-eval-WxRyNZ`. The first
run, `/tmp/berry-eval-BPsxmz`, took every expected route but the scenario read
the decision from the wrong record.

The live API scenario passed on the new builder at `/tmp/berry-eval-mhmw45`:
creation, independent observation, accepted installation, revision of the same
selection, retained old behavior and reopening, in 231 seconds and 168 calls.
Eleven of those calls failed as ordinary corrected model mistakes. The Windows
presentation scenario is a separate product gate; see the
[model-only flow audit](../presentations/model-only-flow-audit.md).

Five applied workflow scenarios judge the installed result on inputs the
builder never saw: invoice intake, inbox triage, diff review, contact cleaning
and a scheduled digest. Each passed once on 2026-10-02; their trials, the
defects they exposed and the repairs are in the
[workflow scenarios README](../workflows/README.md).
