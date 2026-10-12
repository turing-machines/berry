# Voice Call

`berry/gemini-call@1` is an optional agent composition for an explicitly connected
Gemini voice conversation of up to 30 minutes. The public agent is `call`; its
entry is ordinary JavaScript and its `conversation` prompt owns the model,
voice/settings, instructions and tools in frontmatter. No new machine agent type
or call manager is introduced.

Choose **Start** for **Voice Call** in Agents, then **Connect audio** in its view. Only that
explicit client action requests a microphone. Mute and End audio use the shared
client controls. The source remains finite even if the client never connects.
Reopening an old invitation does not reacquire the microphone or replay a call.

Starting with no input or ordinary message input selects a 30-minute allowance.
Code callers can instead pass `{milliseconds: 15000}`; the duration must be a
10 ms multiple from 10 to 1,800,000. The transport allowance includes 60 seconds
for connection/setup and cleanup, and the parent execution can impose a shorter
deadline. Send `{type: "close"}` through the entry's Port to end early.

## Installation

The explicit [assembly](../../examples/machines/gemini-call/machine.yaml) selects:

- Gemini Live revision 5, with only `gemini-live-conversation` granted/preferred;
- WebRTC Audio revision 6 as `rtc`, with `maxSeconds` and `taskMaxSeconds` of
  1,860 and one concurrent native connection;
- this bundle and the existing Vault component;
- ordinary `machine.call.read`, `machine.call.send`, `machine.call.cancel` and `webrtc-audio.open_audio` authority.

It declares no startup entry. Existing Home, installed selections and permission
ceilings are not changed by publishing the package. A receiving machine must
explicitly select compatible components and the required grants through its
normal installation flow. Changing a saved component configuration requires its
ordinary review; an old preparation does not gain the longer allowance.

Gemini uses the exact selected Secrets reference at `model:gemini-live`.
For a fresh explicitly configured machine, the provider's normal one-time import
can consume `GEMINI_API_KEY` or `GOOGLE_API_KEY`. Never infer a secret by its name,
repeat an uncertain import or put a credential in this bundle. OpenAI is not a
dependency of this assembly.

The supplied transport uses host candidates. If selecting local TURN, configure
native and client ICE through the [transport component](../../components/webrtc/README.md).
The native password and client credential issuer have separate Secrets
destinations. Client credentials for a long call need a compatible explicit
validity allowance; there is no automatic credential renewal. External relay/WAN
acceptance is separate from the selected local-only release scope.

## Conversation and accounting

The default prompt has `tools: []`. It can discuss information but has no external
action capability. Other compositions may declare their own prompts and exact
tools, including several prompts within one agent. Native translates only those
declared proposals into ordinary admitted child calls; provider callbacks do not
execute tools or grant authority.

One original WebRTC use and exclusive attachment remain open during a planned
Gemini checkpoint transition. Input captured during the transition stays in
Content but is omitted from provider submission. Checkpoint input coverage is
unconfirmed. Unexpected loss ends the original call; neither audio nor tool
effects are automatically replayed. A 30-minute allowance is not a guarantee of
uninterrupted service or complete provider context.

Usage preserves reported costs and unknown receipts. The `conversation` profile
adds a separate conservative admission provision, including the final unreported
tail. `BERRY_BUDGET_USD` remains the host's optional estimated threshold, not a
per-call price or hard provider billing cap. Incomplete/malformed accounting and
unexpected loss remain distinguishable. See the [provider contract](../../components/gemini-live/README.md#thirty-minute-conversation-profile).

Original PCM and provider events remain in the machine's existing Content and
History. Input alone is 172.8 MB of raw PCM for 30 minutes, before base64, packet
metadata, output and journal overhead. Incremental retention bounds transient
copies; it does not make durable audio storage free or ephemeral.

## Verification

`evals/scenarios/gemini-conversation.ts` runs this actual manifest through ordinary
build/preparation/invocation with Chromium, native WebRTC and a controlled SDK
peer. `gemini-conversation-live.ts` uses one real provider use and the retained
documented speech sample. Both use isolated machine/history/profile state and
independent retained-evidence grading. See [evaluation commands](../../evals/README.md).
Recorded duration and provider transitions determine each trial's scope; a short
pass does not qualify 30 minutes. Physical microphones/speakers, intelligibility,
echo and WAN require separate acceptance.
