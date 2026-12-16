# Recording and finite transcription

`berry.audio-recording` exports `record_transcribe`. It opens one recording,
reads its retained segments while the source continues, and calls the existing
`berry.audio` finite transcription library. Capture and ASR implementations are
selected independently by the receiving runtime.

The host supplies and grants `microphone.record` and `audio.transcribe`. Supply the
exact Device reference returned by discovery, including its current `instance`.

```json
{
  "device": {"package": "microphone", "id": "discovered-endpoint", "identity": "discovered-scope", "instance": "discovered-instance"},
  "seconds": 60,
  "parallelism": 2,
  "maxPending": 8,
  "gapPolicy": "stop"
}
```

The example uses placeholder identifiers. `seconds` is the requested PCM duration
(1–3600), further limited by the installed supplier. `parallelism` allows one or
two finite ASR calls at once. When the queue of observed segments awaiting inference
grows past `maxPending` (1–32), the routine requests a source stop and drains the
retained segments. `gapPolicy: "stop"` requests stop at the first reported gap and
skips inference from that segment onward. `"transcribe"` processes the available
original bytes and preserves the gap count.

Capture and inference share the runtime's scheduling, Call and Port limits.
The grant and deadline must cover the selected duration and segment count.

The routine calls `microphone.record` once. Its `recording.started` message
identifies the microphone Call. The routine reads segments
with the handle's `read()` method and publishes `recording.transcription` in
source order. Each message contains the source Call ID, sequence, PCM offset,
sample count, reported gap count and finite transcription outcome.
A skipped segment has `transcription: null`. Text remains in the individual
output messages.

Send `{stop: true}` to the routine's input Port to end recording early. The routine
forwards at most one stop through `call_send`, keeps reading to
EOF and joins the original source outcome with `wait()`. Invalid control input
requests a stop and fails the routine. Failed or uncertain ASR requests a stop
and skips further inference beyond the active window. Already admitted ASR calls
retain their outcomes. Cancellation propagates to attached work. Recovery
preserves uncertainty for interrupted capture or inference.

The final report retains the original source outcome, counts and any stop request's
reason, admission receipt or error. A stop can reach an already closed Port while
transcription drains. `complete: true` requires confirmed source completion, stop
and drain, matching sample and segment counts, the full requested duration,
successful transcription of every segment and zero reported gaps. Independent
finite transcripts can misrecognize words cut by segment boundaries.

[Recording supplier tests](../../tests/audio-recording.test.ts)
