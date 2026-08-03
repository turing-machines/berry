# The voice — a live speech device

*Design note for the voice layer. Extends §4, §6 and §7 of
[concept.md](concept.md); nothing here touches the waist.*

## 1. The shape of the thing

One audio path: **a call**. A realtime speech-to-speech model carries it —
hearing, answering and speaking in a single vendor session; there is no
separate transcription service and no separate synthesis service to
orchestrate. The concept already reserved the seat (§4, realtime / live
models):

> A live voice session is a stream, not a discrete read-context-append-block
> cycle. Berry treats it as an external source with internal state that
> periodically commits blocks to the tape.

So the call is a **device** in the §7 sense — a driver below the waist,
description in prose — and an **external actor** in the boundary-axiom
sense: opaque to the machine, present on the tape only through the blocks
it commits. The core gained nothing: no new block type, no new systool, no
streaming machinery. The laws:

- **A call is a line.** Dialing applies the §6 calling convention from the
  port's side: a `call` block lands on the root line, a named branch is seeded
  there — exactly the callee shape — and the live session is that line's
  stepper. Because the shape is the callee's, every display already shows
  the call as a screen of its own, chip, taskbar entry and all, without
  learning anything new. Chatter, the transcription witness's drift, the
  voice's paraphrases — all of it stays on the call line, quarantined
  from the machine's working context; the root line's window is never spent
  on it. The first build ran the call on the root line itself and the braid of work steps
  and small talk that produced is why this law exists.
- **Dialing is a tool; the persona is tape.** `voice_call` sits in the
  seed on disk with a code body whose interpreter is the "voice"
  device on the peripheral bus (`#!voice`) and whose text is the
  voice's standing instruction — the realtime model's image assembles
  from the tape exactly as any model's does, and the machine revises its
  own voice by setting over the cell value. The button is a surface call
  of the same tool; the agent dials it in a step when asked — or when it
  decides to call. Invoking it opens the line at once (the ring is tape
  state: an incoming call on every display — ringtone, answer, decline)
  and returns; the vendor session dials lazily at the pickup, an
  unanswered ring folds back as a `missed` result, a refused one as
  `declined`.
- **Frames never become blocks.** Audio crosses the port plane as opaque
  PCM16 and dies there; only settled utterances — text — reach the tape.
  The tape stays a log of meaning, not a recording.
- **Mouth attribution is structural.** The caller's utterance lands as a
  `user` block by `user` (ASR is the keyboard); the voice's reply as an
  `assistant` block by `voice` — on the call line. An `assistant` block on
  the root line is the machine. No heuristics, just geometry.
- **The two lines talk only by merge-messages.** Work handed by the voice
  is a `user` block `[voice → <line> — dispatch, not work: …] …` by
  `voice` merged onto the root line, second parent the call line's tip — an
  externally initiated step. The arrow names the call line, and the head
  carries the dispatch protocol at the point of use — spawn with
  `deliver` aimed back at the line, answer in one spoken line: the law
  alone, a window away, proved too far to hold a working model. Words back — the covering turn's `[report] …` by `berry`, a worker's
  delivery by its name — are `user` blocks merged onto the call line,
  second parent what they relay. The DAG records the cross-talk in both
  directions.
