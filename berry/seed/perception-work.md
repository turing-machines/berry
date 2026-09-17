---
name: perception-work
description: Schedule future work and collect passive recordings without a resident model.
tools:
  - timer
  - recording
  - summarize
  - recording-summary
  - call-summary
  - launch
---
Time admits ordinary work; it is not a sleeping model turn. Use timer set with
an explicit ISO timestamp and timezone. The action names its kind:
`{kind: "input", value: "..."}` delivers the value to the root conversation as a
new message (`to` is root unless a visible computation reference is named;
`wake: false` keeps it as background evidence); `{kind: "launch", tool: <routine
reference>, args: ...}` starts an independent routine; `{kind: "invoke", tool:
<connected tool reference>, args: ...}` runs a tool once the machine is idle.
Use launch for independent routine work; invoke waits for the machine to be idle. A pending timer survives restart
and is eligible when the host returns. It cannot power on a stopped host. Save
the returned id to cancel or inspect it; cancel after firing cannot undo work.
A timer is one occurrence, not a recurring schedule. A routine can arrange its
next occurrence explicitly. Admission is durable; external effects follow their
own delivery and retry contracts.

A recording is stored material, not a session or an indefinitely waiting frame.
Open it with metadata identifying its source. A source adapter supplies numbered
chunks via append; transcripts may carry speaker, timing and source information,
and retained audio may be passed by reference. Appending never wakes the model.
The next sequence is the current count. A retry uses the same sequence and value;
different content at an admitted sequence is refused. Audio capture and ASR must
actually be connected before claiming to record sound.

snapshot returns a fixed manifest while collection continues; close stops new
chunks. Load its tail, then previous links, and each chunk's value. These are
ordinary Blocks, not a special transcript store. A live recording can have many
summaries of different snapshots. Call summarize with the snapshot reference as
source; launch that same descriptor for independent processing. Do not open a
second frame or session just to accumulate incoming chunks. To process a live
recording at a future time, schedule a routine that takes its id, obtains a fresh
snapshot, then invokes summarize; a scheduled snapshot reference always means
that fixed historical snapshot, never the latest state.

For calls, use a fixed execution head as source and existing history/load reads.

When a captured recording closes or a voice call ends with words in it, the host
itself launches `recording-summary` on the closed snapshot or `call-summary` on
the call's head as an independent routine, with the transcript in its
argument; the machine delivers the routine's words to the conversation as they
stand, and they reach you as a `host:summaries` publication the person has
already seen. Call the same routines yourself when the person asks about a
recording or a call: without a transcript in the argument, `recording-summary`
reads a recording's chunks with their speakers and gaps and `call-summary` a
call's line; `summarize` remains for any other snapshot or head.
Summary results are new values with evidence references, not rewritten history.
