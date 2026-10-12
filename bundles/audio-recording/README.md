# Recording and finite transcription

`berry/audio-recording` exports `record_transcribe`. It opens one recording,
reads its retained segments while the source continues, and calls the existing
`berry/audio` finite transcription library. Capture and ASR implementations are
selected independently by the receiving machine.

Required bindings are `microphone.record`, `audio.transcribe`, `machine.call.read` and
`machine.call.send`. Installing this library grants none of them. Supply the exact Device
reference returned by discovery, including its current `instance`:

```json
{
  "device": {"component": "microphone", "id": "discovered-endpoint", "identity": "discovered-scope", "instance": "discovered-instance"},
  "seconds": 60,
  "parallelism": 2,
  "maxPending": 8,
  "gapPolicy": "stop"
}
```

The identifiers above are placeholders, not usable defaults. `seconds` is the
requested PCM duration (1–300), further limited by the installed supplier.
`parallelism` is 1 or 2. `maxPending` is an unread retained-record threshold
(1–32), checked when a read returns. It is not a reservation or a continuously
running pressure monitor. `gapPolicy: "stop"` requests stop and leaves gapped
audio untranscribed. `"transcribe"` processes available bytes while retaining
the reported gaps. Neither policy reconstructs missing audio.

Capture, a waiting read and ASR use the machine's ordinary Tool slots. Four slots
allow capture, observation and two finite recognizers to overlap; a smaller
allowance may serialize work or delay observation. Calls, steps, Port quotas and
the deadline must cover the selected duration and segment count. No limits are
automatically renewed. Stop messages also require ordinary admission.

The output Port publishes `recording.started` with the recording call receipt,
then `recording.transcription` messages in source sequence order. Each names the
original call, message, cursor, PCM offset and sample count, preserves gap
observations, and contains the original transcription outcome. A skipped segment
has `transcription: null` and a reason; its original PCM remains in History.
The final bounded report contains counts and the exact source outcome. Full text
remains in the individual output messages rather than being copied into every
subsequent position or a second transcript store.

The recording and transcription connections are explicitly asynchronous. Native
`context.receipt(work)` obtains admission; awaiting `work` obtains completion.
Each `next` position handles at most two segments and carries only the receipt,
cursor, counters and status. It does not carry earlier PCM or previous text. The
final position consumes the recording's inherited completion notification; the
source outcome itself has already been read from its retained Port.

Backlog requests one source stop and drains retained data. Failed or uncertain
ASR requests stop and prevents further inference after the active window;
already admitted ASR calls retain their own outcomes. Cancellation cancels attached
work. Restart does not reopen capture or redispatch an uncertain inference.
No automatic retry, provider substitution, VAD, overlap reconciliation,
timestamps, diarization or persistent decoder state is supplied.

Independent finite transcripts can misrecognize words cut by segment boundaries.
`complete: true` proves the declared sample/count/termination conditions and
successful finite outcomes, not acoustic coverage or language accuracy. A stateful
streaming recognizer or evaluated speech-boundary policy is a separate contract.

Controlled witnesses live in `tests/audio-recording-composition.test.ts` and
`tests/call-ports.test.ts`. `evals/scenarios/audio-native.ts` with
`recording: true` separately checks real ALSA software input and local Parakeet.
It does not open a physical microphone or prove real-time acquisition.