- **A wake carries no identity; a report is earned by coverage.** A turn
  is the machine catching up with its line: it runs only over input the
  machine has not seen (the core states what each turn saw — `saw` —
  and the port compares it with the tape's own order), so a second turn
  re-describing finished work is unrepresentable, not deduplicated. Asks
  wait as tape positions; the turn whose view passed them is their
  covering turn, and it earns exactly one report — whose words are read
  off the tape (the newest machine reply), never threaded through a
  callback. Two asks in one breath: one turn, one report, one narration.
- **The machine is the dispatcher; spawned lines are the workers.** A
  voice ask is never worked inline on the root line: the machine sets
  what the worker needs, spawns it with `deliver` aimed at the call line,
  and answers in one short spoken line what it started. Several asks are
  several workers on their own lines — parallel by construction, each a screen with a chip —
  and the conversation line stays free for the next word, typed or
  spoken. Genesis teaches the discipline; the mechanism is `sys_spawn`'s
  `deliver` generalized to any named line, with the line's head derived
  from its ref so concurrent writers cannot fork it.
- **The organ is its line's observer.** §7 taken literally: output is
  reading, and the session materializes its line the way a display plays
  audio. Anything user-typed landing on the call line from beyond the call
  — the port's report, a worker's delivery, whoever wrote it — is dressed and
  spoken through one path. There is no private delivery channel to the
  voice; there is only the tape, watched.
- **An act lands at the act, not at the answer.** The ask's block is
  written the moment the hand happens; only the turn that answers it waits
  in the mailbox. An ask held in process memory would be an act a crash
  loses silently — and one the tape, the arbiter every watcher trusts,
  rightly denies ever happened. §7's words taken literally: input is an
  externally initiated step, and the append is the initiation.
- **The session is a display.** It holds no machine-state belief the tape
  did not produce: a `[machine state]` note — the asks handed, the count
  of reports delivered, and the processes running NOW (the machine's own
  run table) — enters the session's context on every change, as context
  without generation. A realtime model asked about work it never handed
  confabulates from silence — and one that cannot see what runs invents
  work that already ended; the organ keeps the silence filled, so the
  truth is in view instead of in belief. Square brackets are the protocol
  boundary: everything in `[…]` — state notes, report dresses, delivery
  envelopes — is for the voice's eyes, never spoken; the dress folds the
  envelope head inside its own bracket so the speakable part is pure
  substance. This
  is screen.md's display law applied to the last non-conforming component,
  and it kills the confabulation class the way §5's image does for every
  other processor: truth in front of the eyes, every step.
- **Hang completes the screen.** A `result` on the root line, second parent the
  call line's tip — the call folds back the way every callee does. The
  line lives on by its name (`voice@<site>`); past calls are history, not
  ephemera, and a curious machine can `read` them.
- **Provenance is scoped to the line.** Which model spoke is configuration:
  the port sets `config/voice` on the call line, change-gated like the
  core's own `config/model`. Mounts die with their line — nothing leaks.
- **Real work never runs on the line.** A realtime model converses well
  and works badly. The session holds exactly two tools: `task(text)` — the
  hand that routes an ask to the machine — and `bye`, the farewell.
  Genesis teaches the machine what `[voice]` means: the reply will be
  spoken, so lead with short speakable prose.
- **Goodbye is said, then the line closes.** The voice ends a finished
  conversation itself: it says its farewell and calls `bye` in the same
  turn. The organ marks the parting and, at that turn's close, sends the
  one timing word the wire allows itself — `parting`; the client, owner of
  the playback clock, hangs when the last scheduled words fall silent.
  Nobody is cut mid-word, and no delivery-watermark machinery exists: the
  knowledge lives where it already is. The end folds back as
  `call ended (parted)`.

## 2. What lives where

| Piece | Home |
|---|---|
| the `voice_call` tool: `#!voice` plus the persona | the seed on disk, `seed/tools/voice_call.{txt,json}` |
| the device bus routing `#!voice` to the organ | `src/adapters/devices.ts`, wired in `src/wiring.ts` |
| the organ: dial/ring, the door, tape commits, the hand, the dress queue | `src/voice.ts` |
| the realtime dialect (vendor wire, swappable) | `src/adapters/gemini-live.ts` |
| the door's set and the wake it rides | `src/server.ts` — upgrade path `/voice` |
| the client engine: mic and playback | `app/src/voice.ts` |
| the call strip, the incoming ring and the composer's phone button (captions read off the tape) | `app/App.tsx` |
| what `[voice]` means to the machine | the genesis system prompt |

The dialect is configured like the text driver, from the environment:
`GEMINI_API_KEY` enables the voice, `BERRY_VOICE_MODEL` and `BERRY_VOICE`
tune the model and its vendor voice. Without a key the machine simply has
no voice — the port refuses the upgrade, the client never shows the button.

## 3. The wire

One WebSocket at `/voice`, one call at a time. **The wire carries only
what the tape cannot: sound and time.** Words never ride it — utterances
are blocks, every display already watches the tape, and a caption is a
projection of the call line, not a message. Binary is sound; the little
JSON around it is transport lifecycle and playback timing. Rates are the
dialect's own (PCM16 mono; 16 kHz up, 24 kHz down for the current wire),
announced at `ready` — the client captures at the wire's hear rate and
lets the platform resample.

| Direction | Shape |
|---|---|
| client → machine | binary: raw PCM16 mic frames |
| client → machine | `{type: "hang"}` |
| client → machine (HTTP) | `POST /voice/decline` — refuse the ring; it folds back as a `declined` result |
| machine → client | `{type: "ready", rate: {hear, speak}}` |
| machine → client | binary: `[1 byte item length][item utf8][PCM16]` — one speech frame |
| machine → client | `{type: "cut", item}` — barge-in: stop that item's playback now |
| machine → client | `{type: "parting"}` — the goodbye's last frames are relayed; hang when they fall silent |
| machine → client | `{type: "fault", message}` / `{type: "refused", message}` / `{type: "closed", cause, message?}` |

Attaching requires a standing ring: dialing is the `voice_call` tool's
act, and a socket arriving with nothing ringing is refused. The language
hint comes from the tool's own args; the client's `?lang=` is the
fallback, so one call's spoken record never scatters across auto-detected
languages.

## 4. Scars carried over, on purpose

The dialect and the organ keep the lessons working implementations of this
path already paid for — the first Berry build included:

- **The wire is mortal; the call is not.** The vendor caps a session's
  duration; resumption handles flow from the first dial, and a go-away
  rotates the wire — a fresh session resumed in place, invisible above.
- **Utterances, never keystrokes.** Transcription arrives incrementally;
  the adapter settles it (a quiet timer for the caller's side, the turn
  boundary for the machine's) and emits whole utterances.
- **The spoken word has one witness.** Output transcription alone is the
  record; a text part on an audio wire is a leak — observed as stray
  JSON fragments after tool responses, and as duplicates of the
  transcription — and never enters it.
- **Cut is honest but local.** This wire has no truncate: a barge-in stops
  the item's remaining frames at the adapter and the client kills its
  scheduled tail, but the vendor may still believe it said the rest.
- **A report waits for the turn to close.** A dress sent mid-generation
  cancels the answer it interrupts; the organ queues machine reports and
  speaks one per turn boundary — an idle line speaks it at once. The
  voice is told to relay a report once and to invent neither status nor
  findings while it waits — the observed failure is a realtime model
  narrating news it never received.
- **One turn covers many hands.** The machine refolds its view every step,
  so asks landing mid-turn are seen and dispatched by the turn already
  running — observed live as a second wake turn re-describing finished
  work, twice-dressed and twice-spoken, until the reactive law above made
  the second turn unrepresentable. The honest residue: an ask landing
  inside a turn's very last step is genuinely unseen and earns its own
  turn — the design can only err toward answering, never toward dropping
  an ask; genesis tells the machine an already-covered ask earns one
  short confirming line.
- **A promise is not a hand.** Observed live: the voice told the caller
  "working on it", insisted it had handed the task when challenged — and
  no act existed on the tape. The predecessor of this design policed the
  failure with a forced machine-check and a no-op tool to answer it;
  Berry's cure is the display law above — the `[machine state]` note makes
  "was it handed?" a thing the voice reads, not remembers. The prompt's
  half: work absent from the state line was never handed, whatever the
  voice remembers saying — hand it now instead of arguing.
- **The witness drifts; the ear does not.** ASR occasionally transcribes
  an utterance in the wrong script entirely while the model still
  understands the audio and acts correctly. The drifted witness lands on
  the call line as it was heard — and stays off the root line by construction.
- **Mute keeps the track flowing silence**, so server VAD never reads mute
  as a dead line. Echo cancellation is the browser's, at capture.
- **The mic opens with the dial**, so permission and device spin-up ride
  the same seconds the vendor leg takes — the caller's first words are not
  lost to a path still negotiating.

## 5. What stays out

- **No streaming in the waist** (§4). The core never sees a frame, a
  rate, or a session; the organ commits ordinary blocks through ordinary
  appends and merges.
- **No recording.** The tape keeps what was said, not how it sounded.
  If a recording is ever wanted, it is a `data` block put beside the tape
  like any other bytes — a policy above this design, not a hole in it.
- **No working tools on the line.** The session's table is `task` and
  `bye` alone; the machine's own cell value table never rides the call.
  The voice persuades, the machine acts — through the one hand.
- **No boards.** A call is point-to-point, and the mailbox shape — merge
  messages between two lines — covers it. Boards stay reserved for
  genuinely shared awareness (many lines watching one); the voice's
  ambient awareness of running work is `sys_spawn`'s `deliver` naming the
  call line — a parameter generalized, not a construct invented.
- **No second transport.** The socket path is the reference; a
  peer-to-peer media path (echo cancellation that knows the played audio,
  jitter buffering for free) is a later adapter behind the same port, not
  a change to it.

## 6. The endgame: the device leaves the port

The organ runs inside the port process today — a colocation, not the
architecture. screen.md already names the destination for every device:
*a peripheral process observing the same ref*. The voice device's honest
final form is exactly that — an external text that observes its call
line through the port, appends to it through the port, and carries its
own vendor wire and its own audio socket; the port then knows nothing of
voice at all. What blocks the move is not the call but the machine: a
generic "append to this line" for external actors needs the admission
rule (concept.md §14, open question 3) to take shape. When it does, the
voice, the GL display and every future organ become the same kind of
thing — peripheral processes on one contract, with the tape as the only
meeting point.
