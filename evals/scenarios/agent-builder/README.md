# Agent Builder

The shipped composition lives in `bundles/agent-builder`. It was rewritten on
2026-10-02 as a native loop of two generators and one classifier. It has no
JavaScript routine and no coordinating model. The previous builder is retained
in `bundles/agent-builder-old` for comparison; no assembly selects it. Both
import the same authoring knowledge from `bundles/authoring`.

```text
agent_builder (conversation, generator)
    |
    +-- develop({goal})                      called asynchronously
          |
          develop   generator: builds or repairs the candidate
              |  next: {goal, candidate}
          verify    generator: observes the candidate against the goal
              |  next: {goal, candidate, observation}
          evaluate  classifier (Jev): decides the next position
              |
              +-- accepted --> install_agent(candidate.selection)   returns the receipt
              +-- revise   --> develop   with the candidate and the observation
              +-- observe  --> verify    with its earlier observation
              +-- complete --> conclude  goal met, no installation requested
              +-- blocked  --> conclude  a requirement cannot be met or observed here
```

## Structure

Every arrow is a native `next` connection executed by the machine. Generators do
the work, the classifier decides, and the connections carry exact data:

- The conversation passes the user's request as `goal`. From then on the machine
  passes `goal`, the builder's `candidate` report and the observer's `observation`
  between positions through `next.input`. No model copies or paraphrases them.
- The whole loop is one invocation that moves through positions. Each position
  starts with fresh model context and its exact input, so a repair round reads
  the current sources and the recorded observation, not a growing transcript.
- `install_agent` is offered to no model. It is reachable only as the accepted
  alternative of `evaluate`, which transfers `candidate.selection` unchanged.
- The loop ends in an installation receipt, in a `conclude` report, or at the
  machine's shared call, step and deadline limits. No routine counts attempts.

## Positions

`develop` has the authoring, schedule and browser Tools. It decides the design,
writes and builds the candidate, looks once at its own rendered interface, and
returns exact identities: roots with their kind
(`prepared`, `content`, `program`), running services, active schedules, the proposed `selection`
(mandatory when the goal asks for installation, with the prepared root) and its
limitations. In a repair round it receives the previous report and observation.

`verify` has the browser, process and file readers and no authoring Tools. It
has `set_state` only to restore shared State that a real journey changed. It
lists the goal's explicit requirements and returns one coverage row for each:
`passed`, `failed` or `not_observed`, with the action, the expected and the actual
result. It reads exports through their declared structure, reads source for
requirements no journey can establish, and leaves the delivery in the state a
new user will first meet. Its granted `exec` still permits host effects; role
separation is not a security sandbox.

Both working positions include `boundaries.md`: their authority is the offered
Tools on the candidate and the workspace; credential files, the machine's own
storage and interface, and files outside the workspace are out of reach by rule,
and a missing Tool is reported instead of worked around. This is model policy.
A process started with `exec` is not confined by the machine.

`evaluate` is Jev without Tools. It checks every explicit requirement of the
goal against the coverage rows and chooses one of five alternatives. A pending
installation is the expected state before acceptance and a check that the goal
assigns to the caller after delivery stays external.

`conclude` writes the report of an ending that installs nothing.

## Guarantees and limits

Structural, enforced by the machine:

- An installation is always preceded by an accepted classification of the goal,
  the candidate and the independent observation that the machine supplied.
- The installed selection is the one the builder proposed, unchanged.
- The observer cannot author, build or prepare: it has no such Tool.

Evaluated behavior, not guaranteed:

- That the builder's candidate is good, that the observer covered what matters,
  and that the classifier judged correctly. A wrong `passed` row can be accepted.
- That the loop converges. A classifier that alternates between revise and
  observe runs until the shared deadline, and the conversation then receives a
  failed outcome with the work retained.

The conversation receives an installation receipt (delivered), a report with
`done`, or a failed outcome. It names running services from `inspect_services`
and the launcher from the receipt. The observer's limitations are not part of a
receipt; they remain in History.

## Witnesses

```sh
npm test -- tests/agent-builder.test.ts tests/agent-builder-flow.test.ts tests/agent-builder-ui.test.ts tests/invocation-context.test.ts
npm run eval -- run evals/scenarios/model-feedback.ts --resource eval-laptop
npm run eval:builder -- --resource eval-laptop
```

Controlled witnesses open the shipped assembly with real Tools and script only
inference. `agent-builder-flow` drives every route: accepted installs the exact
selection and returns its receipt; revise returns the candidate and observation
to the builder with nothing installed; observe returns to the observer; blocked
and complete end in a report. `agent-builder` asserts the structure itself and
that the retained previous builder and the shared library still compile.
`agent-builder-ui` creates and revises an agent through the shared conversation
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
