# Audio session compositions

This library composes task audio and ordinary prompts. `call` opens an audio use
from the installation named `rtc`, emits its `audio.ready` reference, and waits
for `{type: "connected"}` after the authorized client negotiates through the
`realtime-audio` host channel. That message is a client observation, not proof
of media delivery. Send `{type: "close"}` to stop early. Pass
`{milliseconds: 30000, mode: "conversation"}` or mode `dictation`.
The client must observe its transport connected before sending `connected`.
It configures its own ICE access; a relay-only machine endpoint cannot pair
with a client offering only mDNS host candidates. The library neither distributes
TURN credentials nor treats a signaling reply as successful media delivery.

`voice` selects a live audio model by capabilities and declares its separate
`lookup` text prompt in frontmatter. `dictation` reuses the same live session
mechanism for phrase practice, without the call orchestration. A caller may
invoke either export with its own admitted audio call and bounded duration.
Only the immediate parent's original input can lend that source. Input messages,
sibling calls and a shared root do not confer media authority.

Required connections are `rtc.open_audio`, `machine.call.read`, `machine.call.send`,
`machine.call.cancel`, one generation/session model with `voice_activity` and audio
input/output, and one generation/request text model for lookup. The compiler
captures concrete Targets and grants. Configure these optional installations
explicitly. No assembly default or saved permission is changed by this library.
Allow at least six concurrent calls and sufficient calls/steps for bounded
one-second observation reads, model tools and cleanup.

The selected provider owns VAD and its context. Provider cancellation signals
the exact pending child Tool through Control; it never rolls back side effects.
Interrupted output is discarded and fenced locally while input remains open.
Neither local queue admission nor a cut receipt proves remote audibility.
Connection loss terminates this use without replay or context reconstruction.

Original provider events, PCM segments, Tool outcomes and incremental usage
observations remain in existing Content/History/Usage. Continuous input outside
completed provider reports remains unpriced, including the final unreported
tail. A configured spending threshold refuses subsequent dispatch while that
uncertainty remains. This is a finite use, not an unattended recording service.

The shared web client now recognizes the recorded invitation, including a
connected child's output. **Connect audio** explicitly claims that original peer
and requests a microphone. The conversation owns the controls outside virtualized
history rows. **Mute microphone** disables the track; **End audio**, leaving the
view or signing out releases local capture and requests composition closure.
Historical or already claimed invitations never reopen the original use. Browser
ICE uses host candidates by default or the optional client profile authorized by
the transport component. Credential issuance stays outside this composition.
If the source ends before `connected`, the waiting call ends with that observation.
Native mobile media remains a separate profile. This does not change the prompt's
model/tool selection, install this library, or grant audio implicitly.
