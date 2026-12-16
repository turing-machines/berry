# Finite capture and transcription

The `berry.audio-capture` package offers `capture_transcribe`. It calls the host's `microphone.capture` operation, then `berry.audio/transcribe_segments` from the declared directory dependency. The host must supply and grant the capture and transcription facilities. Pass the device reference returned by discovery and a bounded sample count.

```json
{
  "device": {
    "package": "microphone",
    "id": "<exact discovered ID>",
    "identity": "<exact observed access identity>",
    "instance": "<exact live instance>"
  },
  "samples": 160000
}
```

Obtain the reference from the supplier's granted `microphone.devices({})` or its
explicit management observation before invocation. A display name is insufficient.
The sample count is 1–240000 at 16000 Hz: the example requests ten seconds.
The installed supplier may impose a smaller maximum duration.

```mermaid
flowchart LR
  D[Exact Device reference] --> C[Finite capture]
  C --> H[Original outcome in History]
  H --> G{Complete with no reported gap?}
  G -->|Yes| T[Shared finite transcription library]
  G -->|No| R[Return original capture and reason]
  T --> O[Return capture and transcription outcomes]
```

This bundle deliberately selects a conservative policy: only a completed finite
PCM16 mono capture with confirmed stop/drain and no reported packet discontinuity
proceeds to ASR. Partial, uncertain, refused or discontinuous capture returns
`complete: false`, the original capture outcome, `transcription: null` and a
reason. ASR failure retains both capture and the original transcription evidence.
Neither operation is retried. Other compositions may explicitly process a retained
partial recording under their own policy; the runtime does not forbid that.

Original PCM, backend-qualified clocks and capture observations remain in History.
The transcription library receives those PCM bytes unchanged. It does not infer
wall-clock timestamps, missing speech or speaker identities. Successful completion
establishes the named finite operations; it does not establish physical recording
coverage or recognition accuracy. Repeated finite calls are not continuous capture.
